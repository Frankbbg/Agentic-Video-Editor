import { z } from "zod";

export const exportFormatSchema = z.enum(["mp4", "webm", "mov"]);
export type ExportFormat = z.infer<typeof exportFormatSchema>;

export const DEFAULT_EXPORT_FORMAT: ExportFormat = "mp4";

const FORMAT_EXTENSIONS: Record<ExportFormat, string> = {
  mp4: ".mp4",
  webm: ".webm",
  mov: ".mov",
};

/**
 * Strip trailing extension and apply the matching extension for the container format.
 * Guarantees a non-empty, non-dotfile stem (defaulting to `"export"`).
 */
export function ensureOutputExtension(
  filename: string,
  format: ExportFormat,
): string {
  const ext = FORMAT_EXTENSIONS[format];
  const trimmed = filename.trim();
  const leaf =
    trimmed
      .split(/[\\/]+/)
      .filter(Boolean)
      .pop() ?? "";
  if (!leaf) {
    return `export${ext}`;
  }

  // Strip a single trailing extension (including extension-only dotfiles like ".mp4"),
  // then strip any leading/trailing dots or whitespace so dotfiles and trailing-dot
  // names like "foo." never produce hidden files or broken extensions.
  const withoutExt = leaf.replace(/\.[^./\\]+$/i, "");
  const stem = withoutExt.replace(/^[\s.]+|[\s.]+$/g, "");
  const base = stem.length > 0 ? stem : "export";
  return `${base}${ext}`;
}
