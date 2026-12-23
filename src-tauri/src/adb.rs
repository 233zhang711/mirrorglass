use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::path::BaseDirectory;
use tauri::Manager;
use tokio::process::Command;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone)]
pub struct RuntimePaths {
    pub adb_path: PathBuf,
    pub scrcpy_server_path: PathBuf,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeStatus {
    pub ready: bool,
    pub adb_path: String,
    pub scrcpy_server_path: String,
    pub missing: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AdbDevice {
    pub serial: String,
    pub state: String,
    pub model: String,
    pub product: String,
    pub is_wireless: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileTransferSummary {
    pub installed_apks: Vec<String>,
    pub pushed_files: Vec<String>,
    pub remote_paths: Vec<String>,
    pub errors: Vec<String>,
}

pub fn resolve_runtime_paths(app: &tauri::AppHandle) -> RuntimePaths {
    let adb_name = if cfg!(windows) { "adb.exe" } else { "adb" };
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(Path::to_path_buf));

    let adb_candidates: Vec<PathBuf> = [
        app.path()
            .resolve(format!("resources/{adb_name}"), BaseDirectory::Resource)
            .ok(),
        exe_dir.as_ref().map(|d| d.join("resources").join(adb_name)),
        exe_dir.as_ref().map(|d| d.join(adb_name)),
        Some(PathBuf::from("src-tauri/resources").join(adb_name)),
        Some(PathBuf::from("resources").join(adb_name)),
    ]
    .into_iter()
    .flatten()
    .collect();

    let adb_path = adb_candidates
        .into_iter()
        .find(|p| p.is_file())
        .unwrap_or_else(|| PathBuf::from(adb_name));

    let server_candidates: Vec<PathBuf> = [
        app.path()
            .resolve("resources/scrcpy-server", BaseDirectory::Resource)
            .ok(),
        exe_dir
            .as_ref()
            .map(|d| d.join("resources").join("scrcpy-server")),
        exe_dir.as_ref().map(|d| d.join("scrcpy-server")),
        Some(PathBuf::from("src-tauri/resources/scrcpy-server")),
        Some(PathBuf::from("resources/scrcpy-server")),
    ]
    .into_iter()
    .flatten()
    .collect();

    let scrcpy_server_path = server_candidates
        .into_iter()
        .find(|p| p.is_file())
        .unwrap_or_else(|| PathBuf::from("resources/scrcpy-server"));

    RuntimePaths {
        adb_path,
        scrcpy_server_path,
    }
}

pub fn check_runtime_status(paths: &RuntimePaths) -> RuntimeStatus {
    let mut missing = Vec::new();
    let adb_ok = paths.adb_path.is_file() || is_command_in_path(&paths.adb_path);
    if !adb_ok {
        missing.push("adb.exe".to_string());
    }
    if !paths.scrcpy_server_path.is_file() {
        missing.push("scrcpy-server".to_string());
    }
    RuntimeStatus {
        ready: missing.is_empty(),
        adb_path: paths.adb_path.to_string_lossy().into_owned(),
        scrcpy_server_path: paths.scrcpy_server_path.to_string_lossy().into_owned(),
        missing,
    }
}

fn is_command_in_path(cmd: &Path) -> bool {
    let mut c = std::process::Command::new(cmd);
    c.arg("version");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(CREATE_NO_WINDOW);
    }
    c.output().map(|o| o.status.success()).unwrap_or(false)
}

pub fn adb_command(adb_path: &Path) -> Command {
    let mut cmd = Command::new(adb_path);
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

pub async fn run_adb(adb_path: &Path, args: &[&str]) -> Result<String, String> {
    let output = adb_command(adb_path)
        .args(args)
        .output()
        .await
        .map_err(|e| format!("无法启动 ADB ({}): {e}", adb_path.display()))?;

    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();

    if output.status.success() {
        Ok(stdout)
    } else {
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        Err(format!("ADB 命令失败 (adb {}): {detail}", args.join(" ")))
    }
}

pub async fn ensure_server_started(adb_path: &Path) {
    let _ = run_adb(adb_path, &["start-server"]).await;
}

pub async fn list_devices(adb_path: &Path) -> Result<Vec<AdbDevice>, String> {
    let out = run_adb(adb_path, &["devices", "-l"]).await?;
    Ok(parse_devices_output(&out))
}

pub fn parse_devices_output(output: &str) -> Vec<AdbDevice> {
    let mut devices = Vec::new();
    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty()
            || trimmed.starts_with("List of devices")
            || trimmed.starts_with('*')
        {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(serial) = parts.next() else {
            continue;
        };
        let Some(state) = parts.next() else {
            continue;
        };

        let mut model = String::new();
        let mut product = String::new();
        for token in parts {
            if let Some(val) = token.strip_prefix("model:") {
                model = val.replace('_', " ");
            } else if let Some(val) = token.strip_prefix("product:") {
                product = val.replace('_', " ");
            }
        }

        if model.is_empty() {
            model = serial.to_string();
        }

        let is_wireless = serial.contains(':') || serial.contains("_adb-tls-connect");
        devices.push(AdbDevice {
            serial: serial.to_string(),
            state: state.to_string(),
            model,
            product,
            is_wireless,
        });
    }
    devices
}

pub fn parse_ip_route_output(output: &str) -> Option<String> {
    // Strictly prefer Wi-Fi / LAN interfaces; NEVER pick 5G cellular (rmnet/ccmni) or VPN (tun/wg)
    let mut fallback_non_cellular: Option<String> = None;
    for line in output.lines() {
        let tokens: Vec<&str> = line.split_whitespace().collect();
        let mut dev_name: Option<&str> = None;
        let mut src_ip: Option<&str> = None;
        for pair in tokens.windows(2) {
            if pair[0] == "dev" {
                dev_name = Some(pair[1]);
            } else if pair[0] == "src" && is_lan_ipv4(pair[1]) {
                src_ip = Some(pair[1]);
            }
        }
        let (Some(dev), Some(ip)) = (dev_name, src_ip) else {
            continue;
        };
        if is_wifi_interface(dev) {
            return Some(ip.to_string());
        }
        if !is_cellular_or_vpn_interface(dev) && fallback_non_cellular.is_none() {
            fallback_non_cellular = Some(ip.to_string());
        }
    }
    fallback_non_cellular
}

fn is_wifi_interface(dev: &str) -> bool {
    dev.starts_with("wlan")
        || dev.starts_with("swlan")
        || dev.starts_with("ap")
        || dev.starts_with("eth")
}

fn is_cellular_or_vpn_interface(dev: &str) -> bool {
    dev.starts_with("rmnet")
        || dev.starts_with("ccmni")
        || dev.starts_with("tun")
        || dev.starts_with("wg")
        || dev.starts_with("ppp")
        || dev.starts_with("dummy")
        || dev.starts_with("lo")
        || dev.starts_with("v4-")
}

pub fn parse_ip_addr_output(output: &str) -> Option<String> {
    for line in output.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("inet ") {
            if let Some(cidr) = rest.split_whitespace().next() {
                let ip = cidr.split('/').next().unwrap_or(cidr);
                if is_lan_ipv4(ip) {
                    return Some(ip.to_string());
                }
            }
        }
    }
    None
}

fn is_lan_ipv4(ip: &str) -> bool {
    let Ok(addr) = ip.parse::<std::net::Ipv4Addr>() else {
        return false;
    };
    !addr.is_loopback() && !addr.is_unspecified() && !addr.is_link_local()
}

pub async fn get_device_wifi_ip(adb_path: &Path, serial: &str) -> Result<String, String> {
    // 1. Query explicit Wi-Fi interfaces first so 5G cellular / VPN interfaces never hijack detection
    for iface in ["wlan0", "wlan1", "swlan0", "ap0", "eth0"] {
        if let Ok(addr) = run_adb(
            adb_path,
            &["-s", serial, "shell", "ip", "-f", "inet", "addr", "show", iface],
        )
        .await
        {
            if let Some(ip) = parse_ip_addr_output(&addr) {
                return Ok(ip);
            }
        }
    }
    // 2. Fallback to filtered `ip route` (ignoring rmnet/ccmni/tun/wg)
    if let Ok(route) = run_adb(adb_path, &["-s", serial, "shell", "ip", "route"]).await {
        if let Some(ip) = parse_ip_route_output(&route) {
            return Ok(ip);
        }
    }
    Err("未能获取手机 Wi-Fi 局域网 IP，请确认手机已开启 Wi-Fi 并与电脑连在同一路由器下。".to_string())
}

pub async fn switch_to_wireless(adb_path: &Path, serial: &str) -> Result<String, String> {
    if serial.contains(':') {
        return Ok(serial.to_string());
    }
    let ip = get_device_wifi_ip(adb_path, serial).await?;
    run_adb(adb_path, &["-s", serial, "tcpip", "5555"]).await?;

    let target = format!("{ip}:5555");
    // Give adbd enough settle time to restart listening on TCP 5555
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;

    for _ in 0..8 {
        if let Ok(out) = run_adb(adb_path, &["connect", &target]).await {
            if out.contains("connected") || out.contains("already connected") {
                // Verify target is genuinely listed as online `device` before handing back
                if let Ok(devices) = list_devices(adb_path).await {
                    if devices
                        .iter()
                        .any(|d| d.serial == target && d.state == "device")
                    {
                        return Ok(target);
                    }
                }
            }
        }
        tokio::time::sleep(std::time::Duration::from_millis(550)).await;
    }
    Err(format!(
        "已开启手机 5555 端口，但无线连接 {target} 超时。请检查：① 手机和电脑在同一 Wi-Fi；② 手机若开了代理/VPN 可先关闭或放行局域网；③ Windows 防火墙允许 adb.exe。"
    ))
}

pub async fn pair_wireless(
    adb_path: &Path,
    pair_address: &str,
    pairing_code: &str,
) -> Result<String, String> {
    let addr = pair_address.trim();
    let code = pairing_code.trim();
    if addr.is_empty() || !addr.contains(':') {
        return Err("请输入完整的配对地址（格式如 192.168.1.50:37123）".to_string());
    }
    if code.is_empty() {
        return Err("请输入手机上显示的 6 位无线配对码".to_string());
    }
    let out = run_adb(adb_path, &["pair", addr, code]).await?;
    if out.to_lowercase().contains("successfully paired") {
        Ok(out)
    } else {
        Err(format!("无线配对失败：{out}"))
    }
}

pub async fn connect_wireless(adb_path: &Path, address: &str) -> Result<String, String> {
    let trimmed = address.trim();
    if trimmed.is_empty() {
        return Err("请输入手机 IP 地址".to_string());
    }
    let target = if trimmed.contains(':') {
        trimmed.to_string()
    } else {
        format!("{trimmed}:5555")
    };
    let out = run_adb(adb_path, &["connect", &target]).await?;
    if out.contains("connected") || out.contains("already connected") {
        Ok(target)
    } else {
        Err(format!("无线连接失败：{out}"))
    }
}

pub async fn disconnect_wireless(adb_path: &Path, address: &str) -> Result<(), String> {
    let _ = run_adb(adb_path, &["disconnect", address]).await?;
    Ok(())
}

pub async fn install_or_push_files(
    adb_path: &Path,
    serial: &str,
    paths: Vec<String>,
) -> FileTransferSummary {
    let mut summary = FileTransferSummary {
        installed_apks: Vec::new(),
        pushed_files: Vec::new(),
        remote_paths: Vec::new(),
        errors: Vec::new(),
    };

    for raw_path in paths {
        let path = PathBuf::from(&raw_path);
        let file_name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| raw_path.clone());
        let is_apk = path
            .extension()
            .map(|ext| ext.eq_ignore_ascii_case("apk"))
            .unwrap_or(false);

        if is_apk {
            match run_adb(adb_path, &["-s", serial, "install", "-r", &raw_path]).await {
                Ok(_) => summary.installed_apks.push(file_name),
                Err(e) => summary.errors.push(format!("{file_name}: {e}")),
            }
        } else {
            let remote = format!("/sdcard/Download/{file_name}");
            match run_adb(adb_path, &["-s", serial, "push", &raw_path, &remote]).await {
                Ok(_) => {
                    summary.pushed_files.push(file_name);
                    summary.remote_paths.push(remote);
                }
                Err(e) => summary.errors.push(format!("{file_name}: {e}")),
            }
        }
    }

