---
name: lyricvideo
description: Launch and work on the user's local lyric-vj app — a personal Vite/TS/Three.js VJ tool that plays a song against raymarched audio-reactive shader scenes with a synced lyric overlay, a full custom-shader pipeline (AI-generated + Shadertoy import), an always-on performance-automation timeline, and export to a decisions JSON or a screen-recorded YouTube-ready .mp4. Use when the user says "lyric vj", "lyricvideo", asks to open/start/boot it, or wants changes made to it.
---

# lyric-vj

A personal local web app, code at `/Users/hannapro/Projects/lyric-vj/` and pushed to
**https://github.com/hutkin/lyricshader** (private repo, `main` branch). Keyboard- and
click-driven VJ tool: plays an mp3 against raymarched audio-reactive shader scenes with a
synced lyric overlay, built toward one pipeline goal — perform live here, export the
video, upload to YouTube, later restyle via ComfyUI/MiniMax while preserving the lyric
text.

## Starting it

```sh
cd /Users/hannapro/Projects/lyric-vj && npm run vj
```

Runs **both** halves together: Vite app on **http://localhost:3500**, local backend on
**http://localhost:3501** (proxied at `/api`, see `vite.config.ts`). `npm run dev` starts
the app alone (no backend — shader generate/import, autosync, and export transcoding all
need it). `.env` in the project root needs `ANTHROPIC_API_KEY` (shader generate/modify,
the text-color prompt) and optionally `SHADERTOY_API_KEY` (Shadertoy search-by-name/
import-by-ID; the paste-code path needs neither). The screen-recording export path also
needs `ffmpeg` on PATH (this machine has it via conda: `/opt/miniconda3/bin/ffmpeg`).

