use crate::adb::{adb_command, run_adb, RuntimePaths};
use crate::audio::AudioPlayer;
use crate::config::MirrorSettings;
use crate::scrcpy_protocol::{
    encode_set_clipboard, encode_set_display_power, encode_ws_session_meta, encode_ws_text,
    encode_ws_video_packet, parse_device_name, parse_video_packet_header, read_device_message,
    DeviceMessage, VideoPacketHeader, CODEC_ID_H264, CODEC_ID_RAW_AUDIO, DEVICE_NAME_FIELD_LEN,
    PACKET_FLAG_CONFIG, SCRCPY_VERSION, WS_TAG_CLIPBOARD, WS_TAG_DEVICE_META, WS_TAG_STATUS,
};
use crate::win32_window;
use futures_util::{SinkExt, StreamExt};
use rand::Rng;
use serde::Serialize;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::process::Child;
use tokio::sync::{mpsc, watch};
use tokio_tungstenite::tungstenite::Message;

const REMOTE_SERVER_PATH: &str = "/data/local/tmp/scrcpy-server.jar";

static CLIPBOARD_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Copy)]
pub enum AudioCommand {
    SetMuted(bool),
    SetVolume(u32),
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MirrorSessionInfo {
    pub serial: String,
    pub ws_port: u16,
    pub device_name: String,
    pub audio_enabled: bool,
}

pub struct ActiveSession {
    pub serial: String,
    pub adb_port: u16,
    pub adb_path: std::path::PathBuf,
    pub stop_tx: watch::Sender<bool>,
    pub control_tx: mpsc::UnboundedSender<Vec<u8>>,
    pub audio_cmd_tx: Option<mpsc::UnboundedSender<AudioCommand>>,
    pub server_child: Option<Child>,
}

impl ActiveSession {
    pub async fn shutdown(mut self) {
        let _ = self.stop_tx.send(true);
        if let Some(mut child) = self.server_child.take() {
            let _ = child.kill().await;
            let _ = child.wait().await;
        }
        let port_spec = format!("tcp:{}", self.adb_port);
        let _ = run_adb(
            &self.adb_path,
            &["-s", &self.serial, "forward", "--remove", &port_spec],
        )
        .await;
    }
}

pub async fn start_mirror_session(
    app: AppHandle,
    runtime: RuntimePaths,
    serial: String,
    settings: MirrorSettings,
) -> Result<(ActiveSession, MirrorSessionInfo), String> {
    if !runtime.scrcpy_server_path.is_file() {
        return Err(format!(
            "缺少核心组件 scrcpy-server（路径：{}），请使用完整发布包。",
            runtime.scrcpy_server_path.display()
        ));
    }

    // 1. Push scrcpy-server v5.2 onto device
    let server_str = runtime.scrcpy_server_path.to_string_lossy().into_owned();
    run_adb(
        &runtime.adb_path,
        &["-s", &serial, "push", &server_str, REMOTE_SERVER_PATH],
    )
    .await?;

    // 2. Reserve ephemeral local ports for adb forward & local binary WebSocket
    let adb_port = pick_free_tcp_port()?;
    let ws_listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("无法绑定本地视频通道端口: {e}"))?;
    let ws_port = ws_listener
        .local_addr()
        .map_err(|e| format!("无法读取本地端口: {e}"))?
        .port();

    let scid: u32 = rand::thread_rng().gen_range(1..0x7FFF_FFFF);
    let scid_hex = format!("{scid:08x}");
    let local_spec = format!("tcp:{adb_port}");
    let remote_spec = format!("localabstract:scrcpy_{scid_hex}");

    run_adb(
        &runtime.adb_path,
        &["-s", &serial, "forward", &local_spec, &remote_spec],
    )
    .await?;

