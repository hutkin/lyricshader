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

const REPLAY_PARAMS: AutomationParam[] = ["scene", "hue", "intensity", "speed", "lyricStyle", "font", "typoScene"];

// downloadDecisions() only, not the screen-recording replay above (REPLAY_PARAMS) --
// that still needs every param to reproduce a take faithfully. This is scoped down to
// "shader" (scene) + "typography" (lyricStyle/font/typoScene) on request: hue/
// intensity/speed are live knob-turns, not decisions about which content was showing.
const DECISIONS_EXPORT_PARAMS: AutomationParam[] = ["scene", "lyricStyle", "font", "typoScene"];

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
  private cropTeardown: (() => void) | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private replayRaf: number | null = null;
  private lastApplied = new Map<AutomationParam, number | string>();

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

    // Same chrome-hiding rules as `R` (body.recording in styles.css) -- the export
    // panel/jukebox/HUD/timeline would otherwise get baked into the captured video.
    document.body.classList.add("recording");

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
    }
  }

  stop() {
    if (!this.exporting) return;
    this.audio.audioEl.removeEventListener("ended", this.handleEnded);
    this.mediaRecorder?.stop();
    this.displayStream?.getTracks().forEach((t) => t.stop());
    this.cropTeardown?.();
    this.cropTeardown = null;
    if (this.replayRaf !== null) cancelAnimationFrame(this.replayRaf);
    this.replayRaf = null;
    this.exporting = false;
    document.body.classList.remove("recording");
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
