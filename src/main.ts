import "./styles.css";
import { VisualEngine } from "./visuals/Renderer";
import { AudioEngine } from "./audio/AudioEngine";
import { LyricsEngine } from "./lyrics/LyricsEngine";
import { LyricOverlay } from "./lyrics/LyricOverlay";
import { SyncTool } from "./lyrics/SyncTool";
import { JukeboxBar } from "./jukebox/JukeboxBar";
import { ProjectSlots, type CurrentState } from "./projects/ProjectSlots";
import { getAllShaders } from "./projects/db";
import { MOON_FLIGHT_SHADER_BODY, MOON_FLIGHT_SHADER_NAME } from "./visuals/scenes/moonFlight";
import { FrameGuide } from "./ui/FrameGuide";
import { ShaderPrompt } from "./visuals/ShaderPrompt";
import { TypographyPanel } from "./lyrics/TypographyPanel";
import { TextMaskRenderer } from "./visuals/TextMaskRenderer";
import { Recorder } from "./video/Recorder";
import { AutomationTrack } from "./video/AutomationTrack";
import { Exporter } from "./video/Exporter";
import { ExportPanel } from "./video/ExportPanel";
import { Timeline } from "./ui/Timeline";
import { VJPanel } from "./ui/VJPanel";
import { LYRIC_STYLES } from "./lyrics/LyricOverlay";
import { linesToLRC } from "./lyrics/LyricsEngine";
import { HUD } from "./ui/HUD";
import { KeyboardController } from "./control/KeyboardController";

const canvas = document.getElementById("gl") as HTMLCanvasElement;
const lyricOverlayEl = document.getElementById("lyric-overlay") as HTMLElement;
const dropzone = document.getElementById("dropzone") as HTMLElement;
const gpuWarning = document.getElementById("gpu-warning") as HTMLElement;

const visual = new VisualEngine(canvas);
visual.onContextLost = () => (gpuWarning.hidden = false);
visual.onContextRestored = () => (gpuWarning.hidden = true);
const audio = new AudioEngine();
const lyrics = new LyricsEngine();
const lyricOverlay = new LyricOverlay(lyricOverlayEl);
const hud = new HUD(visual, audio, lyricOverlay, lyrics);
const syncTool = new SyncTool(audio);
const jukebox = new JukeboxBar(lyrics);
const projectSlots = new ProjectSlots();
const frameGuide = new FrameGuide();
const textMask = new TextMaskRenderer();
const recorder = new Recorder(audio, frameGuide, canvas);
const timeline = new Timeline(audio, lyrics);
lyrics.onLoad = () => timeline.refresh();
const shaderPrompt = new ShaderPrompt(visual);
const typographyPanel = new TypographyPanel(lyricOverlay, visual, textMask);

// Always-on performance timeline (see AutomationTrack) -- every real control change
// funnels through Renderer/LyricOverlay/TextMaskRenderer's on*Change hooks, wired here
// rather than at each panel/keyboard call site so nothing can add a new control path
// later and quietly forget to record it.
const automation = new AutomationTrack(() => audio.currentTime);
visual.onSceneChange = (v) => {
  automation.record("scene", v);
  vjPanel.refresh();
  shaderPrompt.refresh();
};
visual.onHueChange = (v) => {
  automation.record("hue", v);
  vjPanel.refresh();
};
visual.onIntensityChange = (v) => {
  automation.record("intensity", v);
  vjPanel.refresh();
};
visual.onSpeedChange = (v) => {
  automation.record("speed", v);
  vjPanel.refresh();
};
visual.onTypographyChange = (v) => automation.record("typoScene", v);
visual.onStrobeChange = (v) => automation.record("strobe", v ? 1 : 0);
textMask.onFontChange = (font) => automation.record("font", font.name);

const exporter = new Exporter(audio, visual, lyricOverlay, textMask, frameGuide, automation);
new ExportPanel(exporter, recorder, () => currentSong?.name ?? "untitled");
const vjPanel = new VJPanel(visual, lyricOverlay);

// "shader" lyric style: the DOM overlay renders nothing for it (see LyricOverlay),
// so instead feed the current line into the text-mask texture and hand it to the
// composite pass, which uses its alpha to mask the scene's own colors into the
// letters' shape. Re-synced on every line change *and* on every style change (so
// switching into/out of "shader" takes effect immediately, not on the next line).
function syncTextMask() {
  if (lyricOverlay.styleName === "shader") {
    textMask.setText(lyrics.current?.text ?? "");
    visual.setTextMask(textMask.texture);
  } else {
    visual.setTextMask(null);
  }
}
lyricOverlay.onStyleChange = () => {
  syncTextMask();
  typographyPanel.refresh();
  automation.record("lyricStyle", LYRIC_STYLES.indexOf(lyricOverlay.styleName));
  vjPanel.refresh();
};

