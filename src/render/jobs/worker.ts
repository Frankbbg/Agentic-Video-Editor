import { spawn, type ChildProcess } from "child_process";
import fs from "fs/promises";
import path from "path";
import { resolvePathInsideDir } from "@/lib/fs-safe";
import { getDataDir, getMediaDir, getRendersDir } from "@/lib/paths";
import {
  acquireJobLock,
  cleanupOldRenders,
  isValidJobId,
  readJob,
  recoverStaleRunningJobs,
  releaseJobLock,
  writeJob,
  type RenderJob,
} from "@/render/jobs/job-store";

const STDERR_CAP_BYTES = 128 * 1024;
const PROGRESS_WRITE_THROTTLE_MS = 500;

function parseTimeoutMs(): number {
  const raw = process.env.RENDER_FFMPEG_TIMEOUT_MS;
  if (raw === undefined || raw === "") return 3_600_000;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return 3_600_000;
  return n;
}

function parseMaxConcurrent(): number {
  const raw = process.env.RENDER_MAX_CONCURRENT;
  const n = raw ? Number(raw) : 1;
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(4, Math.floor(n));
}

let activeCount = 0;
const waitQueue: Array<() => void> = [];
const activeProcs = new Map<string, { proc: ChildProcess; cancelled: boolean }>();
let staleRecoveryPromise: Promise<number> | null = null;
let startupCleanupTriggered = false;

/**
 * Recover jobs left in `"running"` state from a prior crashed server/worker process,
 * and trigger a non-blocking TTL cleanup of old render artifacts once at startup.
 * Idempotent within a single process: runs once and shares the same promise across
 * concurrent callers before any job transitions to `"running"`.
 */
export function ensureStaleJobsRecovered(): Promise<number> {
  if (!startupCleanupTriggered) {
    startupCleanupTriggered = true;
    void cleanupOldRenders().catch(() => {
      /* non-blocking startup cleanup */
    });
  }
  if (!staleRecoveryPromise) {
    staleRecoveryPromise = recoverStaleRunningJobs().catch((err) => {
      staleRecoveryPromise = null;
      throw err;
    });
  }
  return staleRecoveryPromise;
}

async function acquireSlot(): Promise<void> {
  if (activeCount < parseMaxConcurrent()) {
    activeCount += 1;
    return;
  }
  await new Promise<void>((resolve) => {
    waitQueue.push(() => {
      activeCount += 1;
      resolve();
    });
  });
}

function releaseSlot(): void {
  activeCount = Math.max(0, activeCount - 1);
  while (activeCount < parseMaxConcurrent() && waitQueue.length > 0) {
    const next = waitQueue.shift();
    if (next) next();
  }
}

export function isJobActivelyRunning(jobId: string): boolean {
  return activeProcs.has(jobId);
}

export function getActiveRenderJobIds(): string[] {
  return Array.from(activeProcs.keys());
}

function terminateProcess(proc: ChildProcess): void {
  try {
    proc.kill("SIGKILL");
  } catch {
    /* process may have already exited */
  }
}

export async function cancelRenderJob(jobId: string): Promise<boolean> {
  if (!isValidJobId(jobId)) return false;

  const active = activeProcs.get(jobId);
  if (active) {
    active.cancelled = true;
    terminateProcess(active.proc);
    const current = await readJob(jobId);
    if (current && (current.status === "running" || current.status === "queued")) {
      await writeJob({
        ...current,
        status: "cancelled",
        etaSec: null,
        updatedAt: new Date().toISOString(),
        error: "Render cancelled by user.",
      });
    }
    return true;
  }

  const lockHeld = await acquireJobLock(jobId);
  if (lockHeld) {
    try {
      const job = await readJob(jobId);
      if (job && job.status === "queued") {
        await writeJob({
          ...job,
          status: "cancelled",
          etaSec: null,
          updatedAt: new Date().toISOString(),
          error: "Render cancelled by user.",
        });
        return true;
      }
      return false;
    } finally {
      await releaseJobLock(jobId);
    }
  }

  // If the worker acquired the lock and spawned ffmpeg in the meantime, cancel it.
  const activeAfterLock = activeProcs.get(jobId);
  if (activeAfterLock) {
    activeAfterLock.cancelled = true;
    terminateProcess(activeAfterLock.proc);
    const current = await readJob(jobId);
    if (current && (current.status === "running" || current.status === "queued")) {
      await writeJob({
        ...current,
        status: "cancelled",
        etaSec: null,
        updatedAt: new Date().toISOString(),
        error: "Render cancelled by user.",
      });
    }
    return true;
  }
  return false;
}

function appendStderrCapped(current: string, chunk: string): string {
  const next = current + chunk;
  if (next.length <= STDERR_CAP_BYTES) return next;
  return next.slice(-STDERR_CAP_BYTES);
}

