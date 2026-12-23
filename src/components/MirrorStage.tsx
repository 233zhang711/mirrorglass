import React, { useEffect, useRef } from "react";
import { LowLatencyH264Decoder } from "../lib/decoder";
import {
  AKEY_EVENT_ACTION_DOWN,
  AKEY_EVENT_ACTION_UP,
  AMOTION_EVENT_ACTION_DOWN,
  AMOTION_EVENT_ACTION_MOVE,
  AMOTION_EVENT_ACTION_UP,
  AMOTION_EVENT_BUTTON_PRIMARY,
  ANDROID_KEYCODE,
  CTRL_RESET_VIDEO,
  buildAndroidMetaState,
  encodeBackOrScreenOn,
  encodeEmptyControl,
  encodeInjectText,
  encodeKeycode,
  encodeScrollEvent,
  encodeSetClipboard,
  encodeTouchEvent,
  mapDomCodeToAndroidKeycode,
} from "../lib/scrcpyControl";
import { startWindowDragging } from "../lib/tauriBridge";

const WS_TAG_SESSION_META = 0x01;
const WS_TAG_VIDEO_PACKET = 0x02;
const WS_TAG_DEVICE_META = 0x03;
const WS_TAG_CLIPBOARD = 0x04;
const WS_TAG_STATUS = 0x05;

const WS_VIDEO_FLAG_CONFIG = 1 << 0;
const WS_VIDEO_FLAG_KEYFRAME = 1 << 1;

export interface MirrorControlApi {
  sendRaw: (bytes: Uint8Array) => void;
  sendKeyClick: (keycode: number) => void;
  sendBack: () => void;
  capturePngBlob: () => Promise<Blob | null>;
}

interface MirrorStageProps {
  wsPort: number;
  onDeviceName: (name: string) => void;
  onResolution: (width: number, height: number) => void;
  onFps: (fps: number) => void;
  onStatusMessage: (msg: string) => void;
  onStreamClosed: (reason: string) => void;
  onReadyControlApi: (api: MirrorControlApi | null) => void;
  onClipboardFromPhone: (text: string) => void;
  onScreenInteract?: () => void;
}

const textDecoder = new TextDecoder();

