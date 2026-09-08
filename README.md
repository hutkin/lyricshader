# lyric-vj

A keyboard-driven VJ rig for performing lyric videos live: raymarched, audio-reactive
backgrounds -- describe one in words and Claude writes the GLSL, or import one straight
from Shadertoy -- with lyrics synced to an mp3 and typeset in a style you switch on the
fly, all controlled with one hand on the keyboard. Ships with no built-in scenes: it
starts on a blank placeholder until you generate or import a first one.

**End goal, for context:** perfect a performance live here, press `R` to record it to a
`.webm`, upload that to YouTube. A later pass through ComfyUI for a restyled version
that preserves the lyric text is still just a plan, not built.

## Run it

First time only:

```
npm install

# for auto-sync (Whisper, local, no API key):
python3 -m venv .venv
./.venv/bin/pip install -r scripts/requirements.txt

# for the shader-prompt panel (calls the Claude API server-side):
echo "ANTHROPIC_API_KEY=sk-ant-..." >> .env

# for Shadertoy search (optional -- free key from your shadertoy.com account,
# Settings -> Apps):
echo "SHADERTOY_API_KEY=..." >> .env
```

Then, every time:

```
npm run vj
```

That starts the app *and* the local backend (auto-sync + shader-prompt) together.
(`npm run dev` starts just the app, if you don't need either in a given session.) Open
the printed local URL, put the tab fullscreen (`F11` / browser fullscreen) on whatever
screen is facing the crowd, and go.

## Jukebox bar

A slim bar, always visible at the top, **all four chips clickable** — nothing here is
keyboard-only, even though every action also has a key. Nothing here is saved between
sessions on its own — see [Song project slots](#song-project-slots-s) below for
checkpointing.

- **Song** chip: click it (or drag an mp3 onto the window, or press `O`) to load.
- **Lyrics** chip: click it to open a small panel, paste plain lyrics (one line per
  line, in the order they're sung), then either:
  - **use live** — go straight into live mode, no sync step: `Enter`/`Backspace`
    advance/back up the current line by hand as you perform.
  - **auto-sync to song** — transcribes the loaded song locally (Whisper, via
    `scripts/autosync.py` — nothing leaves your machine, no API key) and aligns your
    lyric lines against that transcript's word timings, so it doesn't matter if ASR
    mishears the odd word. A few minutes on CPU the first time; the model itself is
    cached after that first run. Once synced, **download .lrc** saves the result to
    disk so a future session can just load it back in instead of re-syncing.
  - **upload .lrc** — if you already have one (from a previous download, or elsewhere),
    load it directly from inside the panel. Same as dragging a `.lrc` onto the window
    or pressing `L`, just without leaving the panel.
- **Background** chip: click it for **color** (a swatch wheel — same as `[`/`]`, just
  visible; or **extract from an image** — since this app's whole color model is one
  hue value, "use this image's palette" means pulling its most common, most saturated
  hues out and offering those as swatches too), a visible, clickable grid of every
  scene that currently exists (built-in, plus anything you've generated/imported —
  no need to remember which number is which, and it's all still there after a
  refresh, auto-saved), **or** three ways to get a new one,
  usable mid-song at any point without ever pausing playback (that's the point of
  VJing this) — switching, generating, and modifying are all instant and non-blocking:
  - describe a visual in plain language ("liquid chrome mercury blobs pulsing to the
    bass, deep purple and gold") and **generate & add as scene** sends it to Claude
    (server-side, via `/api/shader` — your key never touches the browser), which
    writes a matching GLSL raymarch scene and switches to it immediately.
  - check **modify the current scene instead of starting fresh** and describe a
    change ("pulse harder on the bass, shift toward cyan") to iterate on what's
    already playing rather than starting from a blank slate. Still added as a new
    scene, never overwrites — the original is a keystroke away if the tweak isn't
    better.
  - or bring in an existing Shadertoy shader, two ways:
    - **paste its code directly** — open the shader's page yourself, copy the code out
      of the "Image" tab's editor pane, paste it in, **import pasted code**. No API
      key, no server round-trip at all. This is the reliable path for one specific
      shader you already have the URL to: Shadertoy blocks *every* server-side
      request (even their own internal page-load endpoint) behind a Cloudflare
      challenge, so this app can't just fetch a URL for you.
    - or **search Shadertoy** by keyword (needs `SHADERTOY_API_KEY`) and **use** a
      result — same import path, just discovered instead of pasted.

    Either way, only single-pass "Image" shaders with no texture/buffer inputs
    (`iChannel`) can come in — that covers most classic plasma/metaball/tunnel-style
    ones, which is most of what fits this app's look anyway; one with `iChannel`
    inputs will render blank rather than crash. An imported shader plays back on its
    own timeline (`uSpeed` still works) but won't react to bass/mid/treble/hue/
    intensity — it doesn't know those uniforms exist, unlike hand-written or
    AI-generated scenes.

  Any of the three: a bad generation/modify/import just looks broken or black for
  that one scene number — switch away and try again, nothing else is affected.
- **Typography** chip: click it for a visible grid of the 6 lyric styles (`clean`,
  `glitch`, `kinetic`, `cinema`, `chaos`, `shader`) — the same ones `Shift`+`1`-`6`
  pick, just visible and clickable instead of memorized. Also a **font** picker
  (`shader` style only): a shader can only paint color *inside* the letterforms, it
  can't change their shape — the font picker is the separate control for that. Style
  6, `shader`, has its own generative color layer here too: by default the letters
  just show the background scene's own colors, but you can describe a look for the
  *text specifically* ("a pulsing neon outline", "dripping liquid chrome") and it's
  generated independently of whatever the background is doing — same Claude pipeline
  as Background, applied to a second, separate render layer that only shows through
  the letter shapes.

Song and lyrics both **autosave** on every real change (a sync completing, a song
loading, etc.) into a reserved checkpoint, restored automatically on page load — a
refresh (or an accidental one) won't throw away a sync that just took several minutes.
Every generated/modified/imported shader (background or typography) auto-saves the
same way and comes back too — nothing you make here is session-only.

Already have a `.lrc` file for this song? Skip the panel — drag it onto the window, or
press `L` to pick one. Want a one-off tap-timed `.lrc` instead of typing into the bar?
Press `Y` for the manual tap-to-sync tool: play starts automatically, `Enter` stamps
the current line, `Backspace` undoes, `Esc` stops early and still exports what you've
stamped.

## Song project slots (`s`)

For a song that takes several days to get right across multiple sessions: up to 10
checkpoint slots, each a full snapshot of one song's working state — the mp3, the
lyrics, and the current scene/hue/intensity/speed/lyric-style. There's no separate
"add" form: **save current here** just snapshots whatever's already loaded and dialed
in on the jukebox bar right now, and **load** restores it exactly, including any
custom shader scenes you'd prompted for that song. Press `1`-`9`/`0` to pick a slot
(loads if occupied, saves if empty); click **save**/**×** on an occupied row to
overwrite or delete it. `Esc` closes without changing anything.

Stored in the browser's IndexedDB on this machine — nothing is uploaded.

## Frame guide (`v`) + recording an actual 16:9/9:16 file

Cycle `v` between **off → 16:9 → 9:16 → off**. This isn't just a preview overlay: if
it's on when you press `r`, the recording is actually cropped to match, exported at a
fixed 1920×1080 (16:9) or 1080×1920 (9:16) — regardless of what shape your actual
browser window is. With the guide off, recording captures the tab as-is, whatever
aspect the window happens to be.

**To get a real 16:9 export: press `v` until it shows 16:9, then press `r`.**

## Recording (`r`)

Press `r` to start, pick **"this tab"** in Chrome's native share picker (one click),
and it's recording. Press `r` again to stop — that's when it downloads a `.webm` to
your normal Downloads folder.

It captures the **whole browser tab**, not just the canvas, because the lyric overlay
is a DOM layer on top of the canvas for 5 of the 6 lyric styles — a canvas-only
capture would silently drop the lyrics for all of those. If the frame guide is on, tab
capture is then cropped/scaled through an offscreen canvas to the fixed export
resolution described above before being recorded — see [Frame guide](#frame-guide-v--recording-an-actual-169916-file).
Audio is the actual Web Audio signal that's playing, not a system/mic loopback, so
it's exact and doesn't pick up anything else on the machine.

The jukebox bar, HUD, timeline, and frame guide overlay all auto-hide the moment
recording starts (they're in-page DOM, so anything visible gets captured) and come
back when you stop. Status shows in the **browser tab title** instead of on screen,
for the same reason — an on-screen "REC" indicator would end up baked into the video.

Stopping the share from Chrome's own "Stop sharing" bar (instead of pressing `r`)
also stops the recording cleanly.

## Timeline

Once a song's loaded, a scrubber appears at the bottom: click the track to seek, with
a tick mark for every lyric line in timed mode (hover one to see its text). Each tick
is also a fine-sync control: click its **left half** to nudge that one line 1 frame
earlier, **right half** for 1 frame later — for fixing a single line that's off while
the rest of an auto-sync is fine. **Download .lrc** right there saves the result once
you're happy with it. Auto-hides while recording, like the rest of the UI chrome.

For an offset across the *whole* song instead of one line, use `;`/`'` (see Keymap
below) rather than nudging every tick by hand.

## Lyric-reactive shaders

Scenes get `uLyricPulse` alongside `uBass`/`uMid`/`uTreble`: it spikes to 1 the instant
a new line lands (timed or live mode) and decays over ~0.4s — a hit keyed to the words
themselves, not just the mix's raw energy. All four built-in scenes use it for a flash
on the rim/glow when a line hits; the shader-prompt panel's system prompt documents it
too, so generated/modified scenes can react to it as well.

## Keymap

```
 1-9        switch scene            [ / ]     hue shift
 shift 1-6  switch lyric style      , / .     speed down/up
 space      play / pause            up/down   intensity +/-
 left/right seek -5s / +5s          shift+lr  seek -15s / +15s
 b          blackout toggle         x         strobe toggle
 f          freeze frame            t         tap tempo
 enter      next lyric line (live)  backspace prev lyric line
 y          one-off tap-to-sync     - / =     render scale down/up
 s          song project slots      v         cycle 16:9 / 9:16 frame guide
 r          start/stop recording    h / `     toggle on-screen help
 ; / '      shift lyrics -/+1 frame shift+;/' shift lyrics -/+ half frame
```

`;`/`'` nudge every lyric timestamp at once (timed mode only) — for an auto-sync
that's close but consistently a beat early or late. A "frame" is 1/30s, matching the
recording export rate. Cumulative offset shows in the HUD status row once nonzero.

Also shown live in the `h` overlay so you never have to leave the show to remember it.
Scene keys 1-9 cover the 4 built-in scenes plus up to 5 you've prompted for in a
session; `switchScene` just no-ops past however many actually exist.

## If it feels laggy

The scenes are raymarched every pixel every frame, so frame rate is the thing to
watch, not input lag — keyboard handling itself is instant. Press `-` a couple of
times to drop the render resolution (shown in the HUD as `res: 1.00x` etc.); it
redraws at a lower internal resolution and upscales, which is by far the biggest
lever on weaker GPUs. `=` raises it back if you've got headroom.

No built-in scenes ship anymore -- `src/visuals/scenes/index.ts` exports an empty list on
purpose, so nothing auto-plays on startup. `Renderer` falls back to a single inert blank
placeholder at scene 0 so the pipeline always has something valid to render; digit keys
switch between whatever you've generated (shader-prompt panel) or imported (Shadertoy)
this session -- those persist across a refresh (see Custom shaders below).

Lyric styles (`shift`+`1`-`6`): `clean` (centered glow), `glitch` (RGB-split jitter),
`kinetic` (big scale-pop), `cinema` (subtitle lower-third), `chaos` (randomized
position/rotation per line) — see the `.style-*` rules in `src/styles.css` — and
`shader`: renders nothing in the DOM at all. Instead the current line is drawn to an
offscreen canvas and its shape masks the *scene's* own colors in the composite pass
(`Renderer.setTextMask`) — letters made of whatever the shader is doing, background
dimmed around them, rather than text drawn on top in a font. Works with any scene:
built-in, AI-generated, or Shadertoy-imported.

> **Heads up:** `x` (strobe) does a hard on/off flicker at roughly 9 Hz. That range can
> trigger photosensitive seizures in susceptible people — know your crowd before you use it.

## How it's put together

```
src/
  audio/AudioEngine.ts      <audio> element + Web Audio analyser -> smoothed bass/mid/treble, tap tempo;
                              captureAudioStream() taps the real signal into a MediaStream for Recorder
  video/Recorder.ts         `r`: getDisplayMedia (whole tab) + captureAudioStream -> MediaRecorder -> .webm
  visuals/
    Renderer.ts              drives the fullscreen shader scenes, crossfades between them,
                              applies blackout/strobe/freeze/render-scale/text-mask;
                              addCustomScene() validates the GLSL actually compiles (real
                              WebGL compile check, throws the driver's error if not) before
                              adding a runtime scene, prepending customSceneHeaderGLSL
                              (every scene, built-in or not, is stored as a bare body + that
                              shared header -- see currentSceneSource, used by "modify").
                              Also drives a second, independent typography-shader layer
                              (addTypographyScene/selectTypographyScene/useBackgroundForText)
                              rendered to its own target and fed into the composite pass
                              only when the "shader" lyric style + a typography shader are
                              both active -- decoupled from the background scene above it.
                              restoreCustomScene/restoreTypographyScene are the same as
                              their add* counterparts but skip switching to the result --
                              used to repopulate saved shaders on load without hijacking
                              whatever's currently showing.
    shaderLib.ts              shared GLSL: noise/fbm, hsv2rgb, camera ray setup, plus
                              customSceneHeaderGLSL, the header every scene gets
    composite.ts              final compositing pass: crossfade, text-mask (background
                              colors by default, or the typography shader's if one's
                              selected), blackout, strobe
    scenes/index.ts            SceneDef[] of built-in scenes -- empty by default (see
                              "Adding a new visual scene by hand" below); one raymarched
                              scene body each, as a GLSL string, when you add one
    ShaderPrompt.ts            the "background" chip's panel: a scene picker, plus
                              generate/modify (/api/shader) and Shadertoy search/import
                              (/api/shadertoy/*)
    shadertoyShim.ts            wraps a Shadertoy mainImage() to run through addCustomScene
    TextMaskRenderer.ts        draws the current lyric line to an offscreen canvas (with
                              a chosen font, TEXT_MASK_FONTS) for the "shader" lyric
                              style; Renderer.setTextMask consumes it
    paletteExtract.ts          samples an uploaded image down to its dominant hues, for
                              the Background panel's "extract from an image"
  lyrics/
    LyricsEngine.ts           .lrc parsing + timed playback, plus manual/"live" advance mode;
                              shiftAll()/shiftLine() nudge timestamps for `;`/`'` and the
                              timeline's per-tick nudge, respectively
    LyricOverlay.ts           renders the current line into the DOM with the active style
                              (or nothing, for "shader" -- see TextMaskRenderer)
    SyncTool.ts                the one-off manual tap-to-sync workflow + .lrc export
    TypographyPanel.ts          the "typography" chip: style grid, font picker, and
                              generate/pick for a dedicated text shader (/api/shader)
  jukebox/JukeboxBar.ts       the top bar: one song, one lyrics; calls /api/sync for
                              auto-sync, offers .lrc upload/download
  projects/
    ProjectSlots.ts            the `s` panel: snapshot/restore a song's whole working
                              state; also owns the reserved autosave slot (autosave() /
                              restoreAutosaveIfAny(), called from main.ts)
    db.ts                      the app's one IndexedDB module: project-slot checkpoints
                              (mp3 blob + lyrics + visual settings) and every custom
                              shader (auto-saved on creation, restored on load)
  ui/
    HUD.ts                    status readout + keymap cheat sheet
    FrameGuide.ts              the `v` aspect-ratio overlay
    Timeline.ts                bottom scrubber: click-to-seek + a tick per lyric line
  util/download.ts            shared "save this file" helpers (text and Blob variants)
  control/KeyboardController.ts  the one keydown handler that drives everything above
server/
  sync-server.mjs            local Express server for the things the browser can't do itself:
                              - /api/sync: shells out to scripts/autosync.py, returns the .lrc
                              - /api/shader: calls the Claude API server-side, returns GLSL
                                -- optionally takes existingCode to modify a scene in
                                place rather than generate one from scratch
                              - /api/shadertoy/search, /api/shadertoy/shader/:id: proxy
                                Shadertoy's API, filtering out shaders that need iChannel
                              Proxied at /api by vite.config.ts.
scripts/
  autosync.py                forced alignment: Whisper (word timestamps) + matches your
                              lyric lines against that transcript's words, forward-only
```

### Adding a new visual scene by hand

Write a new file in `src/visuals/scenes/` exporting a `SceneDef` (`name` +
`fragmentShader`, see `types.ts`) with just the scene's own code -- `main()` plus
whatever helpers it needs. Renderer prepends `customSceneHeaderGLSL` (precision/varying/
uniforms/noise-fbm/hsv2rgb/lookAt) to every scene automatically, so don't redeclare any
of that yourself. Add it to the (currently empty, by request -- nothing auto-plays on
startup) array in `scenes/index.ts`.
(Or just use the shader-prompt panel in-app — same uniform contract, no file editing.)

### Adding a new lyric style

Add a name to `LYRIC_STYLES` in `LyricOverlay.ts` and a matching `.style-<name> .line`
rule (plus `@keyframes`) in `styles.css`.

## Notes

- No API key needed for the core app. `scripts/autosync.py` only talks to Hugging Face,
  to download the Whisper model weights the first time a given size is used (cached
  under `~/.cache` after) — transcription itself runs on your CPU. The shader-prompt
  panel needs `ANTHROPIC_API_KEY`, Shadertoy search needs `SHADERTOY_API_KEY`, both in
  `.env` (never committed — see `.gitignore`); both keys stay server-side in
  `sync-server.mjs` and are never sent to the browser.
- Outside Song project slots, nothing is saved between sessions on purpose — an mp3 you
  load isn't copied anywhere, it's read straight from disk into the `<audio>` element.
  A project slot *does* persist (mp3 blob + lyrics + visual settings) but only into
  your own browser's IndexedDB on this machine.
