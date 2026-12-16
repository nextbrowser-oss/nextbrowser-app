import { describe, expect, it } from "vitest";
import { resolveMeasurementId } from "./analytics";

describe("resolveMeasurementId", () => {
  it("reports to the production stream only from release builds", () => {
    expect(resolveMeasurementId({ override: undefined, releaseBuild: true, devServer: false })).toBe("G-MDQWQ9LRCN");
  });

  it("sends nothing from local and CI test builds", () => {
    expect(resolveMeasurementId({ override: undefined, releaseBuild: false, devServer: false })).toBe("");
  });

  it("sends nothing from the Vite dev server, even with the release flag", () => {
    expect(resolveMeasurementId({ override: undefined, releaseBuild: true, devServer: true })).toBe("");
  });

  it("uses an explicit stream from any build", () => {
    expect(resolveMeasurementId({ override: " G-TEST123 ", releaseBuild: false, devServer: true })).toBe("G-TEST123");
  });

  it("turns analytics off with an empty override", () => {
    expect(resolveMeasurementId({ override: "", releaseBuild: true, devServer: false })).toBe("");
  });
});