lyrics.onLineChange = (line) => {
  lyricOverlay.showLine(line);
  syncTextMask();
  if (line) visual.triggerLyricPulse();
  const f = textMask.currentFont;
  recorder.updateTextLayer(line?.text ?? null, f.family, f.weight);
  exporter.updateTextLayer(line?.text ?? null, f.family, f.weight);
};
syncTool.onDone = (lines) => {
  lyrics.load(lines);
  jukebox.setLyricsStatus("synced (tap-to-sync)");
  void projectSlots.autosave();
};
// Fires after the jukebox's own lyrics panel changes state (use live / auto-sync
// succeeding) or a new song is set -- autosave the checkpoint slot so a refresh
// never throws away a sync that just took several minutes of CPU time.
jukebox.onStateChanged = () => void projectSlots.autosave();

// Tracked separately from JukeboxBar's own state -- Project Slots needs the raw
// blob to snapshot, and this is simpler than exposing JukeboxBar internals for it.
let currentSong: { name: string; mp3: Blob } | null = null;

projectSlots.getCurrentState = (): CurrentState | null => {
  if (!currentSong) return null;
  const lyricsMode = lyrics.mode === "timed" && lyrics.lines.length > 0 ? "timed" : lyrics.mode === "manual" && lyrics.lines.length > 0 ? "manual" : "none";
  const lyricsData =
    lyricsMode === "timed" ? linesToLRC(lyrics.lines) : lyricsMode === "manual" ? lyrics.lines.map((l) => l.text).join("\n") : "";
  return {
    songName: currentSong.name,
    mp3: currentSong.mp3,
    lyricsMode,
    lyricsData,
    scene: visual.currentSceneIndex,
    lyricStyle: Math.max(0, LYRIC_STYLES.indexOf(lyricOverlay.styleName)),
    hue: visual.hue,
    intensity: visual.intensity,
    speed: visual.speed,
    automation: automation.all,
  };
};

projectSlots.onLoad = (snapshot) => {
  currentSong = { name: snapshot.name, mp3: snapshot.mp3 };
  audio.loadFile(snapshot.mp3, snapshot.name);
  // Restore the saved performance timeline before applying the single "current value"
  // fields below with `silent: true` -- those are just where playback starts from, not
  // new changes, so they shouldn't add more keyframes on top of the real history.
  automation.load(snapshot.automation ?? []);

  if (snapshot.lyricsMode === "timed") {
    lyrics.loadFromLRC(snapshot.lyricsData);
    jukebox.setLyricsStatus("synced (restored)");
  } else if (snapshot.lyricsMode === "manual") {
    lyrics.loadManual(snapshot.lyricsData.split("\n").filter((l) => l.trim().length > 0));
    jukebox.setLyricsStatus(`${lyrics.lines.length} lines — live mode (restored)`);
  } else {
    lyrics.clear();
    jukebox.setLyricsStatus("none — click to add");
  }

  visual.switchScene(snapshot.scene, true);
  visual.setHue(snapshot.hue, true);
  visual.setIntensity(snapshot.intensity, true);
  visual.setSpeed(snapshot.speed, true);
  lyricOverlay.setStyle(snapshot.lyricStyle, true);
  // silent: see JukeboxBar.setSong -- restoring shouldn't reactively re-autosave over
  // its own snapshot (and even reordering this call couldn't fix that on its own:
  // switchScene's target doesn't land in currentSceneIndex until the crossfade
  // animation finishes, well after this whole function returns).
  jukebox.setSong(snapshot.name, snapshot.mp3, true);
};

let songLoaded = false;
function updateDropzone() {
  dropzone.classList.toggle("hidden", songLoaded);
}
audio.onLoaded = () => {
  songLoaded = true;
  updateDropzone();
};

// ---- hidden file inputs, opened by the O / L keyboard shortcuts ----

const songInput = document.createElement("input");
songInput.type = "file";
songInput.accept = "audio/*";
songInput.style.display = "none";
document.body.appendChild(songInput);
songInput.addEventListener("change", () => {
  const f = songInput.files?.[0];
  if (f) {
    audio.loadFile(f);
    jukebox.setSong(f.name, f);
    currentSong = { name: f.name, mp3: f };
  }
  songInput.value = "";
});

