import { createReadStream } from "fs";
import fs from "fs/promises";
import path from "path";
import { Readable } from "stream";
import { NextResponse } from "next/server";
import { resolveRealPathInsideDir } from "@/lib/fs-safe";
import { getMediaDir, getRendersDir } from "@/lib/paths";
import type { ExportFormat } from "@/render/export-format";
import { isValidJobId, readJob } from "@/render/jobs/job-store";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ jobId: string }> };

function contentTypeForExport(format: ExportFormat | undefined, filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (format === "webm" || ext === ".webm") return "video/webm";
  if (format === "mov" || ext === ".mov") return "video/quicktime";
  return "video/mp4";
}

function buildContentDisposition(rawFilename: string): string {
  const clean = path.basename(rawFilename || "export.mp4").replace(/[\r\n"]/g, "_");
  const asciiFallback = clean.replace(/[^\x20-\x7E]/g, "_") || "export.mp4";
  const encoded = encodeURIComponent(clean);
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

async function resolveRenderOutput(outputPath: string): Promise<string> {
  // Support both new `.data/renders/` outputs and legacy `.data/media/` renders.
  for (const dir of [getRendersDir(), getMediaDir()]) {
    try {
      return await resolveRealPathInsideDir(outputPath, dir);
    } catch {
      /* try next managed directory */
    }
  }
  throw new Error("Render output escapes managed directories");
}

export async function GET(req: Request, ctx: Ctx) {
  const { jobId } = await ctx.params;
  if (!isValidJobId(jobId)) {
    return NextResponse.json({ error: "Invalid job id" }, { status: 400 });
  }
  const job = await readJob(jobId);
  if (!job || job.status !== "completed" || !job.outputPath) {
    return NextResponse.json({ error: "File not ready" }, { status: 404 });
  }
  try {
    const safePath = await resolveRenderOutput(job.outputPath);
    const stat = await fs.stat(safePath);
    if (!stat.isFile()) {
      return NextResponse.json({ error: "File missing" }, { status: 404 });
    }

    const nodeStream = createReadStream(safePath);
    const cleanup = () => {
      if (!nodeStream.destroyed) nodeStream.destroy();
    };
    if (req.signal.aborted) {
      cleanup();
    } else {
      req.signal.addEventListener("abort", cleanup, { once: true });
      nodeStream.once("close", () => req.signal.removeEventListener("abort", cleanup));
    }
    nodeStream.on("error", cleanup);

    const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream;
    const downloadName = job.outputFilename || path.basename(safePath);
    return new Response(webStream, {
      status: 200,
      headers: {
        "Content-Type": contentTypeForExport(job.outputFormat, safePath),
        "Content-Length": String(stat.size),
        "Content-Disposition": buildContentDisposition(downloadName),
      },
    });
  } catch {
    return NextResponse.json({ error: "File missing" }, { status: 404 });
  }
}
