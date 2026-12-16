const { loadBackendConfig } = require("./proxy-traffic.cjs");
const { tracedBackendFetch } = require("./backend-fetch.cjs");

const { setTimeout: delay } = require("node:timers/promises");
const activeLinks = new Map();
const REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_REPO_URL = "https://github.com/nextbrowser-oss/nextbrowser-app";

// An account that signed in with GitHub starts with a small proxy limit and is
// asked to star the Nextbrowser repository; the backend checks the star and
// raises the limit once. The reward lasts while the star does: removing it
// freezes the limit at the traffic already spent and the status comes back
// `revoked` (older backends never send it). The key stays in the main process,
// like every other backend call the renderer asks for.
function normalizeGitHubStarStatus(body) {
  const rewardBytes = Number(body?.reward_bytes);
  return {
    ...(typeof body?.github_login === "string" && body.github_login ? { githubLogin: body.github_login } : {}),
    required: body?.required === true,
    claimed: body?.claimed === true,
    revoked: body?.revoked === true,
    ...(typeof body?.github_user_id === "string" && /^[1-9][0-9]*$/.test(body.github_user_id)
      ? { githubUserId: body.github_user_id } : {}),
    repoUrl: typeof body?.repo_url === "string" && body.repo_url.startsWith("https://github.com/")
      ? body.repo_url
      : DEFAULT_REPO_URL,
    rewardBytes: Number.isFinite(rewardBytes) && rewardBytes > 0 ? rewardBytes : 0,
  };
}

