import { randomUUID } from "crypto";
import fs from "fs/promises";
import os from "os";
import path from "path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { resolveRealPathInsideDir } from "@/lib/fs-safe";
import { getMediaDir, getProjectJsonPath, getRendersDir } from "@/lib/paths";
import type { ProjectState } from "@/lib/project-types";
import { enqueueRender } from "@/render/jobs/enqueue";
import { readJob, writeJob } from "@/render/jobs/job-store";

let tmpDataDir = "";
let prevDataDir: string | undefined;

beforeAll(async () => {
  prevDataDir = process.env.DATA_DIR;
  tmpDataDir = await fs.mkdtemp(
    path.join(os.tmpdir(), "video-editor-jobs-test-"),
  );
  process.env.DATA_DIR = tmpDataDir;

  await fs.mkdir(getMediaDir(), { recursive: true });
  const mediaFile = path.join(getMediaDir(), "clip.mp4");
  await fs.writeFile(mediaFile, Buffer.from("stub-video"));

  const project: ProjectState = {
    id: "proj-1",
    name: "Jobs Test",
    assets: [
      {
        id: "asset-1",
        filename: "clip.mp4",
        storagePath: mediaFile,
        hasAudio: true,
        durationSec: 10,
      },
    ],
    tracks: [
      {
        id: "v1",
        type: "video",
        label: "V1",
        clips: [
          {
            id: "clip-1",
            assetId: "asset-1",
            trackId: "v1",
            startSec: 0,
            durationSec: 4,
          },
        ],
      },
    ],
    playheadSec: 0,
    clipMetadata: {},
  };
  await fs.writeFile(
    getProjectJsonPath(),
    JSON.stringify(project, null, 2),
    "utf-8",
  );
});

afterAll(async () => {
  if (prevDataDir === undefined) {
    delete process.env.DATA_DIR;
  } else {
    process.env.DATA_DIR = prevDataDir;
  }
  if (tmpDataDir) {
    await fs.rm(tmpDataDir, { recursive: true, force: true });
  }
});

describe("enqueueRender", () => {
  it("writes outputs into getRendersDir() and resolves cleanly via resolveRealPathInsideDir", async () => {
    const { jobId } = await enqueueRender({
      outputFilename: ".mp4",
      format: "webm",
      width: 641,
      height: 361,
    });

    const job = await readJob(jobId);
    expect(job).not.toBeNull();
    expect(job?.status).toBe("queued");
    expect(job?.outputFilename).toBe("export.webm");
    expect(job?.outputFormat).toBe("webm");
    expect(job?.outputPath).toBeDefined();

    // Ensure renders directory was created and outputPath stays strictly inside getRendersDir()
    const resolved = await resolveRealPathInsideDir(
      job!.outputPath!,
      getRendersDir(),
    );
    expect(path.basename(resolved)).toBe(`render-${jobId}-export.webm`);
    // Ensure output is NOT placed under getMediaDir()
    await expect(
      resolveRealPathInsideDir(job!.outputPath!, getMediaDir()),
    ).rejects.toThrow();
  });
});

describe("worker stale job recovery", () => {
  it("runs recoverStaleRunningJobs once per process via idempotent guard", async () => {
    const staleId = randomUUID();
    const now = new Date().toISOString();
    await writeJob({
      id: staleId,
      status: "running",
      createdAt: now,
      updatedAt: now,
      outputFilename: "stale.mp4",
      outputFormat: "mp4",
    });

    vi.resetModules();
    const workerMod = await import("@/render/jobs/worker");

    const firstCount = await workerMod.ensureStaleJobsRecovered();
    expect(firstCount).toBe(1);

    const recoveredJob = await readJob(staleId);
    expect(recoveredJob?.status).toBe("failed");
    expect(recoveredJob?.error).toMatch(/interrupted/i);

    // Writing a new "running" job after startup recovery should NOT be touched
    // by subsequent calls to ensureStaleJobsRecovered() within the same process.
    const activeId = randomUUID();
    await writeJob({
      id: activeId,
      status: "running",
      createdAt: now,
      updatedAt: now,
      outputFilename: "active.mp4",
      outputFormat: "mp4",
    });

    const secondCount = await workerMod.ensureStaleJobsRecovered();
    expect(secondCount).toBe(1); // returns cached promise result without re-running
    const stillRunning = await readJob(activeId);
    expect(stillRunning?.status).toBe("running");
  });
});
