import { NextResponse } from "next/server";
import { z } from "zod";
import { parseJsonBody } from "@/lib/http-utils";
import { exportFormatSchema } from "@/render/export-format";
import { enqueueRender } from "@/render/jobs/enqueue";
import { readJob } from "@/render/jobs/job-store";
import { processOneJob } from "@/render/jobs/worker";

export const runtime = "nodejs";

const exportPresetSchema = z.enum([
  "ultrafast",
  "superfast",
  "veryfast",
  "faster",
  "fast",
  "medium",
  "slow",
]);

const bodySchema = z.object({
  outputFilename: z.string().min(1).max(255),
  format: exportFormatSchema.optional().default("mp4"),
  width: z.number().int().positive().max(4096).optional(),
  height: z.number().int().positive().max(4096).optional(),
  fps: z.number().finite().min(15).max(120).optional(),
  crf: z.number().int().min(0).max(51).optional(),
  preset: exportPresetSchema.optional(),
});

function maybeProcessRenderAsync(jobId: string): void {
  if (process.env.RENDER_INLINE !== "false") {
    setImmediate(() => {
      void processOneJob(jobId);
    });
  }
}

export async function POST(req: Request) {
  const body = await parseJsonBody(req);
  if (!body.ok) return body.response;

  try {
    const parsed = bodySchema.safeParse(body.data);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid body", details: parsed.error.flatten() },
        { status: 400 },
      );
    }
    const { jobId } = await enqueueRender(parsed.data);
    maybeProcessRenderAsync(jobId);
    const job = await readJob(jobId);
    return NextResponse.json({
      jobId,
      status: job?.status,
      error: job?.error,
      outputFormat: job?.outputFormat,
      format: job?.format ?? job?.outputFormat,
      width: job?.width,
      height: job?.height,
      fps: job?.fps,
      progressPct: job?.progressPct ?? 0,
      etaSec: job?.etaSec ?? null,
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Export failed" },
      { status: 500 },
    );
  }
}
