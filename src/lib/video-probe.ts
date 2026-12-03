import { spawn } from "child_process";
import type { MediaType } from "@/lib/project-types";

export type VideoProbeResult = {
  durationSec?: number;
  width?: number;
  height?: number;
  hasAudio?: boolean;
  fps?: number;
  audioSampleRate?: number;
  rotation?: number;
  mediaType?: MediaType;
};

type FfprobeSideData = {
  side_data_type?: string;
  rotation?: number | string;
};

type FfprobeStream = {
  codec_type?: string;
  width?: number;
  height?: number;
  duration?: string;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  sample_rate?: string | number;
  nb_frames?: string | number;
  tags?: { rotate?: string | number };
  side_data_list?: FfprobeSideData[];
};

type FfprobeRoot = {
  streams?: FfprobeStream[];
  format?: {
    duration?: string;
    format_name?: string;
  };
};

const IMAGE_FORMAT_NAMES = new Set([
  "image2",
  "image2pipe",
  "png_pipe",
  "jpeg_pipe",
  "webp_pipe",
  "bmp_pipe",
  "tiff_pipe",
  "ppm_pipe",
  "pgm_pipe",
  "svg_pipe",
  "qoi_pipe",
  "j2k_pipe",
  "jpegls_pipe",
  "psd_pipe",
  "gif_pipe",
  "exr_pipe",
  "dds_pipe",
  "jxl_pipe",
]);

const VIDEO_CONTAINER_NAMES = new Set([
  "mp4",
  "mov",
  "matroska",
  "webm",
  "avi",
  "mpegts",
  "mpeg",
  "flv",
  "ogg",
  "asf",
  "3gp",
  "3g2",
  "m4v",
]);

function parsePositiveNumber(v: string | number | undefined): number | undefined {
  if (v == null || v === "" || v === "N/A") return undefined;
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return n;
}

function parsePositiveInt(v: string | number | undefined): number | undefined {
  const n = parsePositiveNumber(v);
  if (n == null) return undefined;
  const rounded = Math.round(n);
  return rounded > 0 && Math.abs(n - rounded) < 1e-6 ? rounded : undefined;
}

function parseFrameRate(raw: string | undefined): number | undefined {
  if (!raw || raw === "N/A") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  let fps: number;
  if (trimmed.includes("/")) {
    const parts = trimmed.split("/");
    if (parts.length !== 2) return undefined;
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (!Number.isFinite(num) || !Number.isFinite(den) || num <= 0 || den <= 0) {
      return undefined;
    }
    fps = num / den;
  } else {
    fps = Number(trimmed);
  }
  // Keep within schema bounds (assetSchema caps fps at 240) and exclude bogus timebases like 90000/1
  if (!Number.isFinite(fps) || fps <= 0 || fps > 240) return undefined;
  return Math.round(fps * 100) / 100;
}

function parseRotation(stream: FfprobeStream): number | undefined {
  const fromTag = stream.tags?.rotate;
  if (fromTag != null && fromTag !== "" && fromTag !== "N/A") {
    const n = typeof fromTag === "number" ? fromTag : Number(fromTag);
    if (Number.isFinite(n) && n % 360 !== 0) return n;
  }
  if (Array.isArray(stream.side_data_list)) {
    for (const sd of stream.side_data_list) {
      if (!sd || typeof sd !== "object") continue;
      const raw = sd.rotation;
      if (raw == null || raw === "" || raw === "N/A") continue;
      const n = typeof raw === "number" ? raw : Number(raw);
      if (Number.isFinite(n) && n % 360 !== 0) return n;
    }
  }
  return undefined;
}

