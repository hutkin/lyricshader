import type { AudioEngine } from "../audio/AudioEngine";
import type { VisualEngine } from "../visuals/Renderer";
import type { LyricOverlay } from "../lyrics/LyricOverlay";
import type { LyricsEngine } from "../lyrics/LyricsEngine";

function fmtTime(t: number): string {
  if (!isFinite(t) || t < 0) t = 0;
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

export const KEYMAP_TEXT = `
 1-9        switch scene            [ / ]     step hue (through the chosen palette --
                                              default 12-swatch wheel, or an extracted
                                              image's colors once you've picked one)
 shift 1-8  switch lyric style      z / x     speed down/up (also , / .)
 space      play/pause (freezes the  up/down   intensity +/-
            visual too, not just audio -- f still freezes independently mid-song)
 left/right seek -5s / +5s          shift+lr  seek -15s / +15s
 b          blackout toggle         q         strobe toggle (continuous)
 f          freeze frame            r         one-shot strobe flash
 j (hold)   fly up (night sky)      k (hold)  fly down toward moon
 t          audio reactive on/off   g         tap tempo
 enter      next lyric line (live)  backspace prev lyric line
 y          one-off tap-to-sync     - / =     render scale down/up
 s          song project slots      v         cycle 16:9 / 9:16 frame guide
 shift+r    start/stop recording    h / \`     toggle this help
 p          toggle vj panel (bottom-docked quick controls: scene, lyric style, color,
            intensity/speed, blackout/strobe/freeze -- same "vj panel" tab bottom-right)
 every generated/imported scene (background or "shader" style's text-fill) now has a
 small × next to it in its picker -- deletes it for good (and off disk). The one
 permanent blank placeholder at background slot 1 can't be deleted, it's the fallback.
 for a real 16:9 export: press v until it shows 16:9, THEN press r -- the guide
 isn't just a preview, the recording is actually cropped to match it (1920x1080
 / 1080x1920), off = records the raw tab at whatever shape the window is.
 recording (r): pick "this tab" in the share prompt, records the real playing
 audio too, downloads a .webm on stop. Status shows in the tab title, not on
 screen, since anything drawn on screen would end up in the video -- the
 bar/HUD/timeline/guide all auto-hide while recording for the same reason.
 top bar, all clickable (not just keyboard): "song" to load an mp3, "lyrics" to
 paste + go live or auto-sync (+ upload/download .lrc), "background" to pick a
 scene from a visible grid, click a color swatch or extract colors from an
 image, or prompt/modify/import a new scene, "typography" to pick a lyric
 style from a visible grid (same 6 as shift+1-6) or pick a font (shader style
 only -- a shader paints color inside the letters, not their shape).
 lyric style 6 ("shader"): letters are cut out of whatever the current scene is
 doing, instead of drawn in a font -- rest of the frame dims around them; its
 own panel lets you generate a dedicated look for the text, independent of
 the background. every generated/modified/imported shader auto-saves and
 comes back after a refresh, same as the current song+lyrics.
 timeline (bottom bar, once a song's loaded): click the track to seek, click a
 tick's left/right half to nudge that one line -/+1 frame (fixing a single
 line while the rest of a sync is fine), download the result right there.
 scenes also get uLyricPulse -- a flash timed to each lyric line landing, not
 just raw audio energy -- see the built-ins, or use it in a shader prompt.
 typography chip's "shader" style also has its own generative layer -- letters
 can show a dedicated prompted look instead of just the background's colors.
 typography panel's font picker now has real named display faces (Helvetica,
 Bebas Neue, Anton, Playbill, Bungee, Bodoni, Playfair, Cormorant, Oswald, mono).
 every scene/hue/intensity/speed/lyric-style/font change is now always being
 tracked against the song's timeline, recording or not -- "export" chip downloads
 that whole timeline as .json (no screen capture, instant). Same panel also still
 offers recording the actual screen to an .mp4 as a fallback option.
 ; / '      shift lyrics -/+ 1 frame  shift+;/'  shift lyrics -/+ half frame
 (timed mode only, e.g. an auto-sync that's consistently a beat early/late --
 current cumulative offset shows in the status row once it's nonzero)
`.trim();

/** Small always-on status readout (bottom-left) plus a toggleable keymap cheat sheet. */
export class HUD {
  private sceneEl = document.getElementById("hud-scene") as HTMLElement;
  private styleEl = document.getElementById("hud-style") as HTMLElement;
  private timeEl = document.getElementById("hud-time") as HTMLElement;
  private bpmEl = document.getElementById("hud-bpm") as HTMLElement;
  private scaleEl = document.getElementById("hud-scale") as HTMLElement;
  private offsetEl = document.getElementById("hud-offset") as HTMLElement;
  private keymapEl = document.getElementById("hud-keymap") as HTMLElement;
  private keymapVisible = false;
  private visual: VisualEngine;
  private audio: AudioEngine;
  private lyricOverlay: LyricOverlay;
  private lyrics: LyricsEngine;

  constructor(visual: VisualEngine, audio: AudioEngine, lyricOverlay: LyricOverlay, lyrics: LyricsEngine) {
    this.visual = visual;
    this.audio = audio;
    this.lyricOverlay = lyricOverlay;
    this.lyrics = lyrics;
    this.keymapEl.textContent = KEYMAP_TEXT;
  }

  toggleKeymap() {
    this.keymapVisible = !this.keymapVisible;
    this.keymapEl.hidden = !this.keymapVisible;
  }

  update() {
    this.sceneEl.textContent = `scene: ${this.visual.currentSceneName}`;
    this.styleEl.textContent = `lyrics: ${this.lyricOverlay.styleName}`;
    this.timeEl.textContent = `${fmtTime(this.audio.currentTime)} / ${fmtTime(this.audio.duration)}`;
    this.bpmEl.textContent = this.audio.bpm ? `${this.audio.bpm} bpm` : "";
    this.scaleEl.textContent = `res: ${this.visual.renderScale.toFixed(2)}x`;
    this.offsetEl.textContent =
      Math.abs(this.lyrics.offsetSeconds) > 0.001 ? `offset: ${this.lyrics.offsetSeconds >= 0 ? "+" : ""}${this.lyrics.offsetSeconds.toFixed(3)}s` : "";
  }
}
