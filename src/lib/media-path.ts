import path from "path";
import { resolvePathInsideDir } from "@/lib/fs-safe";
import { getMediaDir } from "@/lib/paths";

/** Allowed video extensions for assets under `.data/media` (lowercase, with dot). */
export const MEDIA_STORAGE_ALLOWED_EXT = new Set([
  ".mp4",
  ".mov",
  ".webm",
  ".mkv",
  ".m4v",
  ".avi",
]);

/**
 * Resolve a stored `storagePath` to an absolute path that must lie under `getMediaDir()`.
 * Throws if the path escapes the media directory.
 */
export function resolveMediaFileAbsolutePath(storagePath: string): string {
  const candidate = path.isAbsolute(storagePath)
    ? path.resolve(storagePath)
    : path.resolve(process.cwd(), storagePath);
  return resolvePathInsideDir(candidate, getMediaDir());
}

/** Canonical relative path for JSON (POSIX slashes), e.g. `.data/media/id-file.mp4`. */
export function toCanonicalMediaStoragePath(absoluteUnderMedia: string): string {
  const rel = path.relative(process.cwd(), absoluteUnderMedia);
  const relPosix = rel.split(path.sep).join("/");
  if (relPosix.startsWith("..")) {
    throw new Error("Media path is outside project cwd");
  }
  return relPosix;
}

export type RegisterablePathResult =
  | { ok: true; absolute: string; canonicalRelative: string }
  | { ok: false; error: string };

/**
 * Validate a path for `register_asset`: must resolve under `.data/media`, allowed extension.
 * Does not check file existence (caller may `fs.access`).
 */
export function validateRegisterableStoragePath(
  raw: string,
): RegisterablePathResult {
  try {
    const abs = resolveMediaFileAbsolutePath(raw.trim());
    const ext = path.extname(abs).toLowerCase();
    if (!MEDIA_STORAGE_ALLOWED_EXT.has(ext)) {
      return {
        ok: false,
        error: `Disallowed or missing media extension: ${ext || "(none)"}`,
      };
    }
    const canonicalRelative = toCanonicalMediaStoragePath(abs);
    return { ok: true, absolute: abs, canonicalRelative };
  } catch {
    return {
      ok: false,
      error: "storagePath must resolve to a file under .data/media",
    };
  }
}
