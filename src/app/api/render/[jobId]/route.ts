import { NextResponse } from "next/server";
import { isValidJobId, readJob } from "@/render/jobs/job-store";
import { cancelRenderJob } from "@/render/jobs/worker";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ jobId: string }> };

function isTerminalStatus(status: string): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

export async function GET(_req: Request, ctx: Ctx) {
  const { jobId } = await ctx.params;
  if (!isValidJobId(jobId)) {
    return NextResponse.json({ error: "Invalid job id" }, { status: 400 });
  }
  const job = await readJob(jobId);
  if (!job) {
    return NextResponse.json({ error: "Job not found" }, { status: 404 });
  }
  return NextResponse.json({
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
  });
}

export async function DELETE(_req: Request, ctx: Ctx) {
  const { jobId } = await ctx.params;
  if (!isValidJobId(jobId)) {
    return NextResponse.json({ error: "Invalid job id" }, { status: 400 });
  }
  const job = await readJob(jobId);
  if (!job) {
    return NextResponse.json({ error: "Job not found" }, { status: 404 });
  }
  if (isTerminalStatus(job.status)) {
    return NextResponse.json(
      {
        error: `Render job is already ${job.status}`,
        id: job.id,
        status: job.status,
      },
      { status: 409 },
    );
  }

  const cancelled = await cancelRenderJob(jobId);
  if (!cancelled) {
    const latest = await readJob(jobId);
    if (!latest) {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }
    return NextResponse.json(
      {
        error: `Render job could not be cancelled (status: ${latest.status})`,
        id: latest.id,
        status: latest.status,
      },
      { status: 409 },
    );
  }

  return NextResponse.json({
    ok: true,
    id: jobId,
    status: "cancelled",
  });
}
