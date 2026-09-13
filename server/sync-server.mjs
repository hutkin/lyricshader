// Tiny local backend for the things the browser can't do itself:
//  - run scripts/autosync.py (a Python process) for the jukebox bar's "auto-sync"
//  - call the Claude API for the shader-prompt panel, keeping ANTHROPIC_API_KEY
//    server-side instead of embedding it in client code
//  - transcode an exported .webm to an H.264/AAC .mp4 at YouTube's recommended
//    encode settings (via ffmpeg -- MediaRecorder in-browser can't reliably produce
//    that container/codec combo itself), for the "export" chip
// Everything else in lyric-vj is still a pure client-side app. Runs alongside
// `vite` via `npm run vj`; the dev server proxies /api/* to it (see vite.config.ts),
// so the app never needs to know its port.
import express from "express";
import multer from "multer";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

try {
  process.loadEnvFile(); // reads .env in the cwd (project root); fine if it's missing
} catch {
  // no .env -- /api/shader will just report ANTHROPIC_API_KEY as unset
}

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");
const PYTHON = join(ROOT, ".venv", "bin", "python");
const SCRIPT = join(ROOT, "scripts", "autosync.py");

const app = express();
app.use(express.json({ limit: "256kb" }));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 80 * 1024 * 1024 } });
// Disk, not memory: an exported recording can run a few hundred MB (a whole song at
// 1080p30), and multer streams straight to a temp file instead of holding it in RAM.
const uploadVideo = multer({ dest: tmpdir(), limits: { fileSize: 4 * 1024 * 1024 * 1024 } });

app.get("/api/health", (_req, res) => res.json({ ok: true }));

const SHADER_SYSTEM_PROMPT = `You write a single GLSL ES 1.00 fragment shader for a live, audio-reactive VJ visual.
Output ONLY one \`\`\`glsl fenced code block, nothing else -- no explanation before or after.

The code block's contents are spliced directly after these already-defined uniforms and
helper functions, so do NOT redeclare any of them:
  uniform float uTime;       // seconds, keyboard-controlled speed already applied
  uniform vec2  uResolution; // screen size in pixels
  uniform float uBass, uMid, uTreble; // 0..1 smoothed audio energy, low/mid/high bands
  uniform float uLyricPulse; // 0..1, spikes to 1 the instant a new lyric line lands,
                             // decays over ~0.4s -- a hit keyed to the words themselves,
                             // not just the mix's energy. Use it for a flash/pop on the
                             // rim, glow, or highlight color when a line lands.
  uniform float uIntensity;  // 0..2.5 overall reactivity, keyboard-controlled
  uniform float uSpeed;      // 0..4, already folded into uTime -- don't multiply uTime by it again
  uniform float uHue;        // 0..360 base hue, keyboard-controlled
  uniform float uCameraY;    // vertical camera position, driven by held J (ascend, +) / K (descend, -)
                             // use this to move the camera up/down -- do NOT redeclare it
  varying vec2  vUv;         // 0..1 screen UV
  float noise3(vec3 p);      // value noise, roughly -1..1
  float fbm(vec3 p);         // 4-octave fractal brownian motion of noise3, roughly -1..1
  vec3  hsv2rgb(vec3 hsv);   // hsv in 0..1 ranges (except h can be any float, it wraps)
  mat3  lookAt(vec3 eye, vec3 target, float roll); // camera basis for raymarching

Your code block must define \`void main() { ... gl_FragColor = vec4(color, 1.0); }\` plus
any helper functions/SDFs it needs (smin, sdSphere, sdTorus, twist, gyroid, etc. -- write
your own, they are not predefined). Strongly favor raymarched 3D SDFs (spheres, tori,
gyroids, domain-warped noise fields) over flat 2D effects: this app's whole aesthetic is
organic 3D math, like 90s/2000s screensaver demos -- metaballs, plasma, tunnels, liquid
metal, not simple 2D shapes or text. Actually use uBass/uMid/uTreble to react to the
music, uLyricPulse to react to the lyrics landing, and uHue/uIntensity/uSpeed to
respond to the performer's live keyboard controls
(uSpeed is already baked into uTime, so just use uTime for animation phase). This runs
every pixel every frame in real time, so keep raymarch step counts and noise octaves
modest (similar order of magnitude to a hand-tuned real-time shader, not an offline render).`;

