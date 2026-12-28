// @vitest-environment jsdom
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RuntimeInstallationProgress } from "./RuntimeInstallationProgress";

const camoufox = { runtime: "camoufox", name: "Camoufox" } as const;
afterEach(cleanup);

it("offers a scoped retry only once the stopped browser has settled", () => {
  const onRetry = vi.fn();
  const onCancel = vi.fn();
  const props = { onRetry, onCancel };
  const view = render(<RuntimeInstallationProgress {...props} item={{ ...camoufox, status: "installing", phase: "downloading", canCancel: true }} />);
  fireEvent.click(view.getByRole("button"));
  expect(onCancel).toHaveBeenCalledWith("camoufox");
  view.rerender(<RuntimeInstallationProgress {...props} item={{ ...camoufox, status: "installing", cancelRequested: true }} />);
  expect((view.getByRole("button") as HTMLButtonElement).disabled).toBe(true);
  expect(onRetry).not.toHaveBeenCalled();
  view.rerender(<RuntimeInstallationProgress {...props} item={{ ...camoufox, status: "cancelled" }} />);
  fireEvent.click(view.getByRole("button", { name: /Camoufox/ }));
  expect(onRetry).toHaveBeenCalledExactlyOnceWith(["camoufox"]);
  view.rerender(<RuntimeInstallationProgress {...props} item={{ ...camoufox, status: "ready" }} />);
  expect(view.queryByRole("button")).toBeNull();
});
