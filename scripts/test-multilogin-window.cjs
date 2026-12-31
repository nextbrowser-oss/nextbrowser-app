// Exercise the actual sandboxed Electron window with a synthetic Multilogin
// origin. Every HTTPS response is local; no real account or network is used.
const assert = require("node:assert/strict");
const { app, BrowserWindow } = require("electron");
const { createMultiloginLogin } = require("../electron/multilogin-login.cjs");

async function waitFor(condition, timeoutMs = 20000) {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error("The sign-in window did not close in time");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

app.whenReady().then(async () => {
  const owner = new BrowserWindow({ show: false });
  let signIn;
  class TestWindow extends BrowserWindow {
    constructor(options) {
      super({ ...options, show: false });
      signIn = this;
      this.webContents.session.protocol.handle("https", () => new Response(`<!doctype html><title>QA sign-in</title><script>sessionStorage.setItem('CognitoIdentityServiceProvider.qa-client.LastAuthUser','google_qa');sessionStorage.setItem('CognitoIdentityServiceProvider.qa-client.google_qa.idToken','qa-session');</script>`, { headers: { "content-type": "text/html" } }));
    }
  }
  const flow = createMultiloginLogin({ BrowserWindow: TestWindow });
  try {
    // The connection runs on the login window's own poll and reports status back to the
    // owner as state events; capture them to prove the connect result lands there.
    const states = [];
    const send = owner.webContents.send.bind(owner.webContents);
    owner.webContents.send = (channel, ...args) => { states.push(args[0]); send(channel, ...args); };
    await flow.open(owner.webContents, async (token) => {
      assert.equal(token, "qa-session");
      return { connected: true };
    });
    assert.equal(signIn.webContents.getURL(), "https://app.multilogin.com/");
    assert.equal(await signIn.webContents.executeJavaScript("typeof window.nextbrowser"), "undefined");
    // The window closes itself once the token is captured and the connection succeeded.
    await waitFor(() => signIn.isDestroyed());
    assert.ok(states.some((state) => state?.state === "connected" && state.status?.connected === true));
    console.log("Sandboxed Multilogin sign-in window passed: origin, token capture, no app bridge, status event, self-cleanup.");
    app.exit(0);
  } catch (error) {
    flow.cancel(owner.webContents);
    console.error(error.message);
    app.exit(1);
  }
}).catch((error) => { console.error(error.message); app.exit(1); });
