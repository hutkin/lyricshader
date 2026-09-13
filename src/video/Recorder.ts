import type { AudioEngine } from "../audio/AudioEngine";
import type { FrameGuide } from "../ui/FrameGuide";
import { downloadBlob } from "../util/download";
import { buildCroppedVideoTrack } from "./cropCapture";

const RECORDABLE_MIME_TYPES = [
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm",
];

function pickMimeType(): string {
  return RECORDABLE_MIME_TYPES.find((t) => MediaRecorder.isTypeSupported(t)) ?? "video/webm";
}

/**
 * Primary path: getDisplayMedia -- captures the actual rendered tab, so CSS lyric
 * styles (glow, kinetic pop, glitch, chaos), blend modes, and shader colors all appear
 * exactly as they do on screen. No canvas-composite approximation. One "share this tab"
 * click per recording, then auto-fullscreen.
 *
 * Layers path (layersMode = true, set via Export panel checkbox): canvas-composite,
 * kept for NLE workflows that need separate background and text tracks. Misses CSS
 * effects by design -- use when you want to re-composite in your NLE, not for a
 * finished master.
 */
export class Recorder {
  recording = false;
  layersMode = false;
  onStatusChange: (() => void) | null = null;

  private audio: AudioEngine;
  private frameGuide: FrameGuide;
  private glCanvas: HTMLCanvasElement;
  private enteredFullscreen = false;

  // Primary path
  private displayStream: MediaStream | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private cropTeardown: (() => void) | null = null;

  // Layers path
  private compositeTeardown: (() => void) | null = null;
  private bgRecorder: MediaRecorder | null = null;
  private bgChunks: Blob[] = [];
  private txtRecorder: MediaRecorder | null = null;
  private txtChunks: Blob[] = [];

  // Text canvas -- still updated on lyric changes (used by layers path; no-op in primary path)
  private textCanvas: HTMLCanvasElement;
  private textCtx: CanvasRenderingContext2D;
  private _lastTextArgs: [string | null, string, number] | null = null;

  private startedAt = 0;
  private titleTimer: number | undefined;
  private readonly baseTitle = document.title;

  constructor(audio: AudioEngine, frameGuide: FrameGuide, glCanvas: HTMLCanvasElement) {
    this.audio = audio;
    this.frameGuide = frameGuide;
    this.glCanvas = glCanvas;

    this.textCanvas = document.createElement("canvas");
    const ctx = this.textCanvas.getContext("2d");
    if (!ctx) throw new Error("2D context unavailable for text layer");
    this.textCtx = ctx;
    this.resizeTextCanvas();
    window.addEventListener("resize", () => this.resizeTextCanvas());
  }

  private resizeTextCanvas() {
    this.textCanvas.width = window.innerWidth;
    this.textCanvas.height = window.innerHeight;
    if (this._lastTextArgs) this.updateTextLayer(...this._lastTextArgs);
  }

  /** Called on every lyric line change. Used by layers path; no-op cost in primary path. */
  updateTextLayer(text: string | null, fontFamily: string, fontWeight: number) {
    this._lastTextArgs = [text, fontFamily, fontWeight];
    const { textCtx: ctx, textCanvas: canvas } = this;
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (!text) return;
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const maxWidth = canvas.width * 0.86;
    let fontSize = Math.min(canvas.height * 0.22, 220);
    const cssFont = (sz: number) => `${fontWeight} ${sz}px ${fontFamily}`;
    ctx.font = cssFont(fontSize);
    while (fontSize > 20 && ctx.measureText(text).width > maxWidth) {
      fontSize -= 4;
      ctx.font = cssFont(fontSize);
    }
    ctx.fillText(text, canvas.width / 2, canvas.height / 2);
  }

