pub mod adb;
pub mod audio;
pub mod config;
pub mod scrcpy_protocol;
pub mod session;
pub mod win32_window;

use adb::{AdbDevice, FileTransferSummary, RuntimePaths, RuntimeStatus};
use config::MirrorSettings;
use scrcpy_protocol::{encode_reset_video, encode_scan_file, encode_set_display_power};
use session::{ActiveSession, AudioCommand, MirrorSessionInfo};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::Mutex;

struct AppState {
    runtime: RuntimePaths,
    settings: Mutex<MirrorSettings>,
    active_session: Mutex<Option<ActiveSession>>,
}

#[tauri::command]
fn check_runtime_status(state: State<'_, Arc<AppState>>) -> RuntimeStatus {
    adb::check_runtime_status(&state.runtime)
}

#[tauri::command]
async fn list_devices(state: State<'_, Arc<AppState>>) -> Result<Vec<AdbDevice>, String> {
    adb::list_devices(&state.runtime.adb_path).await
}

#[tauri::command]
async fn get_settings(state: State<'_, Arc<AppState>>) -> Result<MirrorSettings, String> {
    Ok(state.settings.lock().await.clone())
}

#[tauri::command]
async fn update_settings(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    settings: MirrorSettings,
) -> Result<MirrorSettings, String> {
    let sanitized = settings.sanitized();
    config::save_settings(&sanitized)?;
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_always_on_top(sanitized.always_on_top);
    }
    if let Some(active) = state.active_session.lock().await.as_ref() {
        if let Some(tx) = &active.audio_cmd_tx {
            let _ = tx.send(AudioCommand::SetVolume(sanitized.audio_volume));
        }
    }
    let mut guard = state.settings.lock().await;
    *guard = sanitized.clone();
    Ok(sanitized)
}

#[tauri::command]
async fn set_always_on_top(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    always_on_top: bool,
) -> Result<bool, String> {
    if let Some(window) = app.get_webview_window("main") {
        window
            .set_always_on_top(always_on_top)
            .map_err(|e| format!("设置窗口置顶失败: {e}"))?;
    }
    let mut guard = state.settings.lock().await;
    guard.always_on_top = always_on_top;
    let _ = config::save_settings(&guard);
    Ok(always_on_top)
}

#[tauri::command]
async fn set_audio_muted(
    state: State<'_, Arc<AppState>>,
    muted: bool,
) -> Result<bool, String> {
    let guard = state.active_session.lock().await;
    if let Some(active) = guard.as_ref() {
        if let Some(tx) = &active.audio_cmd_tx {
            let _ = tx.send(AudioCommand::SetMuted(muted));
        }
    }
    Ok(muted)
}

#[tauri::command]
async fn set_audio_volume(
    state: State<'_, Arc<AppState>>,
    volume: u32,
) -> Result<u32, String> {
    let clamped = volume.min(100);
    {
        let guard = state.active_session.lock().await;
        if let Some(active) = guard.as_ref() {
            if let Some(tx) = &active.audio_cmd_tx {
                let _ = tx.send(AudioCommand::SetVolume(clamped));
            }
        }
    }
    let mut s = state.settings.lock().await;
    s.audio_volume = clamped;
    let _ = config::save_settings(&s);
    Ok(clamped)
}

#[tauri::command]
async fn start_mirror(
    app: AppHandle,
    state: State<'_, Arc<AppState>>,
    serial: String,
) -> Result<MirrorSessionInfo, String> {
    if let Some(prev) = state.active_session.lock().await.take() {
        prev.shutdown().await;
    }

    let settings = state.settings.lock().await.clone();
    let (active, info) =
        session::start_mirror_session(app, state.runtime.clone(), serial, settings).await?;

    if info.serial.contains(':') {
        let mut s = state.settings.lock().await;
        s.remember_wifi_device(info.serial.clone(), info.device_name.clone());
        let _ = config::save_settings(&s);
    }

    *state.active_session.lock().await = Some(active);
    Ok(info)
}

