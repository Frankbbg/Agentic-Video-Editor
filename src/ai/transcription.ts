import { spawn } from "child_process";
import fs from "fs/promises";
import path from "path";
import { randomUUID } from "crypto";
import { GoogleGenAI } from "@google/genai";
import { getCacheDir } from "@/lib/paths";
import type { SubtitleCue } from "@/lib/project-types";
import {
  normalizeSubtitleCues,
  parseSrtToCues,
} from "@/render/ffmpeg/srt-writer";

const INLINE_AUDIO_MAX_BYTES = 4 * 1024 * 1024;
const EXTRACT_TIMEOUT_MS = 120_000;
const DEFAULT_MODEL = "gemini-2.0-flash";

export type TranscribeMediaOptions = {
  absolutePath: string;
  apiKey: string;
  modelId?: string;
  startSec?: number;
  endSec?: number;
  signal?: AbortSignal;
};

export type TranscribeMediaResult = {
  cues: SubtitleCue[];
  rawText: string;
};

function runFfmpegAudioExtract(
  inputPath: string,
  outputPath: string,
  startSec: number,
  endSec: number | undefined,
  signal?: AbortSignal,
): Promise<boolean> {
  return new Promise((resolve) => {
    const ac = new AbortController();
    const onAbort = () => ac.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => ac.abort(), EXTRACT_TIMEOUT_MS);
    const args = ["-hide_banner", "-loglevel", "error", "-y"];
    if (startSec > 0) args.push("-ss", String(startSec));
    args.push("-i", inputPath);
    if (endSec != null && endSec > startSec) {
      args.push("-t", String(endSec - startSec));
    }
    args.push("-vn", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-q:a", "4", outputPath);

    const child = spawn("ffmpeg", args, {
      signal: ac.signal,
      windowsHide: true,
      stdio: "ignore",
    });
    child.on("error", () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(false);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(code === 0);
    });
  });
}

function extractJsonCuesFromText(text: string): SubtitleCue[] | null {
  const trimmed = text.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)```$/m.exec(trimmed);
  const candidate = fence ? fence[1].trim() : trimmed;
  try {
    const parsed = JSON.parse(candidate) as unknown;
    if (Array.isArray(parsed)) {
      const cues: SubtitleCue[] = [];
      for (const item of parsed) {
        if (!item || typeof item !== "object") continue;
        const o = item as Record<string, unknown>;
        const startSec = Number(o.startSec ?? o.start);
        const endSec = Number(o.endSec ?? o.end);
        const t = o.text ?? o.caption;
        if (
          Number.isFinite(startSec) &&
          Number.isFinite(endSec) &&
          endSec > startSec &&
          typeof t === "string" &&
          t.trim()
        ) {
          cues.push({ startSec, endSec, text: t.trim() });
        }
      }
      if (cues.length) return cues;
    }
  } catch {
    /* fall through */
  }
  const srtCues = parseSrtToCues(candidate);
  return srtCues.length ? srtCues : null;
}

function linesToCues(lines: string[], totalDurSec: number): SubtitleCue[] {
  const n = lines.length;
  if (n === 0) return [];
  const slice = totalDurSec > 0 ? totalDurSec / n : 3;
  return lines.map((text, i) => ({
    startSec: i * slice,
    endSec: (i + 1) * slice,
    text,
  }));
}

/**
 * Transcribe speech from a media file using Gemini multimodal (Files API preferred).
 */
export async function transcribeMediaFile(
  options: TranscribeMediaOptions,
): Promise<TranscribeMediaResult> {
  if (!options.apiKey?.trim()) {
    throw new Error("No Gemini API key configured");
  }

  const startSec = Math.max(0, options.startSec ?? 0);
  const endSec = options.endSec;
  const workDir = path.join(getCacheDir(), "transcribe");
  await fs.mkdir(workDir, { recursive: true });
  const scratch = path.join(workDir, `${randomUUID()}.mp3`);

  try {
    await fs.access(options.absolutePath);
  } catch {
    throw new Error("Media file not found or unreadable");
  }

  const extracted = await runFfmpegAudioExtract(
    options.absolutePath,
    scratch,
    startSec,
    endSec,
    options.signal,
  );
  if (!extracted) {
    throw new Error("Could not extract audio for transcription");
  }

  let stat;
  try {
    stat = await fs.stat(scratch);
  } catch {
    throw new Error("Transcription audio scratch file missing");
  }

  const durationHint =
    endSec != null && endSec > startSec ? endSec - startSec : stat.size > 0 ? 60 : 30;

  const ai = new GoogleGenAI({ apiKey: options.apiKey });
  const model = options.modelId?.trim() || DEFAULT_MODEL;

  const prompt = [
    "Transcribe all spoken words in this audio.",
    "Return ONLY valid JSON: an array of objects with numeric startSec, endSec (seconds from clip start), and text.",
    "Use short phrase-level cues with accurate timestamps when possible.",
    "If unsure, still return your best-effort JSON array.",
  ].join(" ");

  let rawText = "";

  const useInline = stat.size <= INLINE_AUDIO_MAX_BYTES;
  if (useInline) {
    const buf = await fs.readFile(scratch);
    const b64 = buf.toString("base64");
    const response = await ai.models.generateContent({
      model,
      contents: [
        {
          role: "user",
          parts: [
            { text: prompt },
            {
              inlineData: {
                mimeType: "audio/mpeg",
                data: b64,
              },
            },
          ],
        },
      ],
      config: options.signal ? { abortSignal: options.signal } : undefined,
    });
    rawText = (response.text ?? "").trim();
  } else {
    const uploaded = await ai.files.upload({
      file: scratch,
      config: { mimeType: "audio/mpeg" },
    });
    const fileName = uploaded.name;
    if (!fileName) {
      throw new Error("Gemini file upload did not return a file name");
    }
    const response = await ai.models.generateContent({
      model,
      contents: [
        {
          role: "user",
          parts: [
            { text: prompt },
            {
              fileData: {
                fileUri: uploaded.uri ?? fileName,
                mimeType: uploaded.mimeType ?? "audio/mpeg",
              },
            },
          ],
        },
      ],
      config: options.signal ? { abortSignal: options.signal } : undefined,
    });
    rawText = (response.text ?? "").trim();
    await ai.files.delete({ name: fileName }).catch(() => {});
  }

  await fs.unlink(scratch).catch(() => {});

  if (!rawText) {
    throw new Error("Gemini returned an empty transcription");
  }

  let cues = extractJsonCuesFromText(rawText);
  if (!cues?.length) {
    const lines = rawText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    cues = linesToCues(lines, durationHint);
  }

  cues = normalizeSubtitleCues(cues);
  return { cues, rawText };
}