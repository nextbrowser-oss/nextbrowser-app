// Multilogin Desktop keeps the signed-in account in private web storage:
// - Windows uses a WebView2 LevelDB at %APPDATA%\Multilogin.exe\EBWebView\Default\Local Storage\leveldb.
// - macOS uses WKWebView SQLite storage under ~/Library/WebKit.
// Both layouts originate at http://wails.localhost. Amplify stores one key per field of the session:
//   CognitoIdentityServiceProvider.<clientId>.<username>.idToken / .accessToken / .refreshToken
//   plus .LastAuthUser naming the active identity. Some versions also expose the documented wails
//   `token` attribute, which is accepted as an API-token fallback.
//
// Nothing here is a documented Multilogin API - the app has no HTTP endpoint that hands the token
// out (the Go backend only serves the in-page desktop:// scheme). The storage is read directly and
// the bearer is refreshed through Cognito when the stored idToken has expired.
//
// The leveldb is read without a database library: entries are scanned positionally by their key
// tails, which survives block boundaries, compaction and in-flight writes, and every candidate is
// re-validated by its own contents (JWT claims for tokens, strict shapes for the plain fields).
// Values that fail validation are skipped, so a torn copy can never produce a wrong token.
//
// The token is never logged and never sent to React - callers get the string back in the main
// process and use it like the bearer from signInMultilogin().
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { findMultiloginWebKitSession, readWebKitSession } = require("./multilogin-webkit-session.cjs");
const { normalizeBearerToken } = require("./multilogin-credential.cjs");

// The public web client Multilogin's own frontend signs in through. Keep in sync with
// multilogin-credential.cjs; the aud claim of every session token carries this value.
const MULTILOGIN_COGNITO_CLIENT_ID = "11bidrrscoabcd565g7a7m163p";
const MULTILOGIN_COGNITO_ENDPOINT = "https://cognito-idp.eu-central-1.amazonaws.com/";
const MULTILOGIN_COGNITO_TARGET = "AWSCognitoIdentityProviderService.InitiateAuth";
const MULTILOGIN_SESSION_TIMEOUT_MS = 20_000;
// The cloud API base, and the one endpoint used to prove a freshly obtained bearer works:
// folder listing is the cheapest authenticated read the connection flow needs anyway.
const MULTILOGIN_API_BASE = "https://api.multilogin.com";
const SESSION_VERIFY_PATH = "/workspace/folders";
const SESSION_VERIFY_ATTEMPTS = 6;
const SESSION_VERIFY_RETRY_DELAY_MS = 4_000;

// Refresh the bearer a little before it expires so a freshly connected workspace never starts with
// a token that is seconds from expiring.
const SESSION_EXPIRY_MARGIN_MS = 60_000;

// leveldb internal keys end with an 8-byte trailer ([value-type byte][7-byte sequence]) that the
// user key does not contain; the value follows it directly.
const INTERNAL_KEY_TRAILER_BYTES = 8;
// Chromium's Local Storage prefixes every string value with this marker byte.
const STRING_VALUE_MARKER = 0x01;

const FIELDS = ["idToken", "accessToken", "refreshToken", "LastAuthUser"];
// base64url plus the JWT separator; every stored token value consists only of these characters,
// so the value ends at the first byte outside this set (the next entry's length varints).
const VALUE_CHARACTERS = new Set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.");

function isDirectory(dir) {
  return fs.stat(dir).then((stats) => stats.isDirectory(), () => false);
}

// The WebView2 profile directory is named after the app executable, so match the app name rather
// than one fixed spelling, and accept either AppData root. Only Windows ships the leveldb here:
// macOS and Linux run WKWebView/WebKitGTK, whose localStorage is not a leveldb.
async function findMultiloginSessionDir({ platform, homeDir, env = {} }) {
  if (platform !== "win32") return null;
  const roots = [
    env.APPDATA || path.join(homeDir, "AppData", "Roaming"),
    env.LOCALAPPDATA || path.join(homeDir, "AppData", "Local"),
  ];
  for (const root of roots) {
    let entries;
    try {
      entries = await fs.readdir(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !/multilogin|mlx/i.test(entry.name)) continue;
      const appDir = path.join(root, entry.name);
      const found = await findLeveldbUnder(appDir);
      if (found) return found;
    }
  }
  return null;
}

