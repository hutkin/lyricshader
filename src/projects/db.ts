// The app's one IndexedDB module (despite living under projects/ -- that's just
// where it started). Two stores:
//  - "projects": Project Slots' checkpoints (mp3 blob + lyrics + visual settings)
//  - "customShaders": every generated/modified/imported shader (background or
//    typography), auto-saved the moment it's created and auto-restored on load, so
//    a refresh never throws away shader work either.

import type { Keyframe } from "../video/AutomationTrack";

const DB_NAME = "lyric-vj";
const DB_VERSION = 3;
const PROJECTS_STORE = "projects";
const SHADERS_STORE = "customShaders";

export interface ProjectSnapshot {
  slot: number;
  name: string;
  mp3: Blob;
  lyricsMode: "timed" | "manual" | "none";
  lyricsData: string; // .lrc text (timed) or newline-joined raw lines (manual)
  scene: number;
  lyricStyle: number;
  hue: number;
  intensity: number;
  speed: number;
  // Optional (added after DB_VERSION 3 shipped, no bump needed -- IndexedDB doesn't
  // enforce a schema on record fields, just an object store's keyPath): the whole
  // always-on performance timeline (scene/hue/intensity/speed/lyricStyle/font changes,
  // each timestamped against the song), so Export can replay a full past session, and
  // an old snapshot saved before this existed just restores with an empty timeline.
  automation?: Keyframe[];
  savedAt: number;
}

export interface StoredShader {
  id: string;
  kind: "background" | "typography";
  name: string;
  source: string; // the scene body, no shared header -- same form addCustomScene takes
  savedAt: number;
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PROJECTS_STORE)) {
        db.createObjectStore(PROJECTS_STORE, { keyPath: "slot" });
      }
      if (!db.objectStoreNames.contains(SHADERS_STORE)) {
        db.createObjectStore(SHADERS_STORE, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function putProject(project: ProjectSnapshot): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(PROJECTS_STORE, "readwrite");
    tx.objectStore(PROJECTS_STORE).put(project);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getProject(slot: number): Promise<ProjectSnapshot | undefined> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(PROJECTS_STORE, "readonly");
    const req = tx.objectStore(PROJECTS_STORE).get(slot);
    req.onsuccess = () => resolve(req.result as ProjectSnapshot | undefined);
    req.onerror = () => reject(req.error);
  });
}

export async function getAllProjects(): Promise<ProjectSnapshot[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(PROJECTS_STORE, "readonly");
    const req = tx.objectStore(PROJECTS_STORE).getAll();
    req.onsuccess = () => resolve(req.result as ProjectSnapshot[]);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteProject(slot: number): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(PROJECTS_STORE, "readwrite");
    tx.objectStore(PROJECTS_STORE).delete(slot);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function putShader(shader: StoredShader): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SHADERS_STORE, "readwrite");
    tx.objectStore(SHADERS_STORE).put(shader);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getAllShaders(): Promise<StoredShader[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SHADERS_STORE, "readonly");
    const req = tx.objectStore(SHADERS_STORE).getAll();
    req.onsuccess = () => resolve(req.result as StoredShader[]);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteShader(id: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(SHADERS_STORE, "readwrite");
    tx.objectStore(SHADERS_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
