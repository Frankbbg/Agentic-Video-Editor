import fs from "fs/promises";
import { createReadStream } from "fs";
import path from "path";
import { NextResponse } from "next/server";
import { z } from "zod";
import { parseSingleByteRange } from "@/lib/byte-range";
import { resolveRealPathInsideDir } from "@/lib/fs-safe";
import {
  MEDIA_STORAGE_ALLOWED_EXT,
  resolveMediaFileAbsolutePath,
} from "@/lib/media-path";
import { getMediaDir } from "@/lib/paths";
import { readProject } from "@/lib/project-store";

export const runtime = "nodejs";

const assetIdSchema = z.string().uuid();

type Ctx = { params: Promise<{ assetId: string }> };

function contentTypeForPath(abs: string): string {
  const ext = path.extname(abs).toLowerCase();
  switch (ext) {
    case ".mp4":
    case ".m4v":
      return "video/mp4";
    case ".webm":
      return "video/webm";
    case ".mov":
      return "video/quicktime";
    case ".mkv":
      return "video/x-matroska";
    case ".avi":
      return "video/x-msvideo";
    case ".mp3":
      return "audio/mpeg";
    case ".wav":
      return "audio/wav";
    case ".aac":
      return "audio/aac";
    case ".m4a":
      return "audio/mp4";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    default:
      return "application/octet-stream";
  }
}

async function resolveAssetFile(assetIdRaw: string): Promise<
  | { ok: true; abs: string; size: number; contentType: string }
  | { ok: false; response: NextResponse }
> {
  const idParsed = assetIdSchema.safeParse(assetIdRaw);
  if (!idParsed.success) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Invalid asset id" }, { status: 400 }),
    };
  }

  const project = await readProject();
  const asset = project.assets.find((a) => a.id === idParsed.data);
  if (!asset) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Asset not found" }, { status: 404 }),
    };
  }

  let abs: string;
  try {
    const lexical = resolveMediaFileAbsolutePath(asset.storagePath);
    abs = await resolveRealPathInsideDir(lexical, getMediaDir());
  } catch {
    return {
      ok: false,
      response: NextResponse.json({ error: "Invalid storage path" }, { status: 400 }),
    };
  }

  const ext = path.extname(abs).toLowerCase();
  if (!MEDIA_STORAGE_ALLOWED_EXT.has(ext)) {
    return {
      ok: false,
      response: NextResponse.json({ error: "Disallowed media extension" }, { status: 403 }),
    };
  }

  try {
    const stat = await fs.stat(abs);
    if (!stat.isFile()) {
      return {
        ok: false,
        response: NextResponse.json({ error: "File not found" }, { status: 404 }),
      };
    }
    return {
      ok: true,
      abs,
      size: stat.size,
      contentType: contentTypeForPath(abs),
    };
  } catch {
    return {
      ok: false,
      response: NextResponse.json({ error: "File not found" }, { status: 404 }),
    };
  }
}

function toAbortAwareWebStream(
  abs: string,
  signal: AbortSignal,
  opts?: { start?: number; end?: number },
): ReadableStream<Uint8Array> {
  const nodeStream = createReadStream(abs, opts);
  let closed = false;
  const cleanup = () => {
    if (!nodeStream.destroyed) nodeStream.destroy();
  };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      nodeStream.on("data", (chunk: Buffer | string) => {
        if (closed) return;
        const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
        try {
          controller.enqueue(new Uint8Array(bytes));
        } catch {
          closed = true;
          cleanup();
        }
      });
      nodeStream.on("end", () => {
        if (closed) return;
        closed = true;
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      });
      nodeStream.on("error", () => {
        if (closed) return;
        closed = true;
        cleanup();
        try {
          controller.error(new Error("Media read failed"));
        } catch {
          /* already closed */
        }
      });
    },
    cancel() {
      closed = true;
      cleanup();
    },
  });
  if (signal.aborted) {
    closed = true;
    cleanup();
  } else {
    signal.addEventListener(
      "abort",
      () => {
        closed = true;
        cleanup();
      },
      { once: true },
    );
  }
  return stream;
}

export async function HEAD(_req: Request, ctx: Ctx) {
  const { assetId } = await ctx.params;
  const resolved = await resolveAssetFile(assetId);
  if (!resolved.ok) return resolved.response;

  return new NextResponse(null, {
    status: 200,
    headers: {
      "Content-Type": resolved.contentType,
      "Content-Length": String(resolved.size),
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, max-age=3600",
    },
  });
}

export async function GET(req: Request, ctx: Ctx) {
  const { assetId } = await ctx.params;
  const resolved = await resolveAssetFile(assetId);
  if (!resolved.ok) return resolved.response;

  const { abs, size, contentType } = resolved;
  const range = req.headers.get("range");
  if (range) {
    const parsed = parseSingleByteRange(range, size);
    if (!parsed.ok) {
      return new NextResponse("Range Not Satisfiable", {
        status: 416,
        headers: {
          "Content-Range": `bytes */${size}`,
        },
      });
    }
    const { start, end } = parsed;
    const chunk = end - start + 1;
    const webStream = toAbortAwareWebStream(abs, req.signal, { start, end });
    return new Response(webStream, {
      status: 206,
      headers: {
        "Content-Type": contentType,
        "Content-Length": String(chunk),
        "Accept-Ranges": "bytes",
        "Content-Range": `bytes ${start}-${end}/${size}`,
        "Cache-Control": "private, max-age=3600",
      },
    });
  }

  const webStream = toAbortAwareWebStream(abs, req.signal);
  return new Response(webStream, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Content-Length": String(size),
      "Accept-Ranges": "bytes",
      "Cache-Control": "private, max-age=3600",
    },
  });
}
