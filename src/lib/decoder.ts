import { concatUint8Arrays, containsSps, extractAvcCodecString } from "./h264";

export interface DecoderCallbacks {
  onResolution?: (width: number, height: number) => void;
  onFps?: (fps: number) => void;
  onRequestKeyframe?: () => void;
  onError?: (message: string) => void;
}

/**
 * Zero-datamosh, ultra-low-latency hardware H.264 WebCodecs decoder + HiDPI Canvas presenter.
 *
 * Crucial H.264 integrity guarantee:
 * - NEVER drop an individual P-frame (delta frame) mid-GOP, because subsequent P-frames reference
 *   it and dropping even one causes severe smearing/datamoshing until the next IDR keyframe.
 * - Latency is kept near zero AFTER decoding via a single-slot `pendingFrame` presenter (if a
 *   newer decoded VideoFrame arrives before vsync, the stale decoded frame is closed safely
 *   without ever corrupting the H.264 DPB reference buffer).
 */
export class LowLatencyH264Decoder {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private callbacks: DecoderCallbacks;

  private decoder: VideoDecoder | null = null;
  private cachedConfig: Uint8Array | null = null;
  private configured = false;
  private awaitingKeyframe = true;
  private lastResetRequestMs = 0;

  private codedWidth = 0;
  private codedHeight = 0;

  private pendingFrame: VideoFrame | null = null;
  private rafId: number | null = null;
  private disposed = false;

  private framesInWindow = 0;
  private lastFpsTick = performance.now();

