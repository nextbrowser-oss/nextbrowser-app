// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "../shared/ui";
import { LiveBrowserToolbar } from "./LiveBrowserToolbar";

afterEach(cleanup);

it.each(["about:blank", `http://127.0.0.1:4123/start/${"a".repeat(32)}/`])(
  "does not expose a browser placeholder as a title or address: %s", url => {
    render(<TooltipProvider><LiveBrowserToolbar tabs={[{ target_id: "one", active: true, url, title: url }]}
      currentURL={url} canNavigate busy={false} onAction={vi.fn()} onSelect={vi.fn()} /></TooltipProvider>);
    expect((screen.getByRole("textbox") as HTMLInputElement).value).toBe("");
    expect(document.body.textContent).not.toContain(url);
    expect(document.querySelector(".live-browser-tab button")?.textContent).toBe("New tab");
  },
);
