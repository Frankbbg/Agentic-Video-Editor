import { spawn } from "child_process";
import fs from "fs/promises";
import path from "path";
import type { Asset } from "@/lib/project-types";
import { resolvePathInsideDir } from "@/lib/fs-safe";
import { resolveMediaFileAbsolutePath } from "@/lib/media-path";
import { getCacheDir } from "@/lib/paths";
import { readProject } from "@/lib/project-store";

const THUMB_MS = 60_000;
const MIME = "image/jpeg";

async function resolveAsset(assetId: string): Promise<
  | { ok: true; asset: Asset; sourcePath: string }
  | { ok: false; reason: "not_found" | "missing_file" }
> {
  const project = await readProject();
  const asset = project.assets.find((a) => a.id === assetId);
  if (!asset) return { ok: false, reason: "not_found" };
  try {
    const sourcePath = resolveMediaFileAbsolutePath(asset.storagePath);
    await fs.access(sourcePath);
    return { ok: true, asset, sourcePath };
  } catch {
    return { ok: false, reason: "missing_file" };
  }
}

function thumbnailCachePath(assetId: string): string {
  const cacheDir = getCacheDir();
  const file = path.join(cacheDir, "thumbnails", `${assetId}.jpg`);
  return resolvePathInsideDir(file, cacheDir);
}

function runFfmpegThumbnail(input: string, output: string): Promise<boolean> {
  return new Promise((resolve) => {
    const args =
      path.extname(input).match(/\.(png|jpe?g|webp)$/i) != null
        ? ["-y", "-i", input, "-vf", "scale=320:-2", "-frames:v", "1", "-q:v", "4", output]
        : [
            "-y",
            "-ss",
            "0",
            "-i",
            input,
            "-frames:v",
            "1",
            "-vf",
            "scale=320:-2",
            "-q:v",
            "4",
            output,
          ];

    const child = spawn("ffmpeg", args, {
      windowsHide: true,
      stdio: "ignore",
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve(false);
    }, THUMB_MS);

    child.on("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}

export type ThumbnailResult =
  | { ok: true; filePath: string; mime: string; cached: boolean }
  | { ok: false; status: 404 };

/** Lazy-generate a JPEG thumbnail cached under `getCacheDir()/thumbnails/`. */
export async function getOrCreateThumbnail(
  assetId: string,
): Promise<ThumbnailResult> {
  const resolved = await resolveAsset(assetId);
  if (!resolved.ok) {
    return { ok: false, status: 404 };
  }

  const { asset, sourcePath } = resolved;
  const mediaType = asset.mediaType ?? "video";
  if (mediaType === "audio") {
    return { ok: false, status: 404 };
  }

  const cachePath = thumbnailCachePath(assetId);
  try {
    await fs.access(cachePath);
    return { ok: true, filePath: cachePath, mime: MIME, cached: true };
  } catch {
    /* generate */
  }

  await fs.mkdir(path.dirname(cachePath), { recursive: true });
  const ok = await runFfmpegThumbnail(sourcePath, cachePath);
  if (!ok) {
    return { ok: false, status: 404 };
  }
  try {
    await fs.access(cachePath);
    return { ok: true, filePath: cachePath, mime: MIME, cached: false };
  } catch {
    return { ok: false, status: 404 };
  }
}