import { randomUUID } from "crypto";
import { createWriteStream, type WriteStream } from "fs";
import fs from "fs/promises";
import path from "path";
import { Readable, Transform } from "stream";
import type { ReadableStream as WebReadableStream } from "stream/web";
import busboy from "busboy";
import { NextResponse } from "next/server";
import { resolvePathInsideDir } from "@/lib/fs-safe";
import {
  MAX_TOTAL_UPLOAD_BYTES,
  MAX_UPLOAD_BYTES,
  UPLOAD_ALLOWED_EXT,
  buildAssetFromProbe,
  formatByteLimit,
  getExtensionLower,
  sanitizeUploadBasename,
  toMediaStoragePath,
  validateUploadMetadata,
} from "@/lib/media-upload";
import { getMediaDir } from "@/lib/paths";
import { withProjectMutation } from "@/lib/project-store";
import type { Asset } from "@/lib/project-types";
import { probeVideoWithFfprobe } from "@/lib/video-probe";

export const runtime = "nodejs";
export const maxDuration = 300;

const MAX_UPLOAD_FILES = 50;
const MAX_UPLOAD_PARTS = 100;

class TotalSizeLimitError extends Error {
  constructor() {
    super("Total upload request size limit exceeded");
    this.name = "TotalSizeLimitError";
  }
}

class UploadAbortedError extends Error {
  constructor() {
    super("Upload aborted by client");
    this.name = "UploadAbortedError";
  }
}

async function unlinkQuietly(filePath: string): Promise<void> {
  try {
    await fs.unlink(filePath);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code;
    if (code !== "ENOENT") {
      console.warn(`[media/upload] Failed to remove temp file ${filePath}:`, e);
    }
  }
}

type UploadSlot =
  | { kind: "error"; filename: string; error: string }
  | {
      kind: "staged";
      id: string;
      originalName: string;
      safe: string;
      tmpPath: string;
    };

type UploadResultItem =
  | { ok: true; filename: string; asset: Asset }
  | { ok: false; filename: string; error: string };