app.post("/api/shader", async (req, res) => {
  const prompt = (req.body?.prompt || "").toString().trim().slice(0, 2000);
  if (!prompt) return res.status(400).json({ error: "no prompt" });
  // Optional: the current scene's own source (Renderer.currentSceneSource), sent when
  // the user is modifying what's already playing rather than starting from scratch.
  const existingCode = (req.body?.existingCode || "").toString().slice(0, 20000);

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "ANTHROPIC_API_KEY not set -- add it to .env in the project root and restart npm run vj" });
  }

  const userMessage = existingCode
    ? `Here is the currently-running shader:\n\`\`\`glsl\n${existingCode}\n\`\`\`\n\nModify it: ${prompt}\n\nOutput the complete modified shader (not a diff) as one glsl code block, in the same body-only form as the input -- keep whatever still fits the request, change what the instruction asks for.`
    : prompt;

  try {
    const aiRes = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: "claude-opus-5",
        max_tokens: 16000,
        // Thinking is on by default (adaptive) for this model and isn't billed
        // against a separate pool -- it eats straight into max_tokens. "medium"
        // effort keeps it from consuming the whole budget on a task this bounded,
        // while 16000 total leaves real headroom for the code itself either way.
        thinking: { type: "adaptive" },
        output_config: { effort: "medium" },
        system: SHADER_SYSTEM_PROMPT,
        messages: [{ role: "user", content: userMessage }],
      }),
    });
    if (!aiRes.ok) {
      const text = await aiRes.text();
      return res.status(502).json({ error: `Claude API error ${aiRes.status}: ${text.slice(0, 500)}` });
    }
    const data = await aiRes.json();
    const text = (data.content ?? []).map((b) => b.text ?? "").join("\n");
    const match = text.match(/```(?:glsl)?\s*([\s\S]*?)```/);
    const fragmentShader = (match ? match[1] : text).trim();
    if (!fragmentShader) {
      const hint = data.stop_reason === "max_tokens" ? " (hit max_tokens before writing any code -- try a shorter prompt)" : "";
      return res.status(502).json({ error: `no shader code in the response${hint}` });
    }
    res.json({ fragmentShader });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

// ---- Text style: a prompt box for the DOM lyric styles' colors (clean/kinetic/chaos'
// glow, cinema's text color) -- those aren't GLSL, so they don't go through /api/shader.
// By default they're all tied to the single global --hue custom property (same knob that
// colors the background scenes), which is why they all read as "the same pink" until you
// actually turn the hue wheel -- this endpoint is an escape hatch to set them
// independently via a description instead. Deliberately returns only a few validated hex
// colors, never raw CSS, so a bad/hostile response can't inject arbitrary styles.

const TEXT_STYLE_SYSTEM_PROMPT = `You choose a small color scheme for lyric text overlaid on a VJ visual, based on a
description. Reply with ONLY one JSON object, no explanation, no code fences, matching
exactly this shape:
{"textColor": "#rrggbb", "glow1": "#rrggbb", "glow2": "#rrggbb"}
"textColor" is the letters themselves (usually near-white or a strong bright color).
"glow1"/"glow2" are two colors for a layered glow/shadow behind the text -- they can be
the same color, or two related ones (e.g. a color and a deeper/brighter version of it) for
a richer glow. All three must be valid 6-digit hex colors.`;

function isHexColor(s) {
  return typeof s === "string" && /^#[0-9a-fA-F]{6}$/.test(s);
}

