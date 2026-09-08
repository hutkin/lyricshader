import type { SceneDef } from "./types";

// The 4 built-in scenes (metaballs, flowfield, gyroid tunnel, ribbon) that used to live
// here were removed on request -- the app no longer ships with a canned scene that
// auto-plays on startup. Renderer.ts falls back to a single blank placeholder when this
// is empty (see its constructor), so there's always something valid to point the render
// pipeline at, but nothing that reads as a real "scene" you'd pick. Generate one via the
// shader-prompt panel or import one from Shadertoy to get a real first scene.
export const scenes: SceneDef[] = [];

export type { SceneDef };
