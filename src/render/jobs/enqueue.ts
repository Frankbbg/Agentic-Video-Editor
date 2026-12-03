import { randomUUID } from "crypto";
import fs from "fs/promises";
import path from "path";
import { resolvePathInsideDir } from "@/lib/fs-safe";
import { getRendersDir } from "@/lib/paths";
import { readProject } from "@/lib/project-store";
import type { ProjectState } from "@/lib/project-types";
import { buildFfmpegFilterComplexExport } from "@/render/ffmpeg/build-command";
import {
  DEFAULT_EXPORT_FORMAT,
  ensureOutputExtension,
  type ExportFormat,
} from "@/render/export-format";
import { writeJob, type RenderJob } from "@/render/jobs/job-store";

/**
 * Store a cwd-relative POSIX path (e.g. `.data/renders/render-...`) when the
 * renders directory is under `process.cwd()`, or the validated absolute path
 * inside `getRendersDir()` when `DATA_DIR` points outside `process.cwd()`.
 * Both forms resolve cleanly via `resolveRealPathInsideDir(outputPath, getRendersDir())`
 * in the download route and in `worker.ts`.
 */
function toStoredRenderOutputPath(outputAbs: string): string {
  const rel = path.relative(process.cwd(), outputAbs);
  if (
    rel &&
    rel !== ".." &&
    !rel.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(rel)
  ) {
    return rel.split(path.sep).join("/");
  }
  return outputAbs;
}

function computeTimelineDurationSec(project: ProjectState): number | undefined {
  let maxEnd = 0;
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      const start =
        typeof clip.startSec === "number" && Number.isFinite(clip.startSec)
          ? Math.max(0, clip.startSec)
          : 0;
      const dur =
        typeof clip.durationSec === "number" &&
        Number.isFinite(clip.durationSec)
          ? Math.max(0, clip.durationSec)
          : 0;
      if (start + dur > maxEnd) {
        maxEnd = start + dur;
      }
    }
  }
  return maxEnd > 0 ? maxEnd : undefined;
}

export type EnqueueRenderOptions = {
  outputFilename: string;
  width?: number;
  height?: number;
  format?: ExportFormat;
  fps?: number;
  crf?: number;
  preset?: string;
};

export async function enqueueRender(
  options: EnqueueRenderOptions,
): Promise<{ jobId: string }> {
  const rendersDir = getRendersDir();
  await fs.mkdir(rendersDir, { recursive: true });

  const project = await readProject();
  const id = randomUUID();
  const format = options.format ?? DEFAULT_EXPORT_FORMAT;
  const withExt = ensureOutputExtension(options.outputFilename, format);
  const safeName = withExt.replace(/[^a-zA-Z0-9._-]/g, "_");
  const fileName = `render-${id}-${safeName}`;
  const outputAbs = resolvePathInsideDir(
    path.join(rendersDir, fileName),
    rendersDir,
  );
  const storedOutputPath = toStoredRenderOutputPath(outputAbs);
  const durationSec = computeTimelineDurationSec(project);

  const exportOpts: {
    width?: number;
    height?: number;
    format?: ExportFormat;
    fps?: number;
    crf?: number;
    preset?: string;
  } = {
    width: options.width,
    height: options.height,
    format,
    ...(options.fps !== undefined ? { fps: options.fps } : {}),
    ...(options.crf !== undefined ? { crf: options.crf } : {}),
    ...(options.preset !== undefined ? { preset: options.preset } : {}),
  };

  let ffmpegArgs: string[] = [];
  try {
    const plan = await buildFfmpegFilterComplexExport(
      project,
      outputAbs,
      exportOpts,
    );
    ffmpegArgs = plan.args;
  } catch (e) {
    const now = new Date().toISOString();
    const job: RenderJob = {
      id,
      status: "failed",
      createdAt: now,
      updatedAt: now,
      outputFilename: withExt,
      outputFormat: format,
      format,
      width: options.width,
      height: options.height,
      fps: options.fps,
      crf: options.crf,
      preset: options.preset,
      durationSec,
      progressPct: 0,
      etaSec: null,
      error: e instanceof Error ? e.message : String(e),
    };
    await writeJob(job);
    return { jobId: id };
  }

  const now = new Date().toISOString();
  const job: RenderJob = {
    id,
    status: "queued",
    createdAt: now,
    updatedAt: now,
    outputFilename: withExt,
    outputFormat: format,
    format,
    width: options.width,
    height: options.height,
    fps: options.fps,
    crf: options.crf,
    preset: options.preset,
    durationSec,
    progressPct: 0,
    etaSec: null,
    outputPath: storedOutputPath,
    ffmpegArgs,
  };
  await writeJob(job);
  return { jobId: id };
}
