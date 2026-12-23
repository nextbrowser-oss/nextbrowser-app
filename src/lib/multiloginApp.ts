import { invoke } from "../electronBridge";
import { translate } from "../shared/lib/i18n";
import type { MultiloginConnectionStatus } from "./multiloginProfiles";

export const MULTILOGIN_DOWNLOAD_URL = "https://multilogin.com/download/";

export function multiloginConnectLabel(status: MultiloginConnectionStatus | null): string {
  return status?.desktopInstalled && !status.connected
    ? translate("Connect detected account") : translate("Connect Multilogin");
}

/**
 * Launches the installed Multilogin desktop app. The main process falls back to the
 * download page when the app is not installed, and so does this when IPC is unavailable.
 */
export async function openMultiloginApp(): Promise<void> {
  try {
    await invoke("multilogin_open_app");
  } catch {
    await invoke("open_external", { url: MULTILOGIN_DOWNLOAD_URL }).catch(() => {
      window.open(MULTILOGIN_DOWNLOAD_URL, "_blank", "noopener,noreferrer");
    });
  }
}