app.post("/api/text-style", async (req, res) => {
  const prompt = (req.body?.prompt || "").toString().trim().slice(0, 500);
  if (!prompt) return res.status(400).json({ error: "no prompt" });

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "ANTHROPIC_API_KEY not set -- add it to .env in the project root and restart npm run vj" });
  }

  try {
    const aiRes = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: "claude-opus-5",
        max_tokens: 1000,
        thinking: { type: "adaptive" },
        output_config: { effort: "low" },
        system: TEXT_STYLE_SYSTEM_PROMPT,
        messages: [{ role: "user", content: prompt }],
      }),
    });
    if (!aiRes.ok) {
      const text = await aiRes.text();
      return res.status(502).json({ error: `Claude API error ${aiRes.status}: ${text.slice(0, 500)}` });
    }
    const data = await aiRes.json();
    const text = (data.content ?? []).map((b) => b.text ?? "").join("\n");
    const match = text.match(/\{[\s\S]*\}/);
    let parsed;
    try {
      parsed = match ? JSON.parse(match[0]) : null;
    } catch {
      parsed = null;
    }
    if (!parsed || !isHexColor(parsed.textColor) || !isHexColor(parsed.glow1) || !isHexColor(parsed.glow2)) {
      return res.status(502).json({ error: "couldn't parse a valid color scheme from the response -- try rephrasing" });
    }
    res.json({ textColor: parsed.textColor, glow1: parsed.glow1, glow2: parsed.glow2 });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

// ---- Shadertoy search/import -- needs a free key from your shadertoy.com account
// (Settings -> Apps), set as SHADERTOY_API_KEY in .env. Only single-pass "Image"
// shaders with no texture/buffer inputs (iChannel) can be imported -- most classic
// plasma/metaball/tunnel-style shaders qualify, but anything using textures, webcam,
// audio input, or multi-buffer feedback doesn't translate into this app's single-pass
// renderer, so those are filtered out rather than imported broken.

function requireShadertoyKey(res) {
  const key = process.env.SHADERTOY_API_KEY;
  if (!key) {
    res
      .status(500)
      .json({ error: "SHADERTOY_API_KEY not set -- add a free key from your shadertoy.com account (Settings -> Apps) to .env and restart npm run vj" });
    return null;
  }
  return key;
}

