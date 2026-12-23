use std::sync::atomic::{AtomicU32, Ordering};
use tauri::{PhysicalPosition, PhysicalSize, WebviewWindow};

const MIN_WINDOW_DIM: i32 = 220;

static LOCKED_ASPECT_W: AtomicU32 = AtomicU32::new(0);
static LOCKED_ASPECT_H: AtomicU32 = AtomicU32::new(0);

#[cfg(windows)]
const SUBCLASS_ID: usize = 0x4D47_0001;

pub fn set_locked_aspect_ratio(width: u32, height: u32) {
    LOCKED_ASPECT_W.store(width, Ordering::Relaxed);
    LOCKED_ASPECT_H.store(height, Ordering::Relaxed);
}

pub fn clear_locked_aspect_ratio() {
    LOCKED_ASPECT_W.store(0, Ordering::Relaxed);
    LOCKED_ASPECT_H.store(0, Ordering::Relaxed);
}

/// Pure geometry helper used inside Win32 WM_SIZING (and unit-tested cross-platform).
/// Edge values match Win32 WMSZ_* constants:
/// 1=LEFT, 2=RIGHT, 3=TOP, 4=TOPLEFT, 5=TOPRIGHT, 6=BOTTOM, 7=BOTTOMLEFT, 8=BOTTOMRIGHT
pub fn constrain_rect_to_aspect(
    left: &mut i32,
    top: &mut i32,
    right: &mut i32,
    bottom: &mut i32,
    edge: u32,
    aspect_w: u32,
    aspect_h: u32,
) {
    if aspect_w == 0 || aspect_h == 0 {
        return;
    }

    let ratio = aspect_w as f64 / aspect_h as f64;
    let raw_w = (*right - *left).max(MIN_WINDOW_DIM);
    let raw_h = (*bottom - *top).max(MIN_WINDOW_DIM);

    let (min_w, min_h) = if ratio >= 1.0 {
        ((MIN_WINDOW_DIM as f64 * ratio).round() as i32, MIN_WINDOW_DIM)
    } else {
        (MIN_WINDOW_DIM, (MIN_WINDOW_DIM as f64 / ratio).round() as i32)
    };

    let (new_w, new_h) = match edge {
        // Horizontal edges: derive height from width
        1 | 2 => {
            let w = raw_w.max(min_w);
            let h = ((w as f64) / ratio).round() as i32;
            (w, h.max(min_h))
        }
        // Vertical edges: derive width from height
        3 | 6 => {
            let h = raw_h.max(min_h);
            let w = ((h as f64) * ratio).round() as i32;
            (w.max(min_w), h)
        }
        // Corner drags: follow the axis with larger visual span so dragging feels natural
        4 | 5 | 7 | 8 => {
            let w_from_h = (raw_h as f64 * ratio).round() as i32;
            let h_from_w = (raw_w as f64 / ratio).round() as i32;
            if (raw_w - w_from_h).abs() <= (raw_h - h_from_w).abs() {
                let h = raw_h.max(min_h);
                (((h as f64) * ratio).round() as i32, h)
            } else {
                let w = raw_w.max(min_w);
                (w, ((w as f64) / ratio).round() as i32)
            }
        }
        _ => return,
    };

    match edge {
        1 => {
            *left = *right - new_w;
            *bottom = *top + new_h;
        }
        2 => {
            *right = *left + new_w;
            *bottom = *top + new_h;
        }
        3 => {
            *top = *bottom - new_h;
            *right = *left + new_w;
        }
        6 => {
            *bottom = *top + new_h;
            *right = *left + new_w;
        }
        4 => {
            *left = *right - new_w;
            *top = *bottom - new_h;
        }
        5 => {
            *right = *left + new_w;
            *top = *bottom - new_h;
        }
        7 => {
            *left = *right - new_w;
            *bottom = *top + new_h;
        }
        8 => {
            *right = *left + new_w;
            *bottom = *top + new_h;
        }
        _ => {}
    }
}