async function githubStarRequest(route, method, deps = {}) {
  const fetchImpl = tracedBackendFetch(deps.fetchImpl);
  const { apiKey, baseURL } = await loadBackendConfig(deps);
  let response;
  try {
    response = await fetchImpl(`${baseURL}${route}`, {
      method,
      headers: { accept: "application/json", authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(deps.timeoutMs || REQUEST_TIMEOUT_MS),
    });
  } catch (cause) {
    const error = new Error("Nextbrowser could not reach the service. Check your internet connection and try again.");
    error.cause = cause;
    // The request observer reports the network failure.
    error.reported = true;
    throw error;
  }
  const text = await response.text();
  let body = null;
  if (text) {
    try { body = JSON.parse(text); } catch { body = null; }
  }
  if (!response.ok) {
    const error = new Error(
      typeof body?.message === "string" && body.message
        ? body.message
        : `The star check failed (${response.status}).`,
    );
    error.status = response.status;
    error.code = typeof body?.code === "string" ? body.code : undefined;
    // The observer reports a 5xx; a 4xx says the star is not there yet.
    if (response.status >= 500) error.reported = true;
    else error.expected = true;
    throw error;
  }
  return normalizeGitHubStarStatus(body);
}

// The status is a nudge, not a gate: anything that goes wrong (no account yet,
// an older backend without the endpoint, no network) means no prompt.
async function githubStarStatus(deps) {
  try {
    return await githubStarRequest("/v1/proxy/github-star", "GET", deps);
  } catch {
    return null;
  }
}

function verifyGitHubStar(deps) {
  return githubStarRequest("/v1/proxy/github-star/verify", "POST", deps);
}

async function unlinkGitHubAccount(id, deps = {}) {
  if (typeof id !== "string" || !/^[1-9][0-9]{0,19}$/.test(id)) return false;
  const { apiKey, baseURL } = await loadBackendConfig(deps);
  const response = await tracedBackendFetch(deps.fetchImpl)(`${baseURL}/v1/proxy/github-star/link/${id}`, {
    method: "DELETE",
    redirect: "error",
    headers: { accept: "application/json", authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(deps.timeoutMs || REQUEST_TIMEOUT_MS),
  });
  return response.status === 204;
}

function cancelGitHubLink(sender) {
  const controller = activeLinks.get(sender.id);
  if (controller) controller.abort();
  return !!controller;
}

function approveGitHubLink(sender, login) {
  const active = activeLinks.get(sender.id);
  if (!active?.approve || active.login !== login || active.signal.aborted) return false;
  active.approve();
  return true;
}

function requestApproval(controller, sender, login, deadline) {
  return new Promise(resolve => {
    const finish = accepted => {
      clearTimeout(timer);
      controller.signal.removeEventListener("abort", cancel);
      controller.approve = undefined;
      resolve(accepted);
    };
    const cancel = () => finish(false);
    const timer = setTimeout(cancel, Math.max(0, deadline - Date.now()));
    controller.login = login;
    controller.approve = () => finish(true);
    controller.signal.addEventListener("abort", cancel, { once: true });
    sender.send("account-github-verified", { login });
  });
}

// Resolve the runtime key once, so a switch of Nextbrowser accounts can
// never complete an authorization using a different customer's key.
async function linkGitHubAccount(sender, login, deps = {}) {
  if (login && !/^[a-z0-9][a-z0-9_-]{0,99}$/i.test(login)) return { status: "unavailable" };
  cancelGitHubLink(sender);
  const controller = new AbortController();
  activeLinks.set(sender.id, controller);
  const cancel = () => controller.abort();
  sender.once("destroyed", cancel);
  const signal = controller.signal;
  try {
    const { apiKey, baseURL } = await loadBackendConfig(deps);
    const send = tracedBackendFetch(deps.fetchImpl);
    let session;
    let confirm = false;
    const deadline = Date.now() + 10 * 60_000;
    while (!signal.aborted && Date.now() < deadline) {
      const response = await send(baseURL + "/v1/proxy/github-star/link", {
        method: "POST", redirect: "error",
        headers: { "content-type": "application/json", authorization: "Bearer " + apiKey },
        body: JSON.stringify(session ? { session, ...(confirm ? { confirm } : {}) } : login ? { login } : {}),
        signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
      });
      const data = await response.json();
      if (signal.aborted || sender.isDestroyed()) break;
      if (!response.ok) return { status: ({
        github_link_mismatch: "mismatch", github_link_conflict: "conflict",
        github_link_expired: "expired", github_link_throttled: "throttled",
      })[data?.code] || "unavailable" };
      if (session && ["verified", "linked"].includes(data?.state) && /^[a-z0-9][a-z0-9_-]{0,99}$/i.test(data.login || "")
          && /^[1-9][0-9]*$/.test(data.github_user_id || "")) {
        if (login && login.toLowerCase() !== data.login.toLowerCase()) return { status: "mismatch" };
        if (data.state === "linked") {
          if (!confirm || data.login !== controller.login) break;
          return { status: "complete", login: data.login };
        }
        if (confirm || !await requestApproval(controller, sender, data.login, deadline)) break;
        confirm = true;
        continue;
      }
      if (data?.state !== "pending" || !data.session || (session && data.session !== session)) break;
      if (!session) {
        const target = new URL(data.authorization_url);
        if (target.origin !== "https://github.com" || target.username || target.password ||
            target.pathname !== "/login/oauth/authorize" ||
            target.searchParams.get("redirect_uri") !== "https://api.nextbrowser.com/v1/github-star/callback" ||
            target.searchParams.get("prompt") !== "select_account" ||
            target.searchParams.get("code_challenge_method") !== "S256" ||
            !target.searchParams.get("code_challenge") || !target.searchParams.get("state") ||
            !target.searchParams.get("client_id") || target.searchParams.get("scope") ||
            target.searchParams.has("client_secret")) break;
        session = data.session;
        // Keep the OAuth URL and one-time state out of the renderer and clipboard.
        await deps.openExternal(target.href);
      }
      const seconds = Math.min(10, Math.max(Number(data.interval) || 3, 3));
      await (deps.delay || delay)(seconds * 1000, undefined, { signal });
    }
    if (!signal.aborted && Date.now() >= deadline) return { status: "expired" };
  } catch {
    // Never forward OAuth or runtime response bodies to the renderer.
  } finally {
    if (activeLinks.get(sender.id) === controller) activeLinks.delete(sender.id);
    sender.removeListener("destroyed", cancel);
  }
  return { status: signal.aborted ? "cancelled" : "unavailable" };
}

module.exports = { githubStarStatus, normalizeGitHubStarStatus, verifyGitHubStar, linkGitHubAccount, unlinkGitHubAccount, cancelGitHubLink, approveGitHubLink };
