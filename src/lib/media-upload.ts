import { randomUUID } from "crypto";
import fs from "fs/promises";
import path from "path";
import type { Asset } from "@/lib/project-types";
import {
  UPLOAD_ACCEPT_ATTR,
  UPLOAD_ALLOWED_EXT,
} from "@/lib/media-accept";
import { getMediaDir } from "@/lib/paths";
import { withProjectMutation } from "@/lib/project-store";
import { probeVideoWithFfprobe, type VideoProbeResult } from "@/lib/video-probe";

export { UPLOAD_ACCEPT_ATTR, UPLOAD_ALLOWED_EXT };

const ALLOWED_MIME_PREFIXES = ["video/", "audio/", "image/"];
const ALLOWED_MIME_EXACT = new Set([
  "application/octet-stream",
  "application/mp4",
  "video/mp4",
  "video/quicktime",
  "video/webm",
  "video/x-matroska",
  "video/x-msvideo",
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/x-wav",
  "audio/aac",
  "audio/mp4",
  "audio/x-m4a",
  "image/png",
  "image/jpeg",
  "image/webp",
]);

function parsePositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.floor(n);
}

export const MAX_UPLOAD_BYTES = parsePositiveIntEnv(
  "MAX_UPLOAD_BYTES",
  500 * 1024 * 1024,
);

export const MAX_TOTAL_UPLOAD_BYTES = parsePositiveIntEnv(
  "MAX_TOTAL_UPLOAD_BYTES",
  MAX_UPLOAD_BYTES * 4,
);

const MAX_BASENAME_LENGTH = 200;
const MAX_PRESERVED_EXT_LENGTH = 20;

/** Extract final path segment across both POSIX `/` and Windows `\` separators. */
function extractCrossPlatformBasename(filename: string): string {
  const stripped = filename.replace(/[\x00-\x1f\x7f]/g, "");
  const segments = stripped.split(/[/\\]+/).filter((s) => s.length > 0);
  return segments.length > 0 ? segments[segments.length - 1] : "";
}

export function getExtensionLower(filename: string): string {
  const base = extractCrossPlatformBasename(filename).replace(/^\.+/, "");
  const i = base.lastIndexOf(".");
  if (i <= 0) return "";
  return base.slice(i).toLowerCase();
}

/**
 * Strip POSIX & Windows directories and unsafe characters, reject empty/dot-only names,
 * and preserve the file extension when truncating names longer than 200 characters.
 */
export function sanitizeUploadBasename(filename: string): string {
  const rawBase = extractCrossPlatformBasename(filename);
  const cleaned = rawBase.replace(/[^a-zA-Z0-9._\- ()\[\]]/g, "_").trim();
  if (!cleaned || /^[.\s]+$/.test(cleaned)) {
    return "upload";
  }

  // Strip leading dots (prevent dotfiles) and trailing dots/spaces (Windows NTFS hazard)
  const normalized = cleaned.replace(/[.\s]+$/, "").replace(/^\.+/, "");
  if (!normalized || /^[.\s]+$/.test(normalized)) {
    return "upload";
  }

  if (normalized.length <= MAX_BASENAME_LENGTH) {
    return normalized;
  }

  const dotIdx = normalized.lastIndexOf(".");
  if (dotIdx > 0) {
    const ext = normalized.slice(dotIdx);
    if (
      ext.length > 1 &&
      ext.length <= MAX_PRESERVED_EXT_LENGTH &&
      ext.length < MAX_BASENAME_LENGTH
    ) {
      const maxStem = MAX_BASENAME_LENGTH - ext.length;
      const stem = normalized.slice(0, dotIdx).slice(0, maxStem).replace(/[.\s]+$/, "");
      if (stem.length > 0) {
        return `${stem}${ext}`;
      }
    }
  }

  return normalized.slice(0, MAX_BASENAME_LENGTH);
}