// Prefer the documented WebView2 layout; fall back to any subdirectory holding the profile.
async function findLeveldbUnder(appDir) {
  const direct = path.join(appDir, "EBWebView", "Default", "Local Storage", "leveldb");
  if (await isDirectory(direct)) return direct;
  let entries;
  try {
    entries = await fs.readdir(appDir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(appDir, entry.name, "Default", "Local Storage", "leveldb");
    if (await isDirectory(candidate)) return candidate;
  }
  return null;
}

// leveldb file numbers share one counter across tables (.ldb) and write-ahead logs (.log), so
// sorting by the numeric prefix orders every source of data by recency.
function sessionFileOrder(name) {
  const match = name.match(/^(\d+)\.(ldb|log)$/i);
  return match ? { file: name, number: Number(match[1]), log: match[2].toLowerCase() === "log" } : null;
}

function readVarint(buffer, pos) {
  let result = 0;
  let shift = 0;
  let at = pos;
  while (true) {
    if (at >= buffer.length || shift > 35) return null;
    const b = buffer[at];
    at += 1;
    result |= (b & 0x7f) << shift;
    if (!(b & 0x80)) return { value: result, next: at };
    shift += 7;
  }
}

function readStoredValue(buffer, pattern, layout) {
  // leveldb packs table entries as [shared][nonshared][vlen][key + 8-byte trailer][value], while
  // the write-ahead log stores [key][vlen][value] per record. The log carries the exact value
  // length, so it is read precisely; tables fall back to scanning the stored characters, which is
  // exact for token values and re-validated by their contents anyway.
  const found = [];
  let from = 0;
  while (true) {
    const at = buffer.indexOf(pattern, from);
    if (at === -1) break;
    from = at + 1;
    const keyEnd = at + pattern.length;
    if (layout === "log") {
      const parsed = readVarint(buffer, keyEnd);
      if (!parsed || parsed.value < 1 || parsed.next + parsed.value > buffer.length) continue;
      if (buffer[parsed.next] !== STRING_VALUE_MARKER) continue;
      found.push(buffer.subarray(parsed.next + 1, parsed.next + parsed.value).toString("utf8"));
      continue;
    }
    // The pattern is the tail of the stored key, so the value always starts len(pattern) bytes
    // after the match plus the trailer. A match inside a token value or another key fails the
    // marker check.
    const valueStart = keyEnd + INTERNAL_KEY_TRAILER_BYTES;
    if (valueStart >= buffer.length || buffer[valueStart] !== STRING_VALUE_MARKER) continue;
    let end = valueStart + 1;
    while (end < buffer.length && VALUE_CHARACTERS.has(String.fromCharCode(buffer[end]))) end += 1;
    if (end === valueStart + 1) continue;
    found.push(buffer.subarray(valueStart + 1, end).toString("utf8"));
  }
  return found;
}

async function scanSessionFile(filePath) {
  let buffer;
  try {
    buffer = await fs.readFile(filePath);
  } catch {
    return null;
  }
  const layout = /\.log$/i.test(filePath) ? "log" : "ldb";
  const scanned = {};
  for (const field of FIELDS) {
    const values = readStoredValue(buffer, field, layout);
    if (values.length) scanned[field] = values;
  }
  return Object.keys(scanned).length ? scanned : null;
}

function decodeClaims(token) {
  const segments = String(token).split(".");
  if (segments.length < 2) return null;
  try {
    const claims = JSON.parse(Buffer.from(segments[1], "base64url").toString("utf8"));
    return claims && typeof claims === "object" && !Array.isArray(claims) ? claims : null;
  } catch {
    return null;
  }
}

function usernameOf(claims) {
  return String(claims["cognito:username"] ?? claims.username ?? "");
}

// Refresh tokens for this pool are not simple three-segment JWTs, so they are only validated by
// shape; the id/access tokens carry the claims that identify the session.
function tokenSession(token, expectedUse) {
  const claims = decodeClaims(token);
  if (!claims) return null;
  const audience = claims.aud ?? claims.client_id;
  if (audience !== MULTILOGIN_COGNITO_CLIENT_ID) return null;
  if (claims.token_use !== expectedUse) return null;
  if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp)) return null;
  return { token, claims, username: usernameOf(claims), exp: claims.exp, kind: "cognito" };
}

