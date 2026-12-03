import { randomUUID } from "crypto";
import fs from "fs";
import path from "path";
import { getCacheDir } from "@/lib/paths";
import type { SubtitleCue } from "@/lib/project-types";

const SRT_ARROW_RE =
  /(\d{1,3}:\d{2}(?::\d{2})?[,.]\d{1,3})\s*-->\s*(\d{1,3}:\d{2}(?::\d{2})?[,.]\d{1,3})/;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function pad3(n: number): string {
  return String(n).padStart(3, "0");
}

/** Format non-negative seconds as SRT timestamp `HH:MM:SS,mmm`. */
export function formatSrtTimestamp(sec: number): string {
  const safeSec =
    typeof sec === "number" && Number.isFinite(sec) && sec > 0 ? sec : 0;
  const totalMs = Math.round(safeSec * 1000);
  const ms = totalMs % 1000;
  const totalSeconds = Math.floor(totalMs / 1000);
  const s = totalSeconds % 60;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const m = totalMinutes % 60;
  const h = Math.floor(totalMinutes / 60);
  return `${pad2(h)}:${pad2(m)}:${pad2(s)},${pad3(ms)}`;
}

/** Parse SRT/VTT timestamp (`HH:MM:SS,mmm` or `MM:SS.mmm`) into seconds. */
export function parseSrtTimestamp(raw: string): number | null {
  const trimmed = raw.trim();
  const hms = /^(\d{1,3}):(\d{2}):(\d{2})[,.](\d{1,3})$/.exec(trimmed);
  if (hms) {
    const h = Number(hms[1]);
    const m = Number(hms[2]);
    const s = Number(hms[3]);
    const ms = Number(hms[4].padEnd(3, "0"));
    if (m >= 60 || s >= 60) return null;
    return h * 3600 + m * 60 + s + ms / 1000;
  }

  const msMatch = /^(\d{1,3}):(\d{2})[,.](\d{1,3})$/.exec(trimmed);
  if (msMatch) {
    const m = Number(msMatch[1]);
    const s = Number(msMatch[2]);
    const ms = Number(msMatch[3].padEnd(3, "0"));
    if (s >= 60) return null;
    return m * 60 + s + ms / 1000;
  }

  return null;
}