function parseFormatTokens(formatName: string | undefined): string[] {
  if (!formatName || typeof formatName !== "string") return [];
  return formatName
    .toLowerCase()
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

function isImageFormatName(formatName: string | undefined): boolean {
  const tokens = parseFormatTokens(formatName);
  return (
    tokens.length > 0 &&
    tokens.some((t) => IMAGE_FORMAT_NAMES.has(t) || t.endsWith("_pipe"))
  );
}

function isKnownVideoContainer(formatName: string | undefined): boolean {
  const tokens = parseFormatTokens(formatName);
  return tokens.some((t) => VIDEO_CONTAINER_NAMES.has(t));
}

function isVideoStream(s: FfprobeStream): boolean {
  if (s.codec_type === "video") return true;
  if (
    s.codec_type == null &&
    typeof s.width === "number" &&
    s.width > 0 &&
    typeof s.height === "number" &&
    s.height > 0
  ) {
    return true;
  }
  return false;
}

/** Parse ffprobe `-of json` output (unit-testable). */
export function parseFfprobeJson(data: unknown): VideoProbeResult {
  if (!data || typeof data !== "object") return {};
  const root = data as FfprobeRoot;
  const formatDur = parsePositiveNumber(root.format?.duration);
  const formatName = root.format?.format_name;
  const streams = Array.isArray(root.streams) ? root.streams : [];

  const videoStreams = streams.filter(isVideoStream);
  const audioStreams = streams.filter((s) => s.codec_type === "audio");

  const hasVideo = videoStreams.length > 0;
  const hasAudioStream = audioStreams.length > 0;

  let width: number | undefined;
  let height: number | undefined;
  let videoStreamDur: number | undefined;
  let fps: number | undefined;
  let rotation: number | undefined;
  let singleFrameStill = false;

  for (const s of videoStreams) {
    if (width == null) width = parsePositiveInt(s.width);
    if (height == null) height = parsePositiveInt(s.height);
    if (videoStreamDur == null) videoStreamDur = parsePositiveNumber(s.duration);
    if (fps == null) {
      fps = parseFrameRate(s.avg_frame_rate) ?? parseFrameRate(s.r_frame_rate);
    }
    if (rotation == null) rotation = parseRotation(s);
    if (s.nb_frames === 1 || s.nb_frames === "1") {
      singleFrameStill = true;
    }
  }

  let audioStreamDur: number | undefined;
  let audioSampleRate: number | undefined;
  for (const s of audioStreams) {
    if (audioStreamDur == null) audioStreamDur = parsePositiveNumber(s.duration);
    if (audioSampleRate == null) audioSampleRate = parsePositiveInt(s.sample_rate);
  }

  const durationSec = formatDur ?? videoStreamDur ?? audioStreamDur;

  let mediaType: MediaType | undefined;
  if (hasVideo) {
    const imageFormat = isImageFormatName(formatName);
    const inferredSingleFrame =
      !hasAudioStream &&
      (singleFrameStill ||
        (durationSec == null && fps == null && !isKnownVideoContainer(formatName)));
    mediaType = imageFormat || inferredSingleFrame ? "image" : "video";
  } else if (hasAudioStream) {
    mediaType = "audio";
  }

  const out: VideoProbeResult = {};
  if (durationSec != null) out.durationSec = durationSec;
  if (width != null) out.width = width;
  if (height != null) out.height = height;
  if (hasVideo || hasAudioStream) out.hasAudio = hasAudioStream;
  if (fps != null && mediaType !== "image") out.fps = fps;
  if (audioSampleRate != null) out.audioSampleRate = audioSampleRate;
  if (rotation != null) out.rotation = rotation;
  if (mediaType != null) out.mediaType = mediaType;
  return out;
}

const PROBE_MS = 45_000;
const MAX_PROBE_STDOUT_BYTES = 2 * 1024 * 1024; // 2 MB cap

/**
 * Inspect all media streams via ffprobe (ships with FFmpeg).
 * Returns `{}` if ffprobe is missing, times out, exceeds stdout cap, or the file cannot be parsed.
 */
export function probeVideoWithFfprobe(
  absoluteFilePath: string,
): Promise<VideoProbeResult> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let stdoutBytes = 0;
    let overflowed = false;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), PROBE_MS);
    let settled = false;

    const child = spawn(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "stream=codec_type,width,height,duration,avg_frame_rate,r_frame_rate,sample_rate,side_data_list:stream_tags=rotate:stream_side_data=rotation",
        "-show_entries",
        "format=duration,format_name",
        "-of",
        "json",
        absoluteFilePath,
      ],
      {
        signal: ac.signal,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      },
    );

    const finish = (result: VideoProbeResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    child.stdout?.on("data", (c: Buffer) => {
      if (overflowed) return;
      stdoutBytes += c.length;
      if (stdoutBytes > MAX_PROBE_STDOUT_BYTES) {
        overflowed = true;
        chunks.length = 0;
        ac.abort();
        finish({});
        return;
      }
      chunks.push(c);
    });
    child.on("error", () => finish({}));
    child.on("close", (code) => {
      if (overflowed || code !== 0) {
        finish({});
        return;
      }
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        finish(parseFfprobeJson(JSON.parse(text) as unknown));
      } catch {
        finish({});
      }
    });
  });
}
