const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { configPath } = require("./proxy-traffic.cjs");
const { githubStarStatus, normalizeGitHubStarStatus, verifyGitHubStar, unlinkGitHubAccount } = require("./github-star-reward.cjs");

async function accountHome(t, payload = { api_key: "private-key", api_base_url: "https://api.example.test/" }) {
  const homeDir = await fs.mkdtemp(path.join(os.tmpdir(), "nextbrowser-github-star-"));
  t.after(() => fs.rm(homeDir, { recursive: true, force: true }));
  await fs.mkdir(path.join(homeDir, ".config", "clawbrowser"), { recursive: true });
  await fs.writeFile(configPath({ homeDir, platform: "darwin", env: {} }), JSON.stringify(payload), { mode: 0o600 });
  return { homeDir, platform: "darwin", env: {} };
}

function respond(status, body, calls) {
  return async (url, init) => {
    calls.push({ url, method: init.method, authorization: init.headers.authorization });
    return new Response(body == null ? "" : JSON.stringify(body), { status });
  };
}

test("unlink targets the exact verified ID and only accepts a confirmed deletion", async t => {
  const deps = await accountHome(t);
  let requests = 0;
  const fetchImpl = async (url, init) => {
    requests++;
    assert.equal(url, "https://api.example.test/v1/proxy/github-star/link/42");
    assert.equal(init.method, "DELETE");
    assert.equal(init.headers.authorization, "Bearer private-key");
    assert.equal(init.redirect, "error");
    return new Response(null, { status: requests === 1 ? 409 : 204 });
  };
  for (const invalid of ["42/../", "fixture-user", "", "0", 42, undefined]) {
    assert.equal(await unlinkGitHubAccount(invalid, { ...deps, fetchImpl }), false);
  }
  assert.equal(requests, 0);
  assert.equal(await unlinkGitHubAccount("42", { ...deps, fetchImpl }), false);
  assert.equal(await unlinkGitHubAccount("42", { ...deps, fetchImpl }), true);
});

test("reads the star status with the account key", async (t) => {
  const deps = await accountHome(t);
  const calls = [];
  const status = await githubStarStatus({
    ...deps,
    fetchImpl: respond(200, {
      required: true,
      claimed: false,
      repo_url: "https://github.com/nextbrowser-oss/nextbrowser-app",
      reward_bytes: 1073741824,
    }, calls),
  });

  assert.deepEqual(status, {
    required: true,
    claimed: false,
    revoked: false,
    repoUrl: "https://github.com/nextbrowser-oss/nextbrowser-app",
    rewardBytes: 1073741824,
  });
  assert.deepEqual(calls, [{
    url: "https://api.example.test/v1/proxy/github-star",
    method: "GET",
    authorization: "Bearer private-key",
  }]);
});

test("never prompts when the status cannot be read", async (t) => {
  const deps = await accountHome(t);
  assert.equal(await githubStarStatus({ ...deps, fetchImpl: respond(404, { code: "not_found" }, []) }), null);
  assert.equal(await githubStarStatus({ ...deps, fetchImpl: async () => { throw new Error("offline"); } }), null);

  const noAccount = await accountHome(t, {});
  assert.equal(await githubStarStatus({ ...noAccount, fetchImpl: respond(200, {}, []) }), null);
});

test("verification posts and surfaces the backend's reason", async (t) => {
  const deps = await accountHome(t);
  const calls = [];
  await assert.rejects(
    verifyGitHubStar({
      ...deps,
      fetchImpl: respond(409, { code: "not_starred", message: "GitHub does not list your account among the stargazers yet" }, calls),
    }),
    (error) => error.status === 409 && error.code === "not_starred"
      && error.message === "GitHub does not list your account among the stargazers yet",
  );
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].url, "https://api.example.test/v1/proxy/github-star/verify");

  const granted = await verifyGitHubStar({ ...deps, fetchImpl: respond(200, { required: false, claimed: true, reward_bytes: 1073741824 }, []) });
  assert.equal(granted.claimed, true);
  assert.equal(granted.required, false);
});