const lyricsInput = document.createElement("input");
lyricsInput.type = "file";
lyricsInput.accept = ".lrc,.txt,text/plain";
lyricsInput.style.display = "none";
document.body.appendChild(lyricsInput);
lyricsInput.addEventListener("change", async () => {
  const f = lyricsInput.files?.[0];
  if (f) await loadLyricsFile(f);
  lyricsInput.value = "";
});

async function loadLyricsFile(file: File) {
  const text = await file.text();
  if (file.name.toLowerCase().endsWith(".lrc") || /\[\d{1,2}:\d{2}/.test(text)) {
    lyrics.loadFromLRC(text);
    jukebox.setLyricsStatus("synced (loaded .lrc)");
    void projectSlots.autosave();
  } else {
    // plain lyrics -- straight into live mode, no pre-sync step: Enter/Backspace
    // advance the current line by hand while you perform. Press Y instead if you
    // want the tap-to-sync tool to pre-time it into a reusable .lrc.
    const rawLines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    lyrics.loadManual(rawLines);
    jukebox.setLyricsStatus(`${rawLines.length} lines — live mode`);
    void projectSlots.autosave();
  }
}

jukebox.onRequestSongPicker = () => songInput.click();
jukebox.onRequestLyricsPicker = () => lyricsInput.click();

new KeyboardController(visual, audio, lyricOverlay, lyrics, hud, syncTool, projectSlots, frameGuide, recorder, {
  onOpenSongPicker: () => songInput.click(),
  onOpenLyricsPicker: () => lyricsInput.click(),
  onToggleVJPanel: () => vjPanel.toggle(),
});

// ---- drag & drop anywhere on the window ----

["dragover", "dragenter"].forEach((evt) => window.addEventListener(evt, (e) => e.preventDefault()));
window.addEventListener("drop", async (e) => {
  e.preventDefault();
  const files = e.dataTransfer?.files;
  if (!files || files.length === 0) return;
  for (const file of Array.from(files)) {
    if (file.type.startsWith("audio/") || /\.(mp3|wav|ogg|m4a)$/i.test(file.name)) {
      await audio.loadFile(file);
      jukebox.setSong(file.name, file);
      currentSong = { name: file.name, mp3: file };
    } else if (/\.(lrc|txt)$/i.test(file.name)) {
      await loadLyricsFile(file);
    }
  }
});

// ---- cursor auto-hides after a few idle seconds during performance ----

let cursorTimer: number | undefined;
function resetCursorTimer() {
  document.body.classList.remove("hide-cursor");
  window.clearTimeout(cursorTimer);
  cursorTimer = window.setTimeout(() => {
    if (!syncTool.active && !projectSlots.isOpen) document.body.classList.add("hide-cursor");
  }, 3000);
}
window.addEventListener("mousemove", resetCursorTimer);
resetCursorTimer();

// ---- main loop ----

function frame() {
  lyrics.update(audio.currentTime);
  const bands = audio.getBands();
  visual.update(bands);
  hud.update();
  timeline.update();
  vjPanel.updateToggleButtons();
  syncTool.update();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

updateDropzone();

// ---- refresh-safety: restore saved shaders + the autosave slot, and keep it fresh ----

// Custom shaders first, and awaited before the project-slot restore below: a saved
// project's `scene` is a plain array index, so if it pointed at a custom shader that
// index has to already exist by the time the slot tries to switchScene() to it.
void (async () => {
  const shaders = await getAllShaders();
  shaders.sort((a, b) => a.savedAt - b.savedAt);
  for (const s of shaders) {
    try {
      if (s.kind === "background") visual.restoreCustomScene(s.name, s.source, s.id);
      else visual.restoreTypographyScene(s.name, s.source, s.id);
    } catch {
      // A saved shader that no longer compiles (e.g. after an engine change) --
      // skip it rather than break startup for everything else.
    }
  }
  // Moon Flight is always available; appended after user shaders so existing scene
  // indices are never shifted.
  if (!shaders.some((s) => s.name === MOON_FLIGHT_SHADER_NAME && s.kind === "background")) {
    try {
      visual.restoreCustomScene(MOON_FLIGHT_SHADER_NAME, MOON_FLIGHT_SHADER_BODY, null);
    } catch {
      // skip if shader fails to compile (shouldn't happen)
    }
  }
  await projectSlots.restoreAutosaveIfAny();
})();
// Belt-and-suspenders on top of the onStateChanged/onDone hooks above: catches
// anything that changes state without going through one of those (e.g. a future
// code path that forgets to call autosave). Cheap -- only writes when a song is
// actually loaded, and IndexedDB writes this infrequent are a non-issue for a
// render loop that's already running every frame regardless.
window.setInterval(() => {
  if (currentSong) void projectSlots.autosave();
}, 20000);
