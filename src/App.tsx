import React, { useCallback, useEffect, useRef, useState } from "react";
import { Upload } from "lucide-react";
import { FloatingCapsules } from "./components/FloatingCapsules";
import { MirrorStage, type MirrorControlApi } from "./components/MirrorStage";
import { WelcomeView } from "./components/WelcomeView";
import {
  ANDROID_KEYCODE,
  CTRL_EXPAND_NOTIFICATION_PANEL,
  CTRL_RESET_VIDEO,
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
  pairWireless,
  saveScreenshot,
  setAlwaysOnTop,
  setAudioMuted,
  setAudioVolume,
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
  const [audioMuted, setAudioMutedState] = useState(false);
  const [controlsOpen, setControlsOpen] = useState(false);
  const [switchingWifi, setSwitchingWifi] = useState(false);
  const [dragHovering, setDragHovering] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const controlApiRef = useRef<MirrorControlApi | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const userDisconnectedRef = useRef(false);
  const switchingWifiRef = useRef(false);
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
    }, 2800);
  }, []);

  const refreshDevices = useCallback(async () => {
    try {
      const list = await listDevices();
      setDevices(list);
    } catch (err) {
      setErrorMessage(String(err));
    }
  }, []);

  const connectToSerial = useCallback(async (serial: string) => {
    if (connectingRef.current) return;
    userDisconnectedRef.current = false;
    setErrorMessage(null);
    setConnectingSerial(serial);
    try {
      const info = await startMirror(serial);
      setSession(info);
      setDeviceName(info.deviceName || serial);
      setScreenOff(settingsRef.current.turnScreenOffOnStart);
      setAudioMutedState(false);
      setControlsOpen(false);
      setFps(0);
    } catch (err) {
      setErrorMessage(String(err));
      await unlockWindowAspect();
    } finally {
      setConnectingSerial(null);
    }
  }, []);

  const disconnectCurrent = useCallback(async () => {
    userDisconnectedRef.current = true;
    setControlsOpen(false);
    await stopMirror();
    setSession(null);
    setFps(0);
    setScreenOff(false);
    setAudioMutedState(false);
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

        // Plug-and-play USB auto-connect when idle (NEVER hijack during Wi-Fi switch!)
        if (
          settingsRef.current.autoConnect &&
          !switchingWifiRef.current &&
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
        // Ignore intentional shutdowns during USB -> Wi-Fi transition
        if (switchingWifiRef.current) return;
        if (sessionRef.current && sessionRef.current.serial === payload.serial) {
          setSession(null);
          setControlsOpen(false);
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

  const handleToggleAudioMuted = useCallback(async () => {
    const next = !audioMuted;
    try {
      await setAudioMuted(next);
      setAudioMutedState(next);
      showToast(next ? "已静音电脑端声音" : "已恢复电脑端声音");
    } catch (err) {
      showToast(String(err));
    }
  }, [audioMuted, showToast]);

  const handleChangeAudioVolume = useCallback(async (volume: number) => {
    setSettings((prev) => ({ ...prev, audioVolume: volume }));
    try {
      await setAudioVolume(volume);
    } catch {
      // ignore transient slider errors
    }
  }, []);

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
    if (!cur || switchingWifiRef.current) return;

    switchingWifiRef.current = true;
    userDisconnectedRef.current = true;
    setSwitchingWifi(true);
    setControlsOpen(false);
    showToast("正在识别手机 Wi-Fi 并切换无线连接…");

    try {
      // Backend cleanly stops USB session first, gets wlan0 IP (ignoring 5G/VPN), runs tcpip 5555 & verifies adb connect
      const address = await switchToWireless(cur.serial, deviceName);
      setSession(null);

      const updated = await getSettings();
      setSettings(updated);
      await refreshDevices();

      // Connect explicitly to the verified Wi-Fi TCP address (never back to USB!)
      const info = await startMirror(address);
      setSession(info);
      setDeviceName(info.deviceName || deviceName || address);
      setScreenOff(settingsRef.current.turnScreenOffOnStart);
      setAudioMutedState(false);
      setFps(0);
      userDisconnectedRef.current = false;
      showToast(`已切换至 Wi-Fi 投屏 (${address})，现在可以拔掉数据线`);
    } catch (err) {
      setSession(null);
      await unlockWindowAspect();
      setErrorMessage(String(err));
      showToast(`切换无线失败：${String(err)}`);
      await refreshDevices();
    } finally {
      switchingWifiRef.current = false;
      setSwitchingWifi(false);
    }
  }, [deviceName, refreshDevices, showToast]);

  const handlePairWifiDevice = useCallback(
    async (pairAddress: string, pairingCode: string): Promise<boolean> => {
      setErrorMessage(null);
      try {
        await pairWireless(pairAddress, pairingCode);
        showToast("无线配对成功！请填入手机「无线调试」页面显示的 IP:端口 进行连接");
        return true;
      } catch (err) {
        setErrorMessage(String(err));
        return false;
      }
    },
    [showToast]
  );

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
      // Clipboard write may fail in restricted states; still save PNG file
    }

    try {
      const arr = Array.from(new Uint8Array(await blob.arrayBuffer()));
      await saveScreenshot(arr);
      showToast(copied ? "截图已复制并保存至「图片/MirrorGlass」" : "截图已保存至「图片/MirrorGlass」");
    } catch (err) {
      showToast(copied ? "截图已复制到剪贴板" : `保存失败：${String(err)}`);
    }
  }, [showToast]);

  const handleRefreshVideo = useCallback(() => {
    controlApiRef.current?.sendRaw(encodeEmptyControl(CTRL_RESET_VIDEO));
    showToast("已刷新画面关键帧");
  }, [showToast]);

  const handleUpdateSettings = useCallback(
    async (next: MirrorSettings, reconnect = false) => {
      try {
        const saved = await updateSettings(next);
        setSettings(saved);
        if (reconnect && sessionRef.current) {
          const serial = sessionRef.current.serial;
          switchingWifiRef.current = true;
          try {
            await stopMirror();
            setSession(null);
            await connectToSerial(serial);
            showToast("设置已生效");
          } finally {
            switchingWifiRef.current = false;
          }
        }
      } catch (err) {
        showToast(String(err));
      }
    },
    [connectToSerial, showToast]
  );

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && controlsOpen) {
        setControlsOpen(false);
        return;
      }
      if (!e.altKey) return;
      const code = e.code;
      if (code === "KeyT") {
        e.preventDefault();
        void handleToggleAlwaysOnTop();
      } else if (!sessionRef.current) {
        return;
      } else if (code === "KeyC") {
        e.preventDefault();
        setControlsOpen((v) => !v);
      } else if (code === "KeyM") {
        e.preventDefault();
        void handleToggleAudioMuted();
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
      } else if (code === "F5") {
        e.preventDefault();
        handleRefreshVideo();
      } else if (code === "KeyW" && !sessionRef.current.serial.includes(":")) {
        e.preventDefault();
        void handleSwitchToWireless();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    controlsOpen,
    handleRefreshVideo,
    handleScreenshot,
    handleSwitchToWireless,
    handleToggleAlwaysOnTop,
    handleToggleAudioMuted,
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
            onScreenInteract={() => {
              if (controlsOpen) setControlsOpen(false);
            }}
          />

          <FloatingCapsules
            open={controlsOpen}
            onOpenChange={setControlsOpen}
            deviceName={deviceName}
            isWireless={isWireless}
            fps={fps}
            alwaysOnTop={settings.alwaysOnTop}
            screenOff={screenOff}
            audioMuted={audioMuted}
            switchingWifi={switchingWifi}
            settings={settings}
            onToggleAlwaysOnTop={() => void handleToggleAlwaysOnTop()}
            onToggleAudioMuted={() => void handleToggleAudioMuted()}
            onChangeAudioVolume={(v) => void handleChangeAudioVolume(v)}
            onToggleScreenPower={() => void handleToggleScreenPower()}
            onSwitchToWireless={() => void handleSwitchToWireless()}
            onScreenshot={() => void handleScreenshot()}
            onRefreshVideo={handleRefreshVideo}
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
          onPairWifiDevice={handlePairWifiDevice}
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
