import fs from "fs/promises";
import path from "path";
import {
  MEDIA_STORAGE_ALLOWED_EXT,
  resolveMediaFileAbsolutePath,
} from "@/lib/media-path";

/**
 * Resolve project `storagePath`, ensure it stays under `.data/media`, has an allowed
 * extension, and exists on disk before FFmpeg runs.
 */
export async function assertSafeMediaPathForRender(
  storagePath: string,
): Promise<string> {
  const resolved = resolveMediaFileAbsolutePath(storagePath);
  const ext = path.extname(resolved).toLowerCase();
  if (!MEDIA_STORAGE_ALLOWED_EXT.has(ext)) {
    throw new Error(`Disallowed extension: ${ext || "(none)"}`);
  }
  await fs.access(resolved);
  return resolved;
}