export const MirrorStage: React.FC<MirrorStageProps> = ({
  wsPort,
  onDeviceName,
  onResolution,
  onFps,
  onStatusMessage,
  onStreamClosed,
  onReadyControlApi,
  onClipboardFromPhone,
  onScreenInteract,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imeInputRef = useRef<HTMLInputElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const decoderRef = useRef<LowLatencyH264Decoder | null>(null);

  const phoneSizeRef = useRef<{ width: number; height: number }>({ width: 1080, height: 2400 });
  const pointerActiveRef = useRef(false);
  const composingRef = useRef(false);
  const imeSeqRef = useRef(1000n);

  const callbacksRef = useRef({
    onDeviceName,
    onResolution,
    onFps,
    onStatusMessage,
    onStreamClosed,
    onReadyControlApi,
    onClipboardFromPhone,
    onScreenInteract,
  });
  callbacksRef.current = {
    onDeviceName,
    onResolution,
    onFps,
    onStatusMessage,
    onStreamClosed,
    onReadyControlApi,
    onClipboardFromPhone,
    onScreenInteract,
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const decoder = new LowLatencyH264Decoder(canvas, {
      onResolution: (w, h) => {
        phoneSizeRef.current = { width: w, height: h };
        callbacksRef.current.onResolution(w, h);
      },
      onFps: (fps) => callbacksRef.current.onFps(fps),
      onRequestKeyframe: () => {
        const curWs = wsRef.current;
        if (curWs && curWs.readyState === WebSocket.OPEN) {
          curWs.send(encodeEmptyControl(CTRL_RESET_VIDEO));
        }
      },
      onError: (err) => callbacksRef.current.onStatusMessage(err),
    });
    decoderRef.current = decoder;

    const ws = new WebSocket(`ws://127.0.0.1:${wsPort}`);
    ws.binaryType = "arraybuffer";
    wsRef.current = ws;

    const sendRaw = (bytes: Uint8Array) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(bytes);
      }
    };

    const api: MirrorControlApi = {
      sendRaw,
      sendKeyClick: (keycode: number) => {
        sendRaw(encodeKeycode(AKEY_EVENT_ACTION_DOWN, keycode));
        sendRaw(encodeKeycode(AKEY_EVENT_ACTION_UP, keycode));
      },
      sendBack: () => {
        sendRaw(encodeBackOrScreenOn(AKEY_EVENT_ACTION_DOWN));
        sendRaw(encodeBackOrScreenOn(AKEY_EVENT_ACTION_UP));
      },
      capturePngBlob: () => decoder.capturePngBlob(),
    };

    ws.onopen = () => {
      callbacksRef.current.onReadyControlApi(api);
      imeInputRef.current?.focus({ preventScroll: true });
    };

    ws.onmessage = (event) => {
      if (!(event.data instanceof ArrayBuffer)) return;
      const bytes = new Uint8Array(event.data);
      if (bytes.length === 0) return;

      const tag = bytes[0];
      if (tag === WS_TAG_VIDEO_PACKET && bytes.length >= 10) {
        const flags = bytes[1];
        const view = new DataView(event.data);
        const ptsBig = view.getBigUint64(2, false);
        const isConfig = (flags & WS_VIDEO_FLAG_CONFIG) !== 0;
        const isKeyframe = (flags & WS_VIDEO_FLAG_KEYFRAME) !== 0;
        const payload = bytes.subarray(10);
        decoder.handleVideoPacket(isConfig, isKeyframe, Number(ptsBig), payload);
      } else if (tag === WS_TAG_SESSION_META && bytes.length >= 9) {
        const view = new DataView(event.data);
        const width = view.getUint32(1, false);
        const height = view.getUint32(5, false);
        phoneSizeRef.current = { width, height };
        decoder.handleSessionMeta(width, height);
      } else if (tag === WS_TAG_DEVICE_META) {
        const name = textDecoder.decode(bytes.subarray(1));
        if (name) callbacksRef.current.onDeviceName(name);
      } else if (tag === WS_TAG_CLIPBOARD) {
        const text = textDecoder.decode(bytes.subarray(1));
        callbacksRef.current.onClipboardFromPhone(text);
      } else if (tag === WS_TAG_STATUS) {
        const msg = textDecoder.decode(bytes.subarray(1));
        if (msg) callbacksRef.current.onStatusMessage(msg);
      }
    };

    ws.onerror = () => {
      callbacksRef.current.onStatusMessage("本地渲染通道连接中断");
    };

    ws.onclose = () => {
      callbacksRef.current.onReadyControlApi(null);
      callbacksRef.current.onStreamClosed("closed");
    };

    return () => {
      callbacksRef.current.onReadyControlApi(null);
      ws.onclose = null;
      ws.onmessage = null;
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
      wsRef.current = null;
      decoder.dispose();
      decoderRef.current = null;
    };
  }, [wsPort]);

  const mapPointerToPhone = (e: React.PointerEvent | React.WheelEvent) => {
    const canvas = canvasRef.current;
    const { width, height } = phoneSizeRef.current;
    if (!canvas || width <= 0 || height <= 0) return null;

    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    const normX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const normY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    return {
      x: Math.round(normX * width),
      y: Math.round(normY * height),
      screenWidth: width,
      screenHeight: height,
    };
  };

  const sendControl = (bytes: Uint8Array) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(bytes);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    callbacksRef.current.onScreenInteract?.();

    // Alt + Left-Drag moves the frameless pure-screen window effortlessly from anywhere
    if (e.altKey && e.button === 0) {
      e.preventDefault();
      void startWindowDragging();
      return;
    }

    imeInputRef.current?.focus({ preventScroll: true });

    // Right click -> Android Back / wake screen
    if (e.button === 2) {
      e.preventDefault();
      sendControl(encodeBackOrScreenOn(AKEY_EVENT_ACTION_DOWN));
      sendControl(encodeBackOrScreenOn(AKEY_EVENT_ACTION_UP));
      return;
    }

    // Middle click -> Android Home
    if (e.button === 1) {
      e.preventDefault();
      sendControl(encodeKeycode(AKEY_EVENT_ACTION_DOWN, ANDROID_KEYCODE.HOME));
      sendControl(encodeKeycode(AKEY_EVENT_ACTION_UP, ANDROID_KEYCODE.HOME));
      return;
    }

    if (e.button !== 0) return;

    const pt = mapPointerToPhone(e);
    if (!pt) return;

    pointerActiveRef.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    sendControl(
      encodeTouchEvent({
        action: AMOTION_EVENT_ACTION_DOWN,
        ...pt,
        pressure: 1,
        actionButton: AMOTION_EVENT_BUTTON_PRIMARY,
        buttons: AMOTION_EVENT_BUTTON_PRIMARY,
      })
    );
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!pointerActiveRef.current) return;
    const pt = mapPointerToPhone(e);
    if (!pt) return;

    sendControl(
      encodeTouchEvent({
        action: AMOTION_EVENT_ACTION_MOVE,
        ...pt,
        pressure: 1,
        actionButton: 0,
        buttons: AMOTION_EVENT_BUTTON_PRIMARY,
      })
    );
  };

  const handlePointerUpOrCancel = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!pointerActiveRef.current) return;
    pointerActiveRef.current = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const pt = mapPointerToPhone(e);
    if (!pt) return;

    sendControl(
      encodeTouchEvent({
        action: AMOTION_EVENT_ACTION_UP,
        ...pt,
        pressure: 0,
        actionButton: AMOTION_EVENT_BUTTON_PRIMARY,
        buttons: 0,
      })
    );
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    const pt = mapPointerToPhone(e);
    if (!pt) return;

    // Browser positive deltaY means scrolling down; scrcpy positive vScroll means scrolling up
    const vScroll = Math.max(-16, Math.min(16, -e.deltaY / 100));
    const hScroll = Math.max(-16, Math.min(16, -e.deltaX / 100));
    if (Math.abs(vScroll) < 0.01 && Math.abs(hScroll) < 0.01) return;

    sendControl(
      encodeScrollEvent({
        ...pt,
        hScroll,
        vScroll,
        buttons: 0,
      })
    );
  };

  // Seamless desktop keyboard + Chinese/CJK IME bridge (zero Android app required!)
  const handleImeKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.altKey) return; // Let global Alt+* MirrorGlass shortcuts handle it
    if (composingRef.current || e.nativeEvent.isComposing || e.key === "Process") {
      return;
    }

    const isShortcut = e.ctrlKey || e.metaKey;
    const isControlKey =
      e.key === "Backspace" ||
      e.key === "Delete" ||
      e.key === "Enter" ||
      e.key === "Tab" ||
      e.key === "Escape" ||
      e.key.startsWith("Arrow") ||
      e.key === "Home" ||
      e.key === "End" ||
      e.key === "PageUp" ||
      e.key === "PageDown";

    if (isShortcut || isControlKey) {
      const keycode = mapDomCodeToAndroidKeycode(e.code);
      if (keycode !== null) {
        e.preventDefault();
        const meta = buildAndroidMetaState({
          ctrlKey: e.ctrlKey || e.metaKey,
          shiftKey: e.shiftKey,
          altKey: e.altKey,
          metaKey: false,
        });
        sendControl(encodeKeycode(AKEY_EVENT_ACTION_DOWN, keycode, e.repeat ? 1 : 0, meta));
        sendControl(encodeKeycode(AKEY_EVENT_ACTION_UP, keycode, 0, meta));
      }
    }
  };

  const handleImeInput = (e: React.FormEvent<HTMLInputElement>) => {
    if (composingRef.current) return;
    const input = e.currentTarget;
    const value = input.value;
    if (!value) return;
    input.value = "";

    // Pure printable ASCII goes via fast INJECT_TEXT; CJK / emoji goes via instant clipboard paste
    if (/^[\x20-\x7e]+$/.test(value)) {
      sendControl(encodeInjectText(value));
    } else {
      imeSeqRef.current += 1n;
      sendControl(encodeSetClipboard(imeSeqRef.current, value, true));
    }
  };

  const handleCompositionStart = () => {
    composingRef.current = true;
  };

  const handleCompositionEnd = (e: React.CompositionEvent<HTMLInputElement>) => {
    composingRef.current = false;
    const text = e.data || e.currentTarget.value;
    e.currentTarget.value = "";
    if (!text) return;

    if (/^[\x20-\x7e]+$/.test(text)) {
      sendControl(encodeInjectText(text));
    } else {
      imeSeqRef.current += 1n;
      sendControl(encodeSetClipboard(imeSeqRef.current, text, true));
    }
  };

  return (
    <div className="mirror-stage">
      <canvas
        ref={canvasRef}
        className="mirror-canvas"
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUpOrCancel}
        onPointerCancel={handlePointerUpOrCancel}
        onWheel={handleWheel}
      />
      <input
        ref={imeInputRef}
        className="ime-sink"
        type="text"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        aria-label="Android 键盘与中文输入桥接"
        onKeyDown={handleImeKeyDown}
        onInput={handleImeInput}
        onCompositionStart={handleCompositionStart}
        onCompositionEnd={handleCompositionEnd}
      />
    </div>
  );
};