  constructor(canvas: HTMLCanvasElement, callbacks: DecoderCallbacks = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", {
      alpha: false,
      desynchronized: true,
    });
    this.callbacks = callbacks;
  }

  public isSupported(): boolean {
    return typeof VideoDecoder !== "undefined" && typeof EncodedVideoChunk !== "undefined";
  }

  public handleSessionMeta(width: number, height: number): void {
    if (this.disposed) return;
    if (width <= 0 || height <= 0) return;

    const changed = width !== this.codedWidth || height !== this.codedHeight;
    this.codedWidth = width;
    this.codedHeight = height;

    if (changed) {
      this.resetDecoderForStreamChange();
      this.callbacks.onResolution?.(width, height);
    }
  }

  public handleVideoPacket(
    isConfig: boolean,
    isKeyframe: boolean,
    ptsUs: number,
    payload: Uint8Array
  ): void {
    if (this.disposed) return;
    if (!this.isSupported()) {
      this.callbacks.onError?.("当前 WebView2 环境不支持 WebCodecs 硬件解码");
      return;
    }

    if (isConfig) {
      this.cachedConfig = new Uint8Array(payload);
      this.configureDecoder(this.cachedConfig);
      return;
    }

    if (!this.configured || !this.decoder || this.decoder.state !== "configured") {
      if (this.cachedConfig) {
        this.configureDecoder(this.cachedConfig);
      } else if (isKeyframe && containsSps(payload)) {
        this.configureDecoder(payload);
      } else {
        return;
      }
    }

    if (this.awaitingKeyframe && !isKeyframe) {
      return;
    }

    // Extreme stall recovery (e.g., Windows woke from sleep / UAC freeze):
    // Instead of dropping a single P-frame (which smears!), cleanly wait for a fresh IDR keyframe.
    if (!isKeyframe && this.decoder && this.decoder.decodeQueueSize > 24) {
      this.awaitingKeyframe = true;
      const now = performance.now();
      if (now - this.lastResetRequestMs > 1200) {
        this.lastResetRequestMs = now;
        this.callbacks.onRequestKeyframe?.();
      }
      return;
    }

    let chunkData = payload;
    if (isKeyframe && this.cachedConfig && !containsSps(payload)) {
      chunkData = concatUint8Arrays(this.cachedConfig, payload);
    }

    try {
      const chunk = new EncodedVideoChunk({
        type: isKeyframe ? "key" : "delta",
        timestamp: ptsUs,
        data: chunkData,
      });
      this.decoder!.decode(chunk);
      if (isKeyframe) {
        this.awaitingKeyframe = false;
      }
    } catch (err) {
      this.awaitingKeyframe = true;
      const now = performance.now();
      if (now - this.lastResetRequestMs > 1200) {
        this.lastResetRequestMs = now;
        this.callbacks.onRequestKeyframe?.();
      }
      console.warn("WebCodecs decode warning:", err);
    }
  }

  public async capturePngBlob(): Promise<Blob | null> {
    return new Promise((resolve) => {
      this.canvas.toBlob((blob) => resolve(blob), "image/png");
    });
  }

  public dispose(): void {
    this.disposed = true;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.pendingFrame) {
      this.pendingFrame.close();
      this.pendingFrame = null;
    }
    if (this.decoder) {
      try {
        if (this.decoder.state !== "closed") {
          this.decoder.close();
        }
      } catch {
        // ignore close errors
      }
      this.decoder = null;
    }
    this.cachedConfig = null;
    this.configured = false;
  }

  private resetDecoderForStreamChange(): void {
    this.configured = false;
    this.awaitingKeyframe = true;
    if (this.decoder) {
      try {
        if (this.decoder.state !== "closed") {
          this.decoder.reset();
        }
      } catch {
        this.decoder = null;
      }
    }
  }

  private configureDecoder(configBytes: Uint8Array): void {
    const codec = extractAvcCodecString(configBytes);
    if (!this.decoder || this.decoder.state === "closed") {
      this.decoder = new VideoDecoder({
        output: (frame) => this.enqueueFrame(frame),
        error: (err) => {
          this.configured = false;
          this.awaitingKeyframe = true;
          this.callbacks.onRequestKeyframe?.();
          this.callbacks.onError?.(`硬件解码器恢复中: ${err.message}`);
        },
      });
    }

    const config: VideoDecoderConfig = {
      codec,
      hardwareAcceleration: "prefer-hardware",
      optimizeForLatency: true,
    };
    if (this.codedWidth > 0 && this.codedHeight > 0) {
      config.codedWidth = this.codedWidth;
      config.codedHeight = this.codedHeight;
    }

    try {
      this.decoder.configure(config);
      this.configured = true;
      this.awaitingKeyframe = true;
    } catch (err) {
      try {
        this.decoder.configure({
          ...config,
          codec: "avc1.64002a",
        });
        this.configured = true;
        this.awaitingKeyframe = true;
      } catch (fallbackErr) {
        this.callbacks.onError?.(
          `无法配置 H.264 硬件解码 (${codec}): ${String(fallbackErr ?? err)}`
        );
      }
    }
  }

  private enqueueFrame(frame: VideoFrame): void {
    if (this.disposed) {
      frame.close();
      return;
    }
    if (this.pendingFrame) {
      this.pendingFrame.close();
    }
    this.pendingFrame = frame;

    if (this.rafId === null) {
      this.rafId = requestAnimationFrame(() => this.presentLatestFrame());
    }
  }

  private presentLatestFrame(): void {
    this.rafId = null;
    const frame = this.pendingFrame;
    this.pendingFrame = null;
    if (!frame || this.disposed) {
      frame?.close();
      return;
    }

    try {
      const displayW = frame.displayWidth || this.codedWidth;
      const displayH = frame.displayHeight || this.codedHeight;

      if (displayW > 0 && displayH > 0) {
        const dpr = Math.min(window.devicePixelRatio || 1, 3);
        const cssW = Math.max(1, Math.round(this.canvas.clientWidth || displayW));
        const cssH = Math.max(1, Math.round(this.canvas.clientHeight || displayH));
        const targetW = Math.min(displayW, Math.round(cssW * dpr));
        const targetH = Math.min(displayH, Math.round(cssH * dpr));

        if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
          this.canvas.width = targetW;
          this.canvas.height = targetH;
        }

        if (this.ctx) {
          this.ctx.imageSmoothingEnabled = true;
          this.ctx.imageSmoothingQuality = "high";
          this.ctx.drawImage(frame, 0, 0, targetW, targetH);
        }
      }

      this.framesInWindow += 1;
      const now = performance.now();
      const elapsed = now - this.lastFpsTick;
      if (elapsed >= 1000) {
        const fps = Math.round((this.framesInWindow * 1000) / elapsed);
        this.framesInWindow = 0;
        this.lastFpsTick = now;
        this.callbacks.onFps?.(fps);
      }
    } finally {
      frame.close();
    }
  }
}
