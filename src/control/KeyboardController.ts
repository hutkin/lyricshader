import type { VisualEngine } from "../visuals/Renderer";
import type { AudioEngine } from "../audio/AudioEngine";
import type { LyricOverlay } from "../lyrics/LyricOverlay";
import { LYRIC_STYLES } from "../lyrics/LyricOverlay";
import type { LyricsEngine } from "../lyrics/LyricsEngine";
import type { HUD } from "../ui/HUD";
import type { SyncTool } from "../lyrics/SyncTool";
import type { ProjectSlots } from "../projects/ProjectSlots";
import type { FrameGuide } from "../ui/FrameGuide";
import type { Recorder } from "../video/Recorder";

export interface KeyboardHandlers {
  onOpenSongPicker: () => void;
  onOpenLyricsPicker: () => void;
  onToggleVJPanel: () => void;
}

/**
 * Single keydown dispatcher for the whole app. See ui/HUD.ts KEYMAP_TEXT for the
 * human-readable cheat sheet -- keep this switch and that string in sync.
 */
export class KeyboardController {
  private visual: VisualEngine;
  private audio: AudioEngine;
  private lyricOverlay: LyricOverlay;
  private lyrics: LyricsEngine;
  private hud: HUD;
  private syncTool: SyncTool;
  private projectSlots: ProjectSlots;
  private frameGuide: FrameGuide;
  private recorder: Recorder;
  private handlers: KeyboardHandlers;

  constructor(
    visual: VisualEngine,
    audio: AudioEngine,
    lyricOverlay: LyricOverlay,
    lyrics: LyricsEngine,
    hud: HUD,
    syncTool: SyncTool,
    projectSlots: ProjectSlots,
    frameGuide: FrameGuide,
    recorder: Recorder,
    handlers: KeyboardHandlers,
  ) {
    this.visual = visual;
    this.audio = audio;
    this.lyricOverlay = lyricOverlay;
    this.lyrics = lyrics;
    this.hud = hud;
    this.syncTool = syncTool;
    this.projectSlots = projectSlots;
    this.frameGuide = frameGuide;
    this.recorder = recorder;
    this.handlers = handlers;
    window.addEventListener("keydown", (e) => this.onKeyDown(e));
    window.addEventListener("keyup", (e) => this.onKeyUp(e));
  }

  private onKeyUp(e: KeyboardEvent) {
    switch (e.key) {
      case "j":
      case "J":
      case "k":
      case "K":
        this.visual.setCameraVelocity(0);
        break;
    }
  }

