import React, { useCallback, useEffect, useRef, useState } from "react";
import { Upload } from "lucide-react";
import { FloatingCapsules } from "./components/FloatingCapsules";
import { MirrorStage, type MirrorControlApi } from "./components/MirrorStage";
import { WelcomeView } from "./components/WelcomeView";
import {
  ANDROID_KEYCODE,
  CTRL_EXPAND_NOTIFICATION_PANEL,
  CTRL_ROTATE_DEVICE,
  encodeEmptyControl,
} from "./lib/scrcpyControl";
import {
  checkRuntimeStatus,
  closeWindow,
  connectWireless,
  getSettings,
  handleDroppedFiles,
  listDevices,
  listenDevicesUpdated,
  listenFileDrop,
  listenMirrorEnded,
  minimizeWindow,
  saveScreenshot,
  setAlwaysOnTop,
  setDisplayPower,
  startMirror,
  stopMirror,
  switchToWireless,
  unlockWindowAspect,
  updateSettings,
} from "./lib/tauriBridge";
import {
  DEFAULT_SETTINGS,
  type AdbDevice,
  type MirrorSessionInfo,
  type MirrorSettings,
  type RuntimeStatus,
} from "./types";

export const App: React.FC = () => {
  const [devices, setDevices] = useState<AdbDevice[]>([]);
  const [runtimeStatus, setRuntimeStatus] = useState<RuntimeStatus | null>(null);
  const [settings, setSettings] = useState<MirrorSettings>(DEFAULT_SETTINGS);
  const [session, setSession] = useState<MirrorSessionInfo | null>(null);
  const [connectingSerial, setConnectingSerial] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [deviceName, setDeviceName] = useState("");
  const [fps, setFps] = useState(0);
  const [screenOff, setScreenOff] = useState(false);
  const [switchingWifi, setSwitchingWifi] = useState(false);
  const [dragHovering, setDragHovering] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const controlApiRef = useRef<MirrorControlApi | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const userDisconnectedRef = useRef(false);
  const sessionRef = useRef<MirrorSessionInfo | null>(null);
  const connectingRef = useRef<string | null>(null);
  const settingsRef = useRef<MirrorSettings>(DEFAULT_SETTINGS);

  sessionRef.current = session;
  connectingRef.current = connectingSerial;
  settingsRef.current = settings;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 2400);
  }, []);

  const refreshDevices = useCallback(async () => {
    try {
      const list = await listDevices();
      setDevices(list);
    } catch (err) {
      setErrorMessage(String(err));
    }
  }, []);

  const connectToSerial = useCallback(
    async (serial: string) => {
      if (connectingRef.current) return;
      userDisconnectedRef.current = false;
      setErrorMessage(null);
      setConnectingSerial(serial);
      try {
        const info = await startMirror(serial);
        setSession(info);
        setDeviceName(info.deviceName || serial);
        setScreenOff(settingsRef.current.turnScreenOffOnStart);
        setFps(0);
      } catch (err) {
        setErrorMessage(String(err));
        await unlockWindowAspect();
      } finally {
        setConnectingSerial(null);
      }
    },
    []
  );

  const disconnectCurrent = useCallback(async () => {
    userDisconnectedRef.current = true;
    await stopMirror();
    setSession(null);
    setFps(0);
    setScreenOff(false);
    await refreshDevices();
  }, [refreshDevices]);

  // Initial bootstrap + event listeners
  useEffect(() => {
    let mounted = true;
    let unlistenDevices: (() => void) | undefined;
    let unlistenEnded: (() => void) | undefined;
    let unlistenDrop: (() => void) | undefined;

    (async () => {
      const [rt, cfg, initialDevices] = await Promise.all([
        checkRuntimeStatus().catch(() => null),
        getSettings().catch(() => DEFAULT_SETTINGS),
        listDevices().catch(() => []),
      ]);
      if (!mounted) return;
      setRuntimeStatus(rt);
      setSettings(cfg);
      setDevices(initialDevices);

      unlistenDevices = await listenDevicesUpdated((nextDevices) => {
        if (!mounted) return;
        setDevices(nextDevices);

        // Plug-and-play USB auto-connect when idle
        if (
          cfg.autoConnect &&
          !userDisconnectedRef.current &&
          !sessionRef.current &&
          !connectingRef.current
        ) {
          const readyUsb = nextDevices.find((d) => d.state === "device" && !d.isWireless);
          if (readyUsb) {
            void connectToSerial(readyUsb.serial);
          }
        }
      });

      unlistenEnded = await listenMirrorEnded((payload) => {
        if (!mounted) return;
        if (sessionRef.current && sessionRef.current.serial === payload.serial) {
          setSession(null);
          setFps(0);
          setScreenOff(false);
          void unlockWindowAspect();
          if (payload.reason && payload.reason !== "closed") {
            setErrorMessage(payload.reason);
          }
          void refreshDevices();
        }
      });

      unlistenDrop = await listenFileDrop(
        (hovering) => {
          if (sessionRef.current) setDragHovering(hovering);
        },
        async (paths) => {
          if (!sessionRef.current) return;
          showToast(`正在传输 ${paths.length} 个文件…`);
          try {
            const summary = await handleDroppedFiles(paths);
            const parts: string[] = [];
            if (summary.installedApks.length > 0) {
              parts.push(`已安装 ${summary.installedApks.join("、")}`);
            }
            if (summary.pushedFiles.length > 0) {
              parts.push(`已传至 Download：${summary.pushedFiles.join("、")}`);
            }
            if (summary.errors.length > 0) {
              parts.push(`失败：${summary.errors[0]}`);
            }
            showToast(parts.join(" · ") || "传输完成");
          } catch (err) {
            showToast(`文件传输失败：${String(err)}`);
          }
        }
      );

      // Auto-connect immediately if a ready USB device is already plugged in at startup
      if (cfg.autoConnect) {
        const readyUsb = initialDevices.find((d) => d.state === "device" && !d.isWireless);
        if (readyUsb) {
          void connectToSerial(readyUsb.serial);
        }
      }
    })();

    return () => {
      mounted = false;
      unlistenDevices?.();
      unlistenEnded?.();
      unlistenDrop?.();
    };
  }, [connectToSerial, refreshDevices, showToast]);

  const handleToggleAlwaysOnTop = useCallback(async () => {
    const next = !settingsRef.current.alwaysOnTop;
    try {
      await setAlwaysOnTop(next);
      setSettings((prev) => ({ ...prev, alwaysOnTop: next }));
      showToast(next ? "窗口已固定在最前端" : "已取消置顶");
    } catch (err) {
      showToast(String(err));
    }
  }, [showToast]);

  const handleToggleScreenPower = useCallback(async () => {
    const nextOff = !screenOff;
    try {
      await setDisplayPower(!nextOff);
      setScreenOff(nextOff);
      showToast(nextOff ? "已熄屏省电（电脑端正常操作）" : "已点亮手机屏幕");
    } catch (err) {
      showToast(String(err));
    }
  }, [screenOff, showToast]);

  const handleSwitchToWireless = useCallback(async () => {
    const cur = sessionRef.current;
    if (!cur || switchingWifi) return;
    setSwitchingWifi(true);
    showToast("正在开启无线投屏…");
    try {
      const address = await switchToWireless(cur.serial, deviceName);
      const updated = await getSettings();
      setSettings(updated);
      await stopMirror();
      setSession(null);
      await connectToSerial(address);
      showToast(`已切换至无线 (${address})，现在可拔掉数据线`);
    } catch (err) {
      showToast(String(err));
    } finally {
      setSwitchingWifi(false);
    }
  }, [connectToSerial, deviceName, showToast, switchingWifi]);

  const handleConnectWifiAddress = useCallback(
    async (address: string) => {
      setErrorMessage(null);
      try {
        const target = await connectWireless(address);
        const updated = await getSettings();
        setSettings(updated);
        await refreshDevices();
        await connectToSerial(target);
      } catch (err) {
        setErrorMessage(String(err));
      }
    },
    [connectToSerial, refreshDevices]
  );

  const handleScreenshot = useCallback(async () => {
    const api = controlApiRef.current;
    if (!api) return;
    const blob = await api.capturePngBlob();
    if (!blob) {
      showToast("截图失败：尚未收到画面");
      return;
    }

    let copied = false;
    try {
      if (navigator.clipboard && typeof ClipboardItem !== "undefined") {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        copied = true;
      }
    } catch {
      // Clipboard image write may be unavailable in some contexts; still save file
    }

    try {
      const arr = Array.from(new Uint8Array(await blob.arrayBuffer()));
      await saveScreenshot(arr);
      showToast(copied ? "截图已复制并保存至「图片/MirrorGlass」" : "截图已保存至「图片/MirrorGlass」");
    } catch (err) {
      showToast(copied ? "截图已复制到剪贴板" : `保存失败：${String(err)}`);
    }
  }, [showToast]);

  const handleUpdateSettings = useCallback(
    async (next: MirrorSettings, reconnect = false) => {
      try {
        const saved = await updateSettings(next);
        setSettings(saved);
        if (reconnect && sessionRef.current) {
          const serial = sessionRef.current.serial;
          await stopMirror();
          setSession(null);
          await connectToSerial(serial);
          showToast("画质设置已应用");
        }
      } catch (err) {
        showToast(String(err));
      }
    },
    [connectToSerial, showToast]
  );

  // Global keyboard shortcuts when mirroring
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey) return;
      const code = e.code;
      if (code === "KeyT") {
        e.preventDefault();
        void handleToggleAlwaysOnTop();
      } else if (!sessionRef.current) {
        return;
      } else if (code === "KeyO") {
        e.preventDefault();
        void handleToggleScreenPower();
      } else if (code === "KeyH") {
        e.preventDefault();
        controlApiRef.current?.sendKeyClick(ANDROID_KEYCODE.HOME);
      } else if (code === "KeyB") {
        e.preventDefault();
        controlApiRef.current?.sendBack();
      } else if (code === "KeyR") {
        e.preventDefault();
        controlApiRef.current?.sendKeyClick(ANDROID_KEYCODE.APP_SWITCH);
      } else if (code === "KeyS") {
        e.preventDefault();
        void handleScreenshot();
      } else if (code === "KeyW" && !sessionRef.current.serial.includes(":")) {
        e.preventDefault();
        void handleSwitchToWireless();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    handleScreenshot,
    handleSwitchToWireless,
    handleToggleAlwaysOnTop,
    handleToggleScreenPower,
  ]);

  const isWireless = Boolean(session?.serial.includes(":"));

  return (
    <div className="app-root">
      {session ? (
        <div className="mirror-shell">
          <MirrorStage
            wsPort={session.wsPort}
            onDeviceName={setDeviceName}
            onResolution={() => {}}
            onFps={setFps}
            onStatusMessage={showToast}
            onStreamClosed={() => {}}
            onReadyControlApi={(api) => {
              controlApiRef.current = api;
            }}
            onClipboardFromPhone={() => showToast("已同步手机剪贴板")}
          />

          <FloatingCapsules
            deviceName={deviceName}
            isWireless={isWireless}
            fps={fps}
            alwaysOnTop={settings.alwaysOnTop}
            screenOff={screenOff}
            switchingWifi={switchingWifi}
            settings={settings}
            onToggleAlwaysOnTop={() => void handleToggleAlwaysOnTop()}
            onToggleScreenPower={() => void handleToggleScreenPower()}
            onSwitchToWireless={() => void handleSwitchToWireless()}
            onScreenshot={() => void handleScreenshot()}
            onDisconnect={() => void disconnectCurrent()}
            onCloseApp={() => void closeWindow()}
            onUpdateSettings={(next, reconnect) => void handleUpdateSettings(next, reconnect)}
            onBack={() => controlApiRef.current?.sendBack()}
            onHome={() => controlApiRef.current?.sendKeyClick(ANDROID_KEYCODE.HOME)}
            onRecents={() => controlApiRef.current?.sendKeyClick(ANDROID_KEYCODE.APP_SWITCH)}
            onVolumeDown={() => controlApiRef.current?.sendKeyClick(ANDROID_KEYCODE.VOLUME_DOWN)}
            onVolumeUp={() => controlApiRef.current?.sendKeyClick(ANDROID_KEYCODE.VOLUME_UP)}
            onNotifications={() =>
              controlApiRef.current?.sendRaw(encodeEmptyControl(CTRL_EXPAND_NOTIFICATION_PANEL))
            }
            onRotate={() =>
              controlApiRef.current?.sendRaw(encodeEmptyControl(CTRL_ROTATE_DEVICE))
            }
          />

          {dragHovering && (
            <div className="drop-overlay">
              <div className="drop-card">
                <Upload size={26} />
                <strong>松手传输至手机</strong>
                <span>普通文件存至 Download · APK 自动安装</span>
              </div>
            </div>
          )}
        </div>
      ) : (
        <WelcomeView
          devices={devices}
          runtimeStatus={runtimeStatus}
          settings={settings}
          connectingSerial={connectingSerial}
          errorMessage={errorMessage}
          onRefresh={() => void refreshDevices()}
          onConnectDevice={(serial) => void connectToSerial(serial)}
          onConnectWifiAddress={handleConnectWifiAddress}
          onToggleAlwaysOnTop={() => void handleToggleAlwaysOnTop()}
          onToggleAutoConnect={(enabled) =>
            void handleUpdateSettings({ ...settings, autoConnect: enabled }, false)
          }
          onMinimize={() => void minimizeWindow()}
          onClose={() => void closeWindow()}
        />
      )}

      {toast && <div className="toast-pill">{toast}</div>}
    </div>
  );
};