    // 3. Spawn scrcpy-server v5.2 with ultra-low-latency video + optional RAW PCM PC audio
    let audio_enabled = settings.audio_enabled;
    let mut server_args = vec![
        format!("CLASSPATH={REMOTE_SERVER_PATH}"),
        "app_process".to_string(),
        "/".to_string(),
        "com.genymobile.scrcpy.Server".to_string(),
        SCRCPY_VERSION.to_string(),
        format!("scid={scid_hex}"),
        "log_level=warn".to_string(),
        "video=true".to_string(),
        format!("audio={audio_enabled}"),
        "video_codec=h264".to_string(),
        format!("video_bit_rate={}", settings.bitrate_mbps * 1_000_000),
        "tunnel_forward=true".to_string(),
        "control=true".to_string(),
        format!("stay_awake={}", settings.stay_awake),
        format!("clipboard_autosync={}", settings.clipboard_sync),
        "power_on=true".to_string(),
        "cleanup=true".to_string(),
        "send_device_meta=true".to_string(),
        "send_frame_meta=true".to_string(),
        "send_dummy_byte=true".to_string(),
        "send_stream_meta=true".to_string(),
    ];
    if audio_enabled {
        server_args.push("audio_codec=raw".to_string());
        server_args.push("audio_source=output".to_string());
    }
    if settings.max_fps > 0 {
        server_args.push(format!("max_fps={}", settings.max_fps));
    }
    if settings.max_size > 0 {
        server_args.push(format!("max_size={}", settings.max_size));
    }

    let shell_cmd = server_args.join(" ");
    let mut child = adb_command(&runtime.adb_path)
        .args(["-s", &serial, "shell", &shell_cmd])
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .map_err(|e| format!("无法在手机端启动 scrcpy-server: {e}"))?;

    // 4. Handshake TCP sockets in exact scrcpy order: Video -> (Audio) -> Control
    let (mut video_stream, audio_stream, control_stream) =
        match connect_scrcpy_sockets(adb_port, audio_enabled, &mut child).await {
            Ok(triple) => triple,
            Err(e) => {
                let _ = child.kill().await;
                let _ = run_adb(
                    &runtime.adb_path,
                    &["-s", &serial, "forward", "--remove", &local_spec],
                )
                .await;
                return Err(e);
            }
        };

    // 5. Read 64-byte device name + 4-byte video codec id
    let mut name_buf = [0u8; DEVICE_NAME_FIELD_LEN];
    video_stream
        .read_exact(&mut name_buf)
        .await
        .map_err(|e| format!("读取设备名称失败: {e}"))?;
    let device_name = parse_device_name(&name_buf);

    let codec_id = video_stream
        .read_u32()
        .await
        .map_err(|e| format!("读取视频编码格式失败: {e}"))?;
    if codec_id == 0 || codec_id == 1 {
        let _ = child.kill().await;
        return Err("手机端视频编码器初始化失败，请尝试降低分辨率或重启 USB 调试。".to_string());
    }
    if codec_id != CODEC_ID_H264 {
        let _ = child.kill().await;
        return Err(format!("收到非预期的视频编码 ID: 0x{codec_id:08x}"));
    }

    let (stop_tx, stop_rx) = watch::channel(false);
    let (control_tx, control_rx) = mpsc::unbounded_channel::<Vec<u8>>();
    let (audio_cmd_tx, audio_cmd_rx) = if audio_enabled {
        let (tx, rx) = mpsc::unbounded_channel::<AudioCommand>();
        (Some(tx), Some(rx))
    } else {
        (None, None)
    };

    if settings.turn_screen_off_on_start {
        let _ = control_tx.send(encode_set_display_power(false));
    }

    let device_name_clone = device_name.clone();
    let control_tx_clone = control_tx.clone();
    let app_clone = app.clone();
    let clipboard_sync = settings.clipboard_sync;
    let audio_volume = settings.audio_volume;
    let serial_clone = serial.clone();

    tokio::spawn(async move {
        if let Err(err) = run_bridge_loop(
            app_clone.clone(),
            ws_listener,
            video_stream,
            audio_stream,
            control_stream,
            device_name_clone,
            clipboard_sync,
            audio_volume,
            control_tx_clone,
            control_rx,
            audio_cmd_rx,
            stop_rx,
        )
        .await
        {
            let _ = app_clone.emit(
                "mirror-ended",
                serde_json::json!({
                    "serial": serial_clone,
                    "reason": err,
                }),
            );
        } else {
            let _ = app_clone.emit(
                "mirror-ended",
                serde_json::json!({
                    "serial": serial_clone,
                    "reason": "closed",
                }),
            );
        }
    });

    let info = MirrorSessionInfo {
        serial: serial.clone(),
        ws_port,
        device_name,
        audio_enabled,
    };
    let active = ActiveSession {
        serial,
        adb_port,
        adb_path: runtime.adb_path,
        stop_tx,
        control_tx,
        audio_cmd_tx,
        server_child: Some(child),
    };

    Ok((active, info))
}

