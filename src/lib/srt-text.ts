import type { SubtitleCue } from "@/lib/project-types";

const SRT_ARROW_RE =
  /(\d{1,3}:\d{2}(?::\d{2})?[,.]\d{1,3})\s*-->\s*(\d{1,3}:\d{2}(?::\d{2})?[,.]\d{1,3})/;

function pad(n: number, width: number): string {
  return String(n).padStart(width, "0");
}

export function formatSrtTimestamp(sec: number): string {
  const clamped = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const whole = Math.floor(clamped);
  let ms = Math.round((clamped - whole) * 1000);
  let carry = whole;
  if (ms >= 1000) {
    ms = 0;
    carry += 1;
  }
  const h = Math.floor(carry / 3600);
  const m = Math.floor((carry % 3600) / 60);
  const s = carry % 60;
  return `${pad(h, 2)}:${pad(m, 2)}:${pad(s, 2)},${pad(ms, 3)}`;
}

export function cuesToSrt(cues: SubtitleCue[]): string {
  return cues
    .filter((c) => c.endSec > c.startSec && c.text.trim())
    .map(
      (c, i) =>
        `${i + 1}\n${formatSrtTimestamp(c.startSec)} --> ${formatSrtTimestamp(c.endSec)}\n${c.text.trim()}\n`,
    )
    .join("\n");
}

function parseSrtTimestamp(raw: string): number | null {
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

export function parseSrtToCues(raw: string): SubtitleCue[] {
  const blocks = raw.replace(/\r\n/g, "\n").split(/\n\n+/);
  const cues: SubtitleCue[] = [];
  for (const block of blocks) {
    const arrow = SRT_ARROW_RE.exec(block);
    if (!arrow) continue;
    const startSec = parseSrtTimestamp(arrow[1]);
    const endSec = parseSrtTimestamp(arrow[2]);
    if (startSec == null || endSec == null || endSec <= startSec) continue;
    const text = block
      .split("\n")
      .filter((l) => !SRT_ARROW_RE.test(l) && !/^\d+$/.test(l.trim()))
      .join("\n")
      .trim();
    if (text) cues.push({ startSec, endSec, text });
  }
  return cues;
}
