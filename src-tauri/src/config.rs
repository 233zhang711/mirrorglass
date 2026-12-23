use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

fn default_true() -> bool {
    true
}

fn default_volume() -> u32 {
    100
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SavedWifiDevice {
    pub address: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MirrorSettings {
    pub bitrate_mbps: u32,
    pub max_fps: u32,
    pub max_size: u32,
    pub always_on_top: bool,
    pub auto_connect: bool,
    pub stay_awake: bool,
    pub turn_screen_off_on_start: bool,
    pub clipboard_sync: bool,
    #[serde(default = "default_true")]
    pub audio_enabled: bool,
    #[serde(default = "default_volume")]
    pub audio_volume: u32,
    pub saved_wifi_devices: Vec<SavedWifiDevice>,
}

impl Default for MirrorSettings {
    fn default() -> Self {
        Self {
            bitrate_mbps: 12,
            max_fps: 0, // 0 = native uncapped (supports 60/90/120Hz seamlessly)
            max_size: 0, // 0 = native crisp resolution
            always_on_top: false,
            auto_connect: true,
            stay_awake: true,
            turn_screen_off_on_start: false,
            clipboard_sync: true,
            audio_enabled: true,
            audio_volume: 100,
            saved_wifi_devices: Vec::new(),
        }
    }
}

impl MirrorSettings {
    pub fn sanitized(mut self) -> Self {
        self.bitrate_mbps = self.bitrate_mbps.clamp(2, 50);
        if self.max_fps > 240 {
            self.max_fps = 240;
        }
        if self.max_size > 0 && self.max_size < 480 {
            self.max_size = 480;
        }
        self.audio_volume = self.audio_volume.min(100);
        if self.saved_wifi_devices.len() > 16 {
            self.saved_wifi_devices.truncate(16);
        }
        self
    }

    pub fn remember_wifi_device(&mut self, address: String, name: String) {
        self.saved_wifi_devices.retain(|d| d.address != address);
        self.saved_wifi_devices
            .insert(0, SavedWifiDevice { address, name });
        if self.saved_wifi_devices.len() > 8 {
            self.saved_wifi_devices.truncate(8);
        }
    }
}

fn config_file_path() -> Option<PathBuf> {
    dirs::config_dir().map(|dir| dir.join("MirrorGlass").join("settings.json"))
}

pub fn load_settings() -> MirrorSettings {
    let Some(path) = config_file_path() else {
        return MirrorSettings::default();
    };
    let Ok(raw) = fs::read_to_string(path) else {
        return MirrorSettings::default();
    };
    serde_json::from_str::<MirrorSettings>(&raw)
        .map(MirrorSettings::sanitized)
        .unwrap_or_default()
}

pub fn save_settings(settings: &MirrorSettings) -> Result<(), String> {
    let path =
        config_file_path().ok_or_else(|| "Unable to resolve config directory".to_string())?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create config dir: {e}"))?;
    }
    let json = serde_json::to_string_pretty(settings)
        .map_err(|e| format!("Failed to serialize settings: {e}"))?;
    fs::write(&path, json).map_err(|e| format!("Failed to write settings: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_settings_roundtrip_and_sanitize() {
        let mut s = MirrorSettings {
            bitrate_mbps: 100,
            max_size: 100,
            audio_volume: 150,
            ..Default::default()
        };
        s.remember_wifi_device("192.168.1.50:5555".into(), "Pixel 8".into());
        s.remember_wifi_device("192.168.1.50:5555".into(), "Pixel 8 Pro".into());
        let s = s.sanitized();
        assert_eq!(s.bitrate_mbps, 50);
        assert_eq!(s.max_size, 480);
        assert_eq!(s.audio_volume, 100);
        assert!(s.audio_enabled);
        assert_eq!(s.saved_wifi_devices.len(), 1);
        assert_eq!(s.saved_wifi_devices[0].name, "Pixel 8 Pro");

        let json = serde_json::to_string(&s).unwrap();
        let parsed: MirrorSettings = serde_json::from_str(&json).unwrap();
        assert_eq!(parsed, s);
    }

    #[test]
    fn upgrades_v010_json_without_audio_fields() {
        let v010_json = r#"{
            "bitrateMbps": 12,
            "maxFps": 0,
            "maxSize": 0,
            "alwaysOnTop": false,
            "autoConnect": true,
            "stayAwake": true,
            "turnScreenOffOnStart": false,
            "clipboardSync": true,
            "savedWifiDevices": []
        }"#;
        let parsed: MirrorSettings = serde_json::from_str(v010_json).unwrap();
        assert!(parsed.audio_enabled);
        assert_eq!(parsed.audio_volume, 100);
    }
}