#[tauri::command]
async fn stop_mirror(state: State<'_, Arc<AppState>>) -> Result<(), String> {
    win32_window::clear_locked_aspect_ratio();
    if let Some(prev) = state.active_session.lock().await.take() {
        prev.shutdown().await;
    }
    Ok(())
}

#[tauri::command]
async fn set_display_power(
    state: State<'_, Arc<AppState>>,
    on: bool,
) -> Result<(), String> {
    let guard = state.active_session.lock().await;
    let Some(active) = guard.as_ref() else {
        return Err("当前没有正在进行的投屏会话".to_string());
    };
    active
        .control_tx
        .send(encode_set_display_power(on))
        .map_err(|_| "控制通道已关闭".to_string())
}

#[tauri::command]
async fn reset_video_stream(state: State<'_, Arc<AppState>>) -> Result<(), String> {
    let guard = state.active_session.lock().await;
    let Some(active) = guard.as_ref() else {
        return Err("当前没有正在进行的投屏会话".to_string());
    };
    active
        .control_tx
        .send(encode_reset_video())
        .map_err(|_| "控制通道已关闭".to_string())
}

#[tauri::command]
async fn switch_to_wireless(
    state: State<'_, Arc<AppState>>,
    serial: String,
    device_name: Option<String>,
) -> Result<String, String> {
    // Gracefully stop the active USB session BEFORE running `adb tcpip 5555`
    // so adbd restarting cannot race with an active USB session.
    if let Some(prev) = state.active_session.lock().await.take() {
        prev.shutdown().await;
    }

    let address = adb::switch_to_wireless(&state.runtime.adb_path, &serial).await?;
    let mut s = state.settings.lock().await;
    s.remember_wifi_device(
        address.clone(),
        device_name.unwrap_or_else(|| address.clone()),
    );
    let _ = config::save_settings(&s);
    Ok(address)
}

#[tauri::command]
async fn pair_wireless(
    state: State<'_, Arc<AppState>>,
    pair_address: String,
    pairing_code: String,
) -> Result<String, String> {
    adb::pair_wireless(&state.runtime.adb_path, &pair_address, &pairing_code).await
}

#[tauri::command]
async fn connect_wireless(
    state: State<'_, Arc<AppState>>,
    address: String,
) -> Result<String, String> {
    let target = adb::connect_wireless(&state.runtime.adb_path, &address).await?;
    let mut s = state.settings.lock().await;
    s.remember_wifi_device(target.clone(), target.clone());
    let _ = config::save_settings(&s);
    Ok(target)
}

#[tauri::command]
async fn disconnect_wireless(
    state: State<'_, Arc<AppState>>,
    address: String,
) -> Result<(), String> {
    adb::disconnect_wireless(&state.runtime.adb_path, &address).await
}

#[tauri::command]
async fn handle_dropped_files(
    state: State<'_, Arc<AppState>>,
    paths: Vec<String>,
) -> Result<FileTransferSummary, String> {
    let (serial, control_tx) = {
        let guard = state.active_session.lock().await;
        let Some(active) = guard.as_ref() else {
            return Err("请先连接手机再拖入文件".to_string());
        };
        (active.serial.clone(), active.control_tx.clone())
    };

    let summary = adb::install_or_push_files(&state.runtime.adb_path, &serial, paths).await;
    for remote in &summary.remote_paths {
        let _ = control_tx.send(encode_scan_file(remote));
    }
    Ok(summary)
}

#[tauri::command]
async fn save_screenshot(png_bytes: Vec<u8>) -> Result<String, String> {
    let base_dir = dirs::picture_dir()
        .or_else(dirs::desktop_dir)
        .ok_or_else(|| "无法找到系统图片目录".to_string())?;
    let dir = base_dir.join("MirrorGlass");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建截图目录失败: {e}"))?;

    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    let file_path = dir.join(format!("MirrorGlass_{ts}.png"));
    std::fs::write(&file_path, png_bytes).map_err(|e| format!("保存截图失败: {e}"))?;
    Ok(file_path.to_string_lossy().into_owned())
}

