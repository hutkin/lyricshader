export interface LyricLine {
  time: number; // seconds
  text: string;
}

const TIME_TAG = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;

export function formatLRCTime(t: number): string {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${String(m).padStart(2, "0")}:${s.toFixed(2).padStart(5, "0")}`;
}

export function linesToLRC(lines: LyricLine[]): string {
  return lines.map((l) => `[${formatLRCTime(l.time)}]${l.text}`).join("\n");
}

/** Parses standard .lrc text (including multiple timestamp tags on one line)
 *  into a sorted list of timed lyric lines. */
export function parseLRC(text: string): LyricLine[] {
  const lines: LyricLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    TIME_TAG.lastIndex = 0;
    const tags = [...raw.matchAll(TIME_TAG)];
    if (tags.length === 0) continue;
    const content = raw.replace(TIME_TAG, "").trim();
    for (const m of tags) {
      const min = parseInt(m[1], 10);
      const sec = parseInt(m[2], 10);
      const frac = m[3] ? parseFloat(`0.${m[3]}`) : 0;
      lines.push({ time: min * 60 + sec + frac, text: content });
    }
  }
  lines.sort((a, b) => a.time - b.time);
  return lines;
}

/** Tracks which lyric line is "current", either automatically from playback time
 *  (`timed` mode, from a .lrc) or by hand while performing (`manual` mode, from
 *  plain pasted lyrics -- see `advance()`). Fires a callback only when the active
 *  line actually changes, not every frame. */
export class LyricsEngine {
  lines: LyricLine[] = [];
  mode: "timed" | "manual" = "timed";
  private currentIndex = -1;
  onLineChange: ((line: LyricLine | null, index: number) => void) | null = null;
  /** Fires whenever the line *set* changes (a new sync/load/clear) -- distinct from
   *  onLineChange, which fires as playback crosses individual lines. The Timeline
   *  uses this to know when to rebuild its tick marks. */
  onLoad: (() => void) | null = null;
  /** Cumulative offset applied by shiftAll(), for the HUD to display. */
  offsetSeconds = 0;

  load(lines: LyricLine[]) {
    this.mode = "timed";
    this.lines = [...lines].sort((a, b) => a.time - b.time);
    this.currentIndex = -1;
    this.offsetSeconds = 0;
    this.onLoad?.();
  }

  /** Nudge every line's timestamp by `deltaSeconds` (timed mode only) -- for when
   *  an auto-sync is close but consistently a beat early/late. Fires onLoad so the
   *  timeline's ticks move to match. */
  shiftAll(deltaSeconds: number) {
    if (this.mode !== "timed" || this.lines.length === 0) return;
    this.lines = this.lines.map((l) => ({ ...l, time: Math.max(0, l.time + deltaSeconds) }));
    this.offsetSeconds += deltaSeconds;
    this.onLoad?.();
  }

  /** Nudge one line's timestamp by `deltaSeconds` -- for fixing a single line that's
   *  off while the rest of the sync is fine (the timeline's tick marks call this).
   *  Doesn't touch offsetSeconds -- that's the *global* shiftAll's cumulative total. */
  shiftLine(index: number, deltaSeconds: number) {
    if (this.mode !== "timed" || index < 0 || index >= this.lines.length) return;
    this.lines = this.lines.map((l, i) => (i === index ? { ...l, time: Math.max(0, l.time + deltaSeconds) } : l));
    this.onLoad?.();
  }

  loadFromLRC(text: string) {
    this.load(parseLRC(text));
  }

  /** Plain, unsynced lyrics -- one string per line. Nothing shows until you call
   *  `advance()` (bound to Enter/Backspace) to step through it live as you perform. */
  loadManual(rawLines: string[]) {
    this.mode = "manual";
    this.lines = rawLines.map((text) => ({ time: 0, text }));
    this.currentIndex = -1;
    this.offsetSeconds = 0;
    this.onLineChange?.(null, -1);
    this.onLoad?.();
  }

  clear() {
    this.lines = [];
    this.currentIndex = -1;
    this.offsetSeconds = 0;
    this.onLineChange?.(null, -1);
    this.onLoad?.();
  }

  /** Manual mode only: step the current line forward/back by `delta` (typically ±1). */
  advance(delta: number) {
    if (this.mode !== "manual" || this.lines.length === 0) return;
    const idx = Math.min(this.lines.length - 1, Math.max(-1, this.currentIndex + delta));
    if (idx !== this.currentIndex) {
      this.currentIndex = idx;
      this.onLineChange?.(idx >= 0 ? this.lines[idx] : null, idx);
    }
  }

  update(currentTime: number) {
    if (this.mode !== "timed" || this.lines.length === 0) return;
    let idx = -1;
    for (let i = 0; i < this.lines.length; i++) {
      if (this.lines[i].time <= currentTime) idx = i;
      else break;
    }
    if (idx !== this.currentIndex) {
      this.currentIndex = idx;
      this.onLineChange?.(idx >= 0 ? this.lines[idx] : null, idx);
    }
  }

  get current(): LyricLine | null {
    return this.currentIndex >= 0 ? this.lines[this.currentIndex] : null;
  }
  get next(): LyricLine | null {
    return this.lines[this.currentIndex + 1] ?? null;
  }
  get prev(): LyricLine | null {
    return this.currentIndex > 0 ? this.lines[this.currentIndex - 1] : null;
  }
}
