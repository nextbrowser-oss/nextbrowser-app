import { describe, expect, it } from "vitest";
import { annexBUnits, avcCodecString, base64Bytes, firstKeyFrame } from "./h264Frame";

const sps = [0x67, 0x42, 0xc0, 0x1f, 0xaa];
const pps = [0x68, 0xce, 0x3c];
const sei = [0x06, 0x05, 0x01];
const idr = [0x65, 0x88, 0x84];
const slice = [0x41, 0x9a];
// Shaped like screenrecord's output: parameter sets twice, SEI, the IDR picture, then a P slice.
const stream = new Uint8Array([
  0, 0, 0, 1, ...sps, 0, 0, 0, 1, ...pps, 0, 0, 1, ...sps, 0, 0, 1, ...pps,
  0, 0, 0, 1, ...sei, 0, 0, 0, 1, ...idr, 0, 0, 0, 1, ...slice,
]);

describe("H.264 first frame", () => {
  it("splits Annex B units on 3- and 4-byte start codes", () => {
    expect(annexBUnits(stream).map(unit => unit[0] & 0x1f)).toEqual([7, 8, 7, 8, 6, 5, 1]);
  });

  it("names the codec from the sequence parameter set", () => {
    expect(avcCodecString(new Uint8Array(sps))).toBe("avc1.42c01f");
  });

  it("keeps one SPS, one PPS and the IDR slices for a single key frame", () => {
    const frame = firstKeyFrame(stream)!;
    expect(frame.codec).toBe("avc1.42c01f");
    expect([...frame.data]).toEqual([0, 0, 0, 1, ...sps, 0, 0, 0, 1, ...pps, 0, 0, 0, 1, ...idr]);
  });

  it("refuses a stream without parameter sets or a key frame", () => {
    expect(firstKeyFrame(new Uint8Array([0, 0, 1, ...slice]))).toBeUndefined();
    expect(firstKeyFrame(new Uint8Array([0, 0, 1, ...sps, 0, 0, 1, ...pps]))).toBeUndefined();
  });

  it("reads base64 into bytes", () => {
    expect([...base64Bytes(btoa("\u0000\u0001\u00ff"))]).toEqual([0, 1, 255]);
  });
});
