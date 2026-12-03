import { NextResponse } from "next/server";
import { listJobs } from "@/render/jobs/job-store";

export const runtime = "nodejs";

const MAX_HISTORY_JOBS = 50;

export async function GET() {
  try {
    const allJobs = await listJobs();
    const jobs = allJobs.slice(0, MAX_HISTORY_JOBS).map((job) => ({
      id: job.id,
      status: job.status,
      outputFilename: job.outputFilename,
      format: job.format ?? job.outputFormat,
      outputFormat: job.outputFormat ?? job.format,
      width: job.width,
      height: job.height,
      fps: job.fps,
      progressPct: job.progressPct,
      etaSec: job.etaSec,
      error: job.error,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      downloadReady: job.status === "completed" && Boolean(job.outputPath),
    }));
    return NextResponse.json({ jobs });
  } catch (e) {
    console.error(e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Failed to list render jobs" },
      { status: 500 },
    );
  }
}
