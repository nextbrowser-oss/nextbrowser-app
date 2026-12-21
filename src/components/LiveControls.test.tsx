// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readDock } from "../lib/liveDock";
import { TooltipProvider } from "../shared/ui";
import { ChatLiveWorkspace } from "./ChatLiveWorkspace";
import { LiveControls } from "./LiveControls";

vi.mock("./SessionTitle", () => ({ SessionTitle: () => null }));
vi.mock("./SessionMiniApps", () => ({ AddMiniAppTab: () => null }));
vi.mock("./MainViewNavigation", () => ({ MainViewNavigation: () => null }));
vi.mock("./MiniAppGuest", () => ({ OpenGuest: () => null }));

beforeEach(() => { vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function Fixture({ process = true }: { process?: boolean }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return <TooltipProvider>
    <ChatLiveWorkspace visible live browserOpen onToggle={() => {}} focus={["live"]} onFocusPanel={() => {}}
      projectsRef={() => {}} chat="Chat content" layout={readDock(null, null)} setLayout={() => {}} apps={[]} onCloseApp={() => {}}
      onLiveMenu={process ? setAnchor : undefined}>
      <p>Browser page</p>
    </ChatLiveWorkspace>
    <LiveControls anchor={anchor} onClose={() => setAnchor(null)}><button>Stop</button></LiveControls>
  </TooltipProvider>;
}
const menu = () => screen.queryByRole("dialog", { name: "Process controls" });
const tab = (name: string) => screen.getByRole("tab", { name });

it("opens only from a right click on the Processes tab", () => {
  render(<Fixture />);
  expect(menu()).toBeNull();
  fireEvent.contextMenu(screen.getByText("Browser page"));
  fireEvent.contextMenu(tab("Chat"));
  expect(menu()).toBeNull();
  // fireEvent returns false when the default menu was prevented.
  expect(fireEvent.contextMenu(tab("Processes"))).toBe(false);
  expect(menu()).not.toBeNull();
});

it("closes on Escape, an outside click and when a browser window takes the focus", () => {
  render(<Fixture />);
  const open = () => { fireEvent.contextMenu(tab("Processes")); expect(menu()).not.toBeNull(); };
  open();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(menu()).toBeNull();
  open();
  fireEvent.pointerDown(screen.getByText("Browser page"));
  expect(menu()).toBeNull();
  open();
  fireEvent.blur(window);
  expect(menu()).toBeNull();
});

it("opens from the keyboard", () => {
  render(<Fixture />);
  fireEvent.keyDown(tab("Processes"), { key: "F10", shiftKey: true });
  expect(menu()).not.toBeNull();
});

it("has no menu while the overview shows every process", () => {
  render(<Fixture process={false} />);
  fireEvent.contextMenu(tab("Processes"));
  expect(menu()).toBeNull();
});