test("a removed star comes through as revoked, and an older backend as not", () => {
  const revoked = normalizeGitHubStarStatus({ required: true, claimed: false, revoked: true, reward_bytes: 1073741824 });
  assert.equal(revoked.revoked, true);
  assert.equal(revoked.required, true);
  assert.equal(revoked.claimed, false);

  assert.equal(normalizeGitHubStarStatus({ required: true, claimed: false }).revoked, false);
  assert.equal(normalizeGitHubStarStatus({ revoked: "true" }).revoked, false);
});

test("only a GitHub URL is trusted as the repository link", () => {
  assert.equal(normalizeGitHubStarStatus({ repo_url: "https://evil.example/star" }).repoUrl, "https://github.com/nextbrowser-oss/nextbrowser-app");
  assert.equal(normalizeGitHubStarStatus({ required: "yes" }).required, false);
});

const githubURL = "https://github.com/login/oauth/authorize?client_id=test&state=random&prompt=select_account&code_challenge=proof&code_challenge_method=S256&redirect_uri=https%3A%2F%2Fapi.nextbrowser.com%2Fv1%2Fgithub-star%2Fcallback";
test("direct GitHub OAuth opens the GitHub picker once, keeping state in main", async t => {
  const { linkGitHubAccount, approveGitHubLink } = require("./github-star-reward.cjs");
  const sender = Object.assign(new (require("node:events").EventEmitter)(), { id: 55, isDestroyed: () => false });
  const sent = [];
  sender.send = (...event) => {
    sent.push(event);
    if (event[1]?.login) {
      assert.equal(approveGitHubLink(sender, "different"), false);
      assert.equal(approveGitHubLink(sender, event[1].login), true);
    }
  };
  const bodies = [], waits = [], opened = [];
  const replies = [
    {state:"pending",authorization_url:githubURL,session:"session-proof",interval:5},
    {state:"pending",session:"session-proof",interval:10},
    {state:"verified",login:"Other",github_user_id:"42"},
    {state:"linked",login:"Other",github_user_id:"42"},
  ];
  const result = await linkGitHubAccount(sender, "other", {
    ...await accountHome(t), openExternal: url => opened.push(url), delay: async ms => waits.push(ms),
    fetchImpl: async (url, init) => {
      assert.equal(url, "https://api.example.test/v1/proxy/github-star/link");
      assert.equal(init.headers.authorization, "Bearer private-key");
      bodies.push(JSON.parse(init.body));
      return new Response(JSON.stringify(replies.shift()), { status: 200 });
    },
  });
  assert.deepEqual(result,{status:"complete",login:"Other"});
  assert.deepEqual(bodies,[{login:"other"},{session:"session-proof"},{session:"session-proof"},{session:"session-proof",confirm:true}]);
  assert.deepEqual(waits,[5000,10000]);
  assert.deepEqual(opened, [githubURL]);
  assert.deepEqual(sent,[["account-github-verified",{login:"Other"}]]);
  assert.equal(sender.listenerCount("destroyed"),0);
});

test("only a direct GitHub account picker can open outside the app", async t => {
  const { linkGitHubAccount } = require("./github-star-reward.cjs");
  const sender = Object.assign(new (require("node:events").EventEmitter)(), { id: 56, isDestroyed: () => false });
  const opened = [];
  for (const authorization_url of [undefined, "https://example.test", githubURL + "&scope=repo",
    githubURL.replace("github.com", "github.com.example.test"), githubURL.replace("api.nextbrowser.com", "example.test"),
    githubURL.replace("select_account", "none"), githubURL.replace("https:", "file:")]) {
    const result = await linkGitHubAccount(sender, "", {
      ...await accountHome(t), openExternal: url => opened.push(url),
      fetchImpl: async () => new Response(JSON.stringify({ state:"pending", session:"s", authorization_url })),
      delay: async () => { throw new Error("unexpected wait"); },
    });
    assert.equal(result.status, "unavailable");
  }
  assert.deepEqual(opened, []);
  assert.equal(sender.listenerCount("destroyed"), 0);
});
