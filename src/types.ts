export interface SavedWifiDevice {
  address: string;
  name: string;
}

export interface MirrorSettings {
  bitrateMbps: number;
  maxFps: number;
  maxSize: number;
  alwaysOnTop: boolean;
  autoConnect: boolean;
  stayAwake: boolean;
  turnScreenOffOnStart: boolean;
  clipboardSync: boolean;
  audioEnabled: boolean;
  audioVolume: number;
  savedWifiDevices: SavedWifiDevice[];
}

export interface AdbDevice {
  serial: string;
  state: string;
  model: string;
  product: string;
  isWireless: boolean;
}

export interface RuntimeStatus {
  ready: boolean;
  adbPath: string;
  scrcpyServerPath: string;
  missing: string[];
}

export interface MirrorSessionInfo {
  serial: string;
  wsPort: number;
  deviceName: string;
  audioEnabled: boolean;
}

export interface FileTransferSummary {
  installedApks: string[];
  pushedFiles: string[];
  remotePaths: string[];
  errors: string[];
}

export const DEFAULT_SETTINGS: MirrorSettings = {
  bitrateMbps: 12,
  maxFps: 0,
  maxSize: 0,
  alwaysOnTop: false,
  autoConnect: true,
  stayAwake: true,
  turnScreenOffOnStart: false,
  clipboardSync: true,
  audioEnabled: true,
  audioVolume: 100,
  savedWifiDevices: [],
};
