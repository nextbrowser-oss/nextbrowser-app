import type { useStore } from "../store";

// Not a workspace or an agent identity. Only the bundled task board accepts it.
export const LOCAL_HOME = "local/home";

export function isLocalHome(state: ReturnType<typeof useStore.getState>) {
  return !state.checking && !state.loggingOut && !state.authed && !state.accountOwnerId &&
    !state.activeWorkspaceId && !state.workspaces.length;
}
