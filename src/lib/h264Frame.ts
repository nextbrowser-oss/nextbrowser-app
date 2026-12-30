// Turns the first picture of a raw (Annex B) H.264 stream into an image. A cloud
// phone's card preview arrives as a few kilobytes of H.264 from `screenrecord`,
// and Chromium decodes it with WebCodecs; nothing else is installed for it.

const NAL_IDR = 5, NAL_SEI = 6, NAL_SPS = 7, NAL_PPS = 8;

/** NAL units of an Annex B stream, without their start codes. */
export function annexBUnits(bytes: Uint8Array): Uint8Array[] {
  const starts: { at: number; length: number }[] = [];
  for (let i = 0; i + 2 < bytes.length; i++) {
    if (bytes[i] === 0 && bytes[i + 1] === 0) {
      if (bytes[i + 2] === 1) { starts.push({ at: i, length: 3 }); i += 2; }
      else if (bytes[i + 2] === 0 && bytes[i + 3] === 1) { starts.push({ at: i, length: 4 }); i += 3; }
    }
  }
  return starts.map((start, index) => bytes.subarray(start.at + start.length, starts[index + 1]?.at ?? bytes.length))
    .filter(unit => unit.length > 0);
}

const nalType = (unit: Uint8Array) => unit[0] & 0x1f;

/** The WebCodecs codec string, such as avc1.42c01f, from a sequence parameter set. */
export function avcCodecString(sps: Uint8Array): string {
  const hex = (value: number) => value.toString(16).padStart(2, "0");
  return `avc1.${hex(sps[1])}${hex(sps[2])}${hex(sps[3])}`;
}

/** The parameter sets and slices of the first key frame, ready for one decode call. */
export function firstKeyFrame(bytes: Uint8Array): { codec: string; data: Uint8Array } | undefined {
  const units = annexBUnits(bytes);
  const sps = units.find(unit => nalType(unit) === NAL_SPS);
  const pps = units.find(unit => nalType(unit) === NAL_PPS);
  const first = units.findIndex(unit => nalType(unit) === NAL_IDR);
  if (!sps || sps.length < 4 || !pps || first < 0) return undefined;
  const slices: Uint8Array[] = [];
  for (let i = first; i < units.length && (nalType(units[i]) === NAL_IDR || nalType(units[i]) === NAL_SEI); i++) {
    if (nalType(units[i]) === NAL_IDR) slices.push(units[i]);
  }
  const parts = [sps, pps, ...slices];
  const data = new Uint8Array(parts.reduce((sum, part) => sum + 4 + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    data.set([0, 0, 0, 1], offset);
    data.set(part, offset + 4);
    offset += 4 + part.length;
  }
  return { codec: avcCodecString(sps), data };
}

export function base64Bytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** A JPEG data URL of the stream's first picture, or undefined when it cannot be decoded here. */
export async function h264FrameDataUrl(bytes: Uint8Array): Promise<string | undefined> {
  const frame = firstKeyFrame(bytes);
  if (!frame || typeof VideoDecoder === "undefined" || typeof EncodedVideoChunk === "undefined") return undefined;
  let image: string | undefined;
  const decoder = new VideoDecoder({
    output: picture => {
      if (!image) {
        const canvas = document.createElement("canvas");
        canvas.width = picture.displayWidth;
        canvas.height = picture.displayHeight;
        canvas.getContext("2d")?.drawImage(picture, 0, 0);
        image = canvas.toDataURL("image/jpeg", 0.85);
      }
      picture.close();
    },
    error: () => undefined,
  });
  try {
    // Without a description WebCodecs reads the stream as Annex B, which is what screenrecord writes.
    decoder.configure({ codec: frame.codec, optimizeForLatency: true });
    decoder.decode(new EncodedVideoChunk({ type: "key", timestamp: 0, data: frame.data }));
    await decoder.flush();
  } catch {
    return undefined;
  } finally {
    if (decoder.state !== "closed") decoder.close();
  }
  return image;
}