    summary
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_usb_and_wifi_devices() {
        let sample = "\
List of devices attached
R5CW123456A            device usb:1-2 product:dm1qxxx model:SM_S9110 device:dm1q transport_id:1
192.168.1.42:5555      device product:husky model:Pixel_8_Pro device:husky transport_id:2
ABCD999                unauthorized transport_id:3
";
        let devices = parse_devices_output(sample);
        assert_eq!(devices.len(), 3);
        assert_eq!(devices[0].model, "SM S9110");
        assert!(!devices[0].is_wireless);
        assert_eq!(devices[1].model, "Pixel 8 Pro");
        assert!(devices[1].is_wireless);
        assert_eq!(devices[2].state, "unauthorized");
    }

    #[test]
    fn parses_wifi_ip_ignoring_cellular_and_vpn() {
        let route = "\
10.64.0.0/16 dev rmnet_data0 proto kernel scope link src 10.64.12.99
172.19.0.0/30 dev tun0 proto kernel scope link src 172.19.0.1
192.168.31.0/24 dev wlan0 proto kernel scope link src 192.168.31.128
";
        assert_eq!(
            parse_ip_route_output(route).as_deref(),
            Some("192.168.31.128")
        );

        let cellular_only = "10.64.0.0/16 dev rmnet_data0 proto kernel scope link src 10.64.12.99\n";
        assert_eq!(parse_ip_route_output(cellular_only), None);

        let addr = "31: wlan0: <BROADCAST,MULTICAST,UP>\n    inet 10.0.0.88/24 brd 10.0.0.255 scope global wlan0\n";
        assert_eq!(parse_ip_addr_output(addr).as_deref(), Some("10.0.0.88"));
    }
}
