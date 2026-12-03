import { spawn } from "child_process";
import fs from "fs/promises";
import path from "path";
import type { Asset } from "@/lib/project-types";
import { resolvePathInsideDir } from "@/lib/fs-safe";
import { resolveMediaFileAbsolutePath } from "@/lib/media-path";
import { getCacheDir } from "@/lib/paths";
import { readProject } from "@/lib/project-store";

const WAVEFORM_MS = 90_000;
const MIME = "image/png";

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

function waveformCachePath(assetId: string): string {
  const cacheDir = getCacheDir();
  const file = path.join(cacheDir, "waveforms", `${assetId}.png`);
  return resolvePathInsideDir(file, cacheDir);
}

function runFfmpegWaveform(input: string, output: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(
      "ffmpeg",
      [
        "-y",
        "-i",
        input,
        "-filter_complex",
        "showwavespic=s=320x48:colors=0x5b9bd5",
        "-frames:v",
        "1",
        output,
      ],
      { windowsHide: true, stdio: "ignore" },
    );
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve(false);
    }, WAVEFORM_MS);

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

export type WaveformResult =
  | { ok: true; filePath: string; mime: string; cached: boolean }
  | { ok: false; status: 404 };

/** Lazy-generate a PNG waveform strip cached under `getCacheDir()/waveforms/`. */
export async function getOrCreateWaveform(
  assetId: string,
): Promise<WaveformResult> {
  const resolved = await resolveAsset(assetId);
  if (!resolved.ok) {
    return { ok: false, status: 404 };
  }

  const { asset, sourcePath } = resolved;
  const mediaType = asset.mediaType;
  const hasAudio =
    mediaType === "audio" ||
    mediaType === "video" ||
    asset.hasAudio === true;
  if (!hasAudio) {
    return { ok: false, status: 404 };
  }

  const cachePath = waveformCachePath(assetId);
  try {
    await fs.access(cachePath);
    return { ok: true, filePath: cachePath, mime: MIME, cached: true };
  } catch {
    /* generate */
  }

  await fs.mkdir(path.dirname(cachePath), { recursive: true });
  const ok = await runFfmpegWaveform(sourcePath, cachePath);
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