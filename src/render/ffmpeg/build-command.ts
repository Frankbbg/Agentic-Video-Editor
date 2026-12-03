import path from "path";
import type {
  AspectRatioPreset,
  Asset,
  CaptionStyle,
  Clip,
  ClipEffects,
  ClipTransform,
  ProjectState,
  SubtitleCue,
  TextOverlay,
  Transition,
} from "@/lib/project-types";
import type { ExportFormat } from "@/render/export-format";
import { DEFAULT_EXPORT_FORMAT } from "@/render/export-format";
import {
  buildSrtContent,
  escapeDrawtextText,
  escapeFfmpegFilterPath,
  parseSrtToCues,
  writeJobSrtFile,
} from "@/render/ffmpeg/srt-writer";
import { assertSafeMediaPathForRender } from "@/render/ffmpeg/validate-inputs";

export type FfmpegExportOptions = {
  width?: number;
  height?: number;
  format?: ExportFormat;
  fps?: number;
  crf?: number;
  preset?: string;
  workDir?: string;
};

export type FfmpegExportPlan = { args: string[] };

export type NormalizedClipEffects = {
  speed: number;
  volumeDb: number;
  volumeLinear: number;
  muted: boolean;
  brightness: number;
  contrast: number;
  saturation: number;
  fadeInSec: number;
  fadeOutSec: number;
};

type ClipTrimWindow = {
  sourceStart: number;
  sourceDur: number;
  outDur: number;
};

type ResolvedInput = {
  absPath: string;
  isImage: boolean;
  /** When set, prepends `-loop 1 -framerate … -t …` before `-i`. */
  loopDurationSec?: number;
};

const DEFAULT_FPS = 30;
const TARGET_AUDIO_SAMPLE_RATE = 48000;

const ASPECT_DIMENSIONS: Record<
  AspectRatioPreset,
  { width: number; height: number }