async fn connect_scrcpy_sockets(
    adb_port: u16,
    audio_enabled: bool,
    child: &mut Child,
) -> Result<(TcpStream, Option<TcpStream>, TcpStream), String> {
    let addr = format!("127.0.0.1:{adb_port}");
    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);

    let video_stream = loop {
        if let Ok(Some(status)) = child.try_wait() {
            return Err(format!(
                "手机端投屏服务提前退出（状态码：{status}），请确认手机已解锁并允许 USB 调试。"
            ));
        }
        if tokio::time::Instant::now() >= deadline {
            return Err("连接手机投屏服务超时，请重新插拔数据线或重新连接无线网络。".to_string());
        }

        match TcpStream::connect(&addr).await {
            Ok(mut stream) => {
                let _ = stream.set_nodelay(true);
                let mut dummy = [0u8; 1];
                match tokio::time::timeout(
                    Duration::from_millis(900),
                    stream.read_exact(&mut dummy),
                )
                .await
                {
                    Ok(Ok(_)) if dummy[0] == 0 => break stream,
                    _ => {
                        tokio::time::sleep(Duration::from_millis(50)).await;
                    }
                }
            }
            Err(_) => {
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
        }
    };

    let audio_stream = if audio_enabled {
        let sock = TcpStream::connect(&addr)
            .await
            .map_err(|e| format!("无法建立音频通道: {e}"))?;
        let _ = sock.set_nodelay(true);
        Some(sock)
    } else {
        None
    };

    let control_stream = TcpStream::connect(&addr)
        .await
        .map_err(|e| format!("无法建立控制通道: {e}"))?;
    let _ = control_stream.set_nodelay(true);

    Ok((video_stream, audio_stream, control_stream))
}

async fn run_audio_loop(
    mut audio_stream: TcpStream,
    initial_volume: u32,
    mut audio_cmd_rx: mpsc::UnboundedReceiver<AudioCommand>,
    ws_out_tx: mpsc::Sender<Vec<u8>>,
    mut stop_rx: watch::Receiver<bool>,
) {
    // 1. Read 4-byte audio codec id (0 = gracefully disabled on Android < 11)
    let codec_id = tokio::select! {
        _ = stop_rx.changed() => return,
        res = audio_stream.read_u32() => match res {
            Ok(id) => id,
            Err(_) => return,
        },
    };

    if codec_id == 0 || codec_id == 1 {
        let _ = ws_out_tx
            .try_send(encode_ws_text(
                WS_TAG_STATUS,
                "当前手机暂不支持系统音频转发（需 Android 11+），已仅投屏画面",
            ));
        return;
    }
    if codec_id != CODEC_ID_RAW_AUDIO {
        return;
    }

    let mut player = match AudioPlayer::start(initial_volume) {
        Ok(p) => p,
        Err(msg) => {
            let _ = ws_out_tx.try_send(encode_ws_text(WS_TAG_STATUS, &msg));
            return;
        }
    };

    let mut header = [0u8; 12];
    let mut pcm_buf: Vec<u8> = Vec::with_capacity(8192);

    loop {
        tokio::select! {
            _ = stop_rx.changed() => break,
            cmd = audio_cmd_rx.recv() => {
                match cmd {
                    Some(AudioCommand::SetMuted(m)) => player.set_muted(m),
                    Some(AudioCommand::SetVolume(v)) => player.set_volume_pct(v),
                    None => {}
                }
            }
            res = audio_stream.read_exact(&mut header) => {
                if res.is_err() {
                    break;
                }
                let hi = u64::from_be_bytes([
                    header[0], header[1], header[2], header[3],
                    header[4], header[5], header[6], header[7],
                ]);
                let size = u32::from_be_bytes([header[8], header[9], header[10], header[11]]) as usize;
                if size == 0 || size > 1024 * 1024 {
                    continue;
                }
                pcm_buf.resize(size, 0);
                let read_body = tokio::select! {
                    _ = stop_rx.changed() => break,
                    r = audio_stream.read_exact(&mut pcm_buf) => r,
                };
                if read_body.is_err() {
                    break;
                }
                let is_config = (hi & PACKET_FLAG_CONFIG) != 0;
                if !is_config {
                    player.push_pcm_i16_le(&pcm_buf);
                }
            }
        }
    }

    player.stop();
}