// Picks the active identity: LastAuthUser names it, and among the matching tokens the newest
// expiry wins. Older leveldb states can still hold superseded tokens, and the highest expiry is
// the only ordering that survives any file layout. Expiry is not filtered here: an expired newest
// token is exactly what the caller refreshes, and dropping it would hide the refresh path.
function selectBestSession(scanned, lastAuthUser, now) {
  const identities = (scanned.idToken || []).map((token) => tokenSession(token, "id")).filter(Boolean);
  if (!identities.length) return null;
  const matching = lastAuthUser ? identities.filter((session) => session.username === lastAuthUser) : [];
  const pool = matching.length ? matching : identities;
  return pool.reduce((a, b) => (b.exp > a.exp ? b : a));
}

function apiTokenSession(value) {
  let token;
  try { token = normalizeBearerToken(value); }
  catch { return null; }
  const claims = decodeClaims(token) || {};
  const exp = typeof claims.exp === "number" && Number.isFinite(claims.exp) ? claims.exp : 0;
  return { token, claims, username: usernameOf(claims), exp, kind: "api" };
}

function selectApiTokens(values) {
  let best = null;
  for (const value of values) {
    const session = apiTokenSession(value);
    if (session && (!best || session.exp > best.exp)) best = session;
  }
  return best;
}

async function refreshMultiloginBearer({ refreshToken, fetchImpl, timeoutMs }) {
  let response;
  try {
    response = await fetchImpl(MULTILOGIN_COGNITO_ENDPOINT, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { "content-type": "application/x-amz-json-1.1", "x-amz-target": MULTILOGIN_COGNITO_TARGET },
      body: JSON.stringify({
        AuthFlow: "REFRESH_TOKEN_AUTH",
        ClientId: MULTILOGIN_COGNITO_CLIENT_ID,
        AuthParameters: { REFRESH_TOKEN: refreshToken },
      }),
    });
  } catch (error) {
    if (error?.name === "AbortError" || error?.name === "TimeoutError") {
      throw new Error("Multilogin took too long to refresh the session. Check your connection, then try again.");
    }
    throw error;
  }
  // A dead refresh token is not an error to surface: it means the Multilogin app itself has to be
  // signed in again, which is exactly the "no authorization available" outcome.
  if (response.status === 400 || response.status === 401) return null;
  if (!response.ok) throw new Error("Multilogin is unavailable. Try again later.");
  const body = await response.json().catch(() => null);
  const idToken = body?.AuthenticationResult?.IdToken;
  return typeof idToken === "string" && idToken.trim() ? idToken.trim() : null;
}

async function refreshMultiloginApiToken({ token, refreshToken, email, fetchImpl, timeoutMs }) {
  if (!refreshToken) return null;
  let response;
  try {
    response = await fetchImpl(`${MULTILOGIN_API_BASE}/user/refresh_token`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ ...(email ? { email } : {}), refresh_token: refreshToken }),
    });
  } catch (error) {
    if (error?.name === "AbortError" || error?.name === "TimeoutError") {
      throw new Error("Multilogin took too long to refresh the session. Check your connection, then try again.");
    }
    throw error;
  }
  if (response.status === 400 || response.status === 401) return null;
  if (!response.ok) throw new Error("Multilogin is unavailable. Try again later.");
  const body = await response.json().catch(() => null);
  const fresh = body?.data?.token || body?.token;
  if (typeof fresh !== "string") return null;
  const session = apiTokenSession(fresh);
  if (!session) return null;
  return { token: session.token, exp: session.exp, username: session.username };
}

// LastAuthUser names the active identity, but a table value run can overshoot its end by a couple
// of bytes, so an identity is matched exactly first and then by a short trailing allowance.
function pickLastAuthUser(values, identities) {
  for (const value of values) {
    if (identities.some((session) => session.username === value)) return value;
  }
  for (const value of values) {
    const match = identities.find(
      (session) => session.username && value.startsWith(session.username) && value.length - session.username.length <= 4,
    );
    if (match) return match.username;
  }
  return "";
}

/**
 * Returns the signed-in account's session from the Desktop app's storage: the bearer token,
 * its expiry (seconds since the epoch) and the username of the active identity, or null when no
 * usable authorization exists (app missing, never signed in, session beyond refresh). Throws only
 * for transient failures (network, Cognito 5xx) so callers can offer a retry.
 *
 * The stored idToken is returned as-is while it is valid; an expired one is refreshed through
 * Cognito with the stored refresh token, which Multilogin's pool does not rotate, so this is safe
 * to run while the Multilogin app is open.
 */
