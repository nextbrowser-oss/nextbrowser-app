import { translate } from "../shared/lib/i18n";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { WindowControls } from "../shared/ui";
import { invoke } from "../electronBridge";
import "./navigation.css";

const TitlebarHost = createContext<HTMLDivElement | null>(null);
const WorkspaceActionsHost = createContext<HTMLDivElement | null>(null);
const TabsHost = createContext<HTMLDivElement | null>(null);
export const useTitlebarTabs = () => useContext(TabsHost);

/** Keep page-owned actions in the global chrome without duplicating their state. */
export function TitlebarActions({ children, placement = "end" }: { children: ReactNode; placement?: "workspace" | "end" }) {
  const host = useContext(placement === "workspace" ? WorkspaceActionsHost : TitlebarHost);
  return host ? createPortal(children, host) : null;
}

/** Application chrome stays available while the renderer is starting or showing sign-in. */
export function DesktopShell({ children }: { children: ReactNode }) {
  const [actionsHost, setActionsHost] = useState<HTMLDivElement | null>(null);
  const [workspaceHost, setWorkspaceHost] = useState<HTMLDivElement | null>(null);
  const [tabsHost, setTabsHost] = useState<HTMLDivElement | null>(null);

  const platform = window.nextbrowser?.platform ?? (/Mac/.test(navigator.platform) ? "darwin" : "win32");
  const customControls = platform !== "darwin" && window.nextbrowser?.customWindowControls === true;
  const [windowState, setWindowState] = useState({ maximized: false, fullscreen: false });
  useEffect(() => {
    if (!customControls) return;
    let active = true, receivedState = false;
    const validState = (value: unknown): value is typeof windowState => !!value && typeof value === "object" && "maximized" in value && typeof value.maximized === "boolean" && "fullscreen" in value && typeof value.fullscreen === "boolean";
    const unlisten = window.nextbrowser?.on("window-state", value => {
      if (validState(value)) { receivedState = true; setWindowState(value); }
    });
    void invoke<unknown>("app_window_state").then(value => { if (active && !receivedState && validState(value)) setWindowState(value); }).catch(() => undefined);
    return () => { active = false; unlisten?.(); };
  }, [customControls]);
  const control = (action: string) => { void invoke("app_window_control", { action }).catch(() => undefined); };
  return (
    <div className="desktop-shell" data-platform={platform} data-custom-caption={customControls || undefined}>
      <div className="app-titlebar" role="banner" aria-label={translate("Application toolbar")}>
        <div ref={setTabsHost} className="titlebar-tabs" />
        <div ref={setWorkspaceHost} className="titlebar-workspace-actions" />
        <div ref={setActionsHost} className="app-titlebar-actions" />
        {customControls && <WindowControls canRestore={windowState.maximized || windowState.fullscreen} onMinimize={() => control("minimize")} onToggleMaximize={() => control("toggle-maximize")} onClose={() => control("close")} />}
      </div>
      <TitlebarHost.Provider value={actionsHost}>
        <WorkspaceActionsHost.Provider value={workspaceHost}>
          <TabsHost.Provider value={tabsHost}><div className="desktop-shell-body">{children}</div></TabsHost.Provider>
        </WorkspaceActionsHost.Provider>
      </TitlebarHost.Provider>
    </div>
  );
}
