// Used only by the smoke test's Vite server, for calls originating in nextctl.ts.
export function invoke(command, payload) {
  if (command === "nextctl_run") return window.desktopSmokeCli(payload.args);
  return window.nextbrowser.invoke(command, payload);
}
