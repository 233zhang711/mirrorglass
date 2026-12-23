use std::io;
use tokio::io::{AsyncRead, AsyncReadExt};

/// Verified scrcpy-server version matching our binary wire framing.
pub const SCRCPY_VERSION: &str = "5.2";

pub const DEVICE_NAME_FIELD_LEN: usize = 64;
pub const CODEC_ID_H264: u32 = 0x6832_3634;
pub const CODEC_ID_RAW_AUDIO: u32 = 0x0072_6177;

pub const PACKET_FLAG_SESSION: u64 = 1u64 << 63;
pub const PACKET_FLAG_CONFIG: u64 = 1u64 << 62;
pub const PACKET_FLAG_KEY_FRAME: u64 = 1u64 << 61;
pub const PTS_MASK: u64 = 0x1FFF_FFFF_FFFF_FFFF;

/// scrcpy v5.2 ControlMessage types (Client -> Device)
pub const CTRL_TYPE_SET_CLIPBOARD: u8 = 9;
pub const CTRL_TYPE_SET_DISPLAY_POWER: u8 = 10;
pub const CTRL_TYPE_RESET_VIDEO: u8 = 17;
pub const CTRL_TYPE_SCAN_FILE: u8 = 22;

/// scrcpy v5.2 DeviceMessage types (Device -> Client)
pub const DEVICE_MSG_TYPE_CLIPBOARD: u8 = 0;
pub const DEVICE_MSG_TYPE_ACK_CLIPBOARD: u8 = 1;
pub const DEVICE_MSG_TYPE_UHID_OUTPUT: u8 = 2;

/// Local binary WebSocket message tags (Backend -> Frontend)
pub const WS_TAG_SESSION_META: u8 = 0x01;
pub const WS_TAG_VIDEO_PACKET: u8 = 0x02;
pub const WS_TAG_DEVICE_META: u8 = 0x03;
pub const WS_TAG_CLIPBOARD: u8 = 0x04;
pub const WS_TAG_STATUS: u8 = 0x05;

pub const WS_VIDEO_FLAG_CONFIG: u8 = 1 << 0;
pub const WS_VIDEO_FLAG_KEYFRAME: u8 = 1 << 1;

const MAX_VIDEO_PACKET_SIZE: usize = 32 * 1024 * 1024;
const MAX_CLIPBOARD_BYTES: usize = (1 << 18) - 14;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VideoPacketHeader {
    SessionMeta {
        width: u32,
        height: u32,
        is_client_resize: bool,
    },
    Frame {
        is_config: bool,
        is_keyframe: bool,
        pts: u64,
        size: usize,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DeviceMessage {
    Clipboard(String),
    AckClipboard(u64),
    UhidOutput { id: u16, data: Vec<u8> },
}

pub fn parse_device_name(raw: &[u8; DEVICE_NAME_FIELD_LEN]) -> String {
    let end = raw.iter().position(|&b| b == 0).unwrap_or(raw.len());
    String::from_utf8_lossy(&raw[..end]).trim().to_string()
}

pub fn parse_video_packet_header(raw: [u8; 12]) -> io::Result<VideoPacketHeader> {
    let hi = u64::from_be_bytes([
        raw[0], raw[1], raw[2], raw[3], raw[4], raw[5], raw[6], raw[7],
    ]);
    let lo = u32::from_be_bytes([raw[8], raw[9], raw[10], raw[11]]);

    if (hi & PACKET_FLAG_SESSION) != 0 {
        let flags = (hi >> 32) as u32;
        let width = (hi & 0xFFFF_FFFF) as u32;
        let height = lo;
        return Ok(VideoPacketHeader::SessionMeta {
            width,
            height,
            is_client_resize: (flags & 1) != 0,
        });
    }

    let size = lo as usize;
    if size > MAX_VIDEO_PACKET_SIZE {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("Video packet size {size} exceeds safety cap"),
        ));
    }

    let is_config = (hi & PACKET_FLAG_CONFIG) != 0;
    let is_keyframe = (hi & PACKET_FLAG_KEY_FRAME) != 0;
    let pts = if is_config { 0 } else { hi & PTS_MASK };

    Ok(VideoPacketHeader::Frame {
        is_config,
        is_keyframe,
        pts,
        size,
    })
}

pub fn encode_ws_session_meta(width: u32, height: u32) -> Vec<u8> {
    let mut out = Vec::with_capacity(9);
    out.push(WS_TAG_SESSION_META);
    out.extend_from_slice(&width.to_be_bytes());
    out.extend_from_slice(&height.to_be_bytes());
    out
}

pub fn encode_ws_video_packet(
    is_config: bool,
    is_keyframe: bool,
    pts: u64,
    payload: &[u8],
) -> Vec<u8> {
    let mut flags = 0u8;
    if is_config {
        flags |= WS_VIDEO_FLAG_CONFIG;
    }
    if is_keyframe {
        flags |= WS_VIDEO_FLAG_KEYFRAME;
    }
    let mut out = Vec::with_capacity(10 + payload.len());
    out.push(WS_TAG_VIDEO_PACKET);
    out.push(flags);
    out.extend_from_slice(&pts.to_be_bytes());
    out.extend_from_slice(payload);
    out
}

pub fn encode_ws_text(tag: u8, text: &str) -> Vec<u8> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(1 + bytes.len());
    out.push(tag);
    out.extend_from_slice(bytes);
    out
}

