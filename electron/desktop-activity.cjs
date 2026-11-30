"use strict";

// Best-effort, bodyless activity signals. Credentials stay in the main process.
function createDesktopActivityReporter({ allowed, resolveEndpoint, fetchImpl, now = Date.now }) {
  let inFlight = false;
  let retryAfter = 0;
  let lastAccountKey;
  let lastSuccessfulMinute;
  async function report() {
    if (!allowed || inFlight || now() < retryAfter) return;
    inFlight = true;
    retryAfter = now() + 5_000;
    try {
      const { apiKey, baseURL } = await resolveEndpoint();
      if (!apiKey || !baseURL) return;
      const minute = Math.floor(now() / 60_000);
      if (lastAccountKey === apiKey && lastSuccessfulMinute === minute) return;
      const response = await fetchImpl(`${baseURL.replace(/\/+$/, "")}/v1/desktop-online`, {
        method: "POST", redirect: "error",
        headers: { authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(5_000),
      });
      if (response.ok) {
        lastAccountKey = apiKey;
        lastSuccessfulMinute = minute;
      }
    } catch {
      // Never fill in intervals missed while offline or asleep.
    } finally {
      inFlight = false;
    }
  }
  // Runs in the main process so minimizing, locking the screen or closing the
  // last macOS window does not throttle reporting. A scheduler-only process
  // starts reporting when it is promoted to the interactive application.
  function start(isRunning, every = setInterval) {
    function tick() { if (isRunning()) void report(); }
    if (!allowed) return () => {};
    tick();
    const timer = every(tick, 30_000);
    timer.unref();
    return () => clearInterval(timer);
  }
  return { report, start };
}

module.exports = { createDesktopActivityReporter };
