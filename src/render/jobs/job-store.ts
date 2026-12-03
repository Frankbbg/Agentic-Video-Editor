import { randomUUID } from "crypto";
import fs from "fs/promises";
import path from "path";
import { z } from "zod";
import { resolvePathInsideDir } from "@/lib/fs-safe";
import { getDataDir, getJobsDir, getRendersDir } from "@/lib/paths";
import type { ExportFormat } from "@/render/export-format";
import type {
  RenderJob as BaseRenderJob,
  RenderJobStatus as BaseRenderJobStatus,
} from "@/render/jobs/types";

export type RenderJobStatus = BaseRenderJobStatus | "cancelled";

export type RenderJob = Omit<BaseRenderJob, "status"> & {
  status: RenderJobStatus;
  /** Render progress percentage (0..100). */
  progressPct?: number;
  /** Estimated remaining time in seconds, or null if unavailable. */
  etaSec?: number | null;
  /** Total expected timeline duration in seconds. */
  durationSec?: number;
  fps?: number;
  crf?: number;
  preset?: string;
  width?: number;
  height?: number;
  format?: ExportFormat;
};

const DEFAULT_CLEANUP_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const jobIdSchema = z.string().uuid();

export function isValidJobId(id: string): boolean {
  return jobIdSchema.safeParse(id).success;
}

async function ensureJobsDir(): Promise<void> {
  await fs.mkdir(getJobsDir(), { recursive: true });
}

export function jobFilePath(id: string): string {
  if (!isValidJobId(id)) {
    throw new Error("Invalid render job id");
  }
  return resolvePathInsideDir(path.join(getJobsDir(), `${id}.json`), getJobsDir());
}

function jobLockPath(id: string): string {
  if (!isValidJobId(id)) {
    throw new Error("Invalid render job id");
  }
  return resolvePathInsideDir(path.join(getJobsDir(), `${id}.lock`), getJobsDir());
}

