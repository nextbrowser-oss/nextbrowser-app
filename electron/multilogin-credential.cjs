const fs = require("node:fs/promises");
const path = require("node:path");
const { userError } = require("./user-error.cjs");

const MULTILOGIN_AUTOMATION_TOKEN_URL = "https://api.multilogin.com/workspace/automation_token?expiration_period=no_exp";
const MULTILOGIN_REQUEST_TIMEOUT_MS = 20_000;
const MULTILOGIN_CREDENTIAL_VERSION = 1;
const { sanitizeMultiloginAccount, sanitizeMultiloginFolders } = require("./multilogin-account.cjs");

// app.multilogin.com signs in through AWS Cognito (USER_PASSWORD_AUTH on its
// public web client) and calls the API with the Cognito ID token as bearer.
// The legacy /user/signin endpoint does not know accounts created since.
const MULTILOGIN_COGNITO_ENDPOINT = "https://cognito-idp.eu-central-1.amazonaws.com/";
const MULTILOGIN_COGNITO_CLIENT_ID = "11bidrrscoabcd565g7a7m163p";

// A request with no HTTP answer: offline, DNS, or a proxy or VPN that is down.
function requestError(error) {
  if (typeof error?.status === "number" || error?.expected) return error;
  if (error?.name === "AbortError" || error?.name === "TimeoutError") {
    return userError("Multilogin took too long to respond. Check your connection, then try again.");
  }
  if (error instanceof TypeError) return userError("Can't reach Multilogin. Check your internet or VPN connection.");
  return error;
}

async function signInMultilogin({ email, password }, fetchImpl = globalThis.fetch) {
  if (typeof email !== "string" || !email.trim() || typeof password !== "string" || !password) {
    throw userError("Enter your Multilogin email and password.");
  }
  let response;
  try {
    response = await fetchImpl(MULTILOGIN_COGNITO_ENDPOINT, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(MULTILOGIN_REQUEST_TIMEOUT_MS),
      headers: { "content-type": "application/x-amz-json-1.1", "x-amz-target": "AWSCognitoIdentityProviderService.InitiateAuth" },
      body: JSON.stringify({
        AuthFlow: "USER_PASSWORD_AUTH",
        ClientId: MULTILOGIN_COGNITO_CLIENT_ID,
        AuthParameters: { USERNAME: email.trim(), PASSWORD: password },
      }),
    });
  } catch (error) {
    throw requestError(error);
  }
  if (response.status >= 500) throw userError("Multilogin is unavailable. Try again later.");
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    // "NotAuthorizedException" or "com.amazonaws...#NotAuthorizedException".
    const code = String(body?.__type || "").split("#").pop();
    const reason = String(body?.message || "");
    if (/TooManyRequests|LimitExceeded/.test(code) || /attempts exceeded/i.test(reason)) {
      throw userError("Too many sign-in attempts. Try again later.");
    }
    // Cognito does not say whether the account exists, so this is also a
    // Google, Apple or Facebook account that has no password.
    if (code === "NotAuthorizedException" || code === "UserNotFoundException") {
      throw userError("Wrong email or password. Signed up with Google, Apple or Facebook? Use Other ways to connect.");
    }
    if (code === "UserNotConfirmedException") throw userError("Confirm your email in Multilogin, then try again.");
    if (code === "PasswordResetRequiredException") throw userError("Reset your Multilogin password, then try again.");
    throw userError(`Multilogin refused the sign-in (${code || response.status}).`);
  }
  // A challenge (2FA code, new password) needs Multilogin's own screens.
  const idToken = body?.AuthenticationResult?.IdToken;
  if (body?.ChallengeName || typeof idToken !== "string" || !idToken.trim()) {
    throw userError("This account needs an extra verification step. Use Other ways to connect.");
  }
  return normalizeBearerToken(idToken);
}

function normalizeBearerToken(value) {
  let token = String(value || "").trim();
  token = token.replace(/^Bearer\s+/i, "").trim();
  if ((token.startsWith('"') && token.endsWith('"')) || (token.startsWith("'") && token.endsWith("'"))) {
    token = token.slice(1, -1).trim();
  }
  if (!token) throw userError("Paste the bearer token from Multilogin.");
  if (token.length > 16_384 || /\s/.test(token)) throw userError("The Multilogin bearer token has an invalid format.");
  return token;
}

