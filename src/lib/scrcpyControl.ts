/**
 * Byte-exact scrcpy v5.2 ControlMessage binary encoders (Client -> Device).
 * Verified against Genymobile/scrcpy v5.2 ControlMessageReader.java & Binary.java.
 */

export const CTRL_INJECT_KEYCODE = 0;
export const CTRL_INJECT_TEXT = 1;
export const CTRL_INJECT_TOUCH_EVENT = 2;
export const CTRL_INJECT_SCROLL_EVENT = 3;
export const CTRL_BACK_OR_SCREEN_ON = 4;
export const CTRL_EXPAND_NOTIFICATION_PANEL = 5;
export const CTRL_EXPAND_SETTINGS_PANEL = 6;
export const CTRL_COLLAPSE_PANELS = 7;
export const CTRL_SET_CLIPBOARD = 9;
export const CTRL_SET_DISPLAY_POWER = 10;
export const CTRL_ROTATE_DEVICE = 11;
export const CTRL_RESET_VIDEO = 17;

// Android MotionEvent actions
export const AMOTION_EVENT_ACTION_DOWN = 0;
export const AMOTION_EVENT_ACTION_UP = 1;
export const AMOTION_EVENT_ACTION_MOVE = 2;

// Android KeyEvent actions
export const AKEY_EVENT_ACTION_DOWN = 0;
export const AKEY_EVENT_ACTION_UP = 1;

// Android MotionEvent primary button
export const AMOTION_EVENT_BUTTON_PRIMARY = 1;

// Generic touch finger ID (no mouse cursor ring, works across all apps & games)
export const POINTER_ID_GENERIC_FINGER = -2n;

// Common Android KeyCodes
export const ANDROID_KEYCODE = {
  HOME: 3,
  BACK: 4,
  DPAD_UP: 19,
  DPAD_DOWN: 20,
  DPAD_LEFT: 21,
  DPAD_RIGHT: 22,
  VOLUME_UP: 24,
  VOLUME_DOWN: 25,
  POWER: 26,
  TAB: 61,
  SPACE: 62,
  ENTER: 66,
  DEL: 67, // Backspace
  ESCAPE: 111,
  FORWARD_DEL: 112,
  MOVE_HOME: 122,
  MOVE_END: 123,
  PAGE_UP: 92,
  PAGE_DOWN: 93,
  APP_SWITCH: 187, // Recents
  WAKEUP: 224,
} as const;

// Android KeyEvent meta state flags
export const AMETA_ALT_ON = 0x02;
export const AMETA_SHIFT_ON = 0x01;
export const AMETA_CTRL_ON = 0x1000;
export const AMETA_META_ON = 0x10000;

const utf8Encoder = new TextEncoder();

export interface TouchEventParams {
  action: number;
  pointerId?: bigint;
  x: number;
  y: number;
  screenWidth: number;
  screenHeight: number;
  pressure: number; // 0.0 .. 1.0
  actionButton: number;
  buttons: number;
}

export function encodeTouchEvent(p: TouchEventParams): Uint8Array {
  const buf = new ArrayBuffer(32);
  const view = new DataView(buf);
  const pointerId = p.pointerId ?? POINTER_ID_GENERIC_FINGER;
  const clampedX = Math.max(0, Math.min(Math.round(p.x), Math.max(0, p.screenWidth - 1)));
  const clampedY = Math.max(0, Math.min(Math.round(p.y), Math.max(0, p.screenHeight - 1)));
  const u16Pressure = Math.max(0, Math.min(0xffff, Math.round(p.pressure * 0xffff)));

  view.setUint8(0, CTRL_INJECT_TOUCH_EVENT);
  view.setUint8(1, p.action);
  view.setBigInt64(2, pointerId, false);
  view.setInt32(10, clampedX, false);
  view.setInt32(14, clampedY, false);
  view.setUint16(18, p.screenWidth & 0xffff, false);
  view.setUint16(20, p.screenHeight & 0xffff, false);
  view.setUint16(22, u16Pressure, false);
  view.setInt32(24, p.actionButton, false);
  view.setInt32(28, p.buttons, false);

  return new Uint8Array(buf);
}

export interface ScrollEventParams {
  x: number;
  y: number;
  screenWidth: number;
  screenHeight: number;
  hScroll: number; // in [-16, 16]
  vScroll: number; // in [-16, 16], positive scrolls up
  buttons?: number;
}

function encodeScrollFixed16(val: number): number {
  const normalized = Math.max(-1, Math.min(1, val / 16));
  if (normalized >= 1) return 0x7fff;
  if (normalized <= -1) return -0x8000;
  return Math.round(normalized * 0x8000);
}

export function encodeScrollEvent(p: ScrollEventParams): Uint8Array {
  const buf = new ArrayBuffer(21);
  const view = new DataView(buf);
  const clampedX = Math.max(0, Math.min(Math.round(p.x), Math.max(0, p.screenWidth - 1)));
  const clampedY = Math.max(0, Math.min(Math.round(p.y), Math.max(0, p.screenHeight - 1)));

  view.setUint8(0, CTRL_INJECT_SCROLL_EVENT);
  view.setInt32(1, clampedX, false);
  view.setInt32(5, clampedY, false);
  view.setUint16(9, p.screenWidth & 0xffff, false);
  view.setUint16(11, p.screenHeight & 0xffff, false);
  view.setInt16(13, encodeScrollFixed16(p.hScroll), false);
  view.setInt16(15, encodeScrollFixed16(p.vScroll), false);
  view.setInt32(17, p.buttons ?? 0, false);

  return new Uint8Array(buf);
}

