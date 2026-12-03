import { spawn } from "child_process";

export type SilenceDetectOptions = {
  startSec?: number;
  endSec?: number;
  /** dB threshold for silencedetect (default -40). */
  noiseDb?: number;
  /** Minimum silence duration in seconds (default 0.35). */
  minDurationSec?: number;
  timeoutMs?: number;
};

export type SilenceRange = {
  startSec: number;
  endSec: number;
  durationSec: number;
};

export type SilenceDetectResult = {
  silences: SilenceRange[];
};

const DEFAULT_NOISE_DB = -40;
const DEFAULT_MIN_DURATION = 0.35;
const DETECT_TIMEOUT_MS = 180_000;

const SILENCE_START_RE = /silence_start:\s*([-\d.]+)/;
const SILENCE_END_RE = /silence_end:\s*([-\d.]+)\s*\|\s*silence_duration:\s*([-\d.]+)/;

/** Parse ffmpeg silencedetect lines from stderr text. */
export function parseSilenceDetectStderr(stderr: string): SilenceRange[] {
  const lines = stderr.split(/\r?\n/);
  const silences: SilenceRange[] = [];
  let pendingStart: number | null = null;

  for (const line of lines) {
    const startM = SILENCE_START_RE.exec(line);
    if (startM) {
      pendingStart = Number(startM[1]);
      continue;
    }
    const endM = SILENCE_END_RE.exec(line);
    if (endM && pendingStart != null) {
      const endSec = Number(endM[1]);
      const durationSec = Number(endM[2]);
      if (
        Number.isFinite(pendingStart) &&
        Number.isFinite(endSec) &&
        endSec >= pendingStart
      ) {
        silences.push({
          startSec: pendingStart,
          endSec,
          durationSec: Number.isFinite(durationSec)
            ? durationSec
            : endSec - pendingStart,
        });
      }
      pendingStart = null;
    }
  }

  return silences;
}

function runSilenceFfmpeg(
  absoluteMediaPath: string,
  options: SilenceDetectOptions,
): Promise<{ stderr: string; ok: boolean }> {
  const noiseDb = options.noiseDb ?? DEFAULT_NOISE_DB;
  const minDurationSec = options.minDurationSec ?? DEFAULT_MIN_DURATION;
  const timeoutMs = options.timeoutMs ?? DETECT_TIMEOUT_MS;
  const startSec = Math.max(0, options.startSec ?? 0);
  const endSec = options.endSec;

  const args = [
    "-hide_banner",
    "-loglevel",
    "info",
    "-nostats",
  ];
  if (startSec > 0) args.push("-ss", String(startSec));
  args.push("-i", absoluteMediaPath);
  if (endSec != null && endSec > startSec) {
    args.push("-t", String(endSec - startSec));
  }
  args.push(
    "-af",
    `silencedetect=noise=${noiseDb}dB:d=${minDurationSec}`,
    "-f",
    "null",
    "-",
  );

  return new Promise((resolve) => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stderr: Buffer.concat(chunks).toString("utf8"), ok });
    };
    const child = spawn("ffmpeg", args, {
      signal: ac.signal,
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
    });
    child.stderr?.on("data", (c: Buffer) => chunks.push(c));
    child.on("error", () => finish(false));
    child.on("close", () => finish(true));
  });
}

export async function detectSilencesInMedia(
  absoluteMediaPath: string,
  options?: SilenceDetectOptions,
): Promise<SilenceDetectResult> {
  const { stderr, ok } = await runSilenceFfmpeg(absoluteMediaPath, options ?? {});
  if (!ok) {
    throw new Error("ffmpeg silence detection failed or timed out");
  }
  const offset = Math.max(0, options?.startSec ?? 0);
  const silences = parseSilenceDetectStderr(stderr).map((s) => ({
    startSec: Number((s.startSec + offset).toFixed(4)),
    endSec: Number((s.endSec + offset).toFixed(4)),
    durationSec: Number(s.durationSec.toFixed(4)),
  }));
  return { silences };
}