app.get("/api/shadertoy/search", async (req, res) => {
  const q = (req.query.q ?? "").toString().trim();
  if (!q) return res.status(400).json({ error: "no search query" });
  const key = requireShadertoyKey(res);
  if (!key) return;

  try {
    const searchRes = await fetch(`https://www.shadertoy.com/api/v1/shaders/query/${encodeURIComponent(q)}?key=${key}`);
    if (!searchRes.ok) return res.status(502).json({ error: `Shadertoy search failed: ${searchRes.status}` });
    const searchData = await searchRes.json();
    const ids = (searchData.Results ?? []).slice(0, 15);

    const details = await Promise.all(
      ids.map(async (id) => {
        try {
          const r = await fetch(`https://www.shadertoy.com/api/v1/shaders/${id}?key=${key}`);
          if (!r.ok) return null;
          const d = await r.json();
          const info = d.Shader?.info;
          const passes = d.Shader?.renderpass ?? [];
          const imagePass = passes.find((p) => p.type === "image") ?? passes[0];
          const usesInputs = (imagePass?.inputs ?? []).length > 0 || passes.length > 1;
          return info ? { id, name: info.name, author: info.username, usable: !usesInputs } : null;
        } catch {
          return null;
        }
      }),
    );
    res.json({ results: details.filter(Boolean) });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

app.get("/api/shadertoy/shader/:id", async (req, res) => {
  const key = requireShadertoyKey(res);
  if (!key) return;

  try {
    const r = await fetch(`https://www.shadertoy.com/api/v1/shaders/${encodeURIComponent(req.params.id)}?key=${key}`);
    if (!r.ok) return res.status(502).json({ error: `Shadertoy fetch failed: ${r.status}` });
    const d = await r.json();
    const shader = d.Shader;
    if (!shader) return res.status(404).json({ error: "shader not found" });

    const passes = shader.renderpass ?? [];
    const imagePass = passes.find((p) => p.type === "image") ?? passes[0];
    if (!imagePass) return res.status(422).json({ error: "no Image pass found" });
    if ((imagePass.inputs ?? []).length > 0 || passes.length > 1) {
      return res.status(422).json({ error: "uses texture/buffer inputs (iChannel) or multiple passes -- not supported here, try one without them" });
    }
    res.json({ name: shader.info.name, author: shader.info.username, code: imagePass.code });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

// ---- Export: transcode a raw .webm recording (whatever MediaRecorder produced) into
// an H.264/AAC .mp4 at YouTube's own recommended upload settings -- High profile,
// yuv420p, a closed GOP, AAC-LC audio, +faststart for streaming before the file's fully
// downloaded. See https://support.google.com/youtube/answer/1722171. Needs ffmpeg on
// PATH (this app doesn't bundle one, same reasoning as autosync needing a real Python).

app.post("/api/export/transcode", uploadVideo.single("video"), (req, res) => {
  if (!req.file) return res.status(400).json({ error: "no video uploaded" });

  const dir = mkdtempSync(join(tmpdir(), "lyricvj-export-"));
  const outPath = join(dir, "out.mp4");
  const cleanup = () => {
    rmSync(req.file.path, { force: true }); // multer's own temp upload
    rmSync(dir, { recursive: true, force: true });
  };

  const args = [
    "-y",
    "-i", req.file.path,
    "-c:v", "libx264",
    "-profile:v", "high",
    "-pix_fmt", "yuv420p",
    "-preset", "slow",
    "-crf", "16",
    "-g", "60",
    "-c:a", "aac",
    "-b:a", "384k",
    "-ar", "48000",
    "-movflags", "+faststart",
    outPath,
  ];
  const proc = spawn("ffmpeg", args);

  let stderr = "";
  proc.stderr.on("data", (d) => {
    stderr += d.toString();
  });
  proc.on("error", (err) => {
    cleanup();
    res.status(500).json({ error: `couldn't start ffmpeg (${err.message}) -- install it and make sure it's on PATH` });
  });
  proc.on("close", (code) => {
    if (code !== 0) {
      cleanup();
      return res.status(500).json({ error: stderr.slice(-4000) || `ffmpeg exited with code ${code}` });
    }
    res.type("video/mp4").sendFile(outPath, (err) => {
      cleanup();
      if (err && !res.headersSent) res.status(500).json({ error: String(err) });
    });
  });
});

app.post("/api/sync", upload.single("mp3"), (req, res) => {
  if (!req.file) return res.status(400).json({ error: "no mp3 uploaded" });
  const lyrics = (req.body.lyrics || "").trim();
  if (!lyrics) return res.status(400).json({ error: "no lyrics provided" });

  const dir = mkdtempSync(join(tmpdir(), "lyricvj-sync-"));
  const mp3Path = join(dir, "song.mp3");
  const lyricsPath = join(dir, "lyrics.txt");
  const lrcPath = join(dir, "song.lrc");
  writeFileSync(mp3Path, req.file.buffer);
  writeFileSync(lyricsPath, lyrics);

  const model = /^[a-z0-9.]+$/i.test(req.body.model || "") ? req.body.model : "small";
  const proc = spawn(PYTHON, [SCRIPT, mp3Path, lyricsPath, "-o", lrcPath, "--model", model]);

  let stderr = "";
  proc.stderr.on("data", (d) => {
    stderr += d.toString();
    process.stderr.write(d); // mirror progress into this server's own terminal
  });
  proc.on("error", (err) => {
    rmSync(dir, { recursive: true, force: true });
    res.status(500).json({ error: `couldn't start python: ${err.message}` });
  });
  proc.on("close", (code) => {
    if (code !== 0) {
      rmSync(dir, { recursive: true, force: true });
      return res.status(500).json({ error: stderr.slice(-4000) || `autosync exited with code ${code}` });
    }
    try {
      const lrc = readFileSync(lrcPath, "utf8");
      res.json({ lrc });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

const PORT = process.env.SYNC_SERVER_PORT || 3501;
const server = app.listen(PORT, () => {
  console.log(`sync-server listening on http://localhost:${PORT}`);
});
// A full song can take several minutes to transcribe on CPU -- don't let
// Node's default request/header timeouts cut the response off mid-wait.
server.requestTimeout = 0;
server.headersTimeout = 0;
