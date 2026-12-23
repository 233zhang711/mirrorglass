import { describe, expect, it } from "vitest";
import { concatUint8Arrays, containsSps, extractAvcCodecString, findNalUnits } from "../h264";
import {
  AKEY_EVENT_ACTION_DOWN,
  AMETA_CTRL_ON,
  AMOTION_EVENT_ACTION_DOWN,
  AMOTION_EVENT_BUTTON_PRIMARY,
  ANDROID_KEYCODE,
  buildAndroidMetaState,
  encodeBackOrScreenOn,
  encodeInjectText,
  encodeKeycode,
  encodeScrollEvent,
  encodeSetClipboard,
  encodeSetDisplayPower,
  encodeTouchEvent,
  mapDomCodeToAndroidKeycode,
} from "../scrcpyControl";

describe("H.264 Annex-B parser", () => {
  it("extracts SPS and PPS NAL units and computes RFC6381 avc1 codec string", () => {
    // 4-byte start code + SPS (0x67, High profile 0x64, constraints 0x00, level 4.2 = 0x2a)
    // + 3-byte start code + PPS (0x68, 0xee, 0x3c, 0x80)
    const sample = new Uint8Array([
      0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x2a, 0xac, 0xd9,
      0x00, 0x00, 0x01, 0x68, 0xee, 0x3c, 0x80,
    ]);
    const units = findNalUnits(sample);
    expect(units).toHaveLength(2);
    expect(units[0].type).toBe(7);
    expect(units[1].type).toBe(8);
    expect(containsSps(sample)).toBe(true);
    expect(extractAvcCodecString(sample)).toBe("avc1.64002a");
  });

  it("concatenates config and keyframe buffers cleanly", () => {
    const out = concatUint8Arrays(new Uint8Array([1, 2]), new Uint8Array([3, 4, 5]));
    expect(Array.from(out)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("scrcpy v5.2 ControlMessage binary encoders", () => {
  it("encodes TYPE_INJECT_TOUCH_EVENT (32 bytes, big-endian)", () => {
    const bytes = encodeTouchEvent({
      action: AMOTION_EVENT_ACTION_DOWN,
      x: 540,
      y: 1200,
      screenWidth: 1080,
      screenHeight: 2400,
      pressure: 1,
      actionButton: AMOTION_EVENT_BUTTON_PRIMARY,
      buttons: AMOTION_EVENT_BUTTON_PRIMARY,
    });
    expect(bytes.length).toBe(32);
    const v = new DataView(bytes.buffer);
    expect(v.getUint8(0)).toBe(2);
    expect(v.getUint8(1)).toBe(0);
    expect(v.getBigInt64(2, false)).toBe(-2n);
    expect(v.getInt32(10, false)).toBe(540);
    expect(v.getInt32(14, false)).toBe(1200);
    expect(v.getUint16(18, false)).toBe(1080);
    expect(v.getUint16(20, false)).toBe(2400);
    expect(v.getUint16(22, false)).toBe(0xffff);
    expect(v.getInt32(24, false)).toBe(1);
    expect(v.getInt32(28, false)).toBe(1);
  });

  it("encodes TYPE_INJECT_SCROLL_EVENT (21 bytes, fixed-point [-16, 16])", () => {
    const bytes = encodeScrollEvent({
      x: 200,
      y: 400,
      screenWidth: 1080,
      screenHeight: 2400,
      hScroll: 0,
      vScroll: 1.0, // 1/16 * 32768 = 2048
    });
    expect(bytes.length).toBe(21);
    const v = new DataView(bytes.buffer);
    expect(v.getUint8(0)).toBe(3);
    expect(v.getInt16(13, false)).toBe(0);
    expect(v.getInt16(15, false)).toBe(2048);
  });

  it("encodes TYPE_INJECT_KEYCODE, TYPE_INJECT_TEXT, TYPE_SET_CLIPBOARD, and power controls", () => {
    const key = encodeKeycode(AKEY_EVENT_ACTION_DOWN, ANDROID_KEYCODE.HOME, 0, AMETA_CTRL_ON);
    expect(key.length).toBe(14);
    expect(new DataView(key.buffer).getInt32(2, false)).toBe(3);

    const text = encodeInjectText("abc");
    expect(Array.from(text)).toEqual([1, 0, 0, 0, 3, 97, 98, 99]);

    const clip = encodeSetClipboard(42n, "中文", true);
    const cv = new DataView(clip.buffer);
    expect(cv.getUint8(0)).toBe(9);
    expect(cv.getBigUint64(1, false)).toBe(42n);
    expect(cv.getUint8(9)).toBe(1);
    expect(cv.getUint32(10, false)).toBe(6);

    expect(Array.from(encodeBackOrScreenOn(0))).toEqual([4, 0]);
    expect(Array.from(encodeSetDisplayPower(false))).toEqual([10, 0]);
    expect(mapDomCodeToAndroidKeycode("KeyC")).toBe(31);
    expect(
      buildAndroidMetaState({ ctrlKey: true, shiftKey: false, altKey: false, metaKey: false })
    ).toBe(AMETA_CTRL_ON);
  });
});
