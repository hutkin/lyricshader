import type { AudioEngine } from "../audio/AudioEngine";
import type { VisualEngine } from "../visuals/Renderer";
import { LYRIC_STYLES, type LyricOverlay } from "../lyrics/LyricOverlay";
import { TEXT_MASK_FONTS, type TextMaskRenderer } from "../visuals/TextMaskRenderer";
import type { FrameGuide } from "../ui/FrameGuide";
import type { AutomationTrack, AutomationParam, Keyframe } from "./AutomationTrack";
import { buildCroppedVideoTrack } from "./cropCapture";
import { downloadBlob } from "../util/download";

const RECORDABLE_MIME_TYPES = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];
function pickMimeType(): string {
  return RECORDABLE_MIME_TYPES.find((t) => MediaRecorder.isTypeSupported(t)) ?? "video/webm";
}

const REPLAY_PARAMS: AutomationParam[] = ["scene", "hue", "intensity", "speed", "lyricStyle", "font", "typoScene", "strobe"];

const DECISIONS_EXPORT_PARAMS: AutomationParam[] = ["scene", "hue", "lyricStyle", "font", "typoScene", "strobe"];

/**
 * The "export" jukebox chip: plays the whole song once, start to finish, unattended --
 * replaying the automation timeline (every scene/hue/intensity/speed/lyric-style/font
 * change made across however many sessions on this song, see AutomationTrack) instead of
 * requiring the performance to be redone live while holding R. It still has to go
 * through getDisplayMedia once (a browser can't be scripted around that "share this
 * tab" picker) and still captures the real DOM+canvas composite the same way Recorder
 * does, for the same reason (5 of 6 lyric styles are DOM, not canvas) -- the difference
 * is every setting drives itself from the timeline, the output is always cropped to a
 * fixed 1920x1080/1080x1920 (matching the frame guide's aspect if it's on, defaulting to
 * 16:9 if it's off) rather than whatever shape the window happens to be, and the
 * recording is sent through the local backend's /api/export/transcode (ffmpeg) to land
 * as an H.264 MP4 at YouTube's own recommended encode settings instead of a raw .webm.
 */
export class Exporter {
  exporting = false;
  onStatusChange: ((status: string) => void) | null = null;

  private audio: AudioEngine;
  private visual: VisualEngine;
  private lyricOverlay: LyricOverlay;
  private textMask: TextMaskRenderer;
  private frameGuide: FrameGuide;
  private automation: AutomationTrack;

  private displayStream: MediaStream | null = null;
  private enteredFullscreen = false;
  private cropTeardown: (() => void) | null = null;
  private compositorTeardown: (() => void) | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private replayRaf: number | null = null;
  private lastApplied = new Map<AutomationParam, number | string>();
  // True only after an explicit importDecisions() or snapshotCurrentAsDecisions() call.
  // startDirect() auto-snapshots if this is false so you always get what's on screen.
  private decisionsLocked = false;

  // Text canvas -- same logic as Recorder's, fed by main.ts via updateTextLayer().
  private textCanvas: HTMLCanvasElement = document.createElement("canvas");
  private textCtx: CanvasRenderingContext2D = (() => {
    const ctx = this.textCanvas.getContext("2d");
    if (!ctx) throw new Error("2D context unavailable for export text layer");
    return ctx;
  })();
  private _lastTextArgs: [string | null, string, number] | null = null;

  constructor(
    audio: AudioEngine,
    visual: VisualEngine,
    lyricOverlay: LyricOverlay,
    textMask: TextMaskRenderer,
    frameGuide: FrameGuide,
    automation: AutomationTrack,
  ) {
    this.audio = audio;
    this.visual = visual;
    this.lyricOverlay = lyricOverlay;
    this.textMask = textMask;
    this.frameGuide = frameGuide;
    this.automation = automation;
  }