function sanitizeCueText(raw: string): string {
  return raw
    .replace(/\uFEFF/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
    .trim();
}

/** Parse inline SRT (or WebVTT-style) text into structured `SubtitleCue[]`. */
export function parseSrtToCues(rawSrt: string): SubtitleCue[] {
  const normalized = rawSrt
    .replace(/\uFEFF/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .trim();
  if (!normalized) return [];

  const blocks = normalized.split(/\n\s*\n/);
  const cues: SubtitleCue[] = [];

  for (const block of blocks) {
    const lines = block
      .split("\n")
      .map((l) => l.trimEnd())
      .filter((l) => l.trim().length > 0);
    if (lines.length === 0) continue;

    let arrowLineIdx = -1;
    let arrowMatch: RegExpExecArray | null = null;
    for (let i = 0; i < lines.length; i++) {
      const m = SRT_ARROW_RE.exec(lines[i]);
      if (m) {
        arrowLineIdx = i;
        arrowMatch = m;
        break;
      }
    }

    if (arrowLineIdx === -1 || !arrowMatch) continue;

    const startSec = parseSrtTimestamp(arrowMatch[1]);
    const endSec = parseSrtTimestamp(arrowMatch[2]);
    if (startSec === null || endSec === null) continue;

    const text = sanitizeCueText(lines.slice(arrowLineIdx + 1).join("\n"));
    if (!text) continue;

    cues.push({
      startSec,
      endSec: endSec > startSec ? endSec : startSec + 0.5,
      text,
    });
  }

  return cues;
}

/** Parse plain text lines (non-SRT) into evenly distributed `SubtitleCue[]`. */
export function parsePlainTextToCues(
  rawText: string,
  totalDurationSec?: number,
): SubtitleCue[] {
  const lines = rawText
    .replace(/\uFEFF/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((l) => sanitizeCueText(l))
    .filter((l) => l.length > 0);

  if (lines.length === 0) return [];

  const totalDur =
    typeof totalDurationSec === "number" &&
    Number.isFinite(totalDurationSec) &&
    totalDurationSec > 0
      ? totalDurationSec
      : Math.max(2, lines.length * 2.5);

  const sliceDur = Math.max(0.25, totalDur / lines.length);
  return lines.map((text, idx) => ({
    startSec: idx * sliceDur,
    endSec: Math.min(totalDur, (idx + 1) * sliceDur),
    text,
  }));
}

export type SubtitleBuildOptions = {
  /** Shift cue timestamps by this delta in seconds (e.g. clip start offset). Default 0. */
  offsetSec?: number;
  /** Optional total duration used for distributing plain-text lines or clamping cues. */
  defaultDurationSec?: number;
  /** Optional upper bound in seconds; cues beyond this bound are dropped or clamped. */
  maxDurationSec?: number;
};

/**
 * Normalize either structured `SubtitleCue[]`, inline SRT text, or plain text lines
 * into sorted, valid `SubtitleCue[]` with optional timestamp shifting.
 */
export function normalizeSubtitleCues(
  input: SubtitleCue[] | string | undefined,
  opts?: SubtitleBuildOptions,
): SubtitleCue[] {
  if (!input) return [];

  let rawCues: SubtitleCue[] = [];
  if (Array.isArray(input)) {
    for (const cue of input) {
      if (!cue || typeof cue !== "object") continue;
      const startSec =
        typeof cue.startSec === "number" && Number.isFinite(cue.startSec)
          ? Math.max(0, cue.startSec)
          : null;
      const endSec =
        typeof cue.endSec === "number" && Number.isFinite(cue.endSec)
          ? Math.max(0, cue.endSec)
          : null;
      const text = typeof cue.text === "string" ? sanitizeCueText(cue.text) : "";
      if (startSec === null || endSec === null || !text) continue;
      rawCues.push({
        startSec,
        endSec: endSec > startSec ? endSec : startSec + 0.5,
        text,
      });
    }
  } else if (typeof input === "string") {
    const trimmed = input.trim();
    if (!trimmed) return [];
    const parsed = parseSrtToCues(trimmed);
    rawCues =
      parsed.length > 0
        ? parsed
        : parsePlainTextToCues(trimmed, opts?.defaultDurationSec);
  }

  const offset =
    typeof opts?.offsetSec === "number" && Number.isFinite(opts.offsetSec)
      ? opts.offsetSec
      : 0;
  const maxDur =
    typeof opts?.maxDurationSec === "number" &&
    Number.isFinite(opts.maxDurationSec) &&
    opts.maxDurationSec > 0
      ? opts.maxDurationSec
      : undefined;

  const shifted: SubtitleCue[] = [];
  for (const cue of rawCues) {
    const startSec = Math.max(0, cue.startSec + offset);
    let endSec = cue.endSec + offset;
    if (endSec <= startSec) continue;
    if (maxDur !== undefined) {
      if (startSec >= maxDur) continue;
      endSec = Math.min(endSec, maxDur);
      if (endSec <= startSec) continue;
    }
    shifted.push({ startSec, endSec, text: cue.text });
  }

  shifted.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);
  return shifted;
}

/** Serialize normalized `SubtitleCue[]` into valid SRT file content. */
export function serializeCuesToSrt(cues: SubtitleCue[]): string {
  const valid = cues.filter(
    (c) =>
      Number.isFinite(c.startSec) &&
      Number.isFinite(c.endSec) &&
      c.endSec > c.startSec &&
      c.text.trim().length > 0,
  );
  if (valid.length === 0) return "";

  return (
    valid
      .map(
        (cue, idx) =>
          `${idx + 1}\n${formatSrtTimestamp(cue.startSec)} --> ${formatSrtTimestamp(cue.endSec)}\n${cue.text}`,
      )
      .join("\n\n") + "\n"
  );
}

/**
 * Convert `SubtitleCue[]`, inline SRT text, or plain text lines into valid SRT content.
 * Returns `null` when no non-empty subtitle cues exist.
 */
export function buildSrtContent(
  input: SubtitleCue[] | string | undefined,
  opts?: SubtitleBuildOptions,
): string | null {
  const cues = normalizeSubtitleCues(input, opts);
  if (cues.length === 0) return null;
  const srt = serializeCuesToSrt(cues);
  return srt.length > 0 ? srt : null;
}

/**
 * Safely write sanitized SRT content to a fresh UUID-named `.srt` file inside
 * `workDir ?? path.join(getCacheDir(), "srt")`. Never trusts caller-provided paths
 * directly for FFmpeg's `subtitles=` filter.
 */
export function writeJobSrtFile(srtContent: string, workDir?: string): string {
  const targetDir = path.resolve(workDir ?? path.join(getCacheDir(), "srt"));
  fs.mkdirSync(targetDir, { recursive: true });
  const filePath = path.join(targetDir, `subtitles-${randomUUID()}.srt`);
  fs.writeFileSync(filePath, srtContent, "utf-8");
  return filePath;
}

/**
 * Escape an absolute filesystem path for use inside FFmpeg's `subtitles='...'`
 * or `fontfile='...'` filter options within `-filter_complex` on Windows & POSIX.
 *
 * - Converts `\` -> `/` (Windows path separators)
 * - Escapes `:` -> `\:` (Windows drive letters & FFmpeg option separator)
 * - Escapes `'` -> `'\\\''` (two-level filtergraph + option single-quote escape)
 * - Escapes `[` and `]` -> `\[` and `\]` (filtergraph link labels)
 */
export function escapeFfmpegFilterPath(absPath: string): string {
  return absPath
    .replace(/\\/g, "/")
    .replace(/:/g, "\\:")
    .replace(/'/g, "'\\\\\\''")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]");
}

/**
 * Escape arbitrary user text for FFmpeg's `drawtext=text='...'` option inside
 * `-filter_complex`.
 *
 * Handles `\`, `:`, `'`, `%`, `[`, `]`, and newlines safely without allowing
 * filtergraph injection.
 */
export function escapeDrawtextText(text: string): string {
  return text
    .replace(/\uFEFF/g, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
    .replace(/\\/g, "\\\\\\\\")
    .replace(/:/g, "\\:")
    .replace(/'/g, "'\\\\\\''")
    .replace(/%/g, "\\%")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]")
    .replace(/\n/g, "\\n");
}