/**
 * Parse a single `-progress pipe:1` key=value line.
 * Note: FFmpeg reports both `out_time_us` and legacy `out_time_ms` in microseconds.
 */
export function parseFfmpegProgressLine(
  line: string,
):
  | { kind: "time"; field: "us" | "ms"; seconds: number }
  | { kind: "progress"; value: "continue" | "end" }
  | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  const eq = trimmed.indexOf("=");
  if (eq <= 0) return null;
  const key = trimmed.slice(0, eq).trim();
  const val = trimmed.slice(eq + 1).trim();

  if (key === "out_time_us" || key === "out_time_ms") {
    const n = Number(val);
    if (!Number.isFinite(n) || n < 0) return null;
    return {
      kind: "time",
      field: key === "out_time_us" ? "us" : "ms",
      seconds: n / 1_000_000,
    };
  }
  if (key === "progress") {
    if (val === "end") return { kind: "progress", value: "end" };
    if (val === "continue") return { kind: "progress", value: "continue" };
  }
  return null;
}

export function computeProgressAndEta(
  outTimeSec: number | null,
  durationSec: number | undefined,
  elapsedMs: number,
  isEnd: boolean,
): { progressPct: number; etaSec: number | null } | null {
  if (isEnd) {
    return { progressPct: 100, etaSec: 0 };
  }
  if (
    outTimeSec === null ||
    !Number.isFinite(outTimeSec) ||
    !durationSec ||
    !Number.isFinite(durationSec) ||
    durationSec <= 0
  ) {
    return null;
  }
  const ratio = Math.max(0, Math.min(0.99, outTimeSec / durationSec));
  const progressPct = Math.max(0, Math.min(99, Math.round(ratio * 100)));
  const elapsedSec = Math.max(0, elapsedMs / 1000);
  let etaSec: number | null = null;
  if (progressPct > 0 && elapsedSec > 0) {
    const remainingRatio = (100 - progressPct) / progressPct;
    etaSec = Math.max(0, Math.round(elapsedSec * remainingRatio));
  }
  return { progressPct, etaSec };
}

type ProgressCallback = (update: {
  outTimeSec: number | null;
  isEnd: boolean;
}) => void;

