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
 * Press R: records the actual browser tab (via getDisplayMedia -- a native "share
 * this tab" picker, one click) combined with the real Web Audio output (not a mic/
 * system loopback -- the exact signal that's playing, via AudioEngine.captureAudioStream).
 * Tab capture, not canvas.captureStream(), because the lyric overlay is a DOM layer on
 * top of the canvas for 5 of the 6 styles -- canvas-only would silently drop the lyrics
 * for all but the "shader" style.
 *
 * If the frame guide (v) is on, the recording is actually cropped to match it -- not
 * just previewed -- by drawing the captured tab through an offscreen canvas sized to a
 * fixed export resolution (1920x1080 / 1080x1920) each frame, and recording *that*
 * canvas's stream instead of the raw tab capture. So the output is a guaranteed correct
 * 16:9 or 9:16 file regardless of what shape the actual browser window happens to be.
 * With the guide off, the raw tab capture is used as-is (whatever aspect the window is).
 *
 * Downloads a .webm when you stop.
 */
export class Recorder {
  recording = false;
  onStatusChange: (() => void) | null = null;

  private audio: AudioEngine;
  private frameGuide: FrameGuide;
  private mediaRecorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private displayStream: MediaStream | null = null;
  private cropTeardown: (() => void) | null = null;
  private startedAt = 0;
  private titleTimer: number | undefined;
  private readonly baseTitle = document.title;

  constructor(audio: AudioEngine, frameGuide: FrameGuide) {
    this.audio = audio;
    this.frameGuide = frameGuide;
  }

  async start() {
    if (this.recording) return;

    let displayStream: MediaStream;
    try {
      displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: 30 },
        audio: false,
      });
    } catch (err) {
      // User cancelled the "share this tab" picker, or the browser refused (no
      // getDisplayMedia support, not a secure context, etc.) -- not a real error.
      if (err instanceof DOMException && err.name === "NotAllowedError") return;
      throw err;
    }

    // Hide the UI chrome before the crop/draw loop below ever reads a frame, so
    // there's no chance of the jukebox bar/HUD/frame-guide itself showing up in
    // the first frames of the recording.
    document.body.classList.add("recording");

    let videoTrack: MediaStreamTrack;
    try {
      videoTrack = await this.buildVideoTrack(displayStream);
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
    recorder.onstop = () => this.finish();
    recorder.start(1000);

    this.mediaRecorder = recorder;
    this.displayStream = displayStream;
    this.recording = true;
    this.startedAt = performance.now();

    // The tab title, not an in-page indicator: anything drawn in the page would
    // itself get captured into the recording. The tab strip/title bar isn't part
    // of the captured content, so it's the one place status can show without
    // showing up in the exported video.
    this.updateTitle();
    this.titleTimer = window.setInterval(() => this.updateTitle(), 500);

    // Stopping the share from the browser's own "stop sharing" bar should stop us too.
    displayStream.getVideoTracks()[0].addEventListener("ended", () => this.stop());

    this.onStatusChange?.();
  }

  /** Returns the raw display-capture track when the frame guide is off, or a track
   *  from an offscreen canvas that crops+scales the display capture to a fixed
   *  export resolution matching the guide, redrawn every frame. */
  private async buildVideoTrack(displayStream: MediaStream): Promise<MediaStreamTrack> {
    const crop = this.frameGuide.getCropFraction();
    if (!crop) return displayStream.getVideoTracks()[0];

    try {
      const width = this.frameGuide.modeName === "16:9" ? 1920 : 1080;
      const height = this.frameGuide.modeName === "16:9" ? 1080 : 1920;
      const { track, stop } = await buildCroppedVideoTrack(displayStream, crop, width, height);
      this.cropTeardown = stop;
      return track;
    } catch {
      return displayStream.getVideoTracks()[0]; // fall back rather than fail the recording
    }
  }

  stop() {
    if (!this.recording) return;
    this.mediaRecorder?.stop();
    this.displayStream?.getTracks().forEach((t) => t.stop());
    this.cropTeardown?.();
    this.cropTeardown = null;
    this.recording = false;
    document.body.classList.remove("recording");
    window.clearInterval(this.titleTimer);
    document.title = this.baseTitle;
    this.onStatusChange?.();
  }

  private updateTitle() {
    const secs = Math.floor((performance.now() - this.startedAt) / 1000);
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    document.title = `● REC ${m}:${String(s).padStart(2, "0")} — ${this.baseTitle}`;
  }

  toggle() {
    if (this.recording) this.stop();
    else void this.start();
  }

  private finish() {
    if (this.chunks.length === 0) return;
    const blob = new Blob(this.chunks, { type: "video/webm" });
    downloadBlob(`lyric-vj-${Date.now()}.webm`, blob);
    this.chunks = [];
  }
}
