import { randomUUID } from "crypto";
import { spawn } from "child_process";
import fs from "fs/promises";
import path from "path";
import { getCacheDir } from "@/lib/paths";

export type ExtractFramesOptions = {
  startSec?: number;
  endSec?: number;
  /** Default 8, capped at 16. */
  maxFrames?: number;
  /** Output JPEG width in pixels (default 512). */
  width?: number;
  /** Override ffmpeg wall-clock timeout in ms (default 120_000). */
  timeoutMs?: number;
};

export type ExtractedFrame = {
  path: string;
  timeSec: number;
};

export type ExtractFramesResult = {
  batchId: string;
  /** Relative cache path `frames/<batchId>` (no absolute paths). */
  cachePath: string;
  frames: ExtractedFrame[];
};

const DEFAULT_MAX_FRAMES = 8;
const MAX_FRAMES_CAP = 16;
const DEFAULT_WIDTH = 512;
const EXTRACT_TIMEOUT_MS = 120_000;

function clampFrameCount(n: number | undefined): number {
  const v = n ?? DEFAULT_MAX_FRAMES;
  return Math.min(MAX_FRAMES_CAP, Math.max(1, Math.floor(v)));
}

export function getFramesBatchDir(batchId: string): string {
  return path.join(getCacheDir(), "frames", batchId);
}

/** Remove a frame batch directory under cache (ignores missing paths). */
export async function deleteFrameBatchDir(batchId: string): Promise<void> {
  const dir = getFramesBatchDir(batchId);
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
}

function runFfmpegExtract(args: string[], timeoutMs: number): Promise<{ ok: boolean }> {
  return new Promise((resolve) => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok });
    };
    const child = spawn("ffmpeg", args, {
      signal: ac.signal,
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
    });
    child.on("error", () => finish(false));
    child.on("close", (code) => finish(code === 0));
  });
}

/**
 * Extract evenly spaced JPEG keyframes from media on disk for a time window.
 * Writes under `getCacheDir()/frames/<uuid>/` and returns frame paths + source times.
 */
export async function extractVideoFrames(
  absoluteMediaPath: string,
  options?: ExtractFramesOptions,
): Promise<ExtractFramesResult> {
  const batchId = randomUUID();
  const outDir = getFramesBatchDir(batchId);
  await fs.mkdir(outDir, { recursive: true });

  const maxFrames = clampFrameCount(options?.maxFrames);
  const width = options?.width ?? DEFAULT_WIDTH;
  const startSec = Math.max(0, options?.startSec ?? 0);
  const endSec = options?.endSec;
  const timeoutMs = options?.timeoutMs ?? EXTRACT_TIMEOUT_MS;

  const pattern = path.join(outDir, "frame-%03d.jpg");
  const vfParts = [`scale=${width}:-2`];
  const inputArgs: string[] = ["-hide_banner", "-loglevel", "error", "-y"];

  if (startSec > 0) {
    inputArgs.push("-ss", String(startSec));
  }
  inputArgs.push("-i", absoluteMediaPath);

  if (endSec != null && endSec > startSec) {
    inputArgs.push("-t", String(endSec - startSec));
  }

  vfParts.push(`fps=${maxFrames}`);
  inputArgs.push("-vf", vfParts.join(","), "-frames:v", String(maxFrames), pattern);

  const { ok } = await runFfmpegExtract(inputArgs, timeoutMs);
  if (!ok) {
    await deleteFrameBatchDir(batchId);
    throw new Error("ffmpeg frame extraction failed or timed out");
  }

  const entries = await fs.readdir(outDir);
  const jpegs = entries.filter((e) => e.toLowerCase().endsWith(".jpg")).sort();
  const windowDur =
    endSec != null && endSec > startSec
      ? endSec - startSec
      : maxFrames > 1
        ? undefined
        : 0;

  const frames: ExtractedFrame[] = jpegs.map((name, idx) => {
    const step =
      windowDur != null && windowDur > 0 && jpegs.length > 1
        ? windowDur / (jpegs.length - 1)
        : windowDur ?? 1 / Math.max(1, maxFrames);
    const timeSec =
      windowDur != null && windowDur > 0
        ? startSec + step * idx
        : startSec + idx * (1 / maxFrames);
    return {
      path: path.join(outDir, name),
      timeSec: Number(timeSec.toFixed(3)),
    };
  });

  return {
    batchId,
    cachePath: `frames/${batchId}`,
    frames,
  };
}

/** Map absolute frame path to cache-relative id for model-safe replies. */
export function framePathToCacheRef(batchId: string, index: number): string {
  return `frames/${batchId}/frame-${String(index + 1).padStart(3, "0")}.jpg`;
}