/** Validate filename extension and optional MIME type (without requiring upfront size). */
export function validateUploadMetadata(meta: {
  name: string;
  type: string;
}): { ok: true; ext: string } | { ok: false; error: string } {
  const ext = getExtensionLower(meta.name);
  if (!ext || !UPLOAD_ALLOWED_EXT.has(ext)) {
    return {
      ok: false,
      error: `Unsupported type. Allowed: ${[...UPLOAD_ALLOWED_EXT].join(", ")}`,
    };
  }
  const mime = (meta.type || "").split(";")[0].trim().toLowerCase();
  if (mime) {
    const prefixOk = ALLOWED_MIME_PREFIXES.some((p) => mime.startsWith(p));
    const exactOk = ALLOWED_MIME_EXACT.has(mime);
    if (!prefixOk && !exactOk) {
      return { ok: false, error: `Unsupported MIME type: ${meta.type}` };
    }
  }
  return { ok: true, ext };
}

export function formatByteLimit(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${Math.round(bytes / (1024 * 1024))} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function validateUploadFile(meta: {
  name: string;
  type: string;
  size: number;
}): { ok: true } | { ok: false; error: string } {
  if (meta.size <= 0) return { ok: false, error: "Empty file" };
  if (meta.size > MAX_UPLOAD_BYTES) {
    return {
      ok: false,
      error: `File too large (max ${formatByteLimit(MAX_UPLOAD_BYTES)})`,
    };
  }
  const metaCheck = validateUploadMetadata({ name: meta.name, type: meta.type });
  if (!metaCheck.ok) return metaCheck;
  return { ok: true };
}

/** Convert an absolute path inside `getMediaDir()` into a project `storagePath`. */
export function toMediaStoragePath(absFilePath: string): string {
  const rel = path.relative(process.cwd(), absFilePath).split(path.sep).join("/");
  if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) {
    return rel;
  }
  return absFilePath;
}

/** Build an `Asset` record with all populated `ffprobe` metadata fields. */
export function buildAssetFromProbe(params: {
  id: string;
  filename: string;
  storagePath: string;
  probe: VideoProbeResult;
}): Asset {
  const { id, filename, storagePath, probe } = params;
  return {
    id,
    filename,
    storagePath,
    ...(probe.mediaType != null ? { mediaType: probe.mediaType } : {}),
    ...(probe.durationSec != null ? { durationSec: probe.durationSec } : {}),
    ...(probe.width != null ? { width: probe.width } : {}),
    ...(probe.height != null ? { height: probe.height } : {}),
    ...(probe.hasAudio != null ? { hasAudio: probe.hasAudio } : {}),
    ...(probe.fps != null ? { fps: probe.fps } : {}),
    ...(probe.audioSampleRate != null
      ? { audioSampleRate: probe.audioSampleRate }
      : {}),
    ...(probe.rotation != null ? { rotation: probe.rotation } : {}),
  };
}

/**
 * Write bytes to `.data/media` and append asset to project.
 * `storagePath` is relative to project cwd (e.g. `.data/media/uuid-name.mp4`).
 */
export async function saveUploadAndRegisterAsset(
  data: Buffer,
  originalFilename: string,
): Promise<Asset> {
  const safe = sanitizeUploadBasename(originalFilename);
  const ext = getExtensionLower(safe);
  if (!ext || !UPLOAD_ALLOWED_EXT.has(ext)) {
    throw new Error("Invalid extension after sanitize");
  }
  const id = randomUUID();
  const diskName = `${id}-${safe}`;
  const mediaDir = getMediaDir();
  await fs.mkdir(mediaDir, { recursive: true });
  const abs = path.join(mediaDir, diskName);
  await fs.writeFile(abs, data);
  const storagePath = toMediaStoragePath(abs);

  const probe = await probeVideoWithFfprobe(abs);
  const asset = buildAssetFromProbe({ id, filename: safe, storagePath, probe });

  await withProjectMutation(async (project) => {
    project.assets.push(asset);
  });
  return asset;
}
