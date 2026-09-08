import type { AudioEngine } from "../audio/AudioEngine";
import { formatLRCTime, linesToLRC, type LyricLine } from "./LyricsEngine";
import { downloadTextFile } from "../util/download";

type Phase = "inactive" | "setup" | "live";

/**
 * Tap-to-sync: paste plain lyrics, play the loaded mp3, and press Enter on each
 * line as it's sung to stamp a timestamp. Exports a standard .lrc file when done.
 */
export class SyncTool {
  private panel = document.getElementById("sync-panel") as HTMLElement;
  private setupEl = document.getElementById("sync-setup") as HTMLElement;
  private liveEl = document.getElementById("sync-live") as HTMLElement;
  private textarea = document.getElementById("sync-lyrics-input") as HTMLTextAreaElement;
  private startBtn = document.getElementById("sync-start") as HTMLButtonElement;
  private prevEl = document.getElementById("sync-prev") as HTMLElement;
  private currentEl = document.getElementById("sync-current") as HTMLElement;
  private nextEl = document.getElementById("sync-next") as HTMLElement;
  private loopStatusEl = document.getElementById("sync-loop-status") as HTMLElement;

  private phase: Phase = "inactive";
  private rawLines: string[] = [];
  private stamps: LyricLine[] = [];
  private cursor = 0;

  // Practice loop: for nailing one tricky line's exact timing by repetition instead of
  // one continuous pass through the whole song -- see handleKey's "[" / "]" / "l" and
  // update() (called every frame from main.ts, same as HUD/Timeline/VJPanel).
  private loopStart: number | null = null;
  private loopEnd: number | null = null;
  private looping = false;

  onDone: ((lines: LyricLine[]) => void) | null = null;
  private audio: AudioEngine;

  constructor(audio: AudioEngine) {
    this.audio = audio;
    this.startBtn.addEventListener("click", () => this.beginLive());
  }

  get active() {
    return this.phase !== "inactive";
  }

  open() {
    this.phase = "setup";
    this.panel.hidden = false;
    this.setupEl.hidden = false;
    this.liveEl.hidden = true;
    this.textarea.value = "";
    this.stamps = [];
    this.cursor = 0;
    setTimeout(() => this.textarea.focus(), 0);
  }

  close() {
    this.phase = "inactive";
    this.panel.hidden = true;
  }

  private beginLive() {
    this.rawLines = this.textarea.value
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    if (this.rawLines.length === 0) return;

    this.stamps = [];
    this.cursor = 0;
    this.loopStart = null;
    this.loopEnd = null;
    this.looping = false;
    this.phase = "live";
    this.setupEl.hidden = true;
    this.liveEl.hidden = false;

    this.audio.seekTo(0);
    this.audio.play();
    this.renderLive();
  }

  private renderLive() {
    this.prevEl.textContent = this.cursor > 0 ? this.rawLines[this.cursor - 1] : "";
    this.currentEl.textContent = this.rawLines[this.cursor] ?? "(done — press Esc to export)";
    this.nextEl.textContent = this.rawLines[this.cursor + 1] ?? "";
    this.renderLoopStatus();
  }

  private renderLoopStatus() {
    if (this.loopStart === null) {
      this.loopStatusEl.textContent = "";
    } else if (this.loopEnd === null) {
      this.loopStatusEl.textContent = `loop start marked at ${this.loopStart.toFixed(2)}s -- ] to mark the end`;
    } else {
      const state = this.looping ? "looping" : "loop set, not looping (L to start)";
      this.loopStatusEl.textContent = `${state}: ${this.loopStart.toFixed(2)}s → ${this.loopEnd.toFixed(2)}s`;
    }
  }

  /** Called every frame while active (main.ts) -- wraps playback back to loopStart the
   *  instant it reaches loopEnd, so a short span replays continuously until toggled off. */
  update() {
    if (!this.looping || this.loopStart === null || this.loopEnd === null) return;
    if (this.audio.currentTime >= this.loopEnd) this.audio.seekTo(this.loopStart);
  }

  private stampCurrent() {
    if (this.cursor >= this.rawLines.length) return;
    this.stamps.push({ time: this.audio.currentTime, text: this.rawLines[this.cursor] });
    this.cursor++;
    this.renderLive();
    if (this.cursor >= this.rawLines.length) {
      // last line stamped -- finish automatically
      this.finish();
    }
  }

  private undoStamp() {
    if (this.stamps.length === 0) return;
    this.stamps.pop();
    this.cursor = Math.max(0, this.cursor - 1);
    this.renderLive();
  }

  private finish() {
    const lines = [...this.stamps];
    this.close();
    if (lines.length > 0) {
      downloadTextFile(`synced-${Date.now()}.lrc`, linesToLRC(lines));
      this.onDone?.(lines);
    }
  }

  /** KeyboardController calls this first; return true if the key was consumed. */
  handleKey(e: KeyboardEvent): boolean {
    if (!this.active) return false;

    if (e.key === "Escape") {
      e.preventDefault();
      if (this.phase === "live" && this.stamps.length > 0) {
        this.finish();
      } else {
        this.close();
      }
      return true;
    }

    if (this.phase === "setup") {
      const isCtrlEnter = e.key === "Enter" && (e.metaKey || e.ctrlKey);
      if (isCtrlEnter) {
        e.preventDefault();
        this.beginLive();
        return true;
      }
      // Let keys through only while focus is on one of this panel's own controls
      // (the textarea, or the start button) -- otherwise swallow, so a stray
      // keypress can't leak to the global VJ keymap while this covers the screen.
      const active = document.activeElement;
      if (active instanceof HTMLElement && this.setupEl.contains(active)) return false;
      return true;
    }

    if (this.phase === "live") {
      if (e.key === "Enter") {
        e.preventDefault();
        this.stampCurrent();
      } else if (e.key === "Backspace") {
        e.preventDefault();
        this.undoStamp();
      } else if (e.key === " ") {
        e.preventDefault();
        this.audio.togglePlay();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        this.audio.seekBy(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        this.audio.seekBy(1);
      } else if (e.key === "[") {
        e.preventDefault();
        this.loopStart = this.audio.currentTime;
        this.loopEnd = null;
        this.looping = false;
        this.renderLoopStatus();
      } else if (e.key === "]") {
        e.preventDefault();
        if (this.loopStart !== null && this.audio.currentTime > this.loopStart) {
          this.loopEnd = this.audio.currentTime;
          this.looping = true;
          this.renderLoopStatus();
        }
      } else if (e.key === "l" || e.key === "L") {
        e.preventDefault();
        if (this.loopStart !== null && this.loopEnd !== null) {
          this.looping = !this.looping;
          if (this.looping) this.audio.seekTo(this.loopStart);
          this.renderLoopStatus();
        }
      }
      return true; // swallow everything else so the VJ keymap doesn't also fire
    }

    return false;
  }
}

export { formatLRCTime };
