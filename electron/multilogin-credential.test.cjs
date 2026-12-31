const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const {
  MULTILOGIN_AUTOMATION_TOKEN_URL,
  automationTokenFromResponse,
  createMultiloginCredentialStore,
  exchangeAutomationToken,
  normalizeBearerToken,
  secureStorageAvailable,
  signInMultilogin,
} = require("./multilogin-credential.cjs");

function fakeSafeStorage(backend = "keychain") {
  return {
    isEncryptionAvailable: () => true,
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => backend,
    encryptString: (value) => Buffer.from([...value].reverse().join(""), "utf8"),
    decryptString: (value) => [...value.toString("utf8")].reverse().join(""),
  };
}

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

test("normalizes a copied Multilogin bearer token", () => {
  assert.equal(normalizeBearerToken("  Bearer abc.def.ghi  "), "abc.def.ghi");
  assert.equal(normalizeBearerToken('"abc.def.ghi"'), "abc.def.ghi");
  assert.throws(() => normalizeBearerToken(""), /Paste the bearer token/);
  assert.throws(() => normalizeBearerToken("abc def"), /invalid format/);
});

test("sign-in uses Multilogin's Cognito pool and returns the ID token as the bearer", async () => {
  const token = await signInMultilogin({ email: " test@example.org ", password: "hello" }, async (url, options) => {
    assert.equal(url, "https://cognito-idp.eu-central-1.amazonaws.com/");
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers["x-amz-target"], "AWSCognitoIdentityProviderService.InitiateAuth");
    assert.deepEqual(JSON.parse(options.body), {
      AuthFlow: "USER_PASSWORD_AUTH",
      ClientId: "11bidrrscoabcd565g7a7m163p",
      AuthParameters: { USERNAME: "test@example.org", PASSWORD: "hello" },
    });
    return response(200, { AuthenticationResult: { IdToken: "id-token", AccessToken: "unused", RefreshToken: "unused" } });
  });
  assert.equal(token, "id-token");
});

test("a rejected sign-in or an additional authentication challenge never starts a connection", async () => {
  const credentials = { email: "test@example.org", password: "example" };
  const cases = [
    [400, { __type: "NotAuthorizedException", message: "Incorrect username or password." }, /Wrong email or password.*Other ways to connect/],
    [400, { __type: "UserNotFoundException" }, /Wrong email or password/],
    [400, { __type: "NotAuthorizedException", message: "Password attempts exceeded" }, /Too many/],
    [400, { __type: "TooManyRequestsException" }, /Too many/],
    [400, { __type: "UserNotConfirmedException" }, /Confirm your email/],
    [400, { __type: "PasswordResetRequiredException" }, /Reset your Multilogin password/],
    [400, { __type: "com.amazonaws#InvalidParameterException" }, /refused the sign-in \(InvalidParameterException\)/],
    [200, { ChallengeName: "SOFTWARE_TOKEN_MFA", Session: "s" }, /extra verification step/],
    [503, {}, /unavailable/],
  ];
  for (const [code, body, message] of cases) {
    await assert.rejects(signInMultilogin(credentials, async () => response(code, body)),
      (error) => error.expected && message.test(error.message), JSON.stringify(body));
  }
});

test("network failures name the connection, not the email and password", async () => {
  const credentials = { email: "test@example.org", password: "example" };
  await assert.rejects(signInMultilogin(credentials, async () => { throw new TypeError("fetch failed"); }), /internet or VPN/);
  await assert.rejects(signInMultilogin(credentials, async () => { throw Object.assign(new Error("timed out"), { name: "TimeoutError" }); }), /too long/);
  await assert.rejects(exchangeAutomationToken({ bearerToken: "abc", fetchImpl: async () => { throw new TypeError("fetch failed"); } }), /internet or VPN/);
});

