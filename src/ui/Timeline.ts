import type { AudioEngine } from "../audio/AudioEngine";
import type { LyricsEngine } from "../lyrics/LyricsEngine";
import { linesToLRC } from "../lyrics/LyricsEngine";
import { downloadTextFile } from "../util/download";

const FRAME = 1 / 30; // matches the recording export rate

/**
 * A bottom scrubber: click the track to seek, with a tick mark for every lyric line
 * (timed mode). Each tick is its own fine-sync control, not just a seek shortcut:
 * click its left half to nudge that one line 1 frame earlier, right half to nudge it
 * 1 frame later -- for fixing a single line that's off while the rest of an auto-sync
 * is fine. Download the result right here once you're happy with it.
 */
export class Timeline {
  private el = document.getElementById("timeline") as HTMLElement;
  private track = document.getElementById("timeline-track") as HTMLElement;
  private ticksEl = document.getElementById("timeline-ticks") as HTMLElement;
  private playhead = document.getElementById("timeline-playhead") as HTMLElement;
  private downloadBtn = document.getElementById("timeline-download-btn") as HTMLButtonElement;

  private audio: AudioEngine;
  private lyrics: LyricsEngine;

  constructor(audio: AudioEngine, lyrics: LyricsEngine) {
    this.audio = audio;
    this.lyrics = lyrics;

    this.track.addEventListener("click", (e) => {
      const duration = this.audio.duration;
      if (!duration) return;
      const rect = this.track.getBoundingClientRect();
      const fraction = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      this.audio.seekTo(fraction * duration);
    });

    this.downloadBtn.addEventListener("click", () => {
      if (this.lyrics.mode !== "timed" || this.lyrics.lines.length === 0) return;
      downloadTextFile(`lyrics-${Date.now()}.lrc`, linesToLRC(this.lyrics.lines));
    });

    this.audio.audioEl.addEventListener("loadedmetadata", () => this.refresh());
  }

  /** Call whenever the lyric line set changes (main.ts wires this to
   *  lyrics.onLoad) -- rebuilds the tick marks. */
  refresh() {
    const duration = this.audio.duration;
    this.el.hidden = !duration;
    if (!duration) return;

    const isTimed = this.lyrics.mode === "timed" && this.lyrics.lines.length > 0;
    this.downloadBtn.hidden = !isTimed;

    this.ticksEl.innerHTML = "";
    if (!isTimed) return;

    this.lyrics.lines.forEach((line, index) => {
      // A wider invisible hit target than the visible 2px bar -- both because a 2px
      // target is unreliable to click, and because its left/right halves are what
      // pick nudge-earlier vs nudge-later.
      const hit = document.createElement("div");
      hit.className = "timeline-tick-hit";
      hit.style.left = `${Math.min(100, (line.time / duration) * 100)}%`;
      hit.title = `${line.text}\nclick left half: -1 frame, right half: +1 frame`;

      const bar = document.createElement("div");
      bar.className = "timeline-tick-bar";
      hit.appendChild(bar);

      hit.addEventListener("click", (e) => {
        e.stopPropagation(); // don't also fire the track's own click-to-seek
        const hitRect = hit.getBoundingClientRect();
        const isLeftHalf = e.clientX - hitRect.left < hitRect.width / 2;
        this.lyrics.shiftLine(index, isLeftHalf ? -FRAME : FRAME);
      });

      this.ticksEl.appendChild(hit);
    });
  }

  /** Called every frame from the main loop -- just moves the playhead, cheap. */
  update() {
    const duration = this.audio.duration;
    if (!duration) return;
    const fraction = Math.min(1, Math.max(0, this.audio.currentTime / duration));
    this.playhead.style.left = `${fraction * 100}%`;
  }
}
