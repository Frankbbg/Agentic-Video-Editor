export type ParsedByteRange =
  | { ok: true; start: number; end: number }
  | { ok: false };

/**
 * RFC 9110 §14.1.2 single byte-range parser:
 * - `bytes=start-end`
 * - `bytes=start-`
 * - `bytes=-suffixLength`
 */
export function parseSingleByteRange(
  header: string,
  totalSize: number,
): ParsedByteRange {
  if (totalSize <= 0) return { ok: false };
  const trimmed = header.trim();
  const m = /^bytes=(\d*)-(\d*)$/.exec(trimmed);
  if (!m) return { ok: false };
  const [, startStr, endStr] = m;
  if (startStr === "" && endStr === "") return { ok: false };

  if (startStr === "") {
    const suffixLen = Number.parseInt(endStr, 10);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return { ok: false };
    const start = Math.max(0, totalSize - suffixLen);
    return { ok: true, start, end: totalSize - 1 };
  }

  const start = Number.parseInt(startStr, 10);
  if (!Number.isFinite(start) || start < 0 || start >= totalSize) {
    return { ok: false };
  }

  if (endStr === "") {
    return { ok: true, start, end: totalSize - 1 };
  }

  const rawEnd = Number.parseInt(endStr, 10);
  if (!Number.isFinite(rawEnd) || rawEnd < start) {
    return { ok: false };
  }

  return { ok: true, start, end: Math.min(rawEnd, totalSize - 1) };
}