  private onKeyDown(e: KeyboardEvent) {
    // Project Slots and the sync tool get first refusal, in that order: each either
    // consumes the key outright or, while a text field of its own is focused,
    // declines so normal typing still works. Only one is ever open at a time.
    if (this.projectSlots.handleKey(e)) return;
    if (this.syncTool.handleKey(e)) return;

    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === "TEXTAREA" || target.tagName === "INPUT")) return;

    // Number keys are matched on e.code, not e.key: with Shift held, e.key reports the
    // shifted symbol ("!", "@", ...) on standard layouts, not "1".."9", so Shift+1..6
    // would never match if we switched on e.key here. Plain digits pick a scene --
    // switchScene bounds-checks, so digits beyond however many scenes exist (built-in
    // plus any added via the shader prompt) are a harmless no-op. Shift+digit picks
    // one of the fixed lyric styles (bounded by LYRIC_STYLES.length, not hardcoded).
    if (/^Digit[1-9]$/.test(e.code)) {
      const digit = parseInt(e.code.slice(5), 10);
      if (e.shiftKey) {
        if (digit <= LYRIC_STYLES.length) this.lyricOverlay.setStyle(digit - 1);
      } else {
        this.visual.switchScene(digit - 1);
      }
      e.preventDefault();
      return;
    }

    // Same e.code reasoning as the digits above: Shift held turns ";"/"'" into ":"/`"`
    // in e.key on standard layouts, so the half-frame modifier would never match if
    // this switched on e.key. A "frame" here is 1/30s, matching the 30fps recording
    // export -- plain nudges by a full frame, Shift nudges by half.
    if (e.code === "Semicolon" || e.code === "Quote") {
      const frame = 1 / 30;
      const step = e.shiftKey ? frame / 2 : frame;
      this.lyrics.shiftAll(e.code === "Semicolon" ? -step : step);
      e.preventDefault();
      return;
    }

    switch (e.key) {
      case "Enter":
        // Live lyric mode: advance to the next pasted line as you perform it.
        // No-op in timed (.lrc) mode -- there's nothing to manually advance.
        this.lyrics.advance(1);
        e.preventDefault();
        break;
      case "Backspace":
        this.lyrics.advance(-1);
        e.preventDefault();
        break;
      case " ":
        // "Pause" should mean the whole thing actually stopped -- freeze the visual in
        // lockstep with the audio, not just mute it while uTime (driven off the wall
        // clock, not audio playback) keeps the scene animating and lyrics keep
        // whatever illusion of motion the background gives them. `F` is still its own
        // independent freeze for freezing a frame *while the song keeps playing* --
        // this only forces that same flag to match play/pause, it doesn't replace it.
        this.audio.togglePlay();
        this.visual.setFrozen(this.audio.audioEl.paused);
        e.preventDefault();
        break;
      case "ArrowLeft":
        this.audio.seekBy(e.shiftKey ? -15 : -5);
        e.preventDefault();
        break;
      case "ArrowRight":
        this.audio.seekBy(e.shiftKey ? 15 : 5);
        e.preventDefault();
        break;
      case "ArrowUp":
        this.visual.adjustIntensity(0.1);
        e.preventDefault();
        break;
      case "ArrowDown":
        this.visual.adjustIntensity(-0.1);
        e.preventDefault();
        break;
      case "[":
        this.visual.stepHue(-1);
        break;
      case "]":
        this.visual.stepHue(1);
        break;
      case ",":
      case "z":
      case "Z":
        this.visual.adjustSpeed(-0.15);
        break;
      case ".":
      case "x":
      case "X":
        this.visual.adjustSpeed(0.15);
        break;
      case "-":
      case "_":
        this.visual.adjustRenderScale(-0.15);
        break;
      case "=":
      case "+":
        this.visual.adjustRenderScale(0.15);
        break;
      case "b":
      case "B":
        this.visual.toggleBlackout();
        break;
      case "f":
      case "F":
        this.visual.toggleFreeze();
        break;
      case "q":
      case "Q":
        this.visual.toggleStrobe();
        break;
      case "t":
      case "T":
        this.visual.toggleAudioReactive();
        break;
      case "g":
      case "G":
        this.audio.tapTempo();
        break;
      case "y":
      case "Y":
        this.syncTool.open();
        break;
      case "s":
      case "S":
        void this.projectSlots.open();
        e.preventDefault();
        break;
      case "v":
      case "V":
        this.frameGuide.cycle();
        break;
      case "r":
      case "R":
        if (e.shiftKey) {
          this.recorder.toggle();
        } else {
          this.visual.strobeFlash();
        }
        break;
      case "o":
      case "O":
        this.handlers.onOpenSongPicker();
        break;
      case "l":
      case "L":
        this.handlers.onOpenLyricsPicker();
        break;
      case "j":
      case "J":
        if (!e.repeat) this.visual.setCameraVelocity(1); // fly up
        e.preventDefault();
        break;
      case "k":
      case "K":
        if (!e.repeat) this.visual.setCameraVelocity(-1); // fly down toward moon
        e.preventDefault();
        break;
      case "p":
      case "P":
        this.handlers.onToggleVJPanel();
        break;
      case "h":
      case "H":
      case "`":
        this.hud.toggleKeymap();
        break;
      default:
        return;
    }
  }
}