export async function writeJob(job: RenderJob): Promise<void> {
  await ensureJobsDir();
  const target = jobFilePath(job.id);
  const tmp = path.join(getJobsDir(), `.job.${randomUUID()}.tmp.json`);
  const payload = JSON.stringify(job, null, 2);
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

export async function readJob(id: string): Promise<RenderJob | null> {
  if (!isValidJobId(id)) return null;
  try {
    const raw = await fs.readFile(jobFilePath(id), "utf-8");
    return JSON.parse(raw) as RenderJob;
  } catch {
    return null;
  }
}

export async function listJobs(): Promise<RenderJob[]> {
  await ensureJobsDir();
  const files = await fs.readdir(getJobsDir());
  const jobs: RenderJob[] = [];
  for (const f of files) {
    if (!f.endsWith(".json") || f.startsWith(".")) continue;
    const id = f.slice(0, -5);
    if (!isValidJobId(id)) continue;
    const job = await readJob(id);
    if (job) jobs.push(job);
  }
  jobs.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return jobs;
}

export async function listQueuedJobIds(): Promise<string[]> {
  const jobs = await listJobs();
  return jobs
    .filter((j) => j.status === "queued")
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
    .map((j) => j.id);
}

/**
 * Atomically acquire an exclusive lockfile for a render job so inline and CLI workers
 * cannot double-execute the same job.
 */
export async function acquireJobLock(id: string): Promise<boolean> {
  await ensureJobsDir();
  const lockFile = jobLockPath(id);
  try {
    const handle = await fs.open(lockFile, "wx");
    await handle.writeFile(
      JSON.stringify({ pid: process.pid, acquiredAt: new Date().toISOString() }),
      "utf-8",
    );
    await handle.close();
    return true;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code;
    if (code === "EEXIST") return false;
    throw e;
  }
}

export async function releaseJobLock(id: string): Promise<void> {
  if (!isValidJobId(id)) return;
  await fs.unlink(jobLockPath(id)).catch(() => {});
}

/**
 * Mark jobs left in `"running"` state from a prior crashed server process as `"failed"`.
 */
export async function recoverStaleRunningJobs(): Promise<number> {
  const jobs = await listJobs();
  let recovered = 0;
  for (const job of jobs) {
    if (job.status !== "running") continue;
    const lockFile = jobLockPath(job.id);
    await fs.unlink(lockFile).catch(() => {});
    await writeJob({
      ...job,
      status: "failed",
      etaSec: null,
      updatedAt: new Date().toISOString(),
      error: "Render interrupted by server restart before completion.",
    });
    recovered += 1;
  }
  return recovered;
}

function normalizePathKey(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function resolveRenderOutputInsideRendersDir(
  outputPath: string,
  rendersDir: string,
): string | null {
  const candidates = path.isAbsolute(outputPath)
    ? [outputPath]
    : [
        path.resolve(process.cwd(), outputPath),
        path.resolve(getDataDir(), outputPath),
      ];
  for (const candidate of candidates) {
    try {
      return resolvePathInsideDir(candidate, rendersDir);
    } catch {
      /* try next base */
    }
  }
  return null;
}

async function resolveJobTimestampMs(job: RenderJob): Promise<number> {
  const updatedMs = Date.parse(job.updatedAt);
  if (Number.isFinite(updatedMs)) return updatedMs;
  const createdMs = Date.parse(job.createdAt);
  if (Number.isFinite(createdMs)) return createdMs;
  try {
    const stat = await fs.stat(jobFilePath(job.id));
    return stat.mtimeMs;
  } catch {
    return Date.now();
  }
}

/**
 * Delete completed, failed, and cancelled job JSONs and orphaned render outputs
 * under `getRendersDir()` older than `maxAgeMs`. Active (`queued` / `running`) jobs
 * and their output files are never deleted.
 */
export async function cleanupOldRenders(
  maxAgeMs = DEFAULT_CLEANUP_MAX_AGE_MS,
): Promise<{ removedJobs: number; removedFiles: number }> {
  const safeMaxAge = Number.isFinite(maxAgeMs) ? Math.max(0, maxAgeMs) : DEFAULT_CLEANUP_MAX_AGE_MS;
  const cutoffMs = Date.now() - safeMaxAge;
  const rendersDir = getRendersDir();

  let removedJobs = 0;
  let removedFiles = 0;

  const jobs = await listJobs();
  const keptOutputKeys = new Set<string>();
  const expiredJobs: RenderJob[] = [];

  for (const job of jobs) {
    const isActive = job.status === "queued" || job.status === "running";
    if (isActive) {
      if (job.outputPath) {
        const inside = resolveRenderOutputInsideRendersDir(job.outputPath, rendersDir);
        if (inside) keptOutputKeys.add(normalizePathKey(inside));
      }
      continue;
    }

    const ts = await resolveJobTimestampMs(job);
    if (ts < cutoffMs) {
      expiredJobs.push(job);
    } else if (job.outputPath) {
      const inside = resolveRenderOutputInsideRendersDir(job.outputPath, rendersDir);
      if (inside) keptOutputKeys.add(normalizePathKey(inside));
    }
  }

  for (const job of expiredJobs) {
    if (job.outputPath) {
      const inside = resolveRenderOutputInsideRendersDir(job.outputPath, rendersDir);
      if (inside && !keptOutputKeys.has(normalizePathKey(inside))) {
        try {
          await fs.unlink(inside);
          removedFiles += 1;
        } catch (e) {
          if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") {
            /* ignore transient unlink errors */
          }
        }
      }
    }
    try {
      await fs.unlink(jobFilePath(job.id));
      removedJobs += 1;
    } catch {
      /* already gone */
    }
    await releaseJobLock(job.id);
  }

  // Sweep orphaned files under getRendersDir() older than maxAgeMs not referenced by any kept job.
  try {
    const entries = await fs.readdir(rendersDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      let candidate: string;
      try {
        candidate = resolvePathInsideDir(path.join(rendersDir, entry.name), rendersDir);
      } catch {
        continue;
      }
      if (keptOutputKeys.has(normalizePathKey(candidate))) continue;
      try {
        const stat = await fs.stat(candidate);
        if (stat.mtimeMs < cutoffMs) {
          await fs.unlink(candidate);
          removedFiles += 1;
        }
      } catch {
        /* ignore disappearing files */
      }
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw e;
    }
  }

  return { removedJobs, removedFiles };
}