  async start() {
    if (this.recording) return;
    if (this.layersMode) { await this.startLayers(); return; }

    // Show the "share this tab" picker. Must be called within the user gesture
    // (no awaits before this) so the browser allows it.
    let displayStream: MediaStream;
    try {
      displayStream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: false });
    } catch (err) {
      if (err instanceof DOMException && err.name === "NotAllowedError") return; // user cancelled
      throw err;
    }

    // Picker dismissal is itself a user interaction, so requestFullscreen works here.
    if (!document.fullscreenElement) {
      await document.documentElement.requestFullscreen().catch(() => {});
      this.enteredFullscreen = true;
      // One frame for the canvas to resize after fullscreen.
      await new Promise<void>(r => requestAnimationFrame(() => r()));
    }

    document.body.classList.add("recording");
    // One frame for body.recording to hide UI chrome before capture starts.
    await new Promise<void>(r => requestAnimationFrame(() => r()));

    const crop = this.frameGuide.getCropFraction() ?? { x: 0, y: 0, w: 1, h: 1 };
    const isPortrait = this.frameGuide.modeName === "9:16";
    const outW = isPortrait ? 1080 : 1920;
    const outH = isPortrait ? 1920 : 1080;

    let videoTrack: MediaStreamTrack;
    try {
      const { track, stop } = await buildCroppedVideoTrack(displayStream, crop, outW, outH);
      this.cropTeardown = stop;
      videoTrack = track;
    } catch {
      videoTrack = displayStream.getVideoTracks()[0];
    }

    const audioStream = this.audio.captureAudioStream();
    this.displayStream = displayStream;
    this.chunks = [];

    const recorder = new MediaRecorder(
      new MediaStream([videoTrack, ...audioStream.getAudioTracks()]),
      { mimeType: pickMimeType() },
    );
    recorder.ondataavailable = (e) => { if (e.data.size > 0) this.chunks.push(e.data); };
    recorder.onstop = () => this.finish();
    recorder.start(1000);
    this.mediaRecorder = recorder;

    // If user stops the screen share from the browser toolbar, stop cleanly.
    displayStream.getVideoTracks()[0].addEventListener("ended", () => this.stop());

    this.recording = true;
    this.startedAt = performance.now();
    this.updateTitle();
    this.titleTimer = window.setInterval(() => this.updateTitle(), 500);
    this.onStatusChange?.();
  }

  /** Layers path: canvas-composite for NLE use. Separate background + text webms. */
  private async startLayers() {
    if (!document.fullscreenElement) {
      try {
        await document.documentElement.requestFullscreen();
        this.enteredFullscreen = true;
        await new Promise<void>(r => requestAnimationFrame(() => r()));
      } catch { this.enteredFullscreen = false; }
    }

    document.body.classList.add("recording");

    const audioStream = this.audio.captureAudioStream();
    const audioTracks = audioStream.getAudioTracks();
    const crop = this.frameGuide.getCropFraction();
    const isPortrait = this.frameGuide.modeName === "9:16";
    const outW = isPortrait ? 1080 : 1920;
    const outH = isPortrait ? 1920 : 1080;

    const buildComposite = (w: number, h: number) => {
      const canvas = document.createElement("canvas");
      canvas.width = w; canvas.height = h;
      const ctx = canvas.getContext("2d")!;
      let alive = true;
      const draw = () => {
        if (!alive) return;
        ctx.drawImage(this.glCanvas, 0, 0, w, h);
        ctx.globalCompositeOperation = "screen";
        ctx.drawImage(this.textCanvas, 0, 0, w, h);
        ctx.globalCompositeOperation = "source-over";
        requestAnimationFrame(draw);
      };
      requestAnimationFrame(draw);
      return { stream: canvas.captureStream(30), stop: () => { alive = false; } };
    };

    let videoTrack: MediaStreamTrack;
    if (crop) {
      const { stream, stop } = buildComposite(window.innerWidth, window.innerHeight);
      this.compositeTeardown = stop;
      try {
        const { track, stop: cs } = await buildCroppedVideoTrack(stream, crop, outW, outH);
        this.cropTeardown = cs; videoTrack = track;
      } catch { videoTrack = stream.getVideoTracks()[0]; }
    } else {
      const { stream, stop } = buildComposite(outW, outH);
      this.compositeTeardown = stop;
      videoTrack = stream.getVideoTracks()[0];
    }

    this.chunks = [];
    const recorder = new MediaRecorder(new MediaStream([videoTrack, ...audioTracks]), { mimeType: pickMimeType() });
    recorder.ondataavailable = (e) => { if (e.data.size > 0) this.chunks.push(e.data); };
    recorder.onstop = () => this.finish();
    recorder.start(1000);
    this.mediaRecorder = recorder;

    this.bgChunks = [];
    this.bgRecorder = new MediaRecorder(
      new MediaStream([this.glCanvas.captureStream(30).getVideoTracks()[0], ...audioTracks]),
      { mimeType: pickMimeType() },
    );
    this.bgRecorder.ondataavailable = (e) => { if (e.data.size > 0) this.bgChunks.push(e.data); };
    this.bgRecorder.onstop = () => this.finishLayer("background", this.bgChunks);
    this.bgRecorder.start(1000);

    this.txtChunks = [];
    this.txtRecorder = new MediaRecorder(
      new MediaStream([this.textCanvas.captureStream(30).getVideoTracks()[0], ...audioTracks]),
      { mimeType: pickMimeType() },
    );
    this.txtRecorder.ondataavailable = (e) => { if (e.data.size > 0) this.txtChunks.push(e.data); };
    this.txtRecorder.onstop = () => this.finishLayer("text", this.txtChunks);
    this.txtRecorder.start(1000);

    this.recording = true;
    this.startedAt = performance.now();
    this.updateTitle();
    this.titleTimer = window.setInterval(() => this.updateTitle(), 500);
    this.onStatusChange?.();
  }

  stop() {
    if (!this.recording) return;
    this.mediaRecorder?.stop();
    this.displayStream?.getTracks().forEach((t) => t.stop());
    this.displayStream = null;
    this.bgRecorder?.stop(); this.bgRecorder = null;
    this.txtRecorder?.stop(); this.txtRecorder = null;
    this.compositeTeardown?.(); this.compositeTeardown = null;
    this.cropTeardown?.(); this.cropTeardown = null;
    this.recording = false;
    document.body.classList.remove("recording");
    window.clearInterval(this.titleTimer);
    document.title = this.baseTitle;
    if (this.enteredFullscreen) {
      document.exitFullscreen().catch(() => {});
      this.enteredFullscreen = false;
    }
    this.onStatusChange?.();
  }

  toggle() {
    if (this.recording) this.stop(); else void this.start();
  }

  private updateTitle() {
    const secs = Math.floor((performance.now() - this.startedAt) / 1000);
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    document.title = `● REC ${m}:${String(s).padStart(2, "0")} — ${this.baseTitle}`;
  }

  private finish() {
    if (this.chunks.length === 0) return;
    const blob = new Blob(this.chunks, { type: "video/webm" });
    this.chunks = [];
    void this.transcodeAndDownload(`lyric-vj-${Date.now()}${this.layersMode ? "-merged" : ""}`, blob);
  }

  private finishLayer(label: string, chunks: Blob[]) {
    if (chunks.length === 0) return;
    void this.transcodeAndDownload(`lyric-vj-${Date.now()}-${label}`, new Blob(chunks, { type: "video/webm" }));
  }

  private async transcodeAndDownload(stem: string, webm: Blob) {
    document.title = `⚙ transcoding ${stem}…`;
    try {
      const form = new FormData();
      form.append("video", webm, `${stem}.webm`);
      const res = await fetch("/api/export/transcode", { method: "POST", body: form });
      if (!res.ok) {
        const { error } = await res.json().catch(() => ({ error: `server ${res.status}` }));
        console.warn("transcode failed, downloading webm instead:", error);
        downloadBlob(`${stem}.webm`, webm);
      } else {
        downloadBlob(`${stem}.mp4`, await res.blob());
      }
    } catch (err) {
      console.warn("transcode unreachable, downloading webm instead:", err);
      downloadBlob(`${stem}.webm`, webm);
    } finally {
      document.title = this.baseTitle;
    }
  }
}