export function encodeKeycode(
  action: number,
  keycode: number,
  repeat = 0,
  metaState = 0
): Uint8Array {
  const buf = new ArrayBuffer(14);
  const view = new DataView(buf);
  view.setUint8(0, CTRL_INJECT_KEYCODE);
  view.setUint8(1, action);
  view.setInt32(2, keycode, false);
  view.setInt32(6, repeat, false);
  view.setInt32(10, metaState, false);
  return new Uint8Array(buf);
}

export function encodeInjectText(text: string): Uint8Array {
  const encoded = utf8Encoder.encode(text).slice(0, 300);
  const out = new Uint8Array(5 + encoded.length);
  const view = new DataView(out.buffer);
  view.setUint8(0, CTRL_INJECT_TEXT);
  view.setUint32(1, encoded.length, false);
  out.set(encoded, 5);
  return out;
}

export function encodeBackOrScreenOn(action: number): Uint8Array {
  return new Uint8Array([CTRL_BACK_OR_SCREEN_ON, action & 0xff]);
}

export function encodeSetClipboard(sequence: bigint, text: string, paste: boolean): Uint8Array {
  const encoded = utf8Encoder.encode(text);
  const out = new Uint8Array(14 + encoded.length);
  const view = new DataView(out.buffer);
  view.setUint8(0, CTRL_SET_CLIPBOARD);
  view.setBigUint64(1, sequence, false);
  view.setUint8(9, paste ? 1 : 0);
  view.setUint32(10, encoded.length, false);
  out.set(encoded, 14);
  return out;
}

export function encodeSetDisplayPower(on: boolean): Uint8Array {
  return new Uint8Array([CTRL_SET_DISPLAY_POWER, on ? 1 : 0]);
}

export function encodeEmptyControl(type: number): Uint8Array {
  return new Uint8Array([type & 0xff]);
}

const DOM_CODE_TO_ANDROID_KEYCODE: Record<string, number> = {
  Backspace: ANDROID_KEYCODE.DEL,
  Delete: ANDROID_KEYCODE.FORWARD_DEL,
  Enter: ANDROID_KEYCODE.ENTER,
  NumpadEnter: ANDROID_KEYCODE.ENTER,
  Tab: ANDROID_KEYCODE.TAB,
  Escape: ANDROID_KEYCODE.ESCAPE,
  Space: ANDROID_KEYCODE.SPACE,
  ArrowUp: ANDROID_KEYCODE.DPAD_UP,
  ArrowDown: ANDROID_KEYCODE.DPAD_DOWN,
  ArrowLeft: ANDROID_KEYCODE.DPAD_LEFT,
  ArrowRight: ANDROID_KEYCODE.DPAD_RIGHT,
  Home: ANDROID_KEYCODE.MOVE_HOME,
  End: ANDROID_KEYCODE.MOVE_END,
  PageUp: ANDROID_KEYCODE.PAGE_UP,
  PageDown: ANDROID_KEYCODE.PAGE_DOWN,
  // Digits 0..9 -> Android keycode 7..16
  Digit0: 7,
  Digit1: 8,
  Digit2: 9,
  Digit3: 10,
  Digit4: 11,
  Digit5: 12,
  Digit6: 13,
  Digit7: 14,
  Digit8: 15,
  Digit9: 16,
  // Letters A..Z -> Android keycode 29..54
  KeyA: 29,
  KeyB: 30,
  KeyC: 31,
  KeyD: 32,
  KeyE: 33,
  KeyF: 34,
  KeyG: 35,
  KeyH: 36,
  KeyI: 37,
  KeyJ: 38,
  KeyK: 39,
  KeyL: 40,
  KeyM: 41,
  KeyN: 42,
  KeyO: 43,
  KeyP: 44,
  KeyQ: 45,
  KeyR: 46,
  KeyS: 47,
  KeyT: 48,
  KeyU: 49,
  KeyV: 50,
  KeyW: 51,
  KeyX: 52,
  KeyY: 53,
  KeyZ: 54,
  Comma: 55,
  Period: 56,
  Minus: 69,
  Equal: 70,
  BracketLeft: 71,
  BracketRight: 72,
  Backslash: 73,
  Semicolon: 74,
  Quote: 75,
  Slash: 76,
  Backquote: 68,
};

export function mapDomCodeToAndroidKeycode(code: string): number | null {
  return DOM_CODE_TO_ANDROID_KEYCODE[code] ?? null;
}

export function buildAndroidMetaState(ev: {
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
}): number {
  let meta = 0;
  if (ev.shiftKey) meta |= AMETA_SHIFT_ON;
  if (ev.ctrlKey) meta |= AMETA_CTRL_ON;
  if (ev.altKey) meta |= AMETA_ALT_ON;
  if (ev.metaKey) meta |= AMETA_META_ON;
  return meta;
}
