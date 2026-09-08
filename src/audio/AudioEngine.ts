export interface AudioBands {
  bass: number;
  mid: number;
  treble: number;
}

function clamp(v: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, v));
}

/** Loads an mp3 into an <audio> element, exposes transport controls, and analyses
 *  it into smoothed bass/mid/treble bands for the visuals + a keyboard tap-tempo. */
export class AudioEngine {
  readonly audioEl: HTMLAudioElement;
  private ctx: AudioContext;
  private analyser: AnalyserNode;
  private sourceNode: MediaElementAudioSourceNode | null = null;
  private freqData: Uint8Array<ArrayBuffer>;
  private streamDest: MediaStreamAudioDestinationNode | null = null;

  private smoothBass = 0;
  private smoothMid = 0;
  private smoothTreble = 0;

  private tapTimes: number[] = [];
  bpm: number | null = null;

  onLoaded: ((name: string) => void) | null = null;

  constructor() {
    this.audioEl = new Audio();
    this.audioEl.crossOrigin = "anonymous";
    this.audioEl.preload = "auto";

    const AC = window.AudioContext || (window as any).webkitAudioContext;
    this.ctx = new AC();
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    this.analyser.smoothingTimeConstant = 0.7;
    this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
  }

  /** `name` defaults to a File's own name; pass it explicitly for a plain Blob
   *  (e.g. one read back out of IndexedDB by the Song Library). */
  async loadFile(file: Blob, name?: string) {
    const url = URL.createObjectURL(file);
    this.audioEl.src = url;
    this.ensureGraph();
    this.onLoaded?.(name ?? (file instanceof File ? file.name : "song"));
  }

  private ensureGraph() {
    if (this.sourceNode) return;
    this.sourceNode = this.ctx.createMediaElementSource(this.audioEl);
    this.sourceNode.connect(this.analyser);
    this.analyser.connect(this.ctx.destination);
  }

  async play() {
    if (this.ctx.state === "suspended") await this.ctx.resume();
    await this.audioEl.play().catch(() => {});
  }

  pause() {
    this.audioEl.pause();
  }

  togglePlay() {
    if (this.audioEl.paused) this.play();
    else this.pause();
  }

  seekBy(deltaSeconds: number) {
    const dur = this.audioEl.duration;
    if (!isFinite(dur)) return;
    this.audioEl.currentTime = clamp(this.audioEl.currentTime + deltaSeconds, 0, dur);
  }

  seekTo(t: number) {
    const dur = this.audioEl.duration;
    this.audioEl.currentTime = isFinite(dur) ? clamp(t, 0, dur) : Math.max(0, t);
  }

  get currentTime() {
    return this.audioEl.currentTime || 0;
  }
  get duration() {
    return isFinite(this.audioEl.duration) ? this.audioEl.duration : 0;
  }
  get isPlaying() {
    return !this.audioEl.paused && !this.audioEl.ended;
  }
  get hasSource() {
    return !!this.audioEl.src;
  }

  /** Smoothed 0..1 energy in three bands, read once per animation frame. */
  getBands(): AudioBands {
    this.analyser.getByteFrequencyData(this.freqData);
    const n = this.freqData.length;
    const bassEnd = Math.max(1, Math.floor(n * 0.08));
    const midEnd = Math.max(bassEnd + 1, Math.floor(n * 0.35));

    const avg = (from: number, to: number) => {
      let sum = 0;
      for (let i = from; i < to; i++) sum += this.freqData[i];
      return sum / (to - from) / 255;
    };

    const bass = avg(0, bassEnd);
    const mid = avg(bassEnd, midEnd);
    const treble = avg(midEnd, n);

    const k = 0.35; // smoothing factor toward new value each frame
    this.smoothBass += (bass - this.smoothBass) * k;
    this.smoothMid += (mid - this.smoothMid) * k;
    this.smoothTreble += (treble - this.smoothTreble) * k;

    return { bass: this.smoothBass, mid: this.smoothMid, treble: this.smoothTreble };
  }

  /** Call on each tap-tempo keypress; returns the rolling BPM estimate. */
  tapTempo(): number | null {
    const now = performance.now();
    this.tapTimes = this.tapTimes.filter((t) => now - t < 3000);
    this.tapTimes.push(now);
    if (this.tapTimes.length >= 2) {
      const intervals: number[] = [];
      for (let i = 1; i < this.tapTimes.length; i++) intervals.push(this.tapTimes[i] - this.tapTimes[i - 1]);
      const avgMs = intervals.reduce((a, b) => a + b, 0) / intervals.length;
      this.bpm = Math.round(60000 / avgMs);
    }
    return this.bpm;
  }

  resetTapTempo() {
    this.tapTimes = [];
    this.bpm = null;
  }

  /** The real mixed audio signal (post-analyser, pre-destination) as a MediaStream --
   *  for the video recorder to attach as an audio track. This is the actual playing
   *  signal, not a system/mic loopback, so it's bit-accurate and doesn't pick up
   *  anything else on the machine. Safe to call before a song is loaded (just silent
   *  until one plays); the connection is made once and reused. */
  captureAudioStream(): MediaStream {
    if (!this.streamDest) {
      this.streamDest = this.ctx.createMediaStreamDestination();
      this.analyser.connect(this.streamDest);
    }
    return this.streamDest.stream;
  }
}