async function getMultiloginSession(options = {}) {
  const platform = options.platform || process.platform;
  const homeDir = options.homeDir || os.homedir();
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const now = options.now ? options.now() : Date.now();
  let scanned = {};
  const useWebKit = Boolean(options.webkitDir) || (platform === "darwin" && !options.leveldbDir);
  if (useWebKit) {
    const webkit = options.webkitDir
      ? await readWebKitSession(options.webkitDir)
      : await findMultiloginWebKitSession({ homeDir, env: options.env });
    scanned = webkit || {};
  } else {
    const leveldbDir = options.leveldbDir || (await findMultiloginSessionDir({ platform, homeDir, env: options.env }));
    if (!leveldbDir) return null;

    let files;
    try {
      files = (await fs.readdir(leveldbDir))
        .map(sessionFileOrder)
        .filter(Boolean)
        .sort((a, b) => a.number - b.number);
    } catch {
      return null;
    }

    // Every source contributes its candidates: a superseded or torn generation can never mask a
    // good one, because selection re-checks expiries and contents across the whole pool.
    for (const { file } of files) {
      const part = await scanSessionFile(path.join(leveldbDir, file));
      if (!part) continue;
      for (const [field, values] of Object.entries(part)) {
        scanned[field] = [...(scanned[field] || []), ...values];
      }
    }
  }

  const identities = (scanned.idToken || []).map((token) => tokenSession(token, "id")).filter(Boolean);
  const best = selectBestSession(scanned, pickLastAuthUser(scanned.LastAuthUser || [], identities), now)
    || selectApiTokens(scanned.apiToken || []);
  if (!best) return null;
  if (best.kind === "api") {
    if (!best.exp || best.exp * 1000 > now + SESSION_EXPIRY_MARGIN_MS) {
      return { token: best.token, exp: best.exp, username: best.username };
    }
    const refreshed = await refreshMultiloginApiToken({
      token: best.token,
      refreshToken: scanned.apiRefreshToken?.at(-1) || "",
      email: scanned.email?.at(-1) || best.username,
      fetchImpl,
      timeoutMs: MULTILOGIN_SESSION_TIMEOUT_MS,
    });
    if (!refreshed) return null;
    return refreshed;
  }
  if (best.exp * 1000 > now + SESSION_EXPIRY_MARGIN_MS) {
    return { token: best.token, exp: best.exp, username: best.username };
  }

  const refreshToken = scanned.refreshToken?.[scanned.refreshToken.length - 1] || "";
  if (!refreshToken) return null;
  const fresh = await refreshMultiloginBearer({ refreshToken, fetchImpl, timeoutMs: MULTILOGIN_SESSION_TIMEOUT_MS });
  if (!fresh) return null;
  const claims = decodeClaims(fresh) || {};
  const exp = typeof claims.exp === "number" && Number.isFinite(claims.exp) ? claims.exp : Math.floor(now / 1000) + 3600;
  return { token: fresh, exp, username: usernameOf(claims) || best.username };
}

/** Proves a freshly obtained bearer works against the cloud API before it is saved. */
async function verifyMultiloginSessionToken({
  token,
  fetchImpl = globalThis.fetch,
  timeoutMs = MULTILOGIN_SESSION_TIMEOUT_MS,
  retryDelayMs = SESSION_VERIFY_RETRY_DELAY_MS,
  attempts = SESSION_VERIFY_ATTEMPTS,
}) {
  let lastError = new Error("Multilogin did not answer the session verification request.");
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetchImpl(`${MULTILOGIN_API_BASE}${SESSION_VERIFY_PATH}`, {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
        headers: { accept: "application/json", authorization: `Bearer ${token}` },
      });
      if (response.ok) return;
      lastError = new Error(`Multilogin answered ${response.status} to the session verification request.`);
    } catch (error) {
      lastError = error;
    }
    if (attempt < attempts - 1) await new Promise((resolve) => { setTimeout(resolve, retryDelayMs); });
  }
  throw lastError;
}

/**
 * Returns the bearer token for the account signed in to Multilogin Desktop, or null when no
 * usable authorization exists (app missing, never signed in, session beyond refresh). Throws only
 * for transient failures (network, Cognito 5xx) so callers can offer a retry.
 */
async function getMultiloginSessionToken(options = {}) {
  const session = await getMultiloginSession(options);
  return session?.token ?? null;
}

module.exports = {
  MULTILOGIN_COGNITO_CLIENT_ID,
  findMultiloginSessionDir,
  findLeveldbUnder,
  readStoredValue,
  scanSessionFile,
  decodeClaims,
  tokenSession,
  selectBestSession,
  refreshMultiloginBearer,
  verifyMultiloginSessionToken,
  getMultiloginSession,
  getMultiloginSessionToken,
};