#[tauri::command]
fn unlock_window_aspect() {
    win32_window::clear_locked_aspect_ratio();
}

/// Instant, zero-CPU USB/Wi-Fi device monitor via ADB server `host:track-devices` protocol.
fn spawn_device_tracker(app: AppHandle, state: Arc<AppState>) {
    tauri::async_runtime::spawn(async move {
        let adb_path = state.runtime.adb_path.clone();
        adb::ensure_server_started(&adb_path).await;

        let mut last_emitted: Option<Vec<AdbDevice>> = None;

        loop {
            if let Ok(devices) = adb::list_devices(&adb_path).await {
                if last_emitted.as_ref() != Some(&devices) {
                    last_emitted = Some(devices.clone());
                    let _ = app.emit("devices-updated", &devices);
                }
            }

            match TcpStream::connect("127.0.0.1:5037").await {
                Ok(mut stream) => {
                    if stream.write_all(b"0012host:track-devices").await.is_ok() {
                        let mut status = [0u8; 4];
                        if stream.read_exact(&mut status).await.is_ok() && &status == b"OKAY" {
                            loop {
                                let mut len_hex = [0u8; 4];
                                if stream.read_exact(&mut len_hex).await.is_err() {
                                    break;
                                }
                                let Ok(len_str) = std::str::from_utf8(&len_hex) else {
                                    break;
                                };
                                let Ok(payload_len) = usize::from_str_radix(len_str, 16) else {
                                    break;
                                };
                                let mut payload = vec![0u8; payload_len];
                                if payload_len > 0 && stream.read_exact(&mut payload).await.is_err()
                                {
                                    break;
                                }
                                if let Ok(devices) = adb::list_devices(&adb_path).await {
                                    if last_emitted.as_ref() != Some(&devices) {
                                        last_emitted = Some(devices.clone());
                                        let _ = app.emit("devices-updated", &devices);
                                    }
                                }
                            }
                        }
                    }
                    tokio::time::sleep(Duration::from_millis(800)).await;
                }
                Err(_) => {
                    adb::ensure_server_started(&adb_path).await;
                    tokio::time::sleep(Duration::from_millis(1500)).await;
                }
            }
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let handle = app.handle().clone();
            let runtime = adb::resolve_runtime_paths(&handle);
            let settings = config::load_settings();

            if let Some(window) = app.get_webview_window("main") {
                win32_window::apply_mac_window_style(&window);
                if settings.always_on_top {
                    let _ = window.set_always_on_top(true);
                }
            }

            let state = Arc::new(AppState {
                runtime,
                settings: Mutex::new(settings),
                active_session: Mutex::new(None),
            });
            app.manage(state.clone());

            spawn_device_tracker(handle, state);
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                let state = window.state::<Arc<AppState>>().inner().clone();
                tauri::async_runtime::block_on(async move {
                    if let Some(prev) = state.active_session.lock().await.take() {
                        let _ = tokio::time::timeout(Duration::from_millis(800), prev.shutdown())
                            .await;
                    }
                });
            }
        })
        .invoke_handler(tauri::generate_handler![
            check_runtime_status,
            list_devices,
            get_settings,
            update_settings,
            set_always_on_top,
            set_audio_muted,
            set_audio_volume,
            start_mirror,
            stop_mirror,
            set_display_power,
            reset_video_stream,
            switch_to_wireless,
            pair_wireless,
            connect_wireless,
            disconnect_wireless,
            handle_dropped_files,
            save_screenshot,
            unlock_window_aspect,
        ])
        .run(tauri::generate_context!())
        .expect("error while running MirrorGlass");
}
