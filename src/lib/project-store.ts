import { randomUUID } from "crypto";
import fs from "fs/promises";
import path from "path";
import type { ProjectState } from "@/lib/project-types";
import { defaultProjectState } from "@/lib/project-defaults";
import { getActiveProjectJsonPath } from "@/lib/multi-project-store";
import { getDataDir, getMediaDir } from "@/lib/paths";

async function ensureDirs(): Promise<void> {
  await fs.mkdir(getDataDir(), { recursive: true });
  await fs.mkdir(getMediaDir(), { recursive: true });
}

/** Serializes project.json reads/writes to prevent lost-update races. */
let projectFileChain: Promise<void> = Promise.resolve();

function runProjectFileExclusive<T>(fn: () => Promise<T>): Promise<T> {
  const next = projectFileChain.then(fn);
  projectFileChain = next.then(
    () => {},
    () => {},
  );
  return next;
}

function hydrateProject(parsed: Partial<ProjectState>): ProjectState {
  const base = structuredClone(defaultProjectState);
  return {
    ...base,
    ...parsed,
    assets: Array.isArray(parsed.assets) ? parsed.assets : base.assets,
    tracks:
      Array.isArray(parsed.tracks) && parsed.tracks.length > 0
        ? parsed.tracks
        : base.tracks,
    playheadSec:
      typeof parsed.playheadSec === "number" && Number.isFinite(parsed.playheadSec)
        ? Math.max(0, parsed.playheadSec)
        : base.playheadSec,
    aspectRatio: parsed.aspectRatio ?? base.aspectRatio,
    transitions: Array.isArray(parsed.transitions) ? parsed.transitions : [],
    revision:
      typeof parsed.revision === "number" && Number.isInteger(parsed.revision) && parsed.revision >= 0
        ? parsed.revision
        : 0,
    clipMetadata:
      parsed.clipMetadata && typeof parsed.clipMetadata === "object"
        ? parsed.clipMetadata
        : {},
  };
}

async function readProjectFromDisk(): Promise<ProjectState> {
  await ensureDirs();
  const p = await getActiveProjectJsonPath();
  let raw: string;
  try {
    raw = await fs.readFile(p, "utf-8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      return structuredClone(defaultProjectState);
    }
    throw e;
  }
  const parsed = JSON.parse(raw) as Partial<ProjectState>;
  return hydrateProject(parsed);
}

async function writeProjectAtomic(project: ProjectState): Promise<void> {
  await ensureDirs();
  const target = await getActiveProjectJsonPath();
  const dir = path.dirname(target);
  const tmp = path.join(dir, `.project.${randomUUID()}.tmp.json`);
  const payload = JSON.stringify(project, null, 2);
  try {
    await fs.writeFile(tmp, payload, "utf-8");
    try {
      await fs.rename(tmp, target);
    } catch {
      // Windows fallback when target is momentarily locked by antivirus/reader
      await fs.copyFile(tmp, target);
      await fs.unlink(tmp).catch(() => {});
    }
  } catch (e) {
    await fs.unlink(tmp).catch(() => {});
    throw e;
  }
}

/**
 * Read project state (serialized behind pending writes so readers never see partial files).
 */
export async function readProject(): Promise<ProjectState> {
  return runProjectFileExclusive(() => readProjectFromDisk());
}

/**
 * Write full project state (prefer `withProjectMutation` for read-modify-write).
 */
export async function writeProject(project: ProjectState): Promise<void> {
  await runProjectFileExclusive(() => writeProjectAtomic(project));
}

export async function resetProjectToDefault(): Promise<ProjectState> {
  return runProjectFileExclusive(async () => {
    const fresh = structuredClone(defaultProjectState);
    await writeProjectAtomic(fresh);
    return structuredClone(fresh);
  });
}

/**
 * Serialize read -> mutate -> write for `project.json`.
 * Skips disk write if `fn` throws.
 */
export async function withProjectMutation<T>(
  fn: (project: ProjectState) => Promise<T>,
): Promise<T> {
  return runProjectFileExclusive(async () => {
    const project = await readProjectFromDisk();
    const before = JSON.stringify(project);
    const out = await fn(project);
    const after = JSON.stringify(project);
    if (after !== before) {
      project.revision = (project.revision ?? 0) + 1;
      await writeProjectAtomic(project);
    }
    return out;
  });
}
