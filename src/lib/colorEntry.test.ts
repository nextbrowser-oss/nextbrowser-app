import { describe, expect, it } from "vitest";
import { colorRows, formatColor, parseColorEntry } from "./colorEntry";

describe("palette input", () => {
  it("round trips RGB channels and accepts compact hex and CSS rgb()", () => {
    expect(parseColorEntry("#abc", "HEX")).toBe("#AABBCC");
    expect(parseColorEntry("293c60", "HEX")).toBe("#293C60");
    expect(parseColorEntry("rgb(41, 60, 96)", "RGB")).toBe("#293C60");
    expect(parseColorEntry("0 128 255", "RGB")).toBe("#0080FF");
    expect(formatColor("#0080FF", "RGB")).toBe("0, 128, 255");
  });
  it("never accepts incomplete or out-of-range channels", () => {
    for (const text of ["-1,0,0", "0,0,256", "0,,1", "rgb(1,2,3", "0,0.4,1", "1,2,3,4"]) {
      expect(parseColorEntry(text, "RGB")).toBeUndefined();
    }
    expect(parseColorEntry("hello!", "HEX")).toBeUndefined();
  });
  it("suggests previous picks before colors in use without repeating recent colors", () => {
    const data = Array.from({length: 9}, (_, i) => `#10203${i}ff`);
    const rows = colorRows(data, ["#102030", "#102038FF", "#AABBCC", "#aabbccff", "#12345680", "bogus"]);
    expect(rows.recent).toEqual(data.slice(0,8));
    expect(rows.suggested).toEqual(["#102038ff", "#aabbccff", "#12345680"]);
  });
});
