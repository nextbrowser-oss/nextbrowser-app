// @vitest-environment jsdom
import { createRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Popover } from "./index";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });
it("anchors a context menu to an existing card and restores keyboard focus on Escape", () => {
  function ContextFixture() {
    const [anchor, setAnchor] = useState<HTMLElement | null>(null);
    return <><button onContextMenu={event => { event.preventDefault(); setAnchor(event.currentTarget); }}>Card</button>
      <Popover label="Card settings" open={!!anchor} anchorElement={anchor} onOpenChange={open => { if (!open) setAnchor(null); }} trigger={() => null}>
        <button>Change connection</button>
      </Popover></>;
  }
  render(<ContextFixture />);
  const card = screen.getByRole("button", { name: "Card" });
  fireEvent.contextMenu(card);
  expect(screen.getByRole("dialog", { name: "Card settings" })).not.toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Change connection" }));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(card);
});
function Fixture() {
  const [open, setOpen] = useState(false);
  return <><Popover label="Choices" open={open} onOpenChange={setOpen} trigger={props => <button {...props}>Open</button>}>
    <input aria-label="Query" /><button onClick={() => setOpen(false)}>Choose</button>
  </Popover><button>Outside</button></>;
}
it("keeps input focus when the owner rerenders with a new callback", () => {
  function UpdatingFixture() {
    const [open, setOpen] = useState(false);
    const [value, setValue] = useState("");
    return <Popover label="Editable menu" open={open} onOpenChange={next => setOpen(next)} trigger={props => <button {...props}>Edit</button>}>
      <button>First action</button><input aria-label="Filter" value={value} onChange={event => setValue(event.target.value)} />
    </Popover>;
  }
  render(<UpdatingFixture />);
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const input = screen.getByRole("textbox", { name: "Filter" });
  input.focus(); fireEvent.change(input, { target: { value: "country" } });
  expect(document.activeElement).toBe(input);
  expect(screen.getByRole("dialog")).not.toBeNull();
});
it("opens a portaled dialog with focus and an accessible relationship", () => {
  const { container } = render(<Fixture />);
  const button = screen.getByRole("button", { name: "Open" });
  expect(button.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(button);
  const popup = screen.getByRole("dialog", { name: "Choices" });
  expect(container.contains(popup)).toBe(false);
  expect(button.getAttribute("aria-controls")).toBe(popup.id);
  expect(document.activeElement).toBe(screen.getByRole("textbox"));
});
function HoverFixture() {
  const [open, setOpen] = useState(false);
  return <><input aria-label="Draft" /><Popover label="Extensions" open={open} onOpenChange={setOpen} openOnHover side="right" align="start"
    trigger={props => <button {...props}>Extensions</button>}><button>Skills</button></Popover></>;
}
it("opens on hover without stealing focus and bridges the gap to the flyout", () => {
  vi.useFakeTimers();
  render(<HoverFixture />);
  const draft = screen.getByRole("textbox");
  draft.focus();
  const trigger = screen.getByRole("button", { name: "Extensions" });
  fireEvent.pointerEnter(trigger, { pointerType: "mouse" });
  expect(document.activeElement).toBe(draft);
  const popup = screen.getByRole("dialog", { name: "Extensions" });
  fireEvent.pointerLeave(trigger);
  act(() => vi.advanceTimersByTime(100));
  fireEvent.pointerEnter(popup);
  act(() => vi.advanceTimersByTime(200));
  expect(screen.queryByRole("dialog")).not.toBeNull();
  fireEvent.pointerLeave(popup);
  act(() => vi.advanceTimersByTime(200));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(draft);
});
it("pins a hovered flyout on click and opens it with keyboard focus", () => {
  vi.useFakeTimers();
  render(<HoverFixture />);
  const trigger = screen.getByRole("button", { name: "Extensions" });
  fireEvent.pointerEnter(trigger);
  fireEvent.click(trigger);
  fireEvent.pointerLeave(trigger);
  act(() => vi.advanceTimersByTime(300));
  expect(screen.queryByRole("dialog")).not.toBeNull();
  fireEvent.click(trigger);
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.keyDown(trigger, { key: "ArrowRight" });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Skills" }));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(trigger);
});
it("keeps a hover-open popover mounted during a drag interaction", () => {
  vi.useFakeTimers();
  render(<HoverFixture />);
  fireEvent.pointerEnter(screen.getByRole("button", { name: "Extensions" }));
  const popup = screen.getByRole("dialog", { name: "Extensions" });
  fireEvent.dragStart(screen.getByRole("button", { name: "Skills" }));
  fireEvent.pointerLeave(popup);
  act(() => vi.advanceTimersByTime(300));
  expect(screen.queryByRole("dialog", { name: "Extensions" })).not.toBeNull();
});
it("closes on Escape and restores focus to the trigger", () => {
  render(<Fixture />);
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open" }));
});
it("keeps inside actions open, closes on outside pointer and on keyboard focus leaving", () => {
  render(<Fixture />);
  const open = screen.getByRole("button", { name: "Open" });
  fireEvent.click(open);
  fireEvent.pointerDown(screen.getByRole("textbox"));
  expect(screen.queryByRole("dialog")).not.toBeNull();
  fireEvent.pointerDown(screen.getByRole("button", { name: "Outside" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(open);
  act(() => screen.getByRole("button", { name: "Outside" }).focus());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Outside" }));
});
it("closes after a selection without stealing focus from the trigger", () => {
  render(<Fixture />);
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  fireEvent.click(screen.getByRole("button", { name: "Choose" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open" }));
});
it("places a start-aligned popup inside its content boundary, beyond the sidebar", () => {
  const boundary = createRef<HTMLDivElement>();
  function Bounded() {
    const [open, setOpen] = useState(false);
    return <div ref={boundary}><Popover label="Bounded" open={open} onOpenChange={setOpen} align="start" boundaryRef={boundary}
      trigger={props => <button {...props}>Open bounded</button>}>Content</Popover></div>;
  }
  render(<Bounded />);
  vi.spyOn(boundary.current!, "getBoundingClientRect").mockReturnValue({ left: 320, right: 1000, top: 40, bottom: 800, width: 680, height: 760, x: 320, y: 40, toJSON: () => ({}) });
  fireEvent.click(screen.getByRole("button", { name: "Open bounded" }));
  const popup = screen.getByRole("dialog", { name: "Bounded" });
  expect(Number.parseFloat(popup.style.left)).toBeGreaterThanOrEqual(328);
  expect(Number.parseFloat(popup.style.maxWidth)).toBeLessThanOrEqual(664);
});
it("closes a pinned rail flyout when a neighbouring one opens on hover", () => {
  vi.useFakeTimers();
  function Flyout({ label }: { label: string }) {
    const [open, setOpen] = useState(false);
    return <Popover label={label} open={open} onOpenChange={setOpen} openOnHover side="right" align="start" trigger={props => <button {...props}>{label}</button>}>
      <input aria-label={label + " search"} />
    </Popover>;
  }
  render(<><Flyout label="Projects" /><Flyout label="Proxies" /></>);
  fireEvent.click(screen.getByRole("button", { name: "Projects" }));
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Projects search" }));
  fireEvent.pointerEnter(screen.getByRole("button", { name: "Proxies" }), { pointerType: "mouse" });
  act(() => vi.advanceTimersByTime(300));
  expect(screen.queryByRole("dialog", { name: "Projects" })).toBeNull();
  expect(screen.queryByRole("dialog", { name: "Proxies" })).not.toBeNull();
});