pub fn encode_set_clipboard(sequence: u64, text: &str, paste: bool) -> Vec<u8> {
    let bytes = truncate_utf8(text, MAX_CLIPBOARD_BYTES);
    let mut out = Vec::with_capacity(14 + bytes.len());
    out.push(CTRL_TYPE_SET_CLIPBOARD);
    out.extend_from_slice(&sequence.to_be_bytes());
    out.push(u8::from(paste));
    out.extend_from_slice(&(bytes.len() as u32).to_be_bytes());
    out.extend_from_slice(bytes);
    out
}

pub fn encode_set_display_power(on: bool) -> Vec<u8> {
    vec![CTRL_TYPE_SET_DISPLAY_POWER, u8::from(on)]
}

pub fn encode_reset_video() -> Vec<u8> {
    vec![CTRL_TYPE_RESET_VIDEO]
}

pub fn encode_scan_file(remote_path: &str) -> Vec<u8> {
    let bytes = remote_path.as_bytes();
    let mut out = Vec::with_capacity(5 + bytes.len());
    out.push(CTRL_TYPE_SCAN_FILE);
    out.extend_from_slice(&(bytes.len() as u32).to_be_bytes());
    out.extend_from_slice(bytes);
    out
}

pub async fn read_device_message<R: AsyncRead + Unpin>(
    reader: &mut R,
) -> io::Result<DeviceMessage> {
    let msg_type = reader.read_u8().await?;
    match msg_type {
        DEVICE_MSG_TYPE_CLIPBOARD => {
            let len = reader.read_u32().await? as usize;
            if len > (1 << 18) {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    format!("Clipboard payload too large: {len}"),
                ));
            }
            let mut buf = vec![0u8; len];
            reader.read_exact(&mut buf).await?;
            Ok(DeviceMessage::Clipboard(
                String::from_utf8_lossy(&buf).into_owned(),
            ))
        }
        DEVICE_MSG_TYPE_ACK_CLIPBOARD => {
            let sequence = reader.read_u64().await?;
            Ok(DeviceMessage::AckClipboard(sequence))
        }
        DEVICE_MSG_TYPE_UHID_OUTPUT => {
            let id = reader.read_u16().await?;
            let len = reader.read_u16().await? as usize;
            let mut data = vec![0u8; len];
            reader.read_exact(&mut data).await?;
            Ok(DeviceMessage::UhidOutput { id, data })
        }
        other => Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("Unknown scrcpy device message type: {other}"),
        )),
    }
}

fn truncate_utf8(s: &str, max_bytes: usize) -> &[u8] {
    let bytes = s.as_bytes();
    if bytes.len() <= max_bytes {
        return bytes;
    }
    let mut idx = max_bytes;
    while idx > 0 && !s.is_char_boundary(idx) {
        idx -= 1;
    }
    &bytes[..idx]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_session_meta_header_v52() {
        let mut raw = [0u8; 12];
        // flags = 0x8000_0001 (PACKET_FLAG_SESSION | isClientResize)
        raw[0..4].copy_from_slice(&0x8000_0001u32.to_be_bytes());
        raw[4..8].copy_from_slice(&1080u32.to_be_bytes());
        raw[8..12].copy_from_slice(&2400u32.to_be_bytes());

        let parsed = parse_video_packet_header(raw).unwrap();
        assert_eq!(
            parsed,
            VideoPacketHeader::SessionMeta {
                width: 1080,
                height: 2400,
                is_client_resize: true,
            }
        );
    }

    #[test]
    fn parses_config_and_keyframe_headers_v52() {
        let mut cfg = [0u8; 12];
        cfg[0..8].copy_from_slice(&PACKET_FLAG_CONFIG.to_be_bytes());
        cfg[8..12].copy_from_slice(&42u32.to_be_bytes());
        assert_eq!(
            parse_video_packet_header(cfg).unwrap(),
            VideoPacketHeader::Frame {
                is_config: true,
                is_keyframe: false,
                pts: 0,
                size: 42,
            }
        );

        let mut idr = [0u8; 12];
        let pts = 123_456_789u64;
        idr[0..8].copy_from_slice(&(PACKET_FLAG_KEY_FRAME | pts).to_be_bytes());
        idr[8..12].copy_from_slice(&8192u32.to_be_bytes());
        assert_eq!(
            parse_video_packet_header(idr).unwrap(),
            VideoPacketHeader::Frame {
                is_config: false,
                is_keyframe: true,
                pts,
                size: 8192,
            }
        );
    }

    #[test]
    fn encodes_control_messages_exact_bytes() {
        let power_off = encode_set_display_power(false);
        assert_eq!(power_off, vec![10, 0]);

        let clip = encode_set_clipboard(7, "你好", true);
        assert_eq!(clip[0], 9);
        assert_eq!(u64::from_be_bytes(clip[1..9].try_into().unwrap()), 7);
        assert_eq!(clip[9], 1);
        assert_eq!(u32::from_be_bytes(clip[10..14].try_into().unwrap()), 6);
        assert_eq!(&clip[14..], "你好".as_bytes());
    }

    #[tokio::test]
    async fn reads_device_clipboard_and_ack() {
        let mut stream = Vec::new();
        stream.push(DEVICE_MSG_TYPE_CLIPBOARD);
        let text = "hello 世界";
        stream.extend_from_slice(&(text.len() as u32).to_be_bytes());
        stream.extend_from_slice(text.as_bytes());
        stream.push(DEVICE_MSG_TYPE_ACK_CLIPBOARD);
        stream.extend_from_slice(&99u64.to_be_bytes());

        let mut cursor = io::Cursor::new(stream);
        assert_eq!(
            read_device_message(&mut cursor).await.unwrap(),
            DeviceMessage::Clipboard(text.to_string())
        );
        assert_eq!(
            read_device_message(&mut cursor).await.unwrap(),
            DeviceMessage::AckClipboard(99)
        );
    }
}
