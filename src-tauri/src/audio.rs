use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Duration;

/// scrcpy AudioConfig always streams 48,000 Hz stereo 16-bit signed LE PCM in RAW mode.
pub const SCRCPY_AUDIO_SAMPLE_RATE: u32 = 48_000;

struct AudioShared {
    ring: Mutex<VecDeque<(f32, f32)>>,
    out_sample_rate: AtomicU32,
    muted: AtomicBool,
    volume_pct: AtomicU32,
    stop_flag: AtomicBool,
}

/// Native low-latency Windows WASAPI (via cpal) audio sink with automatic sample-rate adaptation
/// and tight jitter-buffer drift control so video & audio stay locked in sync.
pub struct AudioPlayer {
    shared: Arc<AudioShared>,
    resample_cursor: f64,
    last_sample: (f32, f32),
    thread: Option<JoinHandle<()>>,
}

impl AudioPlayer {
    pub fn start(initial_volume_pct: u32) -> Result<Self, String> {
        let shared = Arc::new(AudioShared {
            ring: Mutex::new(VecDeque::with_capacity(8192)),
            out_sample_rate: AtomicU32::new(SCRCPY_AUDIO_SAMPLE_RATE),
            muted: AtomicBool::new(false),
            volume_pct: AtomicU32::new(initial_volume_pct.min(100)),
            stop_flag: AtomicBool::new(false),
        });

        let (init_tx, init_rx) = std::sync::mpsc::channel::<Result<(), String>>();
        let shared_for_thread = shared.clone();

        let handle = std::thread::Builder::new()
            .name("mirrorglass-audio".to_string())
            .spawn(move || {
                match start_cpal_stream(shared_for_thread.clone()) {
                    Ok(stream) => {
                        let _ = init_tx.send(Ok(()));
                        while !shared_for_thread.stop_flag.load(Ordering::Relaxed) {
                            std::thread::sleep(Duration::from_millis(40));
                        }
                        drop(stream);
                    }
                    Err(e) => {
                        let _ = init_tx.send(Err(e));
                    }
                }
            })
            .map_err(|e| format!("无法启动音频播放线程: {e}"))?;

        match init_rx.recv_timeout(Duration::from_secs(3)) {
            Ok(Ok(())) => Ok(Self {
                shared,
                resample_cursor: 0.0,
                last_sample: (0.0, 0.0),
                thread: Some(handle),
            }),
            Ok(Err(e)) => {
                shared.stop_flag.store(true, Ordering::Relaxed);
                let _ = handle.join();
                Err(e)
            }
            Err(_) => {
                shared.stop_flag.store(true, Ordering::Relaxed);
                Err("初始化系统音频设备超时".to_string())
            }
        }
    }

    pub fn set_muted(&self, muted: bool) {
        self.shared.muted.store(muted, Ordering::Relaxed);
    }

    pub fn set_volume_pct(&self, pct: u32) {
        self.shared
            .volume_pct
            .store(pct.min(100), Ordering::Relaxed);
    }

    pub fn push_pcm_i16_le(&mut self, bytes: &[u8]) {
        let frames = decode_pcm_i16_le_stereo(bytes);
        if frames.is_empty() {
            return;
        }

        let out_rate = self
            .shared
            .out_sample_rate
            .load(Ordering::Relaxed)
            .max(8_000);

        let resampled = resample_stereo_linear(
            &frames,
            SCRCPY_AUDIO_SAMPLE_RATE,
            out_rate,
            &mut self.resample_cursor,
            &mut self.last_sample,
        );

        if let Ok(mut ring) = self.shared.ring.lock() {
            ring.extend(resampled);

            // Drift protection: keep audio tightly synced (~45-130ms) behind video
            let max_frames = (out_rate as usize * 13) / 100; // 130 ms ceiling
            let target_frames = (out_rate as usize * 5) / 100; // trim to 50 ms
            if ring.len() > max_frames {
                let drop_count = ring.len().saturating_sub(target_frames);
                ring.drain(..drop_count);
            }
        }
    }

    pub fn stop(&mut self) {
        self.shared.stop_flag.store(true, Ordering::Relaxed);
        let _ = self.thread.take();
    }
}

impl Drop for AudioPlayer {
    fn drop(&mut self) {
        self.shared.stop_flag.store(true, Ordering::Relaxed);
    }
}

fn start_cpal_stream(shared: Arc<AudioShared>) -> Result<cpal::Stream, String> {
    let host = cpal::default_host();
    let device = host
        .default_output_device()
        .ok_or_else(|| "未检测到可用的电脑音频输出设备".to_string())?;
    let default_cfg = device
        .default_output_config()
        .map_err(|e| format!("无法获取音频输出配置: {e}"))?;

    let sample_format = default_cfg.sample_format();
    let channels = default_cfg.channels() as usize;
    let sample_rate = default_cfg.sample_rate().0;
    shared.out_sample_rate.store(sample_rate, Ordering::Relaxed);

    let config: cpal::StreamConfig = default_cfg.into();
    let err_fn = |err| {
        eprintln!("MirrorGlass audio stream warning: {err}");
    };

    let stream = match sample_format {
        SampleFormat::F32 => build_stream::<f32>(&device, &config, channels, shared, err_fn)?,
        SampleFormat::I16 => build_stream::<i16>(&device, &config, channels, shared, err_fn)?,
        SampleFormat::U16 => build_stream::<u16>(&device, &config, channels, shared, err_fn)?,
        other => {
            return Err(format!("不支持的音频采样格式: {other:?}"));
        }
    };

    stream
        .play()
        .map_err(|e| format!("启动音频播放流失败: {e}"))?;
    Ok(stream)
}