> = {
  "16:9": { width: 1280, height: 720 },
  "9:16": { width: 720, height: 1280 },
  "1:1": { width: 1080, height: 1080 },
  "4:5": { width: 1080, height: 1350 },
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function finiteOrDefault(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function formatNum(value: number, maxDecimals = 6): string {
  const rounded = Number(value.toFixed(maxDecimals));
  return Object.is(rounded, -0) ? "0" : String(rounded);
}

/** Round down to an even integer >= 2 (required by yuv420p / H.264 encoders). */
export function toEvenDimension(
  raw: number | undefined,
  fallback: number,
): number {
  const value = finiteOrDefault(raw, fallback);
  return Math.max(2, Math.floor(value / 2) * 2);
}

/**
 * Build chained `atempo` filters so speeds anywhere in `[0.25, 4.0]` stay
 * within FFmpeg's per-filter `[0.5, 2.0]` bounds (e.g. `4` -> `atempo=2.0,atempo=2.0`,
 * `0.25` -> `atempo=0.5,atempo=0.5`).
 */
export function buildAtempoFilters(speed: number): string[] {
  const clamped = clamp(finiteOrDefault(speed, 1), 0.25, 4);
  if (Math.abs(clamped - 1) < 1e-6) {
    return [];
  }

  const filters: string[] = [];
  let remaining = clamped;

  while (remaining > 2.0 + 1e-9) {
    filters.push("atempo=2.0");
    remaining /= 2.0;
  }
  while (remaining < 0.5 - 1e-9) {
    filters.push("atempo=0.5");
    remaining /= 0.5;
  }

  if (Math.abs(remaining - 1) >= 1e-6 || filters.length === 0) {
    const factorStr =
      Math.abs(remaining - 2) < 1e-6 ? "2.0" : formatNum(remaining);
    filters.push(`atempo=${factorStr}`);
  }

  return filters;
}

/** Normalize and clamp per-clip effect parameters to safe FFmpeg ranges. */
export function normalizeClipEffects(
  meta: ClipEffects | undefined,
  trackMuted: boolean,
): NormalizedClipEffects {
  const speed = clamp(finiteOrDefault(meta?.speed, 1), 0.25, 4);
  const volumeDb = clamp(finiteOrDefault(meta?.volumeDb, 0), -60, 12);
  const volumeLinear = Math.pow(10, volumeDb / 20);
  const brightness = clamp(finiteOrDefault(meta?.brightness, 0), -1, 1);
  const contrast = clamp(finiteOrDefault(meta?.contrast, 1), 0, 3);
  const saturation = clamp(finiteOrDefault(meta?.saturation, 1), 0, 3);
  const muted = meta?.muted === true || trackMuted;
  const fadeInSec = Math.max(0, finiteOrDefault(meta?.fadeInSec, 0));
  const fadeOutSec = Math.max(0, finiteOrDefault(meta?.fadeOutSec, 0));

  return {
    speed,
    volumeDb,
    volumeLinear,
    muted,
    brightness,
    contrast,
    saturation,
    fadeInSec,
    fadeOutSec,
  };
}

function isImageAsset(asset: Asset): boolean {
  if (asset.mediaType === "image") return true;
  const ext = path.extname(asset.filename).toLowerCase();
  return [".png", ".jpg", ".jpeg", ".webp"].includes(ext);
}

function computeTimelineDurationSec(project: ProjectState): number {
  let maxEnd = 0;
  for (const track of project.tracks) {
    if (track.hidden) continue;
    for (const clip of track.clips) {
      if (!Number.isFinite(clip.durationSec) || clip.durationSec <= 0) continue;
      const end = Math.max(0, clip.startSec) + clip.durationSec;
      if (end > maxEnd) maxEnd = end;
    }
  }
  return Math.max(0.001, maxEnd);
}

function sortVideoTracksBottomToTop(
  tracks: ProjectState["tracks"],
): ProjectState["tracks"] {
  const visible = tracks.filter((t) => t.type === "video" && !t.hidden);
  return visible.sort((a, b) => {
    if (a.id === "v1") return -1;
    if (b.id === "v1") return 1;
    return a.id.localeCompare(b.id);
  });
}

function sortAudioTracks(tracks: ProjectState["tracks"]): ProjectState["tracks"] {
  return tracks
    .filter((t) => t.type === "audio" && !t.hidden)
    .sort((a, b) => a.id.localeCompare(b.id));
}

function resolveExportDimensions(
  project: ProjectState,
  options?: FfmpegExportOptions,
): { width: number; height: number; fps: number } {
  const preset = ASPECT_DIMENSIONS[project.aspectRatio ?? "16:9"];
  const width = toEvenDimension(options?.width, preset.width);
  const height = toEvenDimension(options?.height, preset.height);
  const fps = clamp(finiteOrDefault(options?.fps, DEFAULT_FPS), 1, 120);
  return { width, height, fps };
}

function resolveClipTrimWindow(
  clip: Clip,
  asset: Asset,
  speed: number,
): ClipTrimWindow {
  if (!Number.isFinite(clip.durationSec) || clip.durationSec <= 0) {
    throw new Error(`Invalid durationSec for clip ${clip.id}`);
  }

  const sourceStart = Math.max(0, finiteOrDefault(clip.sourceStartSec, 0));
  let sourceDur = clip.durationSec * speed;

  if (
    typeof asset.durationSec === "number" &&
    Number.isFinite(asset.durationSec) &&
    asset.durationSec > 0 &&
    !isImageAsset(asset)
  ) {
    const remainingSource = asset.durationSec - sourceStart;
    if (remainingSource <= 0) {
      throw new Error(
        `Clip ${clip.id} sourceStartSec (${sourceStart}) exceeds asset duration (${asset.durationSec})`,
      );
    }
    sourceDur = Math.min(sourceDur, remainingSource);
  }

  const outDur = sourceDur / speed;
  return { sourceStart, sourceDur, outDur };
}

function findTransition(
  transitions: Transition[] | undefined,
  fromClipId: string,
  toClipId: string,
): Transition | undefined {
  return transitions?.find(
    (t) => t.fromClipId === fromClipId && t.toClipId === toClipId,
  );
}

function clipsAreAdjacent(from: Clip, to: Clip, epsilon = 0.05): boolean {
  const fromEnd = from.startSec + from.durationSec;
  return Math.abs(to.startSec - fromEnd) < epsilon;
}

function drawtextXAlign(x: TextOverlay["x"]): string {
  switch (x) {
    case "left":
      return "40";
    case "right":
      return "w-text_w-40";
    default:
      return "(w-text_w)/2";
  }
}

function drawtextYAlign(y: TextOverlay["y"]): string {
  switch (y) {
    case "top":
      return "60";
    case "bottom":
      return "h-text_h-60";
    default:
      return "(h-text_h)/2";
  }
}

function appendTransformFilters(
  parts: string[],
  transform: ClipTransform | undefined,
  canvasW: number,
  canvasH: number,
  fullFrame: boolean,
): { overlayW: number; overlayH: number; overlayX: number; overlayY: number } {
  const scale = clamp(finiteOrDefault(transform?.scale, 1), 0.05, 4);
  const opacity = clamp(finiteOrDefault(transform?.opacity, 1), 0, 1);
  const rotationDeg = finiteOrDefault(transform?.rotation, 0);

  const cropTop = clamp(finiteOrDefault(transform?.cropTop, 0), 0, 0.49);
  const cropBottom = clamp(finiteOrDefault(transform?.cropBottom, 0), 0, 0.49);
  const cropLeft = clamp(finiteOrDefault(transform?.cropLeft, 0), 0, 0.49);
  const cropRight = clamp(finiteOrDefault(transform?.cropRight, 0), 0, 0.49);

  if (cropTop > 0 || cropBottom > 0 || cropLeft > 0 || cropRight > 0) {
    parts.push(
      `crop=iw*(1-${formatNum(cropLeft + cropRight)}):ih*(1-${formatNum(cropTop + cropBottom)}):iw*${formatNum(cropLeft)}:ih*${formatNum(cropTop)}`,
    );
  }

  let overlayW = canvasW;
  let overlayH = canvasH;

  if (fullFrame && Math.abs(scale - 1) < 1e-6) {
    parts.push(
      `scale=${canvasW}:${canvasH}:force_original_aspect_ratio=decrease`,
      `pad=${canvasW}:${canvasH}:(ow-iw)/2:(oh-ih)/2`,
    );
  } else {
    overlayW = toEvenDimension(canvasW * scale, canvasW);
    overlayH = toEvenDimension(canvasH * scale, canvasH);
    parts.push(`scale=${overlayW}:${overlayH}`);
  }

  parts.push("setsar=1");

  if (Math.abs(rotationDeg) > 0.01) {
    parts.push(`rotate=${formatNum((rotationDeg * Math.PI) / 180)}:c=none`);
  }

  if (opacity < 0.999) {
    parts.push(`format=rgba,colorchannelmixer=aa=${formatNum(opacity)}`);
  }

  const overlayX = Math.round(
    finiteOrDefault(transform?.x, (canvasW - overlayW) / 2),
  );
  const overlayY = Math.round(
    finiteOrDefault(transform?.y, (canvasH - overlayH) / 2),
  );

  return { overlayW, overlayH, overlayX, overlayY };
}

function buildClipVideoChain(
  inputIdx: number,
  inputIsImage: boolean,
  label: string,
  clip: Clip,
  trim: ClipTrimWindow,
  effects: NormalizedClipEffects,
  meta: ClipEffects | undefined,
  width: number,
  height: number,
  fps: number,
  totalDur: number,
  workDir: string | undefined,
  fullFrameDefault: boolean,
): { filter: string; overlayX: number; overlayY: number } {
  const parts: string[] = [];
  const speedStr = formatNum(effects.speed);
  const sourceStartStr = formatNum(trim.sourceStart);
  const sourceDurStr = formatNum(trim.sourceDur);
  const clipStartStr = formatNum(clip.startSec);

  const inLabel = `${inputIdx}:v`;
  parts.push(`[${inLabel}]trim=start=${sourceStartStr}:duration=${sourceDurStr}`);
  if (!inputIsImage) {
    parts.push(`setpts=(PTS-STARTPTS)/${speedStr}`);
  } else {
    parts.push(`setpts=PTS-STARTPTS`);
  }

  const transform = meta?.transform;
  const scaleVal = finiteOrDefault(transform?.scale, 1);
  const fullFrame = fullFrameDefault && Math.abs(scaleVal - 1) < 1e-6;
  const { overlayX, overlayY } = appendTransformFilters(
    parts,
    transform,
    width,
    height,
    fullFrame,
  );

  const brightnessStr = formatNum(effects.brightness);
  const contrastStr = formatNum(effects.contrast);
  const saturationStr = formatNum(effects.saturation);
  parts.push(
    `eq=brightness=${brightnessStr}:contrast=${contrastStr}:saturation=${saturationStr}`,
  );

  if (effects.fadeInSec > 0.001) {
    parts.push(
      `fade=t=in:st=0:d=${formatNum(effects.fadeInSec)}:alpha=1`,
    );
  }
  if (effects.fadeOutSec > 0.001) {
    const fadeOutStart = Math.max(0, trim.outDur - effects.fadeOutSec);
    parts.push(
      `fade=t=out:st=${formatNum(fadeOutStart)}:d=${formatNum(effects.fadeOutSec)}:alpha=1`,
    );
  }

  const textOverlay = meta?.textOverlay;
  if (textOverlay?.text?.trim()) {
    const esc = escapeDrawtextText(textOverlay.text);
    const fs = Math.round(
      clamp(finiteOrDefault(textOverlay.fontSize, 32), 8, 200),
    );
    const color = (textOverlay.color || "white").replace(/'/g, "");
    const ovStart = Math.max(0, textOverlay.startSec);
    const ovEnd = Math.min(trim.outDur, textOverlay.endSec);
    parts.push(
      `drawtext=text='${esc}':fontsize=${fs}:fontcolor=${color}:x=${drawtextXAlign(textOverlay.x)}:y=${drawtextYAlign(textOverlay.y)}:enable='between(t,${formatNum(ovStart)},${formatNum(ovEnd)})'`,
    );
  }

  const styledCues = styledCaptionCues(meta);
  if (styledCues && meta?.captionStyle) {
    for (const cue of styledCues) {
      const start = Math.max(0, cue.startSec);
      const end = Math.min(trim.outDur, cue.endSec);
      if (end - start < 0.02 || !cue.text.trim()) continue;
      parts.push(
        captionDrawtextFilter(meta.captionStyle, cue.text, start, end),
      );
    }
  } else {
    const srtContent = buildSrtContent(
      meta?.subtitleCues ?? meta?.subtitles,
      {
        offsetSec: clip.startSec,
        maxDurationSec: totalDur,
      },
    );
    if (srtContent) {
      const srtPath = writeJobSrtFile(srtContent, workDir);
      parts.push(`subtitles='${escapeFfmpegFilterPath(srtPath)}'`);
    }
  }

  parts.push(
    `fps=${fps}`,
    `format=yuv420p`,
    `trim=duration=${formatNum(trim.outDur)}`,
    `setpts=PTS-STARTPTS+${clipStartStr}/TB[${label}]`,
  );

  return {
    filter: parts.join(","),
    overlayX,
    overlayY,
  };
}

type TimeInterval = { start: number; end: number };
type SpeechSpan = TimeInterval & { clipId: string };

function mergeIntervals(intervals: TimeInterval[]): TimeInterval[] {
  const sorted = intervals
    .filter((iv) => iv.end - iv.start > 0.02)
    .sort((a, b) => a.start - b.start);
  const out: TimeInterval[] = [];
  for (const iv of sorted) {
    const last = out[out.length - 1];
    if (last && iv.start <= last.end + 0.05) {
      last.end = Math.max(last.end, iv.end);
    } else {
      out.push({ start: iv.start, end: iv.end });
    }
  }
  return out.slice(0, 48);
}

function collectSpeechIntervals(
  project: ProjectState,
  assetById: Map<string, Asset>,
): SpeechSpan[] {
  const raw: SpeechSpan[] = [];
  for (const track of project.tracks) {
    if (track.type !== "video" || track.muted || track.hidden) continue;
    for (const clip of track.clips) {
      if (clip.durationSec <= 0) continue;
      const meta = project.clipMetadata?.[clip.id];
      if (meta?.muted) continue;
      const asset = assetById.get(clip.assetId);
      if (!asset || isImageAsset(asset) || asset.hasAudio === false) continue;
      raw.push({
        clipId: clip.id,
        start: Math.max(0, clip.startSec),
        end: clip.startSec + clip.durationSec,
      });
    }
  }
  return raw;
}

function styledCaptionCues(
  meta: ClipEffects | undefined,
): SubtitleCue[] | null {
  const style = meta?.captionStyle;
  if (style !== "lower-third" && style !== "bold-center" && style !== "outline") {
    return null;
  }
  if (meta?.subtitleCues?.length) return meta.subtitleCues;
  if (meta?.subtitles) {
    const parsed = parseSrtToCues(meta.subtitles);
    if (parsed.length) return parsed;
  }
  return null;
}

function captionDrawtextFilter(
  style: CaptionStyle,
  text: string,
  start: number,
  end: number,
): string {
  const esc = escapeDrawtextText(text);
  const enable = `enable='between(t,${formatNum(start)},${formatNum(end)})'`;
  if (style === "bold-center") {
    return `drawtext=text='${esc}':fontsize=52:fontcolor=white:x=(w-text_w)/2:y=(h-text_h)/2:${enable}`;
  }
  if (style === "outline") {
    return `drawtext=text='${esc}':fontsize=42:fontcolor=white:borderw=4:bordercolor=black:x=(w-text_w)/2:y=h-th-72:${enable}`;
  }
  return `drawtext=text='${esc}':fontsize=28:fontcolor=white:box=1:boxcolor=black@0.55:boxborderw=12:x=48:y=h-th-48:${enable}`;
}

function duckVolumeFilter(
  clip: Clip,
  meta: ClipEffects | undefined,
  speechIntervals: SpeechSpan[],
): string | null {
  const db = meta?.duckUnderSpeechDb;
  if (typeof db !== "number" || !Number.isFinite(db) || db <= 0.05) return null;
  const others = mergeIntervals(
    speechIntervals
      .filter((iv) => iv.clipId !== clip.id)
      .map((iv) => ({ start: iv.start, end: iv.end })),
  );
  if (!others.length) return null;
  const factor = Math.pow(10, -Math.min(24, db) / 20);
  const terms = others
    .map((iv) => `between(t,${formatNum(iv.start)},${formatNum(iv.end)})`)
    .join("+");
  return `volume='if(gt(${terms},0),${formatNum(factor)},1)':eval=frame`;
}

function buildClipAudioChain(
  inputIdx: number | null,
  label: string,
  clip: Clip,
  trim: ClipTrimWindow,
  effects: NormalizedClipEffects,
  meta: ClipEffects | undefined,
  assetHasAudio: boolean | undefined,
  isImage: boolean,
  audioOnlyTrack: boolean,
  speechIntervals: SpeechSpan[] = [],
): string | null {
  if (inputIdx === null) return null;
  if (effects.muted) return null;
  if (isImage) return null;
  if (assetHasAudio === false) return null;
  if (!audioOnlyTrack && assetHasAudio === undefined) {
    // Video assets without an explicit stream still default to carrying audio.
  }

  const delayMs = Math.round(Math.max(0, clip.startSec) * 1000);
  const atempoFilters = buildAtempoFilters(effects.speed);
  const volumeStr = formatNum(effects.volumeLinear);

  const sourceStartStr = formatNum(trim.sourceStart);
  const sourceDurStr = formatNum(trim.sourceDur);
  const chains: string[] = [
    `[${inputIdx}:a]atrim=start=${sourceStartStr}:duration=${sourceDurStr}`,
    "asetpts=PTS-STARTPTS",
    ...atempoFilters,
    `volume=${volumeStr}`,
  ];

  if (effects.fadeInSec > 0.001) {
    chains.push(`afade=t=in:st=0:d=${formatNum(effects.fadeInSec)}`);
  }
  if (effects.fadeOutSec > 0.001) {
    const fo = Math.max(0, trim.outDur - effects.fadeOutSec);
    chains.push(`afade=t=out:st=${formatNum(fo)}:d=${formatNum(effects.fadeOutSec)}`);
  }

  const targetLufs = meta?.normalizeLufs;
  if (typeof targetLufs === "number" && Number.isFinite(targetLufs)) {
    const i = clamp(targetLufs, -30, -5);
    chains.push(`loudnorm=I=${formatNum(i)}:TP=-1.5:LRA=11`);
  }

  chains.push(`adelay=${delayMs}|${delayMs}`);
  const duck = duckVolumeFilter(clip, meta, speechIntervals);
  if (duck) chains.push(duck);
  chains.push(
    `aresample=${TARGET_AUDIO_SAMPLE_RATE}`,
    `aformat=channel_layouts=stereo[${label}]`,
  );
  return chains.join(",");
}

function buildEncoderAndMuxerArgs(
  format: ExportFormat,
  outputAbs: string,
  opts?: { crf?: number; preset?: string },
): string[] {
  const crf = opts?.crf ?? (format === "webm" ? 32 : 23);
  const preset = opts?.preset ?? "veryfast";
  switch (format) {
    case "webm":
      return [
        "-c:v",
        "libvpx-vp9",
        "-crf",
        String(crf),
        "-b:v",
        "0",
        "-c:a",
        "libopus",
        "-b:a",
        "128k",
        outputAbs,
      ];
    case "mov":
      return [
        "-c:v",
        "libx264",
        "-preset",
        preset,
        "-crf",
        String(crf),
        "-c:a",
        "aac",
        outputAbs,
      ];
    case "mp4":
    default:
      return [
        "-c:v",
        "libx264",
        "-preset",
        preset,
        "-crf",
        String(crf),
        "-c:a",
        "aac",
        "-movflags",
        "+faststart",
        outputAbs,
      ];
  }
}

/**
 * Multi-track export: black canvas base, overlay video tracks bottom→top,
 * silent audio base + adelay + amix for all audible sources.
 */
export async function buildFfmpegFilterComplexExport(
  project: ProjectState,
  outputAbs: string,
  options?: FfmpegExportOptions,
): Promise<FfmpegExportPlan> {
  const format = options?.format ?? DEFAULT_EXPORT_FORMAT;
  const { width, height, fps } = resolveExportDimensions(project, options);
  const totalDur = computeTimelineDurationSec(project);
  const workDir = options?.workDir;

  const videoTracks = sortVideoTracksBottomToTop(project.tracks);
  const hasVideo =
    videoTracks.length > 0 &&
    videoTracks.some((t) => t.clips.some((c) => c.durationSec > 0));
  if (!hasVideo) {
    throw new Error("No clips on V1 to render");
  }

  const assetById = new Map(project.assets.map((a) => [a.id, a]));
  const speechIntervals = collectSpeechIntervals(project, assetById);
  const resolvedInputs: ResolvedInput[] = [];
  const inputIndexByKey = new Map<string, number>();

  async function resolveInputIndex(
    asset: Asset,
    loopDurationSec?: number,
  ): Promise<number> {
    const abs = await assertSafeMediaPathForRender(asset.storagePath);
    const isImage = isImageAsset(asset);
    const dedupKey = isImage
      ? `${process.platform === "win32" ? abs.toLowerCase() : abs}#${formatNum(loopDurationSec ?? 0)}`
      : process.platform === "win32"
        ? abs.toLowerCase()
        : abs;
    const existing = inputIndexByKey.get(dedupKey);
    if (existing !== undefined) {
      return existing;
    }
    const nextIdx = resolvedInputs.length;
    resolvedInputs.push({
      absPath: abs,
      isImage,
      loopDurationSec: isImage ? loopDurationSec : undefined,
    });
    inputIndexByKey.set(dedupKey, nextIdx);
    return nextIdx;
  }

  const filterParts: string[] = [];
  const totalDurStr = formatNum(totalDur);

  filterParts.push(
    `color=c=black:s=${width}x${height}:r=${fps}:d=${totalDurStr},format=yuv420p[base0]`,
  );
  filterParts.push(
    `anullsrc=channel_layout=stereo:sample_rate=${TARGET_AUDIO_SAMPLE_RATE}:duration=${totalDurStr},asetpts=PTS-STARTPTS,aresample=${TARGET_AUDIO_SAMPLE_RATE},aformat=channel_layouts=stereo[amix0]`,
  );

  let baseVideoLabel = "base0";
  let audioInputCount = 1;
  let segCounter = 0;
  const audioLabels: string[] = ["[amix0]"];

  const xfadePairs = new Set<string>();

  for (const track of videoTracks) {
    const trackMuted = track.muted === true;
    const sortedClips = [...track.clips]
      .filter((c) => c.durationSec > 0)
      .sort((a, b) => a.startSec - b.startSec);

    for (let ci = 0; ci < sortedClips.length; ci++) {
      const clip = sortedClips[ci];
      const nextClip = sortedClips[ci + 1];
      const transition =
        nextClip &&
        findTransition(project.transitions, clip.id, nextClip.id);
      const useXfade =
        transition?.type === "crossfade" &&
        transition.durationSec > 0.01 &&
        nextClip &&
        clipsAreAdjacent(clip, nextClip);

      if (useXfade && nextClip) {
        const pairKey = `${clip.id}->${nextClip.id}`;
        if (xfadePairs.has(pairKey)) continue;
        xfadePairs.add(pairKey);

        const assetA = assetById.get(clip.assetId);
        const assetB = assetById.get(nextClip.assetId);
        if (!assetA || !assetB) {
          throw new Error(`Missing asset for xfade pair ${pairKey}`);
        }
        const metaA = project.clipMetadata?.[clip.id];
        const metaB = project.clipMetadata?.[nextClip.id];
        const effectsA = normalizeClipEffects(metaA, trackMuted);
        const effectsB = normalizeClipEffects(metaB, trackMuted);
        const trimA = resolveClipTrimWindow(clip, assetA, effectsA.speed);
        const trimB = resolveClipTrimWindow(nextClip, assetB, effectsB.speed);
        const idxA = await resolveInputIndex(
          assetA,
          isImageAsset(assetA) ? trimA.outDur : undefined,
        );
        const idxB = await resolveInputIndex(
          assetB,
          isImageAsset(assetB) ? trimB.outDur : undefined,
        );

        const segA = `xfva${segCounter++}`;
        const segB = `xfvb${segCounter++}`;
        const builtA = buildClipVideoChain(
          idxA,
          isImageAsset(assetA),
          segA,
          { ...clip, startSec: 0 },
          trimA,
          effectsA,
          metaA,
          width,
          height,
          fps,
          totalDur,
          workDir,
          track.id === "v1",
        );
        const builtB = buildClipVideoChain(
          idxB,
          isImageAsset(assetB),
          segB,
          { ...nextClip, startSec: trimA.outDur - transition.durationSec },
          trimB,
          effectsB,
          metaB,
          width,
          height,
          fps,
          totalDur,
          workDir,
          track.id === "v1",
        );
        filterParts.push(builtA.filter);
        filterParts.push(builtB.filter);

        const xfadeLabel = `xfv${segCounter++}`;
        const offset = Math.max(0, trimA.outDur - transition.durationSec);
        filterParts.push(
          `[${segA}][${segB}]xfade=transition=fade:duration=${formatNum(transition.durationSec)}:offset=${formatNum(offset)}[${xfadeLabel}]`,
        );

        const posLabel = `xfp${segCounter++}`;
        const clipStartStr = formatNum(clip.startSec);
        filterParts.push(
          `[${xfadeLabel}]setpts=PTS-STARTPTS+${clipStartStr}/TB[${posLabel}]`,
        );

        const nextBase = `basev${segCounter++}`;
        filterParts.push(
          `[${baseVideoLabel}][${posLabel}]overlay=${builtA.overlayX}:${builtA.overlayY}:eof_action=pass:shortest=0[${nextBase}]`,
        );
        baseVideoLabel = nextBase;

        const aXfParts = buildCrossfadeAudioChains(
          idxA,
          idxB,
          clip,
          trimA,
          trimB,
          effectsA,
          effectsB,
          metaA,
          metaB,
          assetA,
          assetB,
          transition.durationSec,
          segCounter,
        );
        if (aXfParts) {
          filterParts.push(...aXfParts.filters);
          audioLabels.push(`[${aXfParts.outLabel}]`);
          audioInputCount++;
          segCounter = aXfParts.nextCounter;
        }

        ci++;
        continue;
      }

      const asset = assetById.get(clip.assetId);
      if (!asset) {
        throw new Error(`Missing asset ${clip.assetId}`);
      }
      const meta = project.clipMetadata?.[clip.id];
      const effects = normalizeClipEffects(meta, trackMuted);
      const trim = resolveClipTrimWindow(clip, asset, effects.speed);
      const inputIdx = await resolveInputIndex(
        asset,
        isImageAsset(asset) ? trim.outDur : undefined,
      );
      const isImage = isImageAsset(asset);

      const vLabel = `cv${segCounter++}`;
      const built = buildClipVideoChain(
        inputIdx,
        isImage,
        vLabel,
        clip,
        trim,
        effects,
        meta,
        width,
        height,
        fps,
        totalDur,
        workDir,
        track.id === "v1",
      );
      filterParts.push(built.filter);

      const nextBase = `basev${segCounter++}`;
      filterParts.push(
        `[${baseVideoLabel}][${vLabel}]overlay=${built.overlayX}:${built.overlayY}:eof_action=pass:shortest=0[${nextBase}]`,
      );
      baseVideoLabel = nextBase;

      const aLabel = `ca${segCounter++}`;
      const audioChain = buildClipAudioChain(
        inputIdx,
        aLabel,
        clip,
        trim,
        effects,
        meta,
        asset.hasAudio,
        isImage,
        false,
        speechIntervals,
      );
      if (audioChain) {
        filterParts.push(audioChain);
        audioLabels.push(`[${aLabel}]`);
        audioInputCount++;
      }
    }
  }

  for (const track of sortAudioTracks(project.tracks)) {
    const trackMuted = track.muted === true;
    for (const clip of track.clips) {
      if (clip.durationSec <= 0) continue;
      const asset = assetById.get(clip.assetId);
      if (!asset) continue;
      const meta = project.clipMetadata?.[clip.id];
      const effects = normalizeClipEffects(meta, trackMuted);
      const trim = resolveClipTrimWindow(clip, asset, effects.speed);
      const inputIdx = await resolveInputIndex(
        asset,
        isImageAsset(asset) ? trim.outDur : undefined,
      );
      const aLabel = `aa${segCounter++}`;
      const chain = buildClipAudioChain(
        inputIdx,
        aLabel,
        clip,
        trim,
        effects,
        meta,
        asset.hasAudio ?? true,
        isImageAsset(asset),
        true,
        speechIntervals,
      );
      if (chain) {
        filterParts.push(chain);
        audioLabels.push(`[${aLabel}]`);
        audioInputCount++;
      }
    }
  }

  const outVideoLabel = baseVideoLabel;

  const outAudioLabel = "outa";
  if (audioInputCount === 1) {
    filterParts.push(`[amix0]asetpts=PTS-STARTPTS[${outAudioLabel}]`);
  } else {
    filterParts.push(
      `${audioLabels.join("")}amix=inputs=${audioInputCount}:duration=longest:dropout_transition=0:normalize=0[${outAudioLabel}]`,
    );
  }

  const filterComplex = filterParts.join(";");
  const inputArgs: string[] = [];
  for (const inp of resolvedInputs) {
    if (inp.isImage && inp.loopDurationSec) {
      inputArgs.push(
        "-loop",
        "1",
        "-framerate",
        String(fps),
        "-t",
        formatNum(inp.loopDurationSec),
        "-i",
        inp.absPath,
      );
    } else {
      inputArgs.push("-i", inp.absPath);
    }
  }

  const tail = buildEncoderAndMuxerArgs(format, outputAbs, {
    crf: options?.crf,
    preset: options?.preset,
  });
  const args: string[] = [
    "-y",
    ...inputArgs,
    "-filter_complex",
    filterComplex,
    "-map",
    `[${outVideoLabel}]`,
    "-map",
    `[${outAudioLabel}]`,
    ...tail,
  ];

  return { args };
}

function buildLocalAudioSegment(
  inputIdx: number,
  label: string,
  trim: ClipTrimWindow,
  effects: NormalizedClipEffects,
  meta: ClipEffects | undefined,
): string | null {
  if (effects.muted) return null;
  const atempoFilters = buildAtempoFilters(effects.speed);
  const sourceStartStr = formatNum(trim.sourceStart);
  const sourceDurStr = formatNum(trim.sourceDur);
  const chains: string[] = [
    `[${inputIdx}:a]atrim=start=${sourceStartStr}:duration=${sourceDurStr}`,
    "asetpts=PTS-STARTPTS",
    ...atempoFilters,
    `volume=${formatNum(effects.volumeLinear)}`,
  ];
  if (effects.fadeInSec > 0.001) {
    chains.push(`afade=t=in:st=0:d=${formatNum(effects.fadeInSec)}`);
  }
  if (effects.fadeOutSec > 0.001) {
    const fo = Math.max(0, trim.outDur - effects.fadeOutSec);
    chains.push(`afade=t=out:st=${formatNum(fo)}:d=${formatNum(effects.fadeOutSec)}`);
  }
  const targetLufs = meta?.normalizeLufs;
  if (typeof targetLufs === "number" && Number.isFinite(targetLufs)) {
    const i = clamp(targetLufs, -30, -5);
    chains.push(`loudnorm=I=${formatNum(i)}:TP=-1.5:LRA=11`);
  }
  chains.push(
    `aresample=${TARGET_AUDIO_SAMPLE_RATE}`,
    `aformat=channel_layouts=stereo[${label}]`,
  );
  return chains.join(",");
}

function buildCrossfadeAudioChains(
  idxA: number,
  idxB: number,
  clipA: Clip,
  trimA: ClipTrimWindow,
  trimB: ClipTrimWindow,
  effectsA: NormalizedClipEffects,
  effectsB: NormalizedClipEffects,
  metaA: ClipEffects | undefined,
  metaB: ClipEffects | undefined,
  assetA: Asset,
  assetB: Asset,
  xfadeDur: number,
  counter: number,
): { filters: string[]; outLabel: string; nextCounter: number } | null {
  if (assetA.hasAudio === false && assetB.hasAudio === false) return null;
  if (effectsA.muted && effectsB.muted) return null;

  const segA = `axa${counter++}`;
  const segB = `axb${counter++}`;
  const xfadeOut = `axf${counter++}`;
  const delayed = `axd${counter++}`;

  const chainA = buildLocalAudioSegment(idxA, segA, trimA, effectsA, metaA);
  const chainB = buildLocalAudioSegment(idxB, segB, trimB, effectsB, metaB);
  if (!chainA || !chainB) return null;

  const delayMs = Math.round(Math.max(0, clipA.startSec) * 1000);
  const filters = [
    chainA,
    chainB,
    `[${segA}][${segB}]acrossfade=d=${formatNum(xfadeDur)}:c1=tri:c2=tri[${xfadeOut}]`,
    `[${xfadeOut}]adelay=${delayMs}|${delayMs}[${delayed}]`,
  ];
  return { filters, outLabel: delayed, nextCounter: counter };
}

export const buildFfmpegRenderArgs = buildFfmpegFilterComplexExport;