export async function POST(req: Request) {
  const contentType = req.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data\b/i.test(contentType)) {
    return NextResponse.json(
      { error: "Content-Type must be multipart/form-data" },
      { status: 400 },
    );
  }

  const contentLengthRaw = req.headers.get("content-length");
  if (contentLengthRaw != null && contentLengthRaw.trim() !== "") {
    const contentLength = Number(contentLengthRaw);
    if (Number.isFinite(contentLength) && contentLength > MAX_TOTAL_UPLOAD_BYTES) {
      return NextResponse.json(
        {
          error: `Upload request exceeds maximum total size limit (${formatByteLimit(MAX_TOTAL_UPLOAD_BYTES)}).`,
        },
        { status: 413 },
      );
    }
  }

  if (!req.body) {
    return NextResponse.json({ error: "Empty request body" }, { status: 400 });
  }

  const mediaDir = getMediaDir();
  await fs.mkdir(mediaDir, { recursive: true });

  const pendingTmpPaths = new Set<string>();
  const activeWriteStreams = new Set<WriteStream>();
  const fileWritePromises: Promise<void>[] = [];
  const slots: UploadSlot[] = [];

  let sawFileField = 0;
  let totalRequestBytes = 0;
  let totalLimitExceeded = false;
  let aborted = false;

  const nodeReqStream = Readable.fromWeb(
    req.body as unknown as WebReadableStream,
  );

  const byteCounter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      totalRequestBytes += chunk.length;
      if (totalRequestBytes > MAX_TOTAL_UPLOAD_BYTES) {
        totalLimitExceeded = true;
        callback(new TotalSizeLimitError());
        return;
      }
      callback(null, chunk);
    },
  });

  let bb: busboy.Busboy;
  try {
    bb = busboy({
      headers: { "content-type": contentType },
      defParamCharset: "utf8",
      limits: {
        fileSize: MAX_UPLOAD_BYTES,
        files: MAX_UPLOAD_FILES,
        parts: MAX_UPLOAD_PARTS,
      },
    });
  } catch (e) {
    nodeReqStream.destroy();
    byteCounter.destroy();
    console.error("[media/upload] Failed to initialize multipart parser:", e);
    return NextResponse.json(
      { error: "Invalid multipart Content-Type header." },
      { status: 400 },
    );
  }

  const destroyAllActiveWrites = () => {
    for (const ws of activeWriteStreams) {
      if (!ws.destroyed) {
        ws.destroy();
      }
    }
  };

  const cleanupPendingTempFiles = async () => {
    const paths = [...pendingTmpPaths];
    pendingTmpPaths.clear();
    await Promise.all(paths.map((p) => unlinkQuietly(p)));
  };

  bb.on("file", (fieldname, fileStream, info) => {
    if (fieldname !== "file") {
      fileStream.resume();
      return;
    }

    sawFileField += 1;
    const originalName = (info.filename ?? "").trim();
    const displayName = originalName || "upload";
    const slotIndex = slots.length;
    slots.push({
      kind: "error",
      filename: displayName,
      error: "Upload did not complete.",
    });

    const metaCheck = validateUploadMetadata({
      name: originalName,
      type: info.mimeType || "",
    });
    if (!metaCheck.ok) {
      slots[slotIndex] = {
        kind: "error",
        filename: displayName,
        error: metaCheck.error,
      };
      fileStream.resume();
      return;
    }

    const safe = sanitizeUploadBasename(originalName);
    const ext = getExtensionLower(safe);
    if (!ext || !UPLOAD_ALLOWED_EXT.has(ext)) {
      slots[slotIndex] = {
        kind: "error",
        filename: displayName,
        error: `Unsupported type. Allowed: ${[...UPLOAD_ALLOWED_EXT].join(", ")}`,
      };
      fileStream.resume();
      return;
    }

    const id = randomUUID();
    const tmpName = `.upload-${id}.tmp${ext}`;
    const tmpPath = resolvePathInsideDir(path.join(mediaDir, tmpName), mediaDir);
    pendingTmpPaths.add(tmpPath);

    const ws = createWriteStream(tmpPath, { flags: "wx" });
    activeWriteStreams.add(ws);

    let hitFileLimit = false;
    let writeErr: Error | null = null;

    const writeDone = new Promise<void>((resolveWrite) => {
      let settled = false;
      const onClosed = async () => {
        if (settled) return;
        settled = true;
        activeWriteStreams.delete(ws);

        if (hitFileLimit || fileStream.truncated) {
          pendingTmpPaths.delete(tmpPath);
          await unlinkQuietly(tmpPath);
          slots[slotIndex] = {
            kind: "error",
            filename: displayName,
            error: `File too large (max ${formatByteLimit(MAX_UPLOAD_BYTES)})`,
          };
        } else if (writeErr || totalLimitExceeded || aborted) {
          pendingTmpPaths.delete(tmpPath);
          await unlinkQuietly(tmpPath);
          slots[slotIndex] = {
            kind: "error",
            filename: displayName,
            error: writeErr
              ? "Failed to write uploaded file."
              : "Upload aborted.",
          };
        } else if (ws.bytesWritten <= 0) {
          pendingTmpPaths.delete(tmpPath);
          await unlinkQuietly(tmpPath);
          slots[slotIndex] = {
            kind: "error",
            filename: displayName,
            error: "Empty file",
          };
        } else {
          slots[slotIndex] = {
            kind: "staged",
            id,
            originalName: displayName,
            safe,
            tmpPath,
          };
        }

        resolveWrite();
      };

      fileStream.once("limit", () => {
        hitFileLimit = true;
        fileStream.unpipe(ws);
        fileStream.resume();
        if (!ws.destroyed) {
          ws.destroy();
        }
      });

      fileStream.once("error", (err) => {
        writeErr = err instanceof Error ? err : new Error(String(err));
        if (!ws.destroyed) {
          ws.destroy();
        }
      });

      ws.once("error", (err) => {
        writeErr = err instanceof Error ? err : new Error(String(err));
        fileStream.unpipe(ws);
        fileStream.resume();
        if (!ws.destroyed) {
          ws.destroy();
        }
      });

      ws.once("close", () => {
        void onClosed();
      });

      fileStream.pipe(ws);
    });

    fileWritePromises.push(writeDone);
  });

  let onAbort: (() => void) | null = null;

  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const resolveOnce = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const rejectOnce = (err: unknown) => {
        if (settled) return;
        settled = true;
        reject(err);
      };

      const failStream = (err: unknown) => {
        destroyAllActiveWrites();
        if (!nodeReqStream.destroyed) nodeReqStream.destroy();
        if (!byteCounter.destroyed) byteCounter.destroy();
        if (!bb.destroyed) bb.destroy();
        rejectOnce(err);
      };

      bb.once("close", resolveOnce);
      bb.once("error", failStream);
      byteCounter.once("error", failStream);
      nodeReqStream.once("error", failStream);

      onAbort = () => {
        aborted = true;
        failStream(new UploadAbortedError());
      };

      if (req.signal.aborted) {
        onAbort();
        return;
      }
      req.signal.addEventListener("abort", onAbort, { once: true });

      nodeReqStream.pipe(byteCounter).pipe(bb);
    });

    await Promise.allSettled(fileWritePromises);
  } catch (e) {
    destroyAllActiveWrites();
    await Promise.allSettled(fileWritePromises);
    await cleanupPendingTempFiles();

    if (e instanceof TotalSizeLimitError || totalLimitExceeded) {
      return NextResponse.json(
        {
          error: `Upload request exceeds maximum total size limit (${formatByteLimit(MAX_TOTAL_UPLOAD_BYTES)}).`,
        },
        { status: 413 },
      );
    }
    if (e instanceof UploadAbortedError || aborted) {
      return NextResponse.json(
        { error: "Upload aborted by client." },
        { status: 499 },
      );
    }
    console.error("[media/upload] Streaming upload failed:", e);
    return NextResponse.json(
      { error: "Could not read upload body (request malformed or interrupted)." },
      { status: 400 },
    );
  } finally {
    if (onAbort) {
      req.signal.removeEventListener("abort", onAbort);
    }
  }

  if (sawFileField === 0) {
    await cleanupPendingTempFiles();
    return NextResponse.json(
      { error: 'No file field named "file" in multipart form' },
      { status: 400 },
    );
  }

  const results: UploadResultItem[] = [];
  const committedAssets: Array<{ asset: Asset; finalPath: string }> = [];

  try {
    for (const slot of slots) {
      if (slot.kind === "error") {
        results.push({
          ok: false,
          filename: slot.filename,
          error: slot.error,
        });
        continue;
      }

      if (req.signal.aborted) {
        pendingTmpPaths.delete(slot.tmpPath);
        await unlinkQuietly(slot.tmpPath);
        results.push({
          ok: false,
          filename: slot.originalName,
          error: "Upload aborted.",
        });
        continue;
      }

      const probe = await probeVideoWithFfprobe(slot.tmpPath);
      const isValidMedia =
        probe.mediaType === "video" ||
        probe.mediaType === "audio" ||
        probe.mediaType === "image";

      if (!isValidMedia) {
        pendingTmpPaths.delete(slot.tmpPath);
        await unlinkQuietly(slot.tmpPath);
        results.push({
          ok: false,
          filename: slot.originalName,
          error: "File could not be verified as valid video or audio media.",
        });
        continue;
      }

      const diskName = `${slot.id}-${slot.safe}`;
      const finalPath = resolvePathInsideDir(
        path.join(mediaDir, diskName),
        mediaDir,
      );

      try {
        await fs.rename(slot.tmpPath, finalPath);
        pendingTmpPaths.delete(slot.tmpPath);
      } catch (e) {
        console.error("[media/upload] Failed to move verified temp file:", e);
        pendingTmpPaths.delete(slot.tmpPath);
        await unlinkQuietly(slot.tmpPath);
        results.push({
          ok: false,
          filename: slot.originalName,
          error: "Could not finalize uploaded file.",
        });
        continue;
      }

      const storagePath = toMediaStoragePath(finalPath);
      const asset = buildAssetFromProbe({
        id: slot.id,
        filename: slot.safe,
        storagePath,
        probe,
      });
      committedAssets.push({ asset, finalPath });
      results.push({ ok: true, filename: slot.originalName, asset });
    }

    if (committedAssets.length > 0) {
      try {
        await withProjectMutation(async (project) => {
          for (const item of committedAssets) {
            project.assets.push(item.asset);
          }
        });
      } catch (e) {
        console.error("[media/upload] Failed to persist assets to project:", e);
        await Promise.all(
          committedAssets.map((item) => unlinkQuietly(item.finalPath)),
        );
        return NextResponse.json(
          { error: "Failed to save uploaded media to project." },
          { status: 500 },
        );
      }
    }
  } finally {
    await cleanupPendingTempFiles();
  }

  if (committedAssets.length === 0) {
    const firstError =
      results.find((r): r is Extract<UploadResultItem, { ok: false }> => !r.ok)
        ?.error ?? "All uploaded files failed validation.";
    return NextResponse.json(
      {
        error:
          results.length === 1
            ? firstError
            : `All ${results.length} uploaded files failed validation: ${firstError}`,
        results,
      },
      { status: 422 },
    );
  }

  return NextResponse.json({ results });
}