#[allow(clippy::too_many_arguments)]
async fn run_bridge_loop(
    app: AppHandle,
    ws_listener: TcpListener,
    mut video_stream: TcpStream,
    audio_stream: Option<TcpStream>,
    control_stream: TcpStream,
    device_name: String,
    clipboard_sync: bool,
    audio_volume: u32,
    control_tx: mpsc::UnboundedSender<Vec<u8>>,
    mut control_rx: mpsc::UnboundedReceiver<Vec<u8>>,
    audio_cmd_rx: Option<mpsc::UnboundedReceiver<AudioCommand>>,
    mut stop_rx: watch::Receiver<bool>,
) -> Result<(), String> {
    let accept_res = tokio::select! {
        res = tokio::time::timeout(Duration::from_secs(10), ws_listener.accept()) => res,
        _ = stop_rx.changed() => return Ok(()),
    };

    let (tcp, _) = accept_res
        .map_err(|_| "前端渲染通道连接超时".to_string())?
        .map_err(|e| format!("本地 WebSocket 接收失败: {e}"))?;
    let _ = tcp.set_nodelay(true);

    let ws_stream = tokio_tungstenite::accept_async(tcp)
        .await
        .map_err(|e| format!("WebSocket 握手失败: {e}"))?;
    let (mut ws_sink, mut ws_source) = ws_stream.split();

    let (ws_out_tx, mut ws_out_rx) = mpsc::channel::<Vec<u8>>(256);
    let _ = ws_out_tx
        .send(encode_ws_text(WS_TAG_DEVICE_META, &device_name))
        .await;

    let (mut ctrl_read, mut ctrl_write) = control_stream.into_split();
    let last_clipboard = Arc::new(Mutex::new(String::new()));

    // Task 0: Native Windows WASAPI audio playback task (runs independently of WebView2!)
    let audio_handle = match (audio_stream, audio_cmd_rx) {
        (Some(sock), Some(cmd_rx)) => {
            let ws_tx_audio = ws_out_tx.clone();
            let stop_audio = stop_rx.clone();
            Some(tokio::spawn(run_audio_loop(
                sock,
                audio_volume,
                cmd_rx,
                ws_tx_audio,
                stop_audio,
            )))
        }
        _ => None,
    };

    // Task 1: Pump outgoing binary frames to WebSocket
    let mut stop_ws_out = stop_rx.clone();
    let ws_out_handle = tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = stop_ws_out.changed() => break,
                item = ws_out_rx.recv() => {
                    match item {
                        Some(bytes) => {
                            if ws_sink.send(Message::Binary(bytes.into())).await.is_err() {
                                break;
                            }
                        }
                        None => break,
                    }
                }
            }
        }
    });

    // Task 2: Forward frontend WebSocket control packets into control_tx
    let mut stop_ws_in = stop_rx.clone();
    let control_tx_ws = control_tx.clone();
    let ws_in_handle = tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = stop_ws_in.changed() => break,
                msg = ws_source.next() => {
                    match msg {
                        Some(Ok(Message::Binary(data))) => {
                            if control_tx_ws.send(data.to_vec()).is_err() {
                                break;
                            }
                        }
                        Some(Ok(Message::Close(_))) | None => break,
                        Some(Err(_)) => break,
                        _ => {}
                    }
                }
            }
        }
    });

    // Task 3: Write control_rx messages straight into Android scrcpy control TCP socket
    let mut stop_ctrl_w = stop_rx.clone();
    let ctrl_write_handle = tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = stop_ctrl_w.changed() => break,
                msg = control_rx.recv() => {
                    match msg {
                        Some(bytes) => {
                            if ctrl_write.write_all(&bytes).await.is_err() {
                                break;
                            }
                        }
                        None => break,
                    }
                }
            }
        }
    });

    // Task 4: Read Android DeviceMessages (clipboard sync phone -> Windows)
    let mut stop_ctrl_r = stop_rx.clone();
    let ws_out_clip = ws_out_tx.clone();
    let last_clip_r = last_clipboard.clone();
    let ctrl_read_handle = tokio::spawn(async move {
        loop {
            tokio::select! {
                _ = stop_ctrl_r.changed() => break,
                msg = read_device_message(&mut ctrl_read) => {
                    match msg {
                        Ok(DeviceMessage::Clipboard(text)) => {
                            if clipboard_sync && !text.is_empty() {
                                if let Ok(mut guard) = last_clip_r.lock() {
                                    *guard = text.clone();
                                }
                                let text_for_os = text.clone();
                                let _ = tokio::task::spawn_blocking(move || {
                                    if let Ok(mut cb) = arboard::Clipboard::new() {
                                        let _ = cb.set_text(text_for_os);
                                    }
                                }).await;
                                let _ = ws_out_clip.try_send(encode_ws_text(WS_TAG_CLIPBOARD, &text));
                            }
                        }
                        Ok(DeviceMessage::AckClipboard(_)) | Ok(DeviceMessage::UhidOutput { .. }) => {}
                        Err(_) => break,
                    }
                }
            }
        }
    });

    // Task 5: Watch Windows clipboard changes (Windows -> phone)
    let mut stop_clip_poll = stop_rx.clone();
    let last_clip_w = last_clipboard.clone();
    let control_tx_clip = control_tx.clone();
    let clip_poll_handle = tokio::spawn(async move {
        if !clipboard_sync {
            return;
        }
        if let Ok(Ok(initial)) = tokio::task::spawn_blocking(|| {
            arboard::Clipboard::new().and_then(|mut cb| cb.get_text())
        })
        .await
        {
            if let Ok(mut guard) = last_clip_w.lock() {
                *guard = initial;
            }
        }

        let mut ticker = tokio::time::interval(Duration::from_millis(400));
        loop {
            tokio::select! {
                _ = stop_clip_poll.changed() => break,
                _ = ticker.tick() => {
                    let current = tokio::task::spawn_blocking(|| {
                        arboard::Clipboard::new().and_then(|mut cb| cb.get_text()).ok()
                    })
                    .await
                    .ok()
                    .flatten();

                    if let Some(text) = current {
                        if !text.is_empty() {
                            let changed = last_clip_w
                                .lock()
                                .map(|mut prev| {
                                    if *prev != text {
                                        *prev = text.clone();
                                        true
                                    } else {
                                        false
                                    }
                                })
                                .unwrap_or(false);
                            if changed {
                                let seq = CLIPBOARD_SEQ.fetch_add(1, Ordering::Relaxed);
                                let _ = control_tx_clip.send(encode_set_clipboard(seq, &text, false));
                            }
                        }
                    }
                }
            }
        }
    });

    // Main loop: Pump H.264 packets IN STRICT ORDER — NEVER drop P-frames mid-GOP
    // (dropping even one H.264 delta frame corrupts the DPB reference buffer and causes smearing!).
    let mut header_buf = [0u8; 12];
    let mut payload_buf: Vec<u8> = Vec::with_capacity(256 * 1024);

    let video_result: Result<(), String> = loop {
        let read_hdr = tokio::select! {
            _ = stop_rx.changed() => break Ok(()),
            res = video_stream.read_exact(&mut header_buf) => res,
        };

        if let Err(e) = read_hdr {
            break Err(format!("视频流已断开: {e}"));
        }

        let header = match parse_video_packet_header(header_buf) {
            Ok(h) => h,
            Err(e) => break Err(format!("视频帧头解析异常: {e}")),
        };

        match header {
            VideoPacketHeader::SessionMeta { width, height, .. } => {
                if let Some(window) = app.get_webview_window("main") {
                    win32_window::fit_window_to_phone(&window, width, height);
                }
                let frame = encode_ws_session_meta(width, height);
                if ws_out_tx.send(frame).await.is_err() {
                    break Ok(());
                }
            }
            VideoPacketHeader::Frame {
                is_config,
                is_keyframe,
                pts,
                size,
            } => {
                payload_buf.resize(size, 0);
                let read_body = tokio::select! {
                    _ = stop_rx.changed() => break Ok(()),
                    res = video_stream.read_exact(&mut payload_buf) => res,
                };
                if let Err(e) = read_body {
                    break Err(format!("读取视频帧失败: {e}"));
                }

                let frame = encode_ws_video_packet(is_config, is_keyframe, pts, &payload_buf);
                let sent = tokio::select! {
                    _ = stop_rx.changed() => break Ok(()),
                    res = ws_out_tx.send(frame) => res,
                };
                if sent.is_err() {
                    break Ok(());
                }
            }
        }
    };

    if let Err(ref msg) = video_result {
        let _ = ws_out_tx.try_send(encode_ws_text(WS_TAG_STATUS, msg));
    }

    if let Some(h) = audio_handle {
        h.abort();
    }
    ws_out_handle.abort();
    ws_in_handle.abort();
    ctrl_write_handle.abort();
    ctrl_read_handle.abort();
    clip_poll_handle.abort();

    video_result
}

fn pick_free_tcp_port() -> Result<u16, String> {
    let listener = std::net::TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("无法分配空闲本地端口: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("无法获取本地端口: {e}"))?
        .port();
    Ok(port)
}
