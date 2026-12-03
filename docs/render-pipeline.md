# Render pipeline (FFmpeg jobs)

## Overview

Exports and AI-triggered **`queue_render`** share **`enqueueRender`** (`src/render/jobs/enqueue.ts`):

1. Read **`project.json`** via `readProject()`.
2. Build FFmpeg argument array with **`buildFfmpegFilterComplexExport`** (`src/render/ffmpeg/build-command.ts`) — async; resolves each clip’s `storagePath` under **`.data/media`**, checks allowed extensions, and verifies the file exists via **`assertSafeMediaPathForRender`** (`src/render/ffmpeg/validate-inputs.ts`).
3. Write a job file under **`.data/jobs/<uuid>.json`** (`src/render/jobs/job-store.ts`).
4. Optionally run **`processOneJob`** immediately when **`RENDER_INLINE` is not `"false"`** (same pattern in `src/app/api/export/route.ts` and `src/tools/execute-tool.ts`).

## Job shape (`src/render/jobs/types.ts`)

- Status: `"queued" | "running" | "completed" | "failed"`
- Fields include `ffmpegArgs`, `outputPath`, `outputFilename`, `outputFormat`, `error` (on failure)

## Worker (`src/render/jobs/worker.ts`)

- **`processOneJob(jobId)`**: If status is `queued` and `ffmpegArgs` is non-empty, transitions to `running`, **`spawn("ffmpeg", args, ...)`**, then `completed` (exit 0) or `failed` (non-zero, stderr tail stored, capped in memory before persisting).
- **`RENDER_FFMPEG_TIMEOUT_MS`**: Max FFmpeg runtime in ms (default **3600000** = 1 hour). Set to **`0`** to disable the timeout. On timeout the child is killed and the job is **`failed`** with a timeout message.

## CLI worker (`src/render/jobs/worker-cli.ts`)

- **`npm run worker:render`**: Lists queued job ids and processes one (directory order). Use when **`RENDER_INLINE=false`** so the web process only enqueues.

## Export format (`src/render/export-format.ts`)

- Zod enum: **`mp4`**, **`webm`**, **`mov`**
- **`ensureOutputExtension`**: Normalizes filename extension per format

## Encoder profiles (`buildEncoderAndMuxerArgs` in `build-command.ts`)

| Format | Video | Audio | Notes |
|--------|--------|--------|--------|
| mp4 | libx264 (veryfast, CRF 23) | AAC | `-movflags +faststart` |
| mov | libx264 | AAC | No faststart |
| webm | libvpx-vp9 (CRF 32) | libopus 128k | |

Filter graph builds a **filter_complex** across **multiple video/audio tracks**, per-clip transforms/effects, transitions, and text overlays (see `build-command.ts` and `build-command.test.ts` for multi-track coverage).

## HTTP surface

- **Enqueue**: `POST /api/export` or tool `queue_render`
- **Poll**: `GET /api/render/[jobId]`
- **Download**: `GET /api/render/[jobId]/download` — validates output path under managed media dir

## External binaries

- **`ffmpeg`**: required for render
- **`ffprobe`**: required for **upload metadata** (`src/lib/video-probe.ts`), not wired inside enqueue validation

## `validate-inputs.ts`

`src/render/ffmpeg/validate-inputs.ts` exports **`assertSafeMediaPathForRender(storagePath)`**, which resolves the path under **`.data/media`**, enforces allowed video extensions, and **`fs.access`**es the file before enqueue builds `-i` arguments.