To restart after editing `server/sync-server.mjs`: kill the `npm run vj` process tree
(`concurrently` spawns `vite` and `node server/sync-server.mjs` as children) and relaunch
— it doesn't hot-reload. The Vite app itself hot-reloads for `src/**` edits, but HMR has
proven unreliable for entry-point side-effect code (`main.ts`'s top-level wiring) — if an
edit there doesn't seem to take effect, do a full server restart before concluding the
fix didn't work; a stale HMR state has produced real false negatives here before.

**GitHub**: `gh` is installed (via `brew install gh`) and authenticated as `hutkin`
(`gh auth login` was run interactively by the user — that step can't be done by Claude,
it's a browser OAuth flow). Local git identity is set (`user.name hutkin`). Push with
plain `git push` once committed; the remote (`origin`) is already configured.

## Layout

- `src/main.ts` — wires every module together; the place new cross-cutting behavior
  (like the automation timeline) gets connected, not scattered into each panel class.
- `src/visuals/Renderer.ts` (`VisualEngine`) — Three.js scene graph: built-in scenes
  (empty by default, see below) plus runtime-added custom ones, a noise-driven morph
  transition between them, blackout/strobe/freeze, the composite pass (`composite.ts`)
  that layers in the text mask / typography shader / palette constraint.
- `src/lyrics/` — `LyricsEngine` (timing/state), `LyricOverlay` (6 DOM/shader styles),
  `TypographyPanel`, `SyncTool` (manual tap-to-sync, now with a practice-loop mode).
- `src/audio/AudioEngine.ts` — `<audio>` element + Web Audio analyser for bass/mid/treble
  bands and `captureAudioStream()` (the real signal, not mic input, for recording).
- `src/video/` — `Recorder` (live `R`-key capture), `Exporter`/`ExportPanel` (the
  "export" chip — **downloadDecisions()** is the primary action now, a JSON export;
  screen-recording is a secondary fallback in the same panel), `AutomationTrack` (the
  performance timeline), `cropCapture.ts` (shared offscreen-canvas crop helper both
  capture paths use).
- `src/projects/db.ts` — the app's one IndexedDB module (despite the folder name):
  `projects` store (Project Slots' checkpoints + the reserved autosave slot) and
  `customShaders` store.
- `server/sync-server.mjs` — Express backend: `/api/shader` (Claude, background +
  typography generation), `/api/text-style` (Claude, text color scheme), `/api/shadertoy/*`,
  `/api/sync` (Whisper autosync via `scripts/autosync.py`), `/api/export/transcode`
  (ffmpeg, screen-recording path only). Everything else is pure client-side.

## How the pieces fit together

- **The autosave-corruption bug (fixed 2026-09-08) — read this if scene/lyrics/anything
  "randomly reverts" on reload.** `JukeboxBar.setSong()` fires `onStateChanged`
  reactively, which triggers an immediate `projectSlots.autosave()`. `autosave()` reads
  `visual.currentSceneIndex`/hue/intensity/speed *synchronously*. `projectSlots.onLoad`
  (the restore path) used to call `jukebox.setSong(...)` *before* it had actually applied
  `switchScene`/`setHue`/etc. from the snapshot — so every single restore reactively
  re-saved the *pre-restore* defaults (scene 0, untouched hue/intensity/speed) directly
  over the very snapshot it was restoring from. 100% reproducible, totally silent, no
  error anywhere — it just looked like "the app forgets what scene I had." Reordering
  `setSong` to run last in `onLoad` was tried first and did **not** fully fix it:
  `switchScene()` doesn't update `currentSceneIndex` synchronously either way — the
  actual index only lands ~0.45s later, once the morph transition (see below) finishes
  in the render loop, so *any* synchronous read shortly after restore can still be stale.
  The real fix: `JukeboxBar.setSong(name, blob, silent = false)` — restoring passes
  `silent: true`, so it never fires `onStateChanged` at all. **If you add any other
  method that reactively autosaves, and it's ever called from within a restore path,
  it needs the same `silent` treatment** — this class of bug is easy to reintroduce.
  Root-caused by adding a `console.log(..., new Error().stack)` inside `autosave()`
  itself and reading the actual call stack — guessing at ordering fixes wasted a lot of
  time before that; do this early if the same symptom ever recurs.
- **No built-in scenes** (removed 2026-09-03, was: metaballs/flowfield/gyroid tunnel/
  ribbon) — `src/visuals/scenes/index.ts` exports an empty `SceneDef[]` on purpose, so
  nothing auto-plays on startup. `VisualEngine`'s constructor falls back to one inert
  blank-gray placeholder at scene index 0 (`BLANK_PLACEHOLDER_GLSL` in `Renderer.ts`) so
  the render pipeline always has a valid material to point at — it's not a real "scene"
  choice, just tail-safety, and it stays in the picker list forever once real scenes get
  added (acceptable tradeoff, not worth the index-renumbering complexity to hide it). A
  fresh session starts blank until you generate (shader-prompt) or import (Shadertoy) a
  first real scene. Don't reintroduce hardcoded default scenes without asking first.
- **Session model** — deliberately simple: one persistent top **jukebox bar** holds
  exactly one active song + lyrics, nothing persisted automatically except via the
  reserved autosave slot. A multi-song library was tried and explicitly reverted — don't
  reintroduce one unless asked.
- **Shader pipeline** — `ShaderPrompt` panel (background) / `TypographyPanel` (text-only
  layer): generate via `/api/shader` (Claude writes GLSL ES 1.00 against a documented
  uniform/helper preamble — `Renderer.addCustomScene` prepends `customSceneHeaderGLSL`,
  which the system prompt promises is already declared; easy bug to reintroduce if that
  endpoint is touched), modify the running scene, or import from Shadertoy.
  `Renderer.checkFragmentShaderCompiles` validates against the real WebGL context before
  adding a scene — **but it has a real, confirmed blind spot**: it only compiles the
  fragment shader in isolation, and at least one real error class (redeclaring a
  built-in function — see the Shadertoy shim entry below) reports `COMPILE_STATUS: true`
  there yet still fails once THREE.js actually links/uses the program. Don't fully trust
  "the pre-flight check passed" as proof a shader is fine; if something imports clean but
  renders wrong, check the browser console for a `THREE.WebGLProgram: Shader Error`
  that the pre-flight check missed. Custom shaders (background + typography) auto-save
  to `customShaders` and auto-restore on load via `restoreCustomScene`/
  `restoreTypographyScene` (register-without-switching, so restore never hijacks what's
  currently showing).
- **Shadertoy shim — round()/transpose() (fixed 2026-09-04, was broken for a while)**
  `shadertoyShim.ts` used to polyfill `round()`/`transpose()` (ES 3.00-only per spec)
  under their own names. On at least one real driver those functions are *already*
  built into GLSL ES 1.00 despite the spec, and GLSL forbids redeclaring a built-in
  under its own name — a hard compile error, confirmed live via
  `THREE.WebGLProgram: Shader Error ... cannot be redeclared as function`. This broke
  **every single Shadertoy import**, regardless of whether the pasted code even used
  round/transpose (confirmed with a plain hardcoded-color test shader failing
  identically) — and the pre-flight compile check (see above) didn't catch it, so
  imports appeared to "succeed" and then rendered solid black with zero error shown
  anywhere. Fixed by renaming the polyfills (`shadertoyRound`/`shadertoyTranspose`) and
  regex-rewriting the pasted code's own call sites to match, instead of ever shadowing
  the real builtin names — correct regardless of whether a given driver already has
  them. If "Shadertoy import renders black, no error, used to work" ever comes up
  again, this class of bug (a helper polyfill colliding with something the target
  driver already provides) is the first thing to suspect, not GPU capability or
  precision -- verify live in a real browser console, don't just trust a
  glslangValidator/reference-compiler pass, which did **not** catch this one.
- **uLyricPulse** — spikes to 1 the instant a lyric line lands, decays ~0.4s; the
  shader-prompt system prompt documents it for reacting to the words themselves, not
  just raw audio energy.
- **The morph transition, not a crossfade** (`composite.ts`) — switching scenes
  (`switchScene`, ~0.45s `transitionDuration`) no longer does a flat `mix(texA, texB,
  uMix)`. Each pixel gets its own noise-derived "reveal time," so the boundary between
  outgoing/incoming scene ripples across the frame organically instead of every pixel
  fading in lockstep, plus a small UV warp (peaks mid-transition, zero at both ends) for
  actual displacement. This is a genuine, if real, limit: there's no general way to
  blend two *arbitrary* scenes' underlying shader math (different authors, incompatible
  parameters) -- this morphs the *rendered output*, not the math, and that's the
  honest ceiling of what's achievable generically. Caught a real GLSL type bug shipping
  this the first time (`vec2 warp = (n - 0.5) * warpAmt` where `n`/`warpAmt` are both
  `float` — dimension mismatch, driver rejected it, screen went solid black) — same
  lesson as the Shadertoy entry: verify a new composite-shader change against the real
  browser console before calling it done, this app's compile-time TS/tsc checks say
  nothing about GLSL correctness.
- **`switchScene` doesn't update `currentSceneIndex` synchronously** — it sets
  `nextIndex`/resets `transitionT`; `currentIndex` only flips once the morph transition
  (`transitionDuration`, ~0.45s) completes inside the render loop's `update()`. Reading
  `currentSceneIndex` immediately after calling `switchScene` (even with `silent: true`)
  will see the *old* value. Relevant any time code needs "the scene that was just
  requested," not "the scene currently fully displayed" — use the value you passed to
  `switchScene`, don't re-read `currentSceneIndex` right after calling it.
- **Color palette constraint, not just hue-shifting** (`ShaderPrompt`'s "extract from an
  image", `VisualEngine.setImagePalette`/`clearImagePalette`, `composite.ts`'s
  `blendPaletteColor`) — genuinely different from `setPalette`/`stepHue` (which only
  ever shifts a scene's single `uHue`, one flat tone at a time). This constrains every
  rendered pixel, from whichever scene, to the image's *actual* extracted RGB colors, in
  the composite pass (scene-agnostic, works regardless of what generated the pixel).
  First version did a hard nearest-color snap and looked "crunchy"/posterized (a whole
  continuous color range collapsing onto one of a handful of flat palette entries,
  destroying gradients) — replaced with an inverse-distance-weighted blend across *all*
  palette entries (`1.0 / pow(distance + 0.06, 2.2)` weighting) so transitions stay
  smooth while still reading as "this palette." Extract count is user-adjustable
  (2–10, `#hue-image-count`, re-extracts from the last-picked file without re-uploading);
  `uPalette` is a fixed `vec3[10]` uniform, always fully populated by cycling through
  however many colors were actually extracted (avoids needing a separate count uniform
  — but means the shader-side array size and the UI's max count must be kept in sync if
  either changes).
- **Typography fonts** — `TextMaskRenderer.TEXT_MASK_FONTS` are real named display faces
  (Helvetica, Bebas Neue, Anton, Playbill, Bungee, Bodoni, Playfair, Cormorant, Oswald,
  mono), loaded via a Google Fonts `<link>` in `index.html` so they're fetched before the
  first text-mask draw. "Playbill" is actually **Sancreek** — real ITC Playbill is a paid
  face with no free web version, Sancreek is the closest free lookalike. A font only
  changes letterform *shape*; a "shader" lyric-style typography scene only paints color
  *inside* that shape — two independent controls, a real point of past confusion. The
  font picker applies to **every** DOM style now (`--lyric-font` CSS var), not just
  "shader" — `glitch` deliberately keeps its own hardcoded monospace regardless (that's
  core to its RGB-split look, not a default worth overriding).
- **Text color, independent of hue** (`TypographyPanel`'s color prompt, `/api/text-style`)
  — clean/kinetic/chaos's glow and cinema's text color default to the single global
  `--hue` custom property (same knob the background scenes use). The prompt asks Claude
  for `{textColor, glow1, glow2}` (validated hex colors only, never raw CSS server-side),
  applied via `LyricOverlay.setCustomColors`; "reset to hue" removes the override. Not
  yet wired into `AutomationTrack`/export or persisted across reload — known gap.
- **Performance automation timeline** (`AutomationTrack`) — always-on, not gated behind
  `R`: every real scene/hue/intensity/speed/lyric-style/font/typo-scene change is
  timestamped against `audio.currentTime` regardless of whether anything is recording.
  The convention that makes this safe: every setter that can change one of those takes a
  trailing `silent = false` param — restoring saved state or replaying during export
  always passes `silent: true`. **If you add a new automatable control, follow this
  pattern** — a change-hook (`on*Change`) on the low-level setter, wired once in
  `main.ts`. Persists as `ProjectSnapshot.automation` (Project Slots + autosave slot).
- **Export — decisions JSON is the primary path now, not screen-recording.**
  `Exporter.downloadDecisions()` downloads the automation timeline as JSON, scoped to
  **shader (scene) + typography (lyricStyle/font/typoScene) only** — hue/intensity/speed
  are deliberately excluded (live knob-turns, not "which content was showing").
  Scene/typoScene indices are resolved to their actual names in the export (raw indices
  alone are meaningless outside the live session's in-memory arrays). No screen capture,
  instant, no `ffmpeg`/`getDisplayMedia` involved. This exists because the screen-
  recording path (below) proved unreliable/not "clean" for the user's purposes — the
  JSON is meant to feed a **proper offline render pass that doesn't exist yet**; there
  is no code today that turns a decisions JSON back into a video without either (a)
  replaying it live in the browser and screen-recording that, or (b) a from-scratch
  headless renderer (not built — would need a Node WebGL/canvas environment, a
  reimplementation of the DOM lyric-overlay compositing, etc.; a real undertaking, don't
  assume it's quick). To manually "render" a decisions JSON today: write its keyframes
  into the target song's `projects` autosave record (`automation` field) via IndexedDB,
  reload so it restores, then use the screen-recording path below — this is what was
  actually done once, by hand, via browser automation; there's no in-app "import
  decisions" UI for it (worth building if this comes up again).
- **Screen-recording export (secondary/fallback, same "export" panel)** — `Exporter`
  seeks to 0, requests `getDisplayMedia` once (unavoidable browser security prompt,
  can't be scripted around — same as `Recorder`), plays the whole song through once
  unattended while replaying `AutomationTrack` (all params this time, not just shader/
  typography), captures via `cropCapture.ts` (always 1920x1080/1080x1920, defaulting to
  16:9 when the frame guide is off), POSTs to `/api/export/transcode` (ffmpeg → H.264
  High/yuv420p/AAC-LC/+faststart), downloads an `.mp4`. No YouTube upload/OAuth step —
  explicit user choice; don't add it back without asking again.
- **Recording (`R`)** — live tab capture (not canvas-only: 5 of 6 lyric styles are DOM,
  not canvas) + the real Web Audio signal, downloads a `.webm` on stop. UI chrome
  (`body.recording` in `styles.css`) auto-hides during both recording and export, since
  anything on-screen would get captured into the output — a new panel needs adding to
  that selector list too, or it'll show up in exports.
- **Frame guide (`V`)** — cycles off/16:9/9:16; actually crops the capture (both
  `Recorder` and `Exporter`), not just a preview overlay.
- **Song Project Slots (`S`)** — up to 10 checkpoint slots snapshot/restore a song's mp3
  + lyrics + visual settings + automation timeline via IndexedDB; no separate add-form,
  just "save current here" / "load". A reserved autosave slot restores automatically on
  page load. **The jukebox's "download .lrc" button is a real backup mechanism, not just
  a convenience** — a synced .lrc downloaded this way once genuinely saved a full
  resync after the autosave-corruption bug (above) wiped the live IndexedDB copy during
  debugging; the file in Downloads was byte-identical to what had been lost.
- **Deleting a scene** — every scene picker (Background/`ShaderPrompt`, Typography's
  text-fill picker, the VJ panel's own scene picker) has a small "×" per entry. Deletion
  is a *tombstone*, never a splice: `VisualEngine.deleteCustomScene`/
  `deleteTypographyScene` replace the slot's material with the same blank placeholder
  and mark the index deleted (`isSceneDeleted`/`isTypoSceneDeleted`, checked by every
  picker's render loop to skip it), but never remove it from the array or renumber
  anything after it — indices are referenced by raw number all over the app
  (`ProjectSlots`' saved `scene` field, `AutomationTrack`'s "scene" keyframes,
  `KeyboardController`'s digit keys). Background scene index 0 (the permanent blank
  placeholder) can never be deleted. Each scene carries its `customShaders` IndexedDB id
  end to end so delete can also purge it from disk. Deleting the *active* scene fires the
  same `onSceneChange`/`onTypographyChange` hooks a real switch does, so every panel
  (including whichever one *didn't* do the deleting) stays in sync.
- **GPU context-loss warning** (`#gpu-warning`, `Renderer`'s `webglcontextlost`/
  `webglcontextrestored` listeners) — a WebGL context loss (GPU driver killing an
  over-budget shader) shows *nothing* in the UI on its own: no exception, no compile
  error, the canvas just freezes/blackens, with nothing for a user to describe back if
  asked. Now shows a visible banner instead of silence. If a "not working" report keeps
  producing no diagnosable symptom, this is one thing to check — but see the Shadertoy
  round/transpose entry above; that turned out to be the actual cause the one time this
  was suspected, not context loss. Don't over-weight this explanation without evidence.
- **Panel-refresh wiring convention** — a panel that needs to react to state changed
  elsewhere exposes a public `refresh()`, called from `main.ts`'s relevant callback.
  Don't self-chain onto another class's callback field inside a constructor — fragile,
  breaks if construction order changes.
- **Typography-scene picker includes the built-ins** (from when built-ins existed —
  `VisualEngine`'s constructor registers every entry in `scenes` as a typography-scene
  option too, alongside "background (default)" and anything prompt-generated). Since
  `scenes` is now empty by default (see above), this currently seeds nothing on a fresh
  install — only relevant again if built-in scenes come back.
- **Hue stepping is palette-based, not continuous** — `[`/`]` call `VisualEngine.stepHue`,
  which walks a discrete `palette` (default: the 12-swatch wheel in `huePalette.ts`)
  instead of shifting by an arbitrary degree amount. Extracting an image's colors also
  sets this palette (`ShaderPrompt.setPalette`, hue-only) *and* the separate, stronger
  RGB constraint (`setImagePalette`, see above) — two different mechanisms triggered by
  the same one button.
- **Sync practice loop** (`SyncTool`, live tap-to-sync phase) — `[` marks a loop start at
  the current playhead, `]` marks the end and starts looping, `L` toggles it, so one
  tricky line's timing can be nailed by repetition instead of only getting one pass
  through the whole song. `Space`/`←`/`→` also work during live tap-sync.
  `SyncTool.update()` (called every frame from `main.ts`) does the wrap-back-to-start.
- **`Space` pauses the visual too, not just audio** — `KeyboardController`'s space
  handler now also calls `visual.setFrozen(audio.audioEl.paused)` right after
  `audio.togglePlay()`, so pausing genuinely stops everything (uTime included, which
  otherwise keeps advancing off the wall clock regardless of audio playback state) —
  previously the shader kept animating while audio was silent. `F` remains its own
  independent freeze-while-still-playing move; space just forces the same flag to match
  play/pause state, it doesn't replace `F`.
- **VJ panel (`P`, or the bottom-right "vj panel" tab)** — `src/ui/VJPanel.ts`, a
  bottom-docked, toggleable bar of just the *live* controls (scene, lyric style, hue,
  intensity/speed steppers, blackout/strobe/freeze) for a quick glance-down change
  mid-song, without opening the Background/Typography panels' generate/prompt/Shadertoy
  UI. blackout/strobe/freeze aren't on the automation hook system, so the panel polls
  those three via `updateToggleButtons()` each frame while open.

## Debugging notes (things that cost real time to learn)

- **Testing live via Claude-in-Chrome browser automation against a tab that isn't the
  foreground/visible tab is genuinely misleading.** `document.hidden`/`hasFocus()` were
  `true`/`false` in an automation tab, and Chrome throttles or fully suspends
  `requestAnimationFrame` for hidden tabs — meaning the morph transition (which
  completes inside the rAF-driven render loop) never finished, `currentSceneIndex`
  stayed stuck, and `HUD` text stayed permanently empty, for reasons that had *nothing*
  to do with app logic. Screenshots via CDP can still show real content even when the
  underlying JS animation state is stuck, which makes this extra confusing. If something
  behaves correctly on a manual click but "never resolves" on a longer wait in an
  automated tab, suspect tab visibility before suspecting the app.
- **Two tabs on the same origin both running the 20-second periodic autosave interval
  will stomp each other's IndexedDB writes.** Confirmed this happened between a
  Claude-in-Chrome test tab and the user's own real, already-open tab. If restored state
  keeps reverting despite a code fix looking correct, check for a stray second tab
  before re-debugging the restore logic itself.
- **Directly patching IndexedDB via browser automation JS during live debugging is
  risky** — it bypassed the app's own state-consistency logic and, combined with the
  autosave-corruption bug above, ended up wiping a synced `.lrc`'s timing data from the
  autosave slot entirely. Only recovered because a real backup happened to exist in
  Downloads (see "download .lrc" above). Prefer reproducing bugs through the actual UI
  where possible; when direct IndexedDB manipulation is the only fast path, treat it as
  a last resort and check for a real backup file first, especially for anything that
  took real one-time cost to produce (a Whisper sync, a hand-tuned automation take).
- When chasing "did my fix actually apply" and a browser reload isn't showing it, add a
  temporary `console.log` (including a stack trace via `new Error().stack` when the call
  site itself is in question) rather than re-guessing at ordering/timing blind — this
  found the autosave bug's real root cause after several wrong guesses; remove the
  logging once confirmed, don't leave it in.

## Known gaps (don't re-solve blindly — ask first if it matters)

- `SHADERTOY_API_KEY` may not be set in `.env`, and separately,
  `https://www.shadertoy.com/api/v1/...` has been observed returning a Cloudflare
  bot-challenge (403) from at least one sandboxed network regardless of whether a key is
  present — unverified whether that's specific to that network or general. The
  paste-code import path needs neither a key nor any network call to Shadertoy at all,
  and (as of the round/transpose fix above) is now confirmed working end-to-end on a
  real shader that previously failed. If Shadertoy search/import-by-ID still doesn't
  work, that's a separate, still-open question from the paste path, which does work.
- No YouTube upload — by design, see Export above.
- No offline/headless renderer for a decisions JSON — see Export above. The JSON is a
  record of decisions, not yet a video-producing pipeline on its own.
- Export/Recorder both need a fresh "share this tab" click every time; nothing can
  script past that picker.
- `getDisplayMedia` flows can't be exercised through Claude-in-Chrome browser automation
  (needs a real OS-level picker interaction) — verify those live in an actual browser.
- ffmpeg must be installed and on PATH for the screen-recording export path.
- The automation timeline covers scene/hue/intensity/speed/lyricStyle/font/typoScene —
  not blackout/strobe/freeze toggles. Same pattern extends to those if asked.
- Text color prompt (`/api/text-style`) results aren't persisted or exported yet.

## Working on it

Read the relevant file before editing. `npx tsc --noEmit -p .` after any TS change;
`node --check server/sync-server.mjs` after any backend change. **For any GLSL change
(composite.ts, shaderLib.ts, shadertoyShim.ts, or anything touching a shader string),
tsc passing proves nothing about GLSL correctness — verify against the real running app
in a browser and check the console for `THREE.WebGLProgram` errors before calling it
done.** Full keymap and further architecture notes live in the project's own
`README.md` — read it if this file doesn't cover what's needed.