function automationTokenFromResponse(body) {
  const candidates = [
    body?.data?.token,
    body?.data?.automation_token,
    body?.token,
    body?.automation_token,
  ];
  const token = candidates.find((value) => typeof value === "string" && value.trim());
  if (!token) throw new Error("Multilogin did not return an automation token.");
  return token.trim();
}

// The status lets error reporting tell an expired or limited token (401, 403)
// from a Multilogin API that changed. An expired pasted token and an expired
// sign-in session need different next steps.
function exchangeError(status, method) {
  const messages = {
    401: method === "token" ? "The API token expired. Copy a new one from Multilogin." : "The Multilogin session expired. Sign in again.",
    403: "This Multilogin plan or workspace role can't create automation tokens.",
    429: "Multilogin is limiting requests. Wait a few minutes, then try again.",
    400: "Multilogin rejected the no-expiration token request.",
  };
  const fallback = status >= 500 ? "Multilogin is unavailable. Try again later." : "Multilogin couldn't connect this account. Try again later.";
  return Object.assign(new Error(messages[status] || fallback), { status });
}

async function exchangeAutomationToken({
  bearerToken,
  fetchImpl = globalThis.fetch,
  endpoint = MULTILOGIN_AUTOMATION_TOKEN_URL,
  timeoutMs = MULTILOGIN_REQUEST_TIMEOUT_MS,
  method = "token",
} = {}) {
  const token = normalizeBearerToken(bearerToken);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(endpoint, {
      method: "GET",
      redirect: "error",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${token}`,
      },
      signal: controller.signal,
    });
    if (!response.ok) throw exchangeError(response.status, method);
    let body;
    try {
      body = await response.json();
    } catch {
      throw new Error("Multilogin returned an invalid token response.");
    }
    return automationTokenFromResponse(body);
  } catch (error) {
    throw requestError(error);
  } finally {
    clearTimeout(timer);
  }
}

async function secureStorageAvailable(safeStorage, platform = process.platform) {
  if (typeof safeStorage?.isAsyncEncryptionAvailable === "function") {
    try {
      if (!await safeStorage.isAsyncEncryptionAvailable()) return false;
      if (platform === "darwin" && typeof safeStorage.encryptStringAsync === "function") {
        // Electron can report async encryption as available for an unsigned macOS
        // bundle even when its keychain cannot actually encrypt. Exercise both
        // directions instead of trusting the availability flag alone.
        const probe = "nextbrowser-safe-storage-probe";
        const encrypted = await safeStorage.encryptStringAsync(probe);
        if (typeof safeStorage.decryptStringAsync === "function") {
          const decrypted = await safeStorage.decryptStringAsync(encrypted);
          if (!decrypted?.isTemporarilyUnavailable && decrypted?.result !== probe) return false;
        }
      }
      return true;
    } catch {
      return false;
    }
  }
  if (!safeStorage?.isEncryptionAvailable?.()) return false;
  if (platform !== "linux") return true;
  try {
    return safeStorage.getSelectedStorageBackend?.() !== "basic_text";
  } catch {
    return false;
  }
}

async function requireSecureStorage(safeStorage, platform) {
  if (!await secureStorageAvailable(safeStorage, platform)) {
    throw new Error("Secure credential storage is unavailable on this device.");
  }
}

function createMultiloginCredentialStore({
  safeStorage,
  filePath,
  platform = process.platform,
  fsImpl = fs,
} = {}) {
  if (!filePath) throw new Error("Multilogin credential path is required.");

  return {
    async available() {
      return secureStorageAvailable(safeStorage, platform);
    },

    async load() {
      let raw;
      try {
        raw = await fsImpl.readFile(filePath, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") return "";
        throw error;
      }
      await requireSecureStorage(safeStorage, platform);
      const payload = JSON.parse(raw);
      if (payload?.version !== MULTILOGIN_CREDENTIAL_VERSION || typeof payload?.encryptedToken !== "string") {
        throw new Error("The saved Multilogin credential is invalid.");
      }
      const encrypted = Buffer.from(payload.encryptedToken, "base64");
      if (typeof safeStorage.decryptStringAsync === "function") {
        const decrypted = await safeStorage.decryptStringAsync(encrypted);
        if (decrypted?.isTemporarilyUnavailable) {
          // A locked keychain: the caller loads again on the next status check.
          throw Object.assign(new Error("Secure credential storage is temporarily unavailable. Unlock it and try again."), { transient: true });
        }
        const token = String(decrypted?.result || "").trim();
        if (!token) throw new Error("The saved Multilogin credential could not be unlocked. Reconnect Multilogin.");
        return token;
      }
      const token = safeStorage.decryptString(encrypted).trim();
      if (!token) throw new Error("The saved Multilogin credential could not be unlocked. Reconnect Multilogin.");
      return token;
    },

    // The account is display-only metadata (which workspace this token opens), never a secret,
    // so it is stored in the clear next to the encrypted token.
    async loadAccount() {
      let raw;
      try {
        raw = await fsImpl.readFile(filePath, "utf8");
      } catch {
        return undefined;
      }
      try {
        return sanitizeMultiloginAccount(JSON.parse(raw)?.account);
      } catch {
        return undefined;
      }
    },

    async loadFolders() {
      let raw;
      try {
        raw = await fsImpl.readFile(filePath, "utf8");
      } catch {
        return undefined;
      }
      try {
        return sanitizeMultiloginFolders(JSON.parse(raw)?.folders);
      } catch {
        return undefined;
      }
    },

    // Rewrites only the folder choice, leaving the encrypted token untouched.
    async saveFolders(folders) {
      let payload;
      try {
        payload = JSON.parse(await fsImpl.readFile(filePath, "utf8"));
      } catch {
        return undefined;
      }
      const stored = sanitizeMultiloginFolders(folders);
      if (stored) payload.folders = stored;
      else delete payload.folders;
      const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
      await fsImpl.writeFile(tempPath, `${JSON.stringify(payload)}\n`, { encoding: "utf8", mode: 0o600 });
      await fsImpl.rename(tempPath, filePath);
      if (platform !== "win32") await fsImpl.chmod(filePath, 0o600);
      return stored;
    },

    // Which kind of token the payload holds, and when a bearer expires (0 = unknown). Payloads
    // written before bearer support carry no kind and read back as the automation default.
    async loadMeta() {
      let raw;
      try {
        raw = await fsImpl.readFile(filePath, "utf8");
      } catch {
        return undefined;
      }
      try {
        const payload = JSON.parse(raw);
        if (payload?.kind !== "bearer") return { kind: "automation", exp: 0 };
        const exp = Number(payload.tokenExp);
        return { kind: "bearer", exp: Number.isFinite(exp) && exp > 0 ? exp : 0 };
      } catch {
        return undefined;
      }
    },

    async save(token, account, folders, meta) {
      await requireSecureStorage(safeStorage, platform);
      const normalized = String(token || "").trim();
      if (!normalized) throw new Error("Multilogin automation token is empty.");
      const encrypted = typeof safeStorage.encryptStringAsync === "function"
        ? await safeStorage.encryptStringAsync(normalized)
        : safeStorage.encryptString(normalized);
      const encryptedToken = encrypted.toString("base64");
      const stored = sanitizeMultiloginAccount(account);
      const session = meta?.kind === "bearer"
        ? { kind: "bearer", ...(Number.isFinite(Number(meta.exp)) ? { tokenExp: Number(meta.exp) } : {}) }
        : {};
      const payload = `${JSON.stringify({ version: MULTILOGIN_CREDENTIAL_VERSION, encryptedToken, account: stored, folders: sanitizeMultiloginFolders(folders), ...session })}\n`;
      const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
      await fsImpl.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
      await fsImpl.writeFile(tempPath, payload, { encoding: "utf8", mode: 0o600 });
      try {
        await fsImpl.rename(tempPath, filePath);
      } catch (error) {
        await fsImpl.rm(tempPath, { force: true }).catch(() => undefined);
        throw error;
      }
      if (platform !== "win32") await fsImpl.chmod(filePath, 0o600);
    },

    async clear() {
      await fsImpl.rm(filePath, { force: true });
    },
  };
}

module.exports = {
  MULTILOGIN_AUTOMATION_TOKEN_URL,
  automationTokenFromResponse,
  createMultiloginCredentialStore,
  exchangeAutomationToken,
  normalizeBearerToken,
  secureStorageAvailable,
  signInMultilogin,
};