function runFfmpeg(
  jobId: string,
  args: string[],
  timeoutMs: number,
  onProgress?: ProgressCallback,
): Promise<{
  code: number;
  stderr: string;
  timedOut: boolean;
  cancelled: boolean;
  spawnError?: string;
}> {
  return new Promise((resolve) => {
    let settled = false;
    let stderr = "";
    let timedOut = false;
    let stdoutBuffer = "";
    let sawUsInBlock = false;

    const fullArgs = ["-progress", "pipe:1", "-nostats", ...args];
    const proc = spawn("ffmpeg", fullArgs, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const entry = { proc, cancelled: false };
    activeProcs.set(jobId, entry);

    const handleProgressLine = (line: string) => {
      if (entry.cancelled || !onProgress) return;
      const parsed = parseFfmpegProgressLine(line);
      if (!parsed) return;
      if (parsed.kind === "time") {
        if (parsed.field === "us") {
          sawUsInBlock = true;
          onProgress({ outTimeSec: parsed.seconds, isEnd: false });
        } else if (!sawUsInBlock) {
          onProgress({ outTimeSec: parsed.seconds, isEnd: false });
        }
      } else if (parsed.kind === "progress") {
        sawUsInBlock = false;
        if (parsed.value === "end") {
          onProgress({ outTimeSec: null, isEnd: true });
        }
      }
    };

    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const finish = (result: {
      code: number;
      stderr: string;
      timedOut: boolean;
      cancelled: boolean;
      spawnError?: string;
    }) => {
      if (settled) return;
      settled = true;
      if (stdoutBuffer.trim()) {
        handleProgressLine(stdoutBuffer);
        stdoutBuffer = "";
      }
      if (timeoutId) clearTimeout(timeoutId);
      activeProcs.delete(jobId);
      resolve(result);
    };

    proc.stdout?.on("data", (d: Buffer) => {
      stdoutBuffer += d.toString("utf-8");
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() ?? "";
      for (const line of lines) {
        handleProgressLine(line);
      }
    });

    proc.stderr?.on("data", (d: Buffer) => {
      stderr = appendStderrCapped(stderr, d.toString());
    });

    if (timeoutMs > 0) {
      timeoutId = setTimeout(() => {
        timedOut = true;
        terminateProcess(proc);
      }, timeoutMs);
    }

    proc.on("error", (err) => {
      finish({
        code: 1,
        stderr,
        timedOut: false,
        cancelled: entry.cancelled,
        spawnError:
          err.message ||
          "Failed to launch ffmpeg. Ensure ffmpeg is installed and on PATH.",
      });
    });

    proc.on("close", (code) => {
      finish({
        code: code ?? 1,
        stderr,
        timedOut,
        cancelled: entry.cancelled,
      });
    });
  });
}

function resolveOutputPathForCleanup(outputPath: string): string {
  if (path.isAbsolute(outputPath)) {
    return path.resolve(outputPath);
  }
  const managedDirs = [getRendersDir(), getMediaDir()];
  const fromCwd = path.resolve(process.cwd(), outputPath);
  for (const dir of managedDirs) {
    try {
      return resolvePathInsideDir(fromCwd, dir);
    } catch {
      /* try next managed directory */
    }
  }
  const fromDataDir = path.resolve(getDataDir(), outputPath);
  for (const dir of managedDirs) {
    try {
      return resolvePathInsideDir(fromDataDir, dir);
    } catch {
      /* try next managed directory */
    }
  }
  return fromCwd;
}

async function cleanupPartialOutput(outputPath?: string): Promise<void> {
  if (!outputPath) return;
  const resolved = resolveOutputPathForCleanup(outputPath);
  await fs.unlink(resolved).catch(() => {});
}

export async function processOneJob(jobId: string): Promise<void> {
  await ensureStaleJobsRecovered();
  await acquireSlot();
  let lockHeld = false;
  try {
    lockHeld = await acquireJobLock(jobId);
    if (!lockHeld) return;

    const job = await readJob(jobId);
    if (!job || job.status !== "queued" || !job.ffmpegArgs?.length) return;

    let running: RenderJob = {
      ...job,
      status: "running",
      progressPct: 0,
      etaSec: null,
      updatedAt: new Date().toISOString(),
    };
    await writeJob(running);

    const startedAtMs = Date.now();
    let lastWriteMs = 0;
    let lastProgressPct = 0;
    let lastEtaSec: number | null = null;
    let finished = false;
    let progressWriteChain: Promise<void> = Promise.resolve();

    const handleProgress: ProgressCallback = ({ outTimeSec, isEnd }) => {
      if (finished) return;
      const computed = computeProgressAndEta(
        outTimeSec,
        running.durationSec,
        Date.now() - startedAtMs,
        isEnd,
      );
      if (!computed) return;

      const now = Date.now();
      const changed =
        computed.progressPct !== lastProgressPct ||
        computed.etaSec !== lastEtaSec;
      const shouldWrite =
        (isEnd && changed) ||
        (changed &&
          (lastWriteMs === 0 || now - lastWriteMs >= PROGRESS_WRITE_THROTTLE_MS));
      if (!shouldWrite) return;

      lastWriteMs = now;
      lastProgressPct = computed.progressPct;
      lastEtaSec = computed.etaSec;

      const snapshot: RenderJob = {
        ...running,
        progressPct: computed.progressPct,
        etaSec: computed.etaSec,
        updatedAt: new Date().toISOString(),
      };
      running = snapshot;

      progressWriteChain = progressWriteChain
        .then(async () => {
          if (finished) return;
          const active = activeProcs.get(jobId);
          if (active?.cancelled) return;
          await writeJob(snapshot);
        })
        .catch(() => {
          /* ignore non-fatal progress write error */
        });
    };

    const timeoutMs = parseTimeoutMs();
    const { code, stderr, timedOut, cancelled, spawnError } = await runFfmpeg(
      jobId,
      job.ffmpegArgs,
      timeoutMs,
      handleProgress,
    );

    finished = true;
    await progressWriteChain;

    if (cancelled) {
      await cleanupPartialOutput(running.outputPath);
      await writeJob({
        ...running,
        status: "cancelled",
        etaSec: null,
        updatedAt: new Date().toISOString(),
        error: "Render cancelled by user.",
      });
      return;
    }

    if (spawnError) {
      await cleanupPartialOutput(running.outputPath);
      await writeJob({
        ...running,
        status: "failed",
        etaSec: null,
        updatedAt: new Date().toISOString(),
        error: spawnError,
      });
      return;
    }

    if (timedOut) {
      await cleanupPartialOutput(running.outputPath);
      await writeJob({
        ...running,
        status: "failed",
        etaSec: null,
        updatedAt: new Date().toISOString(),
        error: `ffmpeg timed out after ${timeoutMs}ms`,
      });
      return;
    }

    if (code === 0) {
      await writeJob({
        ...running,
        status: "completed",
        progressPct: 100,
        etaSec: 0,
        updatedAt: new Date().toISOString(),
      });
    } else {
      await cleanupPartialOutput(running.outputPath);
      const tail = stderr.slice(-4000) || `ffmpeg exit ${code}`;
      await writeJob({
        ...running,
        status: "failed",
        etaSec: null,
        updatedAt: new Date().toISOString(),
        error: tail,
      });
    }
  } finally {
    if (lockHeld) {
      await releaseJobLock(jobId);
    }
    releaseSlot();
  }
}
