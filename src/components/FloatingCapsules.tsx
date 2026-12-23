import React, { useRef, useState } from "react";
import {
  ArrowLeft,
  Bell,
  Camera,
  ChevronUp,
  Circle,
  LogOut,
  Moon,
  Pin,
  RefreshCw,
  RotateCw,
  Settings,
  SlidersHorizontal,
  Square,
  Sun,
  Usb,
  Volume1,
  Volume2,
  VolumeX,
  Wifi,
  X,
} from "lucide-react";
import { startWindowDragging } from "../lib/tauriBridge";
import type { MirrorSettings } from "../types";

interface FloatingCapsulesProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  deviceName: string;
  isWireless: boolean;
  fps: number;
  alwaysOnTop: boolean;
  screenOff: boolean;
  audioMuted: boolean;
  switchingWifi: boolean;
  settings: MirrorSettings;
  onToggleAlwaysOnTop: () => void;
  onToggleAudioMuted: () => void;
  onChangeAudioVolume: (volume: number) => void;
  onToggleScreenPower: () => void;
  onSwitchToWireless: () => void;
  onScreenshot: () => void;
  onRefreshVideo: () => void;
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

/**
 * 100% Non-Blocking Mac-style Dynamic-Island Micro-Grabber + Click-to-Toggle Glass Drawer.
 *
 * - Never blocks top-left/top-right app buttons or bottom navigation bars!
 * - Entire overlay wrapper uses `pointer-events: none`; only the tiny top-center notch
 *   (or the drawer while explicitly opened) accepts pointer input.
 * - Drag the micro-grabber to move the window; click it (or press Alt+C) to toggle controls.
 */
export const FloatingCapsules: React.FC<FloatingCapsulesProps> = ({
  open,
  onOpenChange,
  deviceName,
  isWireless,
  fps,
  alwaysOnTop,
  screenOff,
  audioMuted,
  switchingWifi,
  settings,
  onToggleAlwaysOnTop,
  onToggleAudioMuted,
  onChangeAudioVolume,
  onToggleScreenPower,
  onSwitchToWireless,
  onScreenshot,
  onRefreshVideo,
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
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [videoSettingsDirty, setVideoSettingsDirty] = useState(false);

  const grabStartRef = useRef<{ x: number; y: number; dragged: boolean } | null>(null);

  const handleGrabPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    grabStartRef.current = { x: e.clientX, y: e.clientY, dragged: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleGrabPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const start = grabStartRef.current;
    if (!start || start.dragged) return;
    if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 4) {
      start.dragged = true;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      void startWindowDragging();
    }
  };

  const handleGrabPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const start = grabStartRef.current;
    grabStartRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (start && !start.dragged) {
      const next = !open;
      onOpenChange(next);
      if (!next) setSettingsOpen(false);
    }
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
    <div className="notch-overlay-root">
      {/* Subtle 52x6px Dynamic-Island micro-grabber centered at top status bar */}
      {!open && (
        <button
          type="button"
          className="micro-grabber"
          onPointerDown={handleGrabPointerDown}
          onPointerMove={handleGrabPointerMove}
          onPointerUp={handleGrabPointerUp}
          onPointerCancel={() => {
            grabStartRef.current = null;
          }}
          title="单击展开控制栏 (Alt+C) · 按住拖动窗口"
          aria-label="展开控制栏或拖动窗口"
        >
          <span className="micro-grabber-bar" />
        </button>
      )}

      {/* Expanded compact Mac frosted-glass control drawer (both window & nav controls in one clean place) */}
      {open && (
        <div className="glass-drawer">
          <div className="drawer-row">
            <div
              className="capsule-drag"
              data-tauri-drag-region
              title="按住拖动窗口（或 Alt + 拖动画面任意处）"
            >
              <span className={`live-dot ${isWireless ? "wifi" : ""}`} />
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

              {settings.audioEnabled && (
                <button
                  type="button"
                  className={`icon-btn ${audioMuted ? "active-amber" : "active-green"}`}
                  onClick={onToggleAudioMuted}
                  title={audioMuted ? "取消静音 (Alt+M)" : "静音电脑声音 (Alt+M)"}
                >
                  {audioMuted ? <VolumeX size={14} /> : <Volume2 size={14} />}
                </button>
              )}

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
                  title="一键切至 Wi-Fi 无线投屏 (Alt+W)"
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
                title="画质、声音与偏好设置"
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

          {/* Compact Android Navigation Strip inside the SAME top drawer (zero bottom screen obstruction!) */}
          <div className="drawer-nav-row">
            <button type="button" className="nav-chip" onClick={onBack} title="返回（鼠标右键 / Alt+B）">
              <ArrowLeft size={13} />
            </button>
            <button type="button" className="nav-chip" onClick={onHome} title="主屏幕（鼠标中键 / Alt+H）">
              <Circle size={12} />
            </button>
            <button type="button" className="nav-chip" onClick={onRecents} title="最近任务 (Alt+R)">
              <Square size={11} />
            </button>
            <span className="capsule-divider" />
            <button type="button" className="nav-chip" onClick={onVolumeDown} title="手机音量 -">
              <Volume1 size={13} />
            </button>
            <button type="button" className="nav-chip" onClick={onVolumeUp} title="手机音量 +">
              <Volume2 size={13} />
            </button>
            <span className="capsule-divider" />
            <button type="button" className="nav-chip" onClick={onNotifications} title="下拉通知栏">
              <Bell size={12} />
            </button>
            <button type="button" className="nav-chip" onClick={onRotate} title="旋转屏幕">
              <RotateCw size={12} />
            </button>
            <button type="button" className="nav-chip" onClick={onRefreshVideo} title="刷新画面关键帧 (Alt+F5)">
              <RefreshCw size={12} />
            </button>
            <span className="capsule-divider" />
            <button
              type="button"
              className="nav-chip collapse-btn"
              onClick={() => {
                setSettingsOpen(false);
                onOpenChange(false);
              }}
              title="收起控制栏 (Alt+C / 点击画面任意处)"
            >
              <ChevronUp size={14} />
            </button>
          </div>
        </div>
      )}

      {/* Floating Quick Settings Glass Popover */}
      {open && settingsOpen && (
        <div className="glass-popover">
          <div className="popover-header">
            <span className="popover-title">
              <SlidersHorizontal size={13} />
              画质、声音与体验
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
              <span>电脑播放声音音量</span>
              <span className="setting-val">{settings.audioVolume}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              value={settings.audioVolume}
              disabled={!settings.audioEnabled}
              onChange={(e) => onChangeAudioVolume(Number(e.target.value))}
              className="volume-slider"
            />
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
              <span>声音转发到电脑 (Android 11+)</span>
              <input
                type="checkbox"
                checked={settings.audioEnabled}
                onChange={(e) => changeVideoSetting("audioEnabled", e.target.checked)}
              />
            </label>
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
              应用设置并无缝重连
            </button>
          )}
        </div>
      )}
    </div>
  );
};
