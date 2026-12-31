const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

const {
  MULTILOGIN_COGNITO_CLIENT_ID,
  readStoredValue,
  scanSessionFile,
  decodeClaims,
  selectBestSession,
  refreshMultiloginBearer,
  verifyMultiloginSessionToken,
  getMultiloginSession,
  getMultiloginSessionToken,
} = require("./multilogin-session.cjs");

function jwt(claims) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "HS256", typ: "JWT" })}.${encode(claims)}.signature`;
}

function idToken({ username, exp }) {
  return jwt({
    aud: MULTILOGIN_COGNITO_CLIENT_ID,
    token_use: "id",
    exp,
    "cognito:username": username,
    email: `${username}@example.dev`,
  });
}

// Minimal leveldb-shaped bytes: [shared][nonshared][vlen][key + 8-byte trailer][0x01 + value].
// The extractor works positionally, but keeping real varint headers makes the fixtures honest.
function entry(key, value) {
  const varint = (n) => {
    const out = [];
    while (n >= 0x80) { out.push((n & 0x7f) | 0x80); n >>= 7; }
    out.push(n);
    return Buffer.from(out);
  };
  const trailer = Buffer.from([0x01, 0, 0, 0, 0, 0, 0, 0]);
  const keyBytes = Buffer.concat([Buffer.from(key, "utf8"), trailer]);
  const valueBytes = Buffer.concat([Buffer.from([0x01]), Buffer.from(value, "utf8")]);
  return Buffer.concat([varint(0), varint(keyBytes.length), varint(valueBytes.length), keyBytes, valueBytes]);
}

// Write-ahead log record: [key][vlen][0x01 + value] — no varint headers, no trailer.
function logEntry(key, value) {
  const varint = (n) => {
    const out = [];
    while (n >= 0x80) { out.push((n & 0x7f) | 0x80); n >>= 7; }
    out.push(n);
    return Buffer.from(out);
  };
  const valueBytes = Buffer.concat([Buffer.from([0x01]), Buffer.from(value, "utf8")]);
  return Buffer.concat([Buffer.from(key, "utf8"), varint(valueBytes.length), valueBytes]);
}

const KEY = "CognitoIdentityServiceProvider.11bidrrscoabcd565g7a7m163p.google_123.idToken";

function fakeFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return handler(calls.length, url, options);
  };
  return { calls, fetchImpl };
}

function okFetch(body) {
  return async () => ({ status: 200, ok: true, json: async () => body });
}

async function withSessionDir(run) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "mlx-session-"));
  try {
    await run(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

test("returns the stored token while it is still valid, without touching the network", async () => {
  const now = Date.now();
  const token = idToken({ username: "google_123", exp: Math.floor(now / 1000) + 3600 });
  const { calls, fetchImpl } = fakeFetch(okFetch({}));
  await withSessionDir(async (dir) => {
    await fs.writeFile(path.join(dir, "000005.ldb"), entry(KEY, token));
    const got = await getMultiloginSessionToken({ platform: "win32", leveldbDir: dir, fetchImpl, now: () => now });
    assert.equal(got, token);
    assert.equal(calls.length, 0);
  });
});

test("refreshes an expired token through Cognito and returns the new bearer", async () => {
  const now = Date.now();
  const expired = idToken({ username: "google_123", exp: Math.floor(now / 1000) - 100 });
  const fresh = idToken({ username: "google_123", exp: Math.floor(now / 1000) + 3600 });
  const { calls, fetchImpl } = fakeFetch(okFetch({ AuthenticationResult: { IdToken: fresh } }));
  await withSessionDir(async (dir) => {
    await fs.writeFile(path.join(dir, "000005.ldb"), entry(KEY, expired));
    await fs.writeFile(
      path.join(dir, "000006.log"),
      logEntry("CognitoIdentityServiceProvider.11bidrrscoabcd565g7a7m163p.google_123.refreshToken", "opaque.refresh"),
    );
    const got = await getMultiloginSessionToken({ platform: "win32", leveldbDir: dir, fetchImpl, now: () => now });
    assert.equal(got, fresh);
    assert.equal(calls.length, 1);
    const body = JSON.parse(calls[0].options.body);
    assert.equal(body.AuthFlow, "REFRESH_TOKEN_AUTH");
    assert.equal(body.ClientId, MULTILOGIN_COGNITO_CLIENT_ID);
    assert.equal(body.AuthParameters.REFRESH_TOKEN, "opaque.refresh");
  });
});

test("returns null when the session expired and no refresh token survives", async () => {
  const now = Date.now();
  const expired = idToken({ username: "google_123", exp: Math.floor(now / 1000) - 100 });
  const { calls, fetchImpl } = fakeFetch(okFetch({}));
  await withSessionDir(async (dir) => {
    await fs.writeFile(path.join(dir, "000005.ldb"), entry(KEY, expired));
    const got = await getMultiloginSessionToken({ platform: "win32", leveldbDir: dir, fetchImpl, now: () => now });
    assert.equal(got, null);
    assert.equal(calls.length, 0);
  });
});

test("treats a rejected refresh grant as no authorization available", async () => {
  const now = Date.now();
  const expired = idToken({ username: "google_123", exp: Math.floor(now / 1000) - 100 });
  const { fetchImpl } = fakeFetch(async () => ({
    status: 400,
    ok: false,
    json: async () => ({ message: "Refresh token expired" }),
  }));
  await withSessionDir(async (dir) => {
    await fs.writeFile(path.join(dir, "000005.ldb"), entry(KEY, expired));
    await fs.writeFile(
      path.join(dir, "000006.log"),
      logEntry("CognitoIdentityServiceProvider.11bidrrscoabcd565g7a7m163p.google_123.refreshToken", "dead"),
    );
    const got = await getMultiloginSessionToken({ platform: "win32", leveldbDir: dir, fetchImpl, now: () => now });
    assert.equal(got, null);
  });
});

test("throws transient Cognito failures instead of hiding them", async () => {
  const now = Date.now();
  const expired = idToken({ username: "google_123", exp: Math.floor(now / 1000) - 100 });
  const { fetchImpl } = fakeFetch(async () => { throw new TypeError("fetch failed"); });
  await withSessionDir(async (dir) => {
    await fs.writeFile(path.join(dir, "000005.ldb"), entry(KEY, expired));
    await fs.writeFile(
      path.join(dir, "000006.log"),
      logEntry("CognitoIdentityServiceProvider.11bidrrscoabcd565g7a7m163p.google_123.refreshToken", "opaque"),
    );
    await assert.rejects(
      getMultiloginSessionToken({ platform: "win32", leveldbDir: dir, fetchImpl, now: () => now }),
      /fetch failed/,
    );
  });
});

test("returns null when the storage holds no session keys", async () => {
  const { fetchImpl } = fakeFetch(okFetch({}));
  await withSessionDir(async (dir) => {
    await fs.writeFile(path.join(dir, "000005.ldb"), entry("themeMode", "dark"));
    const got = await getMultiloginSessionToken({ platform: "win32", leveldbDir: dir, fetchImpl, now: () => Date.now() });
    assert.equal(got, null);
  });
});

test("returns null on platforms without the WebView2 leveldb", async () => {
  const got = await getMultiloginSessionToken({ platform: "darwin", leveldbDir: undefined, fetchImpl: async () => ({}) });
  assert.equal(got, null);
});

test("prefers the identity LastAuthUser names over a newer token from another user", async () => {
  const now = Date.now();
  const second = idToken({ username: "google_999", exp: Math.floor(now / 1000) + 1800 });
  const first = idToken({ username: "google_123", exp: Math.floor(now / 1000) + 3600 });
  await withSessionDir(async (dir) => {
    await fs.writeFile(
      path.join(dir, "000005.ldb"),
      Buffer.concat([
        entry(KEY, first),
        entry("CognitoIdentityServiceProvider.11bidrrscoabcd565g7a7m163p.google_999.idToken", second),
        entry("CognitoIdentityServiceProvider.11bidrrscoabcd565g7a7m163p.LastAuthUser", "google_999"),
      ]),
    );
    const got = await getMultiloginSessionToken({ platform: "win32", leveldbDir: dir, fetchImpl: async () => ({ ok: true, json: async () => ({}) }), now: () => now });
    assert.equal(got, second);
  });
});

test("takes the newest expiry when several token generations survive", async () => {
  const now = Date.now();
  const old = idToken({ username: "google_123", exp: Math.floor(now / 1000) + 600 });
  const fresh = idToken({ username: "google_123", exp: Math.floor(now / 1000) + 3600 });
  await withSessionDir(async (dir) => {
    await fs.writeFile(path.join(dir, "000005.ldb"), entry(KEY, old));
    await fs.writeFile(path.join(dir, "000006.log"), logEntry(KEY, fresh));
    const got = await getMultiloginSessionToken({ platform: "win32", leveldbDir: dir, fetchImpl: async () => ({ ok: true, json: async () => ({}) }), now: () => now });
    assert.equal(got, fresh);
  });
});

test("a torn later generation cannot mask a good earlier token", async () => {
  const now = Date.now();
  const good = idToken({ username: "google_123", exp: Math.floor(now / 1000) + 3600 });
  await withSessionDir(async (dir) => {
    await fs.writeFile(path.join(dir, "000005.ldb"), entry(KEY, good));
    // A later table holds a value that scans as a token slot but decodes to nothing useful.
    await fs.writeFile(path.join(dir, "000008.ldb"), entry(KEY, "not-a-real-token"));
    const got = await getMultiloginSessionToken({ platform: "win32", leveldbDir: dir, fetchImpl: async () => ({ ok: true, json: async () => ({}) }), now: () => now });
    assert.equal(got, good);
  });
});

test("matches the active identity despite trailing bytes on LastAuthUser", async () => {
  const now = Date.now();
  const older = idToken({ username: "google_123", exp: Math.floor(now / 1000) + 1800 });
  const newer = idToken({ username: "google_999", exp: Math.floor(now / 1000) + 3600 });
  await withSessionDir(async (dir) => {
    await fs.writeFile(
      path.join(dir, "000005.ldb"),
      Buffer.concat([
        entry("CognitoIdentityServiceProvider.11bidrrscoabcd565g7a7m163p.google_123.idToken", older),
        entry("CognitoIdentityServiceProvider.11bidrrscoabcd565g7a7m163p.google_999.idToken", newer),
        // The stored run overshot the value by two bytes.
        entry("CognitoIdentityServiceProvider.11bidrrscoabcd565g7a7m163p.LastAuthUser", "google_123S0"),
      ]),
    );
    const got = await getMultiloginSessionToken({ platform: "win32", leveldbDir: dir, fetchImpl: async () => ({ ok: true, json: async () => ({}) }), now: () => now });
    assert.equal(got, older);
  });
});

test("ignores key-tail matches that are not stored values", () => {
  // "idToken" embedded in an unrelated value must not pass the marker gate.
  const noise = Buffer.from("prefixidToken suffix without trailer marker");
  assert.deepEqual(readStoredValue(noise, "idToken"), []);
  // A match followed by the trailer and the 0x01 marker is extracted.
  const clean = Buffer.concat([Buffer.from("...idToken"), Buffer.from([0, 0, 0, 0, 0, 0, 0, 0]), Buffer.from([0x01]), Buffer.from("abc.def")]);
  assert.deepEqual(readStoredValue(clean, "idToken"), ["abc.def"]);
});

test("selects by expiry and filters foreign tokens", () => {
  const now = Date.now();
  const scanned = {
    idToken: [
      idToken({ username: "a", exp: Math.floor(now / 1000) + 100 }),
      idToken({ username: "b", exp: Math.floor(now / 1000) + 200 }),
      jwt({ aud: "some-other-client", token_use: "id", exp: Math.floor(now / 1000) + 999 }),
    ],
  };
  const best = selectBestSession(scanned, "", now);
  assert.equal(best.username, "b");
  assert.equal(selectBestSession(scanned, "nowhere", now).username, "b");
});

test("decodes claims defensively", () => {
  assert.equal(decodeClaims("no-dot-here"), null);
  assert.equal(decodeClaims("a.!!!not-base64!!!.c"), null);
  assert.equal(decodeClaims(jwt({ x: 1 })).x, 1);
});

test("refresh returns the new token only when Cognito sends one", async () => {
  const ok = await refreshMultiloginBearer({
    refreshToken: "t",
    fetchImpl: async () => ({ status: 200, ok: true, json: async () => ({ AuthenticationResult: { IdToken: "  new.token.value " } }) }),
    timeoutMs: 1000,
  });
  assert.equal(ok, "new.token.value");
  const empty = await refreshMultiloginBearer({
    refreshToken: "t",
    fetchImpl: async () => ({ status: 200, ok: true, json: async () => ({}) }),
    timeoutMs: 1000,
  });
  assert.equal(empty, null);
});

test("reads a real Multilogin leveldb when one exists on this machine", async (t) => {
  const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  const dir = path.join(appData, "Multilogin.exe", "EBWebView", "Default", "Local Storage", "leveldb");
  try {
    await fs.stat(dir);
  } catch {
    t.skip("no Multilogin leveldb on this machine");
    return;
  }
  // Hermetic: a canned refresh stands in for Cognito, so the test needs no network.
  const now = Date.now();
  const canned = idToken({ username: "canned", exp: Math.floor(now / 1000) + 3600 });
  const got = await getMultiloginSessionToken({
    platform: "win32",
    leveldbDir: dir,
    fetchImpl: async () => ({ status: 200, ok: true, json: async () => ({ AuthenticationResult: { IdToken: canned } }) }),
    now: () => now,
  });
  assert.ok(typeof got === "string" && got.length > 100, "expected a session token");
  const claims = decodeClaims(got);
  assert.equal(claims.aud ?? claims.client_id, MULTILOGIN_COGNITO_CLIENT_ID);
});
test("getMultiloginSession returns the token together with its expiry and username", async () => {
  const now = Date.now();
  const token = idToken({ username: "google_123", exp: Math.floor(now / 1000) + 3600 });
  const { calls, fetchImpl } = fakeFetch(okFetch({}));
  await withSessionDir(async (dir) => {
    await fs.writeFile(path.join(dir, "000005.ldb"), entry(KEY, token));
    const session = await getMultiloginSession({ platform: "win32", leveldbDir: dir, fetchImpl, now: () => now });
    assert.equal(session.token, token);
    assert.equal(session.username, "google_123");
    assert.ok(session.exp * 1000 > now);
    assert.equal(calls.length, 0);
  });
});

test("getMultiloginSession refreshes an expired token and reports the new expiry", async () => {
  const now = Date.now();
  const expired = idToken({ username: "google_123", exp: Math.floor(now / 1000) - 100 });
  const freshExp = Math.floor(now / 1000) + 3600;
  const fresh = idToken({ username: "google_123", exp: freshExp });
  const { fetchImpl } = fakeFetch(okFetch({ AuthenticationResult: { IdToken: fresh } }));
  await withSessionDir(async (dir) => {
    await fs.writeFile(path.join(dir, "000005.ldb"), entry(KEY, expired));
    await fs.writeFile(
      path.join(dir, "000006.log"),
      logEntry("CognitoIdentityServiceProvider.11bidrrscoabcd565g7a7m163p.google_123.refreshToken", "opaque.refresh"),
    );
    const session = await getMultiloginSession({ platform: "win32", leveldbDir: dir, fetchImpl, now: () => now });
    assert.equal(session.token, fresh);
    assert.equal(session.exp, freshExp);
    assert.equal(session.username, "google_123");
  });
});

test("verifyMultiloginSessionToken returns on the first successful response", async () => {
  const { calls, fetchImpl } = fakeFetch(okFetch({}));
  await verifyMultiloginSessionToken({ token: "***", fetchImpl, retryDelayMs: 0 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.multilogin.com/workspace/folders");
  assert.match(String(calls[0].options.headers.authorization), /^Bearer /);
});

test("verifyMultiloginSessionToken retries a failed verification after a short delay", async () => {
  let attempt = 0;
  const fetchImpl = async () => {
    attempt += 1;
    return attempt === 1
      ? { status: 500, ok: false, json: async () => ({}) }
      : { status: 200, ok: true, json: async () => ({}) };
  };
  await verifyMultiloginSessionToken({ token: "***", fetchImpl, retryDelayMs: 0, attempts: 2 });
  assert.equal(attempt, 2);
});

test("verifyMultiloginSessionToken throws after the attempts are exhausted", async () => {
  const fetchImpl = async () => ({ status: 403, ok: false, json: async () => ({}) });
  await assert.rejects(
    verifyMultiloginSessionToken({ token: "***", fetchImpl, retryDelayMs: 0, attempts: 2 }),
    /answered 403/,
  );
});

test("reads a Cognito session from macOS WebKit storage", async () => {
  const { DatabaseSync } = require("node:sqlite");
  const now = Date.now();
  const token = idToken({ username: "google_123", exp: Math.floor(now / 1000) + 3600 });
  await withSessionDir(async (dir) => {
    const originDir = path.join(dir, "top", "frame");
    const storageDir = path.join(originDir, "LocalStorage");
    await fs.mkdir(storageDir, { recursive: true });
    await fs.writeFile(path.join(originDir, "origin"), "http://wails.localhost");
    const db = new DatabaseSync(path.join(storageDir, "localstorage.sqlite3"));
    db.exec("CREATE TABLE ItemTable (key TEXT UNIQUE, value BLOB NOT NULL)");
    db.prepare("INSERT INTO ItemTable (key, value) VALUES (?, ?)").run(KEY, Buffer.from(token, "utf16le"));
    db.close();
    const got = await getMultiloginSessionToken({
      platform: "darwin",
      webkitDir: dir,
      fetchImpl: async () => ({}),
      now: () => now,
    });
    assert.equal(got, token);
  });
});

test("finds the macOS session through the installed app bundle", async () => {
  const { DatabaseSync } = require("node:sqlite");
  const now = Date.now();
  const token = idToken({ username: "google_123", exp: Math.floor(now / 1000) + 3600 });
  await withSessionDir(async (home) => {
    const app = path.join(home, "Applications", "Multilogin X.app");
    await fs.mkdir(path.join(app, "Contents"), { recursive: true });
    await fs.writeFile(
      path.join(app, "Contents", "Info.plist"),
      "<plist><dict><key>CFBundleIdentifier</key><string>com.example.multilogin</string></dict></plist>",
    );
    const originDir = path.join(home, "Library", "WebKit", "com.example.multilogin", "WebsiteData", "top", "frame");
    const storageDir = path.join(originDir, "LocalStorage");
    await fs.mkdir(storageDir, { recursive: true });
    await fs.writeFile(path.join(originDir, "origin"), "http://wails.localhost");
    const db = new DatabaseSync(path.join(storageDir, "localstorage.sqlite3"));
    db.exec("CREATE TABLE ItemTable (key TEXT UNIQUE, value BLOB NOT NULL)");
    db.prepare("INSERT INTO ItemTable (key, value) VALUES (?, ?)").run(KEY, Buffer.from(token, "utf16le"));
    db.close();
    const got = await getMultiloginSessionToken({
      platform: "darwin",
      homeDir: home,
      fetchImpl: async () => ({}),
      now: () => now,
    });
    assert.equal(got, token);
  });
});

test("uses the documented wails token when no Cognito session exists", async () => {
  const { DatabaseSync } = require("node:sqlite");
  const now = Date.now();
  const token = jwt({ exp: Math.floor(now / 1000) + 1800, email: "user@example.dev" });
  await withSessionDir(async (dir) => {
    const originDir = path.join(dir, "top", "frame");
    const storageDir = path.join(originDir, "LocalStorage");
    await fs.mkdir(storageDir, { recursive: true });
    await fs.writeFile(path.join(originDir, "origin"), "wails");
    const db = new DatabaseSync(path.join(storageDir, "localstorage.sqlite3"));
    db.exec("CREATE TABLE ItemTable (key TEXT UNIQUE, value BLOB NOT NULL)");
    db.prepare("INSERT INTO ItemTable (key, value) VALUES (?, ?)").run("token", Buffer.from(token, "utf16le"));
    db.close();
    const got = await getMultiloginSessionToken({
      platform: "darwin",
      webkitDir: dir,
      fetchImpl: async () => ({}),
      now: () => now,
    });
    assert.equal(got, token);
  });
});

test("refreshes an expired wails API token", async () => {
  const { DatabaseSync } = require("node:sqlite");
  const now = Date.now();
  const expired = jwt({ exp: Math.floor(now / 1000) - 100, email: "user@example.dev" });
  const fresh = jwt({ exp: Math.floor(now / 1000) + 1800, email: "user@example.dev" });
  await withSessionDir(async (dir) => {
    const originDir = path.join(dir, "top", "frame");
    const storageDir = path.join(originDir, "LocalStorage");
    await fs.mkdir(storageDir, { recursive: true });
    await fs.writeFile(path.join(originDir, "origin"), "wails");
    const db = new DatabaseSync(path.join(storageDir, "localstorage.sqlite3"));
    db.exec("CREATE TABLE ItemTable (key TEXT UNIQUE, value BLOB NOT NULL)");
    const insert = db.prepare("INSERT INTO ItemTable (key, value) VALUES (?, ?)");
    insert.run("token", Buffer.from(expired, "utf16le"));
    insert.run("refresh_token", Buffer.from("old.refresh", "utf16le"));
    insert.run("email", Buffer.from("user@example.dev", "utf16le"));
    db.close();
    const calls = [];
    const got = await getMultiloginSessionToken({
      platform: "darwin",
      webkitDir: dir,
      fetchImpl: async (url, options) => {
        calls.push({ url, options });
        return { status: 200, ok: true, json: async () => ({ data: { token: fresh, refresh_token: "new.refresh" } }) };
      },
      now: () => now,
    });
    assert.equal(got, fresh);
    assert.equal(calls[0].url, "https://api.multilogin.com/user/refresh_token");
    assert.equal(JSON.parse(calls[0].options.body).refresh_token, "old.refresh");
  });
});
