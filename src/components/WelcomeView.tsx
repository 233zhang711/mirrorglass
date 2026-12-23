import React, { useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Minus,
  Pin,
  RefreshCw,
  Smartphone,
  Usb,
  Wifi,
  X,
} from "lucide-react";
import type { AdbDevice, MirrorSettings, RuntimeStatus } from "../types";

interface WelcomeViewProps {
  devices: AdbDevice[];
  runtimeStatus: RuntimeStatus | null;
  settings: MirrorSettings;
  connectingSerial: string | null;
  errorMessage: string | null;
  onRefresh: () => void;
  onConnectDevice: (serial: string) => void;
  onConnectWifiAddress: (address: string) => Promise<void>;
  onToggleAlwaysOnTop: () => void;
  onToggleAutoConnect: (enabled: boolean) => void;
  onMinimize: () => void;
  onClose: () => void;
}

export const WelcomeView: React.FC<WelcomeViewProps> = ({
  devices,
  runtimeStatus,
  settings,
  connectingSerial,
  errorMessage,
  onRefresh,
  onConnectDevice,
  onConnectWifiAddress,
  onToggleAlwaysOnTop,
  onToggleAutoConnect,
  onMinimize,
  onClose,
}) => {
  const [wifiInput, setWifiInput] = useState("");
  const [wifiBusy, setWifiBusy] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);

  const handleWifiSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!wifiInput.trim() || wifiBusy) return;
    setWifiBusy(true);
    try {
      await onConnectWifiAddress(wifiInput.trim());
      setWifiInput("");
    } finally {
      setWifiBusy(false);
    }
  };

  return (
    <div className="welcome-shell">
      {/* Minimal Mac-style top drag bar */}
      <div className="welcome-titlebar" data-tauri-drag-region>
        <div className="window-dots">
          <button
            type="button"
            className="mac-dot close"
            onClick={onClose}
            title="关闭"
            aria-label="关闭窗口"
          >
            <X size={8} />
          </button>
          <button
            type="button"
            className="mac-dot minimize"
            onClick={onMinimize}
            title="最小化"
            aria-label="最小化窗口"
          >
            <Minus size={8} />
          </button>
        </div>

        <span className="titlebar-brand" data-tauri-drag-region>
          MirrorGlass
        </span>

        <div className="titlebar-right">
          <button
            type="button"
            className={`icon-btn small ${settings.alwaysOnTop ? "active-blue" : ""}`}
            onClick={onToggleAlwaysOnTop}
            title={settings.alwaysOnTop ? "取消置顶" : "窗口置顶"}
          >
            <Pin size={13} />
          </button>
          <button
            type="button"
            className="icon-btn small"
            onClick={onRefresh}
            title="刷新设备"
          >
            <RefreshCw size={13} />
          </button>
        </div>
      </div>

      <div className="welcome-content">
        {/* Hero */}
        <div className="welcome-hero">
          <div className="hero-icon">
            <Smartphone size={28} strokeWidth={1.6} />
          </div>
          <h1>连接你的 Android</h1>
          <p className="hero-sub">插上数据线即自动映射，纯屏极简 · 硬件低延迟</p>
        </div>

        {runtimeStatus && !runtimeStatus.ready && (
          <div className="alert-card warning">
            <AlertTriangle size={15} />
            <div>
              <strong>缺少运行组件：{runtimeStatus.missing.join(", ")}</strong>
              <p>请从 GitHub Release 下载完整安装包或便携版压缩包。</p>
            </div>
          </div>
        )}

        {errorMessage && (
          <div className="alert-card error">
            <AlertTriangle size={15} />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* Live Detected Devices */}
        <div className="section-block">
          <div className="section-head">
            <span>已发现设备</span>
            <label className="mini-switch">
              <input
                type="checkbox"
                checked={settings.autoConnect}
                onChange={(e) => onToggleAutoConnect(e.target.checked)}
              />
              <span>即插即连</span>
            </label>
          </div>

          {devices.length === 0 ? (
            <div className="empty-device-card">
              <div className="pulse-ring" />
              <span>等待 USB 或无线设备接入…</span>
            </div>
          ) : (
            <div className="device-list">
              {devices.map((dev) => {
                const isConnecting = connectingSerial === dev.serial;
                const isUnauthorized = dev.state === "unauthorized";
                const isOffline = dev.state === "offline";
                const canMirror = dev.state === "device";
                return (
                  <button
                    key={dev.serial}
                    type="button"
                    className={`device-card ${canMirror ? "" : "muted"}`}
                    disabled={!canMirror || Boolean(connectingSerial)}
                    onClick={() => onConnectDevice(dev.serial)}
                  >
                    <div className="device-icon-badge">
                      {dev.isWireless ? <Wifi size={16} /> : <Usb size={16} />}
                    </div>
                    <div className="device-info">
                      <div className="device-name">{dev.model}</div>
                      <div className="device-meta">
                        {isUnauthorized
                          ? "请在手机屏幕上点击「允许 USB 调试」"
                          : isOffline
                          ? "设备离线，请重新插拔数据线"
                          : dev.isWireless
                          ? `无线 · ${dev.serial}`
                          : `USB · ${dev.serial}`}
                      </div>
                    </div>
                    <span className="device-action-pill">
                      {isConnecting ? "连接中…" : canMirror ? "投屏" : dev.state}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Manual / Saved Wireless Connect */}
        <div className="section-block">
          <div className="section-head">
            <span>无线连接</span>
          </div>
          <form className="wifi-form" onSubmit={handleWifiSubmit}>
            <input
              type="text"
              placeholder="输入手机 IP，如 192.168.1.50"
              value={wifiInput}
              onChange={(e) => setWifiInput(e.target.value)}
            />
            <button type="submit" disabled={wifiBusy || !wifiInput.trim()}>
              {wifiBusy ? "连接…" : "连接"}
            </button>
          </form>

          {settings.savedWifiDevices.length > 0 && (
            <div className="saved-wifi-chips">
              {settings.savedWifiDevices.slice(0, 4).map((d) => (
                <button
                  key={d.address}
                  type="button"
                  className="wifi-chip"
                  disabled={wifiBusy}
                  onClick={() => void onConnectWifiAddress(d.address)}
                >
                  <Wifi size={11} />
                  <span>{d.name !== d.address ? d.name : d.address}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Collapsible 3-step USB debugging hint */}
        <div className="guide-block">
          <button
            type="button"
            className="guide-toggle"
            onClick={() => setGuideOpen((v) => !v)}
          >
            <span>首次连接？如何开启 USB 调试</span>
            {guideOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          {guideOpen && (
            <ol className="guide-steps">
              <li>
                打开手机 <strong>设置 → 关于手机</strong>，连续点击「版本号 / 系统版本」7 次开启开发者模式。
              </li>
              <li>
                进入 <strong>开发者选项</strong>，打开 <strong>USB 调试</strong>（小米/OPPO 机型请同时开启「USB 调试（安全设置）」以允许键鼠触控）。
              </li>
              <li>用数据线连接电脑并在手机弹窗中勾选「一律允许」即可秒连；连上后可随时一键切无线。</li>
            </ol>
          )}
        </div>
      </div>
    </div>
  );
};
