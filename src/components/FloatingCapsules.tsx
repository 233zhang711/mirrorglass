import React, { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Bell,
  Camera,
  Circle,
  LogOut,
  Moon,
  Pin,
  RotateCw,
  Settings,
  SlidersHorizontal,
  Square,
  Sun,
  Usb,
  Volume1,
  Volume2,
  Wifi,
  X,
} from "lucide-react";
import type { MirrorSettings } from "../types";

interface FloatingCapsulesProps {
  deviceName: string;
  isWireless: boolean;
  fps: number;
  alwaysOnTop: boolean;
  screenOff: boolean;
  switchingWifi: boolean;
  settings: MirrorSettings;
  onToggleAlwaysOnTop: () => void;
  onToggleScreenPower: () => void;
  onSwitchToWireless: () => void;
  onScreenshot: () => void;
  onDisconnect: () => void;
  onCloseApp: () => void;
  onUpdateSettings: (next: MirrorSettings, reconnect?: boolean) => void;
  onBack: () => void;
  onHome: () => void;
  onRecents: () => void;
  onVolumeDown: () => void;
  onVolumeUp: () => void;
  onNotifications: () => void;
  onRotate: () => void;
}

export const FloatingCapsules: React.FC<FloatingCapsulesProps> = ({
  deviceName,
  isWireless,
  fps,
  alwaysOnTop,
  screenOff,
  switchingWifi,
  settings,
  onToggleAlwaysOnTop,
  onToggleScreenPower,
  onSwitchToWireless,
  onScreenshot,
  onDisconnect,
  onCloseApp,
  onUpdateSettings,
  onBack,
  onHome,
  onRecents,
  onVolumeDown,
  onVolumeUp,
  onNotifications,
  onRotate,
}) => {
  const [topVisible, setTopVisible] = useState(false);
  const [bottomVisible, setBottomVisible] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [videoSettingsDirty, setVideoSettingsDirty] = useState(false);

  const topTimerRef = useRef<number | null>(null);
  const bottomTimerRef = useRef<number | null>(null);

  // Brief subtle greeting reveal on connect so user knows hover controls exist, then fade into pure screen
  useEffect(() => {
    setTopVisible(true);
    const id = window.setTimeout(() => {
      setTopVisible(false);
    }, 1800);
    return () => window.clearTimeout(id);
  }, []);

  const showTop = () => {
    if (topTimerRef.current !== null) {
      window.clearTimeout(topTimerRef.current);
      topTimerRef.current = null;
    }
    setTopVisible(true);
  };

  const scheduleHideTop = () => {
    if (settingsOpen) return;
    if (topTimerRef.current !== null) window.clearTimeout(topTimerRef.current);
    topTimerRef.current = window.setTimeout(() => {
      setTopVisible(false);
    }, 450);
  };

  const showBottom = () => {
    if (bottomTimerRef.current !== null) {
      window.clearTimeout(bottomTimerRef.current);
      bottomTimerRef.current = null;
    }
    setBottomVisible(true);
  };

  const scheduleHideBottom = () => {
    if (bottomTimerRef.current !== null) window.clearTimeout(bottomTimerRef.current);
    bottomTimerRef.current = window.setTimeout(() => {
      setBottomVisible(false);
    }, 450);
  };

  const changeVideoSetting = <K extends keyof MirrorSettings>(
    key: K,
    value: MirrorSettings[K]
  ) => {
    setVideoSettingsDirty(true);
    onUpdateSettings({ ...settings, [key]: value }, false);
  };

  const changeInstantSetting = <K extends keyof MirrorSettings>(
    key: K,
    value: MirrorSettings[K]
  ) => {
    onUpdateSettings({ ...settings, [key]: value }, false);
  };

  return (
    <>
      {/* Top hover hotzone */}
      <div
        className="hover-zone hover-zone-top"
        onMouseEnter={showTop}
        onMouseLeave={scheduleHideTop}
      >
        <div
          className={`glass-capsule top-capsule ${topVisible || settingsOpen ? "visible" : ""}`}
        >
          <div className="capsule-drag" data-tauri-drag-region title="按住拖动窗口（或 Alt + 拖动画面）">
            <span className="live-dot" />
            <span className="device-label" data-tauri-drag-region>
              {deviceName || "Android"}
            </span>
            <span className="meta-pill" data-tauri-drag-region>
              {isWireless ? <Wifi size={10} /> : <Usb size={10} />}
              {fps > 0 ? `${fps}` : isWireless ? "Wi-Fi" : "USB"}
            </span>
          </div>

          <div className="capsule-actions">
            <button
              type="button"
              className={`icon-btn ${alwaysOnTop ? "active-blue" : ""}`}
              onClick={onToggleAlwaysOnTop}
              title={alwaysOnTop ? "取消置顶 (Alt+T)" : "固定在最前端 (Alt+T)"}
            >
              <Pin size={14} />
            </button>

            <button
              type="button"
              className={`icon-btn ${screenOff ? "active-amber" : ""}`}
              onClick={onToggleScreenPower}
              title={screenOff ? "点亮手机屏幕 (Alt+O)" : "熄屏投屏省电 (Alt+O)"}
            >
              {screenOff ? <Sun size={14} /> : <Moon size={14} />}
            </button>

            {!isWireless && (
              <button
                type="button"
                className={`icon-btn ${switchingWifi ? "spinning" : ""}`}
                onClick={onSwitchToWireless}
                disabled={switchingWifi}
                title="一键切换为 Wi-Fi 无线投屏 (Alt+W)"
              >
                <Wifi size={14} />
              </button>
            )}

            <button
              type="button"
              className="icon-btn"
              onClick={onScreenshot}
              title="截图并复制到剪贴板 (Alt+S)"
            >
              <Camera size={14} />
            </button>

            <button
              type="button"
              className={`icon-btn ${settingsOpen ? "active-neutral" : ""}`}
              onClick={() => setSettingsOpen((v) => !v)}
              title="画质与偏好设置"
            >
              <Settings size={14} />
            </button>

            <button
              type="button"
              className="icon-btn"
              onClick={onDisconnect}
              title="断开并返回设备列表"
            >
              <LogOut size={14} />
            </button>

            <button
              type="button"
              className="icon-btn danger"
              onClick={onCloseApp}
              title="关闭窗口"
            >
              <X size={14} />
            </button>
          </div>
        </div>

        {/* Floating Quick Settings Glass Popover */}
        {settingsOpen && (
          <div
            className="glass-popover"
            onMouseEnter={showTop}
            onMouseLeave={scheduleHideTop}
          >
            <div className="popover-header">
              <span className="popover-title">
                <SlidersHorizontal size={13} />
                画质与体验
              </span>
              <button
                type="button"
                className="icon-btn small"
                onClick={() => setSettingsOpen(false)}
              >
                <X size={13} />
              </button>
            </div>

            <div className="setting-group">
              <div className="setting-label">
                <span>视频码率</span>
                <span className="setting-val">{settings.bitrateMbps} Mbps</span>
              </div>
              <div className="segmented">
                {[8, 12, 16, 24].map((v) => (
                  <button
                    key={v}
                    type="button"
                    className={settings.bitrateMbps === v ? "selected" : ""}
                    onClick={() => changeVideoSetting("bitrateMbps", v)}
                  >
                    {v}M
                  </button>
                ))}
              </div>
            </div>

            <div className="setting-group">
              <div className="setting-label">
                <span>帧率上限</span>
                <span className="setting-val">
                  {settings.maxFps === 0 ? "原生高刷" : `${settings.maxFps} FPS`}
                </span>
              </div>
              <div className="segmented">
                {[
                  { label: "原生", value: 0 },
                  { label: "60", value: 60 },
                  { label: "120", value: 120 },
                ].map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    className={settings.maxFps === opt.value ? "selected" : ""}
                    onClick={() => changeVideoSetting("maxFps", opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="setting-group">
              <div className="setting-label">
                <span>分辨率上限</span>
                <span className="setting-val">
                  {settings.maxSize === 0 ? "原画" : `${settings.maxSize}p`}
                </span>
              </div>
              <div className="segmented">
                {[
                  { label: "原画", value: 0 },
                  { label: "1920", value: 1920 },
                  { label: "1280", value: 1280 },
                ].map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    className={settings.maxSize === opt.value ? "selected" : ""}
                    onClick={() => changeVideoSetting("maxSize", opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="setting-toggles">
              <label className="toggle-row">
                <span>USB 插入自动投屏</span>
                <input
                  type="checkbox"
                  checked={settings.autoConnect}
                  onChange={(e) => changeInstantSetting("autoConnect", e.target.checked)}
                />
              </label>
              <label className="toggle-row">
                <span>双向剪贴板同步</span>
                <input
                  type="checkbox"
                  checked={settings.clipboardSync}
                  onChange={(e) => changeVideoSetting("clipboardSync", e.target.checked)}
                />
              </label>
              <label className="toggle-row">
                <span>连接时保持不休眠</span>
                <input
                  type="checkbox"
                  checked={settings.stayAwake}
                  onChange={(e) => changeVideoSetting("stayAwake", e.target.checked)}
                />
              </label>
              <label className="toggle-row">
                <span>投屏启动自动熄屏</span>
                <input
                  type="checkbox"
                  checked={settings.turnScreenOffOnStart}
                  onChange={(e) => changeInstantSetting("turnScreenOffOnStart", e.target.checked)}
                />
              </label>
            </div>

            {videoSettingsDirty && (
              <button
                type="button"
                className="primary-apply-btn"
                onClick={() => {
                  setVideoSettingsDirty(false);
                  setSettingsOpen(false);
                  onUpdateSettings(settings, true);
                }}
              >
                应用画质并无缝重连
              </button>
            )}
          </div>
        )}
      </div>

      {/* Bottom hover hotzone */}
      <div
        className="hover-zone hover-zone-bottom"
        onMouseEnter={showBottom}
        onMouseLeave={scheduleHideBottom}
      >
        <div className={`glass-capsule bottom-capsule ${bottomVisible ? "visible" : ""}`}>
          <button type="button" className="icon-btn" onClick={onBack} title="返回（鼠标右键 / Alt+B）">
            <ArrowLeft size={15} />
          </button>
          <button type="button" className="icon-btn" onClick={onHome} title="主屏幕（鼠标中键 / Alt+H）">
            <Circle size={14} />
          </button>
          <button type="button" className="icon-btn" onClick={onRecents} title="最近任务 (Alt+R)">
            <Square size={13} />
          </button>

          <span className="capsule-divider" />

          <button type="button" className="icon-btn" onClick={onVolumeDown} title="音量 -">
            <Volume1 size={15} />
          </button>
          <button type="button" className="icon-btn" onClick={onVolumeUp} title="音量 +">
            <Volume2 size={15} />
          </button>

          <span className="capsule-divider" />

          <button type="button" className="icon-btn" onClick={onNotifications} title="下拉通知栏">
            <Bell size={14} />
          </button>
          <button type="button" className="icon-btn" onClick={onRotate} title="旋转屏幕">
            <RotateCw size={14} />
          </button>
        </div>
      </div>
    </>
  );
};