fn build_stream<T>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    channels: usize,
    shared: Arc<AudioShared>,
    err_fn: impl FnMut(cpal::StreamError) + Send + 'static,
) -> Result<cpal::Stream, String>
where
    T: SizedSample + FromSample<f32>,
{
    let ch = channels.max(1);
    device
        .build_output_stream(
            config,
            move |output: &mut [T], _: &cpal::OutputCallbackInfo| {
                let muted = shared.muted.load(Ordering::Relaxed);
                let gain = if muted {
                    0.0
                } else {
                    (shared.volume_pct.load(Ordering::Relaxed) as f32) / 100.0
                };

                if let Ok(mut ring) = shared.ring.lock() {
                    for frame in output.chunks_exact_mut(ch) {
                        if let Some((l, r)) = ring.pop_front() {
                            let sl = (l * gain).clamp(-1.0, 1.0);
                            let sr = (r * gain).clamp(-1.0, 1.0);
                            if ch == 1 {
                                frame[0] = T::from_sample((sl + sr) * 0.5);
                            } else {
                                frame[0] = T::from_sample(sl);
                                frame[1] = T::from_sample(sr);
                                for extra in &mut frame[2..] {
                                    *extra = T::EQUILIBRIUM;
                                }
                            }
                        } else {
                            for sample in frame.iter_mut() {
                                *sample = T::EQUILIBRIUM;
                            }
                        }
                    }
                } else {
                    for sample in output.iter_mut() {
                        *sample = T::EQUILIBRIUM;
                    }
                }
            },
            err_fn,
            None,
        )
        .map_err(|e| format!("创建音频输出流失败: {e}"))
}

pub fn decode_pcm_i16_le_stereo(bytes: &[u8]) -> Vec<(f32, f32)> {
    let mut out = Vec::with_capacity(bytes.len() / 4);
    for chunk in bytes.as_chunks::<4>().0 {
        let l = i16::from_le_bytes([chunk[0], chunk[1]]) as f32 / 32768.0;
        let r = i16::from_le_bytes([chunk[2], chunk[3]]) as f32 / 32768.0;
        out.push((l, r));
    }
    out
}

pub fn resample_stereo_linear(
    input: &[(f32, f32)],
    in_rate: u32,
    out_rate: u32,
    cursor: &mut f64,
    last_sample: &mut (f32, f32),
) -> Vec<(f32, f32)> {
    if input.is_empty() {
        return Vec::new();
    }
    if in_rate == out_rate {
        *last_sample = *input.last().unwrap_or(last_sample);
        return input.to_vec();
    }

    let step = (in_rate as f64) / (out_rate as f64);
    let est_len = ((input.len() as f64) / step).ceil() as usize + 2;
    let mut out = Vec::with_capacity(est_len);

    let prev = *last_sample;
    let len = input.len();
    let mut pos = *cursor;

    while pos < len as f64 {
        let idx = pos.floor() as isize;
        let frac = (pos - idx as f64) as f32;
        let s0 = if idx < 0 { prev } else { input[idx as usize] };
        let s1 = if idx + 1 < len as isize {
            input[(idx + 1) as usize]
        } else {
            input[len - 1]
        };
        let l = s0.0 + (s1.0 - s0.0) * frac;
        let r = s0.1 + (s1.1 - s0.1) * frac;
        out.push((l, r));
        pos += step;
    }

    *cursor = pos - len as f64;
    *last_sample = input[len - 1];
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_interleaved_stereo_i16_le() {
        let mut bytes = Vec::new();
        bytes.extend_from_slice(&16384i16.to_le_bytes());
        bytes.extend_from_slice(&(-16384i16).to_le_bytes());
        let frames = decode_pcm_i16_le_stereo(&bytes);
        assert_eq!(frames.len(), 1);
        assert!((frames[0].0 - 0.5).abs() < 1e-4);
        assert!((frames[0].1 + 0.5).abs() < 1e-4);
    }

    #[test]
    fn resamples_48k_to_44100_without_drift() {
        let input: Vec<(f32, f32)> = (0..480).map(|i| (i as f32 / 480.0, 0.25)).collect();
        let mut cursor = 0.0;
        let mut last = (0.0, 0.0);
        let out = resample_stereo_linear(&input, 48_000, 44_100, &mut cursor, &mut last);
        assert!((439..=443).contains(&out.len()));
    }
}
