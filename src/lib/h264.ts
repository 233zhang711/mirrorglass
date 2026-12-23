/**
 * Annex-B H.264 NAL unit utilities for WebCodecs VideoDecoder configuration.
 */

export interface NalUnit {
  type: number;
  data: Uint8Array;
}

/**
 * Splits an H.264 Annex-B byte buffer (3-byte or 4-byte start codes) into raw NAL payloads.
 */
export function findNalUnits(data: Uint8Array): NalUnit[] {
  const units: NalUnit[] = [];
  const len = data.length;
  let i = 0;

  const findNextStart = (from: number): { index: number; scLen: number } | null => {
    for (let pos = from; pos + 2 < len; pos++) {
      if (data[pos] === 0x00 && data[pos + 1] === 0x00) {
        if (data[pos + 2] === 0x01) {
          return { index: pos, scLen: 3 };
        }
        if (pos + 3 < len && data[pos + 2] === 0x00 && data[pos + 3] === 0x01) {
          return { index: pos, scLen: 4 };
        }
      }
    }
    return null;
  };

  let cur = findNextStart(i);
  while (cur !== null) {
    const nalStart = cur.index + cur.scLen;
    const next = findNextStart(nalStart);
    const nalEnd = next !== null ? next.index : len;
    if (nalStart < nalEnd) {
      const slice = data.subarray(nalStart, nalEnd);
      units.push({
        type: slice[0] & 0x1f,
        data: slice,
      });
    }
    cur = next;
  }

  return units;
}

/**
 * Extracts exact RFC 6381 `avc1.PPCCLL` codec string from an Annex-B buffer containing an SPS NAL (type 7).
 */
export function extractAvcCodecString(configBytes: Uint8Array): string {
  const units = findNalUnits(configBytes);
  const sps = units.find((u) => u.type === 7);
  if (!sps || sps.data.length < 4) {
    return "avc1.64002a";
  }
  const hex = (b: number) => b.toString(16).padStart(2, "0");
  return `avc1.${hex(sps.data[1])}${hex(sps.data[2])}${hex(sps.data[3])}`;
}

export function containsSps(data: Uint8Array): boolean {
  return findNalUnits(data).some((u) => u.type === 7);
}

export function concatUint8Arrays(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}