test("an expired pasted token and an expired session name different next steps", async () => {
  const exchange = (method) => exchangeAutomationToken({ bearerToken: "abc", method, fetchImpl: async () => response(401, {}) });
  await assert.rejects(exchange("token"), (error) => error.status === 401 && /Copy a new one/.test(error.message));
  await assert.rejects(exchange("browser"), /session expired\. Sign in again/);
  await assert.rejects(exchangeAutomationToken({ bearerToken: "abc", fetchImpl: async () => response(429, {}) }),
    (error) => error.status === 429 && /limiting requests/.test(error.message));
  for (const [status, message] of [[502, /unavailable/], [404, /couldn't connect this account/]]) {
    await assert.rejects(exchangeAutomationToken({ bearerToken: "abc", fetchImpl: async () => response(status, {}) }),
      (error) => error.status === status && message.test(error.message));
  }
});

test("extracts known Multilogin automation token response shapes", () => {
  assert.equal(automationTokenFromResponse({ data: { token: "automation-token" } }), "automation-token");
  assert.equal(automationTokenFromResponse({ automation_token: "alternate-token" }), "alternate-token");
  assert.throws(() => automationTokenFromResponse({ data: {} }), /did not return/);
});

test("exchanges the bearer for a no-expiration automation token", async () => {
  let requestURL = "";
  let authorization = "";
  const token = await exchangeAutomationToken({
    bearerToken: "Bearer short-lived-token",
    fetchImpl: async (url, options) => {
      requestURL = url;
      authorization = options.headers.authorization;
      return response(200, { data: { token: "long-lived-token" } });
    },
  });

  assert.equal(requestURL, MULTILOGIN_AUTOMATION_TOKEN_URL);
  assert.equal(authorization, "Bearer short-lived-token");
  assert.equal(token, "long-lived-token");
});

test("does not expose bearer tokens or upstream bodies in exchange errors", async () => {
  const bearerToken = "private-bearer-token";
  await assert.rejects(
    exchangeAutomationToken({
      bearerToken,
      fetchImpl: async () => response(401, { error: bearerToken }),
    }),
    (error) => !error.message.includes(bearerToken) && /expired/.test(error.message),
  );
});

test("stores only an encrypted Multilogin token and can clear it", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "nextbrowser-multilogin-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const filePath = path.join(root, "credentials", "multilogin.json");
  const store = createMultiloginCredentialStore({
    safeStorage: fakeSafeStorage(),
    filePath,
    platform: "darwin",
  });

  await store.save("secret-automation-token");

  const raw = await fs.readFile(filePath, "utf8");
  assert.equal(raw.includes("secret-automation-token"), false);
  assert.equal(await store.load(), "secret-automation-token");
  if (process.platform !== "win32") {
    assert.equal((await fs.stat(filePath)).mode & 0o777, 0o600);
  }

  await store.clear();
  assert.equal(await store.load(), "");
});

test("uses Electron async encryption when it is available", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "nextbrowser-multilogin-async-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const safeStorage = fakeSafeStorage();
  safeStorage.encryptString = () => { throw new Error("sync encryption should not run"); };
  safeStorage.decryptString = () => { throw new Error("sync decryption should not run"); };
  safeStorage.encryptStringAsync = async (value) => Buffer.from([...value].reverse().join(""), "utf8");
  safeStorage.decryptStringAsync = async (value) => ({ shouldReEncrypt: false, result: [...value.toString("utf8")].reverse().join("") });
  const store = createMultiloginCredentialStore({
    safeStorage,
    filePath: path.join(root, "multilogin.json"),
    platform: "darwin",
  });

  await store.save("async-secret");

  assert.equal(await store.load(), "async-secret");
});

test("uses async availability when the legacy synchronous provider is unavailable", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "nextbrowser-multilogin-async-availability-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const safeStorage = fakeSafeStorage();
  safeStorage.isEncryptionAvailable = () => false;
  safeStorage.encryptStringAsync = async (value) => Buffer.from([...value].reverse().join(""), "utf8");
  safeStorage.decryptStringAsync = async (value) => ({ shouldReEncrypt: false, result: [...value.toString("utf8")].reverse().join("") });
  const store = createMultiloginCredentialStore({
    safeStorage,
    filePath: path.join(root, "multilogin.json"),
    platform: "darwin",
  });

  assert.equal(await store.available(), true);
  await store.save("async-secret");
  assert.equal(await store.load(), "async-secret");
});

test("detects an async encryption failure despite a positive availability flag", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "nextbrowser-multilogin-async-failure-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const filePath = path.join(root, "multilogin.json");
  const safeStorage = fakeSafeStorage();
  safeStorage.encryptStringAsync = async () => {
    throw new Error("Error while encrypting the text provided to safeStorage.encryptStringAsync.");
  };
  safeStorage.decryptStringAsync = async () => ({ result: "nextbrowser-safe-storage-probe" });
  const store = createMultiloginCredentialStore({ safeStorage, filePath, platform: "darwin" });

  assert.equal(await store.available(), false);
  await assert.rejects(store.save("secret"), /Secure credential storage is unavailable/);
  await assert.rejects(fs.access(filePath));
});

test("reports temporary async keychain unavailability without losing the credential", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "nextbrowser-multilogin-temporary-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const filePath = path.join(root, "multilogin.json");
  const safeStorage = fakeSafeStorage();
  safeStorage.encryptStringAsync = async (value) => Buffer.from(value, "utf8");
  safeStorage.decryptStringAsync = async () => ({ isTemporarilyUnavailable: true, result: "" });
  const store = createMultiloginCredentialStore({ safeStorage, filePath, platform: "darwin" });

  await store.save("preserved-secret");
  await assert.rejects(store.load(), (error) => error.transient && /temporarily unavailable/.test(error.message));
  assert.equal((await fs.stat(filePath)).isFile(), true);
});

test("rejects Linux plaintext fallback storage", async () => {
  const safeStorage = fakeSafeStorage("basic_text");
  delete safeStorage.isAsyncEncryptionAvailable;
  assert.equal(await secureStorageAvailable(safeStorage, "linux"), false);
  const store = createMultiloginCredentialStore({
    safeStorage,
    filePath: "/tmp/unused-multilogin-credential.json",
    platform: "linux",
  });
  await assert.rejects(store.save("secret"), /Secure credential storage is unavailable/);
});

test("remembers which kind of token it stored and when a bearer expires", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "nextbrowser-multilogin-meta-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const filePath = path.join(root, "multilogin.json");
  const store = createMultiloginCredentialStore({ safeStorage: fakeSafeStorage(), filePath, platform: "win32" });
  await store.save("session-token", { email: "p@example.org" }, undefined, { kind: "bearer", exp: 1_900_000_000 });
  assert.equal(await store.load(), "session-token");
  assert.deepEqual(await store.loadMeta(), { kind: "bearer", exp: 1_900_000_000 });
  // A payload written before bearer support carries no kind and reads back as automation.
  const legacy = JSON.parse(await fs.readFile(filePath, "utf8"));
  delete legacy.kind;
  delete legacy.tokenExp;
  await fs.writeFile(filePath, `${JSON.stringify(legacy)}\n`);
  assert.deepEqual(await store.loadMeta(), { kind: "automation", exp: 0 });
});
