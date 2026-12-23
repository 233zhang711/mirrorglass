import React, { useState } from "react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  KeyRound,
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
  onPairWifiDevice: (pairAddress: string, pairingCode: string) => Promise<boolean>;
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
  onPairWifiDevice,
  onToggleAlwaysOnTop,
  onToggleAutoConnect,
  onMinimize,
  onClose,
}) => {
  const [wifiInput, setWifiInput] = useState("");
  const [wifiBusy, setWifiBusy] = useState(false);

  const [pairOpen, setPairOpen] = useState(false);
  const [pairAddr, setPairAddr] = useState("");
  const [pairCode, setPairCode] = useState("");
  const [pairBusy, setPairBusy] = useState(false);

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

  const handlePairSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pairAddr.trim() || !pairCode.trim() || pairBusy) return;
    setPairBusy(true);
    try {
      const ok = await onPairWifiDevice(pairAddr.trim(), pairCode.trim());
      if (ok) {
        // Pre-fill the IP prefix into the connect input so user just types the wireless port
        const ipPart = pairAddr.trim().split(":")[0];
        if (ipPart && !wifiInput) {
          setWifiInput(`${ipPart}:`);
        }
        setPairCode("");
        setPairOpen(false);
      }
    } finally {
      setPairBusy(false);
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
          <p className="hero-sub">纯屏无遮挡 · 硬件低延迟 · 电脑同步出声</p>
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
                          ? "设备离线，请重新插拔数据线或重连无线"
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

        {/* Wireless Connect + Android 11+ Native Pairing (Zero-Cable!) */}
        <div className="section-block">
          <div className="section-head">
            <span>Wi-Fi 无线连接（免数据线）</span>
            <button
              type="button"
              className="text-link-btn"
              onClick={() => setPairOpen((v) => !v)}
            >
              <KeyRound size={11} />
              <span>{pairOpen ? "收起配对" : "首次无线配对"}</span>
            </button>
          </div>

          {pairOpen && (
            <form className="pair-card" onSubmit={handlePairSubmit}>
              <div className="pair-hint">
                手机进入「开发者选项 → 无线调试 → 使用配对码配对设备」查看：
              </div>
              <div className="pair-inputs">
                <input
                  type="text"
                  placeholder="配对 IP:端口 (如 192.168.1.5:37123)"
                  value={pairAddr}
                  onChange={(e) => setPairAddr(e.target.value)}
                />
                <input
                  type="text"
                  placeholder="6 位配对码"
                  value={pairCode}
                  onChange={(e) => setPairCode(e.target.value)}
                />
              </div>
              <button
                type="submit"
                className="pair-submit-btn"
                disabled={pairBusy || !pairAddr.trim() || !pairCode.trim()}
              >
                {pairBusy ? "正在配对…" : "完成无线配对"}
              </button>
            </form>
          )}

          <form className="wifi-form" onSubmit={handleWifiSubmit}>
            <input
              type="text"
              placeholder="输入 IP:端口（如 192.168.1.5:41235 或 192.168.1.5）"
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

        {/* Collapsible 3-step USB & Wi-Fi guide */}
        <div className="guide-block">
          <button
            type="button"
            className="guide-toggle"
            onClick={() => setGuideOpen((v) => !v)}
          >
            <span>首次连接 / 拔掉 USB 断连说明</span>
            {guideOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          {guideOpen && (
            <ol className="guide-steps">
              <li>
                <strong>开启调试</strong>：设置 → 关于手机，连点「版本号」7 次 → 进入开发者选项开启 <strong>USB 调试</strong>（小米/OPPO 请同时开「USB 调试（安全设置）」）。
              </li>
              <li>
                <strong>纯无线推荐（永不因拔线断连）</strong>：直接打开手机开发者选项里的 <strong>无线调试</strong>，点击上方「首次无线配对」输入配对码，之后直接输入「IP 地址和端口」即可全程无线连接。
              </li>
              <li>
                <strong>插线切无线防断连</strong>：若使用 USB 一键切无线，小米/华为/荣耀机型请开启「仅充电模式下允许 ADB 调试」，否则拔掉数据线时系统会重置 5555 端口。
              </li>
            </ol>
          )}
        </div>
      </div>
    </div>
  );
};
