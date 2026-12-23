import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type {
  AdbDevice,
  FileTransferSummary,
  MirrorSessionInfo,
  MirrorSettings,
  RuntimeStatus,
} from "../types";
import { DEFAULT_SETTINGS } from "../types";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function checkRuntimeStatus(): Promise<RuntimeStatus> {
  if (!isTauriRuntime()) {
    return { ready: true, adbPath: "mock", scrcpyServerPath: "mock", missing: [] };
  }
  return invoke<RuntimeStatus>("check_runtime_status");
}

export async function listDevices(): Promise<AdbDevice[]> {
  if (!isTauriRuntime()) return [];
  return invoke<AdbDevice[]>("list_devices");
}

export async function getSettings(): Promise<MirrorSettings> {
  if (!isTauriRuntime()) return DEFAULT_SETTINGS;
  return invoke<MirrorSettings>("get_settings");
}

export async function updateSettings(settings: MirrorSettings): Promise<MirrorSettings> {
  if (!isTauriRuntime()) return settings;
  return invoke<MirrorSettings>("update_settings", { settings });
}

export async function setAlwaysOnTop(alwaysOnTop: boolean): Promise<boolean> {
  if (!isTauriRuntime()) return alwaysOnTop;
  return invoke<boolean>("set_always_on_top", { alwaysOnTop });
}

export async function setAudioMuted(muted: boolean): Promise<boolean> {
  if (!isTauriRuntime()) return muted;
  return invoke<boolean>("set_audio_muted", { muted });
}

export async function setAudioVolume(volume: number): Promise<number> {
  if (!isTauriRuntime()) return volume;
  return invoke<number>("set_audio_volume", { volume });
}

export async function startMirror(serial: string): Promise<MirrorSessionInfo> {
  return invoke<MirrorSessionInfo>("start_mirror", { serial });
}

export async function stopMirror(): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke("stop_mirror");
}

export async function setDisplayPower(on: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke("set_display_power", { on });
}

export async function resetVideoStream(): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke("reset_video_stream");
}

export async function switchToWireless(
  serial: string,
  deviceName?: string
): Promise<string> {
  return invoke<string>("switch_to_wireless", { serial, deviceName });
}

export async function pairWireless(
  pairAddress: string,
  pairingCode: string
): Promise<string> {
  return invoke<string>("pair_wireless", { pairAddress, pairingCode });
}

export async function connectWireless(address: string): Promise<string> {
  return invoke<string>("connect_wireless", { address });
}

export async function disconnectWireless(address: string): Promise<void> {
  return invoke("disconnect_wireless", { address });
}

export async function handleDroppedFiles(paths: string[]): Promise<FileTransferSummary> {
  return invoke<FileTransferSummary>("handle_dropped_files", { paths });
}

export async function saveScreenshot(pngBytes: number[]): Promise<string> {
  return invoke<string>("save_screenshot", { pngBytes });
}

export async function unlockWindowAspect(): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke("unlock_window_aspect");
}

export async function startWindowDragging(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().startDragging();
}

export async function minimizeWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().minimize();
}

export async function closeWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  await getCurrentWindow().close();
}

export async function listenDevicesUpdated(
  cb: (devices: AdbDevice[]) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<AdbDevice[]>("devices-updated", (ev) => cb(ev.payload));
}

export async function listenMirrorEnded(
  cb: (payload: { serial: string; reason: string }) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<{ serial: string; reason: string }>("mirror-ended", (ev) => cb(ev.payload));
}

export async function listenFileDrop(
  onHover: (hovering: boolean) => void,
  onDrop: (paths: string[]) => void
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return getCurrentWindow().onDragDropEvent((event) => {
    const type = event.payload.type;
    if (type === "over" || type === "enter") {
      onHover(true);
    } else if (type === "leave") {
      onHover(false);
    } else if (type === "drop") {
      onHover(false);
      if (event.payload.paths.length > 0) {
        onDrop(event.payload.paths);
      }
    }
  });
}
