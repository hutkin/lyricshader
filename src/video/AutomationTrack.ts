export type AutomationParam = "scene" | "hue" | "intensity" | "speed" | "lyricStyle" | "font" | "typoScene" | "strobe";

export interface Keyframe {
  time: number; // seconds -- audio.currentTime at the moment the change was made
  param: AutomationParam;
  value: number | string; // number for everything except "font" (a TEXT_MASK_FONTS name)
}

/**
 * Always-on record of every scene/hue/intensity/speed/lyric-style/font change, timestamped
 * against the song's own playhead -- independent of whether `R` is being held. This is what
 * lets Export replay a whole performance from a silent, unattended pass instead of requiring
 * it to be performed live while recording: every control this app exposes funnels through one
 * of Renderer/LyricOverlay/TextMaskRenderer's setters, and each of those takes a `silent` flag
 * (see their `on*Change` hooks) precisely so main.ts can wire real changes in here while
 * restoring/replaying state without the replay itself generating more keyframes.
 *
 * Values are recorded, not deltas -- `valueAt` just wants "the last one at or before this
 * time", so out-of-order recording (seek back, change something, seek forward again) is safe
 * without any sorting: every read scans for the latest timestamp <= the query, not the latest
 * *push*.
 */
export class AutomationTrack {
  private keyframes: Keyframe[] = [];
  private getTime: () => number;

  constructor(getTime: () => number) {
    this.getTime = getTime;
  }

  record(param: AutomationParam, value: number | string) {
    this.keyframes.push({ time: Math.max(0, this.getTime()), param, value });
  }

  get all(): Keyframe[] {
    return this.keyframes;
  }

  get isEmpty(): boolean {
    return this.keyframes.length === 0;
  }

  clear() {
    this.keyframes = [];
  }

  /** Replaces the whole track -- used when a song project (a slot or the autosave) loads,
   *  so the performance history that was actually saved with it comes back intact. */
  load(keyframes: Keyframe[]) {
    this.keyframes = keyframes.slice();
  }

  /** The value `param` held at `time` -- the latest keyframe at or before it, or undefined
   *  if that param has never been touched yet (caller should leave whatever's already set,
   *  same convention as every other restore path in this app: untouched means "constant"). */
  valueAt(param: AutomationParam, time: number): number | string | undefined {
    let best: Keyframe | undefined;
    for (const k of this.keyframes) {
      if (k.param !== param) continue;
      if (k.time <= time && (!best || k.time >= best.time)) best = k;
    }
    return best?.value;
  }
}