/// Smoothly resizes the desktop window to match the phone's exact aspect ratio
/// (both on initial connect and seamless portrait <-> landscape rotation) while
/// keeping it centered on its previous center point and clamped inside the monitor.
pub fn fit_window_to_phone(window: &WebviewWindow, phone_w: u32, phone_h: u32) {
    if phone_w == 0 || phone_h == 0 {
        return;
    }

    set_locked_aspect_ratio(phone_w, phone_h);

    let ratio = phone_w as f64 / phone_h as f64;
    let cur_size = window
        .outer_size()
        .unwrap_or(PhysicalSize::new(390, 844));
    let cur_pos = window
        .outer_position()
        .unwrap_or(PhysicalPosition::new(100, 100));

    let (mon_x, mon_y, mon_w, mon_h) = window
        .current_monitor()
        .ok()
        .flatten()
        .map(|m| {
            let area = m.work_area();
            (
                area.position.x,
                area.position.y,
                area.size.width as f64,
                area.size.height as f64,
            )
        })
        .unwrap_or((0, 0, 1920.0, 1040.0));

    let max_w = (mon_w * 0.86).max(400.0);
    let max_h = (mon_h * 0.86).max(400.0);

    // Keep the larger edge length roughly consistent across portrait <-> landscape flips,
    // so rotating a phone feels physical and balanced instead of shrinking abruptly.
    let current_long = (cur_size.width.max(cur_size.height) as f64).max(520.0);
    let (mut target_w, mut target_h) = if ratio < 1.0 {
        // Portrait
        let h = current_long.min(max_h);
        (h * ratio, h)
    } else {
        // Landscape
        let w = current_long.min(max_w);
        (w, w / ratio)
    };

    if target_w > max_w {
        target_w = max_w;
        target_h = target_w / ratio;
    }
    if target_h > max_h {
        target_h = max_h;
        target_w = target_h * ratio;
    }

    let final_w = target_w.round().max(MIN_WINDOW_DIM as f64) as u32;
    let final_h = target_h.round().max(MIN_WINDOW_DIM as f64) as u32;

    let center_x = cur_pos.x + (cur_size.width as i32) / 2;
    let center_y = cur_pos.y + (cur_size.height as i32) / 2;
    let margin = 16;
    let min_x = mon_x + margin;
    let min_y = mon_y + margin;
    let max_x = (mon_x + mon_w as i32 - final_w as i32 - margin).max(min_x);
    let max_y = (mon_y + mon_h as i32 - final_h as i32 - margin).max(min_y);

    let new_x = (center_x - (final_w as i32) / 2).clamp(min_x, max_x);
    let new_y = (center_y - (final_h as i32) / 2).clamp(min_y, max_y);

    let _ = window.set_size(PhysicalSize::new(final_w, final_h));
    let _ = window.set_position(PhysicalPosition::new(new_x, new_y));
}

#[cfg(windows)]
pub fn apply_mac_window_style(window: &WebviewWindow) {
    use std::ffi::c_void;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWCP_ROUND, DWMWA_BORDER_COLOR, DWMWA_WINDOW_CORNER_PREFERENCE,
    };
    use windows_sys::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
    use windows_sys::Win32::UI::WindowsAndMessaging::{WM_NCDESTROY, WM_SIZING};

    unsafe extern "system" fn aspect_subclass_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        subclass_id: usize,
        _ref_data: usize,
    ) -> LRESULT {
        match msg {
            WM_SIZING => {
                let aw = LOCKED_ASPECT_W.load(Ordering::Relaxed);
                let ah = LOCKED_ASPECT_H.load(Ordering::Relaxed);
                if aw > 0 && ah > 0 && lparam != 0 {
                    let rect = &mut *(lparam as *mut RECT);
                    constrain_rect_to_aspect(
                        &mut rect.left,
                        &mut rect.top,
                        &mut rect.right,
                        &mut rect.bottom,
                        wparam as u32,
                        aw,
                        ah,
                    );
                    return 1;
                }
            }
            WM_NCDESTROY => {
                RemoveWindowSubclass(hwnd, Some(aspect_subclass_proc), subclass_id);
            }
            _ => {}
        }
        DefSubclassProc(hwnd, msg, wparam, lparam)
    }

    let Ok(raw_hwnd) = window.hwnd() else {
        return;
    };
    let hwnd = raw_hwnd.0 as HWND;

    unsafe {
        // Windows 11 native rounded corners (gracefully ignored on Windows 10)
        let corner_pref: i32 = DWMWCP_ROUND;
        #[allow(clippy::unnecessary_cast)]
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE as u32,
            &corner_pref as *const i32 as *const c_void,
            std::mem::size_of::<i32>() as u32,
        );

        // Subtle macOS-like dark titanium hairline border (COLORREF = 0x00BBGGRR)
        let border_color: u32 = 0x0033_2F2D;
        #[allow(clippy::unnecessary_cast)]
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_BORDER_COLOR as u32,
            &border_color as *const u32 as *const c_void,
            std::mem::size_of::<u32>() as u32,
        );

        let _ = SetWindowSubclass(hwnd, Some(aspect_subclass_proc), SUBCLASS_ID, 0);
    }
}

#[cfg(not(windows))]
pub fn apply_mac_window_style(_window: &WebviewWindow) {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn constrains_all_drag_edges_to_exact_phone_aspect() {
        let (pw, ph) = (1080u32, 2400u32); // 9:20
        for edge in 1..=8 {
            let (mut l, mut t, mut r, mut b) = (100, 100, 620, 900);
            constrain_rect_to_aspect(&mut l, &mut t, &mut r, &mut b, edge, pw, ph);
            let w = (r - l) as f64;
            let h = (b - t) as f64;
            let ratio = w / h;
            let expected = pw as f64 / ph as f64;
            assert!(
                (ratio - expected).abs() < 0.015,
                "edge={edge} produced ratio={ratio} expected={expected} ({w}x{h})"
            );
        }
    }
}