  async start() {
    if (this.exporting) return;
    if (this.audio.duration <= 0) {
      this.onStatusChange?.("load a song first");
      return;
    }

    let displayStream: MediaStream;
    try {
      displayStream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: false });
    } catch (err) {
      // Cancelled the "share this tab" picker -- not a real error.
      if (err instanceof DOMException && err.name === "NotAllowedError") return;
      throw err;
    }

    // Picker dismissal is a user interaction, so requestFullscreen works here.
    if (!document.fullscreenElement) {
      await document.documentElement.requestFullscreen().catch(() => {});
      this.enteredFullscreen = true;
      // One frame for the canvas to resize after fullscreen.
      await new Promise<void>(r => requestAnimationFrame(() => r()));
    }

    // Hide UI chrome -- one frame for it to take effect before capture reads the frame.
    document.body.classList.add("recording");
    await new Promise<void>(r => requestAnimationFrame(() => r()));

    const crop = this.frameGuide.getCropFraction() ?? { x: 0, y: 0, w: 1, h: 1 };
    const width = this.frameGuide.modeName === "9:16" ? 1080 : 1920;
    const height = this.frameGuide.modeName === "9:16" ? 1920 : 1080;

    let videoTrack: MediaStreamTrack;
    try {
      const { track, stop } = await buildCroppedVideoTrack(displayStream, crop, width, height);
      videoTrack = track;
      this.cropTeardown = stop;
    } catch (err) {
      document.body.classList.remove("recording");
      displayStream.getTracks().forEach((t) => t.stop());
      throw err;
    }

    const audioStream = this.audio.captureAudioStream();
    const combined = new MediaStream([videoTrack, ...audioStream.getAudioTracks()]);

    this.chunks = [];
    const recorder = new MediaRecorder(combined, { mimeType: pickMimeType() });
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) this.chunks.push(e.data);
    };
    recorder.onstop = () => void this.finish();
    recorder.start(1000);

    this.mediaRecorder = recorder;
    this.displayStream = displayStream;
    this.exporting = true;
    this.lastApplied.clear();

    displayStream.getVideoTracks()[0].addEventListener("ended", () => this.stop());
    this.audio.audioEl.addEventListener("ended", this.handleEnded, { once: true });

    this.audio.seekTo(0);
    await this.audio.play();
    this.onStatusChange?.("exporting — playing the whole song once, unattended…");
    this.replayTick();
  }

  private handleEnded = () => this.stop();

  /** Every frame: for each automated param, apply whatever the timeline says it should
   *  be at the current playhead -- silently, so replay doesn't itself record more
   *  keyframes. `lastApplied` just avoids redundantly re-calling an unchanged setter
   *  ~60x/sec; the setters themselves are idempotent either way. */
  private replayTick = () => {
    if (!this.exporting) return;
    const t = this.audio.currentTime;
    for (const param of REPLAY_PARAMS) {
      const value = this.automation.valueAt(param, t);
      if (value === undefined) continue;
      if (this.lastApplied.get(param) === value) continue;
      this.lastApplied.set(param, value);
      this.applyKeyframe(param, value);
    }
    this.replayRaf = requestAnimationFrame(this.replayTick);
  };

  private applyKeyframe(param: AutomationParam, value: number | string) {
    switch (param) {
      case "scene":
        this.visual.switchScene(value as number, true);
        break;
      case "hue":
        this.visual.setHue(value as number, true);
        break;
      case "intensity":
        this.visual.setIntensity(value as number, true);
        break;
      case "speed":
        this.visual.setSpeed(value as number, true);
        break;
      case "lyricStyle":
        this.lyricOverlay.setStyle(value as number, true);
        break;
      case "font": {
        const font = TEXT_MASK_FONTS.find((f) => f.name === value);
        if (font) {
          this.textMask.setFont(font, true);
          this.lyricOverlay.setFontFamily(font);
        }
        break;
      }
      case "typoScene": {
        const idx = value as number;
        if (idx < 0) this.visual.useBackgroundForText(true);
        else this.visual.selectTypographyScene(idx, true);
        break;
      }
      case "strobe":
        this.visual.setStrobe(value === 1, true);
        break;
    }
  }

  /** Called by main.ts on every lyric line change -- keeps the text canvas current for
   *  the direct (canvas-composite) export path. White text on black, Screen blend. */
  updateTextLayer(text: string | null, fontFamily: string, fontWeight: number) {
    this._lastTextArgs = [text, fontFamily, fontWeight];
    const { textCtx: ctx, textCanvas: canvas } = this;
    canvas.width = canvas.width || 1920; canvas.height = canvas.height || 1080;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (!text) return;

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

    const hue = this.visual.hue;
    const style = this.lyricOverlay.styleName;
    const cx = canvas.width / 2;
    const cy = canvas.height / 2;

    // Replicate the CSS text-shadow glow for the active lyric style.
    // Draw the glow pass first (large blur, semi-transparent), then crisp text on top.
    const glowParams: { blur: number; color: string }[] = (() => {
      switch (style) {
        case "clean":    return [{ blur: 60, color: `hsla(${hue},90%,55%,0.5)` },
                                 { blur: 20, color: `hsla(${hue},90%,65%,0.9)` }];
        case "kinetic":  return [{ blur: 30, color: `hsla(${hue},95%,60%,0.85)` }];
        case "chaos":    return [{ blur: 25, color: `hsla(${hue},100%,60%,0.8)` }];
        case "warp":     return [{ blur: 24, color: `hsla(${hue},90%,65%,0.85)` }];
        case "shred":    return [{ blur: 14, color: `hsla(${hue},100%,60%,0.9)` }];
        default:         return [{ blur: 20, color: `hsla(${hue},90%,65%,0.8)` }];
      }
    })();

    for (const { blur, color } of glowParams) {
      ctx.shadowBlur = blur;
      ctx.shadowColor = color;
      ctx.fillStyle = "#fff";
      ctx.fillText(text, cx, cy);
    }
    // Crisp white text on top, no shadow
    ctx.shadowBlur = 0;
    ctx.shadowColor = "transparent";
    ctx.fillStyle = "#fff";
    ctx.fillText(text, cx, cy);
  }

  /** Direct canvas-composite export: no getDisplayMedia, no screen-share picker.
   *  Reads the GL canvas directly (preserveDrawingBuffer: true) and composites the
   *  text layer over it via Screen blend at 1920×1080. Best quality when already
   *  fullscreen (source is at screen resolution); still works at any window size. */
  async startDirect() {
    if (this.exporting) return;
    if (this.audio.duration <= 0) { this.onStatusChange?.("load a song first"); return; }
    // Snapshot current look if no explicit decisions loaded — guarantees the export
    // always matches exactly what's on screen without font/scene drift from session history.
    if (!this.decisionsLocked) this.snapshotCurrentAsDecisions();

    // Fullscreen for max source resolution -- picker dismissal isn't needed here,
    // so we call requestFullscreen directly within the button click (user gesture).
    if (!document.fullscreenElement) {
      await document.documentElement.requestFullscreen().catch(() => {});
      this.enteredFullscreen = true;
      await new Promise<void>(r => requestAnimationFrame(() => r()));
    }

    document.body.classList.add("recording");
    await new Promise<void>(r => requestAnimationFrame(() => r()));

    // Apply initial automation state before recording starts so the first frame is correct.
    this.lastApplied.clear();
    for (const param of REPLAY_PARAMS) {
      const value = this.automation.valueAt(param, 0);
      if (value !== undefined) { this.applyKeyframe(param, value); this.lastApplied.set(param, value); }
    }
    // Two frames for the scene transition / font to land before capture starts.
    await new Promise<void>(r => requestAnimationFrame(() => r()));
    await new Promise<void>(r => requestAnimationFrame(() => r()));

    const W = 1920, H = 1080;
    this.textCanvas.width = W; this.textCanvas.height = H;
    if (this._lastTextArgs) this.updateTextLayer(...this._lastTextArgs);

    // Render the GL canvas at exactly 1920×1080 so there's no upscaling blur.
    // Restored in stop() via resize().
    this.visual.setExportSize(W, H);
    // Two frames for the new size to render through before capture starts.
    await new Promise<void>(r => requestAnimationFrame(() => r()));
    await new Promise<void>(r => requestAnimationFrame(() => r()));

    const compositor = document.createElement("canvas");
    compositor.width = W; compositor.height = H;
    const ctx = compositor.getContext("2d")!;
    const glCanvas = this.visual.domElement;

    let alive = true;
    const compositorTick = () => {
      if (!alive) return;
      ctx.drawImage(glCanvas, 0, 0, W, H);
      ctx.globalCompositeOperation = "screen";
      ctx.drawImage(this.textCanvas, 0, 0, W, H);
      ctx.globalCompositeOperation = "source-over";
      requestAnimationFrame(compositorTick);
    };
    requestAnimationFrame(compositorTick);
    this.compositorTeardown = () => { alive = false; };

    const audioStream = this.audio.captureAudioStream();
    const compositorStream = compositor.captureStream(30);
    this.chunks = [];

    // High intermediate bitrate so the WebM going into ffmpeg is lossless-ish.
    // The final H.264 at CRF 16 then has real quality to work with.
    const recorder = new MediaRecorder(
      new MediaStream([compositorStream.getVideoTracks()[0], ...audioStream.getAudioTracks()]),
      { mimeType: pickMimeType(), videoBitsPerSecond: 40_000_000 },
    );
    recorder.ondataavailable = (e) => { if (e.data.size > 0) this.chunks.push(e.data); };
    recorder.onstop = () => void this.finish();
    recorder.start(1000);
    this.mediaRecorder = recorder;
    this.exporting = true;

    this.audio.audioEl.addEventListener("ended", this.handleEnded, { once: true });
    this.audio.seekTo(0);
    await this.audio.play();
    this.onStatusChange?.("rendering direct — playing song once, no screen share needed…");
    this.replayTick();
  }

  stop() {
    if (!this.exporting) return;
    this.audio.audioEl.removeEventListener("ended", this.handleEnded);
    this.mediaRecorder?.stop();
    this.displayStream?.getTracks().forEach((t) => t.stop());
    this.displayStream = null;
    this.cropTeardown?.(); this.cropTeardown = null;
    this.compositorTeardown?.(); this.compositorTeardown = null;
    this.visual.resize(); // restore GL canvas to window dimensions
    if (this.replayRaf !== null) cancelAnimationFrame(this.replayRaf);
    this.replayRaf = null;
    this.exporting = false;
    document.body.classList.remove("recording");
    if (this.enteredFullscreen) {
      document.exitFullscreen().catch(() => {});
      this.enteredFullscreen = false;
    }
    this.audio.pause();
  }

  private async finish() {
    if (this.chunks.length === 0) return;
    const blob = new Blob(this.chunks, { type: "video/webm" });
    this.chunks = [];
    this.onStatusChange?.("encoding for YouTube (h.264/aac mp4, can take a minute)…");
    try {
      const form = new FormData();
      form.append("video", blob, "export.webm");
      const res = await fetch("/api/export/transcode", { method: "POST", body: form });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `transcode failed (${res.status})`);
      }
      const mp4 = await res.blob();
      downloadBlob(`lyric-vj-export-${Date.now()}.mp4`, mp4);
      this.onStatusChange?.("exported — .mp4 downloaded, ready to upload to YouTube");
    } catch (err) {
      this.onStatusChange?.(err instanceof Error ? err.message : String(err));
    }
  }

  /** Snapshot the app's current settings as a single t=0 keyframe for every param,
   *  replacing any accumulated session history. Use before "render direct" when you want
   *  the export to hold the current look throughout the whole song, with no changes. */
  snapshotCurrentAsDecisions() {
    const font = this.textMask.currentFont;
    const keyframes: Keyframe[] = [
      { time: 0, param: "scene",      value: this.visual.currentSceneIndex },
      { time: 0, param: "hue",        value: this.visual.hue },
      { time: 0, param: "intensity",  value: this.visual.intensity },
      { time: 0, param: "speed",      value: this.visual.speed },
      { time: 0, param: "lyricStyle", value: LYRIC_STYLES.indexOf(this.lyricOverlay.styleName) },
      { time: 0, param: "font",       value: font.name },
      { time: 0, param: "typoScene",  value: this.visual.currentTypographyIndex },
      { time: 0, param: "strobe",     value: this.visual.strobe ? 1 : 0 },
    ];
    this.automation.load(keyframes);
    this.decisionsLocked = true;
    return keyframes.length;
  }

  /** Replaces the live automation timeline with keyframes from a previously exported
   *  decisions JSON. Scene/typoScene are resolved by name (the JSON includes `sceneName`)
   *  so indices are correct even if the scene list order differs from when the file was made. */
  importDecisions(raw: { keyframes: { time: number; param: string; value: number | string; sceneName?: string }[] }) {
    const VALID = new Set<string>(REPLAY_PARAMS);
    const keyframes: Keyframe[] = [];
    for (const k of raw.keyframes) {
      if (!VALID.has(k.param)) continue;
      let value: number | string = k.value;
      if (k.param === "scene" && k.sceneName) {
        const idx = this.visual.sceneNames.indexOf(k.sceneName);
        if (idx >= 0) value = idx;
      } else if (k.param === "typoScene" && k.sceneName) {
        value = k.sceneName === "background (default)" ? -1 : (this.visual.typographySceneNames.indexOf(k.sceneName) ?? k.value);
      }
      keyframes.push({ time: k.time, param: k.param as AutomationParam, value });
    }
    this.automation.load(keyframes);
    this.decisionsLocked = true;
    return keyframes.length;
  }

  /** Downloads the automation timeline itself as JSON -- every scene/hue/intensity/
   *  speed/lyric-style/font/typography-scene change, timestamped against the song --
   *  instead of a captured video. The getDisplayMedia + MediaRecorder + ffmpeg path
   *  above needs a real-time screen-share and re-encodes whatever the browser happened
   *  to composite, which isn't a "clean" source for a real YouTube export; this is the
   *  actual decisions made during the performance, in a form a proper offline renderer
   *  (a later stage of the pipeline, not built yet) can play back exactly, instead of
   *  screen-capturing this app's own real-time approximation of them. Scene/typography-
   *  scene indices are resolved to their names here (indices alone are meaningless
   *  outside this session's in-memory arrays) so the file is self-describing. */
  downloadDecisions(songName: string) {
    // Shader (which background scene) + typography (lyric style, font, typo-scene
    // fill) only, on request -- hue/intensity/speed are live knob-turns, not "which
    // content was showing," and are deliberately left out of this record.
    const keyframes: Keyframe[] = this.automation.all.filter((k) => DECISIONS_EXPORT_PARAMS.includes(k.param));
    const resolved = keyframes.map((k) => {
      if (k.param === "scene") return { ...k, sceneName: this.visual.sceneNames[k.value as number] ?? null };
      if (k.param === "typoScene") {
        const idx = k.value as number;
        return { ...k, sceneName: idx < 0 ? "background (default)" : (this.visual.typographySceneNames[idx] ?? null) };
      }
      if (k.param === "lyricStyle") return { ...k, styleName: LYRIC_STYLES[k.value as number] ?? null };
      return k;
    });

    const payload = {
      exportedAt: new Date().toISOString(),
      song: songName,
      duration: this.audio.duration,
      keyframes: resolved,
    };

    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    downloadBlob(`lyric-vj-decisions-${Date.now()}.json`, blob);
    this.onStatusChange?.(`downloaded ${resolved.length} decision${resolved.length === 1 ? "" : "s"} as JSON`);
  }
}
