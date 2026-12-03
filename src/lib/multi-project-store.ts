import { randomUUID } from "crypto";
import fs from "fs/promises";
import path from "path";
import type { ProjectState } from "@/lib/project-types";
import { defaultProjectState } from "@/lib/project-defaults";
import {
  getActiveProjectPointerPath,
  getDataDir,
  getProjectJsonPath,
  getProjectJsonPathInDir,
  getProjectsDir,
} from "@/lib/paths";

export type ProjectSummary = {
  id: string;
  name: string;
  updatedAt?: string;
};

type ActivePointer = { id: string };

let migrationPromise: Promise<void> | null = null;

async function ensureDirs(): Promise<void> {
  await fs.mkdir(getDataDir(), { recursive: true });
  await fs.mkdir(getProjectsDir(), { recursive: true });
}

async function readActivePointer(): Promise<ActivePointer | null> {
  try {
    const raw = await fs.readFile(getActiveProjectPointerPath(), "utf-8");
    const parsed = JSON.parse(raw) as ActivePointer;
    if (typeof parsed?.id === "string" && parsed.id.length > 0) {
      return parsed;
    }
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code;
    if (code !== "ENOENT") throw e;
  }
  return null;
}

async function writeActivePointer(id: string): Promise<void> {
  await ensureDirs();
  const target = getActiveProjectPointerPath();
  const tmp = path.join(getDataDir(), `.active-project.${randomUUID()}.tmp.json`);
  const payload = JSON.stringify({ id }, null, 2);
  try {
    await fs.writeFile(tmp, payload, "utf-8");
    try {
      await fs.rename(tmp, target);
    } catch {
      await fs.copyFile(tmp, target);
      await fs.unlink(tmp).catch(() => {});
    }
  } catch (e) {
    await fs.unlink(tmp).catch(() => {});
    throw e;
  }
}

async function writeProjectJsonAt(
  projectId: string,
  project: ProjectState,
): Promise<void> {
  const dir = path.dirname(getProjectJsonPathInDir(projectId));
  await fs.mkdir(dir, { recursive: true });
  const target = getProjectJsonPathInDir(projectId);
  const tmp = path.join(dir, `.project.${randomUUID()}.tmp.json`);
  const payload = JSON.stringify(project, null, 2);
  try {
    await fs.writeFile(tmp, payload, "utf-8");
    try {
      await fs.rename(tmp, target);
    } catch {
      await fs.copyFile(tmp, target);
      await fs.unlink(tmp).catch(() => {});
    }
  } catch (e) {
    await fs.unlink(tmp).catch(() => {});
    throw e;
  }
}

/**
 * Migrate legacy `.data/project.json` into `projects/<id>/project.json` when needed.
 */
export async function ensureMultiProjectMigrated(): Promise<void> {
  if (!migrationPromise) {
    migrationPromise = (async () => {
      await ensureDirs();
      const existing = await readActivePointer();
      if (existing) {
        try {
          await fs.access(getProjectJsonPathInDir(existing.id));
          return;
        } catch {
          /* pointer stale — migrate below */
        }
      }

      const legacyPath = getProjectJsonPath();
      let legacyState: ProjectState | null = null;
      try {
        const raw = await fs.readFile(legacyPath, "utf-8");
        legacyState = JSON.parse(raw) as ProjectState;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException)?.code;
        if (code !== "ENOENT") throw e;
      }

      const projectId = randomUUID();
      const state =
        legacyState != null
          ? { ...legacyState, id: projectId }
          : structuredClone({ ...defaultProjectState, id: projectId });

      await writeProjectJsonAt(projectId, state);
      await writeActivePointer(projectId);
    })();
  }
  await migrationPromise;
}

/** Absolute path to the active project's `project.json`. */
export async function getActiveProjectJsonPath(): Promise<string> {
  await ensureMultiProjectMigrated();
  const ptr = await readActivePointer();
  if (!ptr) {
    throw new Error("Active project pointer missing after migration");
  }
  return getProjectJsonPathInDir(ptr.id);
}

export async function getActiveProjectId(): Promise<string> {
  await ensureMultiProjectMigrated();
  const ptr = await readActivePointer();
  if (!ptr) throw new Error("Active project pointer missing");
  return ptr.id;
}

export async function setActiveProjectId(id: string): Promise<void> {
  await ensureMultiProjectMigrated();
  await fs.access(getProjectJsonPathInDir(id));
  await writeActivePointer(id);
}

export async function listProjectSummaries(): Promise<ProjectSummary[]> {
  await ensureMultiProjectMigrated();
  const root = getProjectsDir();
  let entries: string[];
  try {
    entries = await fs.readdir(root);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") return [];
    throw e;
  }

  const summaries: ProjectSummary[] = [];
  for (const name of entries) {
    const jsonPath = getProjectJsonPathInDir(name);
    try {
      const fileStat = await fs.stat(jsonPath);
      if (!fileStat.isFile()) continue;
      const raw = await fs.readFile(jsonPath, "utf-8");
      const parsed = JSON.parse(raw) as Partial<ProjectState>;
      summaries.push({
        id: name,
        name:
          typeof parsed.name === "string" && parsed.name.trim()
            ? parsed.name.trim()
            : "Untitled Project",
        updatedAt: fileStat.mtime.toISOString(),
      });
    } catch {
      /* skip broken project dirs */
    }
  }

  return summaries.sort((a, b) => {
    const at = a.updatedAt ?? "";
    const bt = b.updatedAt ?? "";
    return bt.localeCompare(at);
  });
}

export async function createProject(name?: string): Promise<{
  id: string;
  project: ProjectState;
}> {
  await ensureMultiProjectMigrated();
  const id = randomUUID();
  const project: ProjectState = {
    ...structuredClone(defaultProjectState),
    id,
    name: name?.trim() || "Untitled Project",
  };
  await writeProjectJsonAt(id, project);
  await writeActivePointer(id);
  return { id, project: structuredClone(project) };
}

export async function deleteProjectById(id: string): Promise<
  | { ok: true }
  | { ok: false; error: string; status: number }
> {
  await ensureMultiProjectMigrated();
  const activeId = await getActiveProjectId();
  const summaries = await listProjectSummaries();
  if (summaries.length <= 1) {
    return {
      ok: false,
      error: "Cannot delete the only remaining project",
      status: 400,
    };
  }

  const projectPath = getProjectJsonPathInDir(id);
  try {
    await fs.access(projectPath);
  } catch {
    return { ok: false, error: "Project not found", status: 404 };
  }

  const dir = path.dirname(projectPath);
  await fs.rm(dir, { recursive: true, force: true });

  if (activeId === id) {
    const remaining = summaries.filter((s) => s.id !== id);
    const next = remaining[0];
    if (next) await writeActivePointer(next.id);
  }

  return { ok: true };
}

export async function renameProjectById(
  id: string,
  name: string,
): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  await ensureMultiProjectMigrated();
  const jsonPath = getProjectJsonPathInDir(id);
  let raw: string;
  try {
    raw = await fs.readFile(jsonPath, "utf-8");
  } catch {
    return { ok: false, error: "Project not found", status: 404 };
  }
  const project = JSON.parse(raw) as ProjectState;
  project.name = name.trim() || "Untitled Project";
  await writeProjectJsonAt(id, project);
  return { ok: true };
}