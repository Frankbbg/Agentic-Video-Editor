import { randomUUID } from "crypto";
import type {
  CaptionStyle,
  ClipEffects,
  ClipTransform,
  MediaType,
  ProjectState,
  SubtitleCue,
} from "@/lib/project-types";
import { resolveMediaFileAbsolutePath } from "@/lib/media-path";
import { serializeCuesToSrt } from "@/render/ffmpeg/srt-writer";
import {
  addClipToTrack,
  addTrackToProject,
  deleteClip as deleteClipMutation,
  deleteTrackFromProject,
  duplicateClip as duplicateClipMutation,
  ensureClipMeta,
  cutSilencesFromClip,
  findClipInProject,
  getClipSpeed,
  moveClip as moveClipMutation,
  normalizeTextOverlayInput,
  patchClipTransform,
  rippleDeleteClip as rippleDeleteClipMutation,
  splitClipAtPlayhead,
  trimClip as trimClipMutation,
} from "@/lib/timeline-mutations";

export function getProjectState(project: ProjectState): unknown {
  return project;
}

export function listAssets(project: ProjectState): unknown {
  return project.assets.map((a) => ({
    id: a.id,
    filename: a.filename,
    mediaType: a.mediaType ?? "video",
    durationSec: a.durationSec ?? null,
    width: a.width ?? null,
    height: a.height ?? null,
    hasAudio: a.hasAudio ?? null,
    fps: a.fps ?? null,
  }));
}

export function inspectAsset(project: ProjectState, assetId: string): unknown {
  const a = project.assets.find((x) => x.id === assetId);
  if (!a) return { error: `Asset not found: ${assetId}` };
  return a;
}

export type ResolvedClipMedia =
  | {
      ok: true;
      clipId: string;
      assetId: string;
      absolutePath: string;
      sourceStartSec: number;
      sourceEndSec: number;
    }
  | { ok: false; error: string };

/** Resolve a timeline clip to its source media file and in-out window on disk. */
export function resolveClipSourceMedia(
  project: ProjectState,
  clipId: string,
): ResolvedClipMedia {
  const found = findClipInProject(project, clipId);
  if (!found) return { ok: false, error: "clip not found" };
  const asset = project.assets.find((a) => a.id === found.clip.assetId);
  if (!asset) return { ok: false, error: "asset not found" };
  let absolutePath: string;
  try {
    absolutePath = resolveMediaFileAbsolutePath(asset.storagePath);
  } catch {
    return { ok: false, error: "asset storagePath is outside managed media" };
  }
  const sourceStartSec = found.clip.sourceStartSec ?? 0;
  const sourceEndSec =
    sourceStartSec + found.clip.durationSec * getClipSpeed(project, clipId);
  return {
    ok: true,
    clipId,
    assetId: asset.id,
    absolutePath,
    sourceStartSec,
    sourceEndSec,
  };
}

export function applySubtitleCues(
  project: ProjectState,
  input: { clipId: string; cues: SubtitleCue[]; captionStyle?: CaptionStyle },
): unknown {
  if (!findClipInProject(project, input.clipId)) return { error: "clip not found" };
  const meta = ensureClipMeta(project);
  const m = meta[input.clipId] ?? {};
  m.subtitleCues = input.cues.map((c) => ({ ...c }));
  m.subtitles = serializeCuesToSrt(m.subtitleCues);
  if (input.captionStyle) m.captionStyle = input.captionStyle;
  meta[input.clipId] = m;
  return { ok: true, cueCount: m.subtitleCues.length, captionStyle: m.captionStyle };
}

export function registerAsset(
  project: ProjectState,
  input: {
    filename: string;
    storagePath: string;
    mediaType?: MediaType;
    durationSec?: number;
    width?: number;
    height?: number;
    hasAudio?: boolean;
    fps?: number;
    audioSampleRate?: number;
    rotation?: number;
  },
): unknown {
  const id = randomUUID();
  project.assets.push({
    id,
    filename: input.filename,
    storagePath: input.storagePath,
    ...(input.mediaType ? { mediaType: input.mediaType } : {}),
    ...(input.durationSec != null ? { durationSec: input.durationSec } : {}),
    ...(input.width != null ? { width: input.width } : {}),
    ...(input.height != null ? { height: input.height } : {}),
    ...(input.hasAudio != null ? { hasAudio: input.hasAudio } : {}),
    ...(input.fps != null ? { fps: input.fps } : {}),
    ...(input.audioSampleRate != null ? { audioSampleRate: input.audioSampleRate } : {}),
    ...(input.rotation != null ? { rotation: input.rotation } : {}),
  });
  return { ok: true, assetId: id };
}

export function addClipToTimeline(
  project: ProjectState,
  input: {
    assetId: string;
    trackId: string;
    startSec?: number;
    durationSec?: number;
    sourceStartSec?: number;
    label?: string;
  },
): unknown {
  const res = addClipToTrack(project, input);
  if (!res.ok) {
    if (res.error === "asset not found") {
      return {
        error: "asset not found",
        hint: "Call list_assets to get valid asset UUIDs. Do not invent IDs.",
      };
    }
    if (res.error === "track not found") {
      return {
        error: "track not found",
        hint: `Known tracks: ${project.tracks.map((t) => t.id).join(", ") || "(none)"}`,
      };
    }
    return { error: res.error };
  }
  return {
    ok: true,
    clipId: res.clipId,
    startSec: res.clip.startSec,
    durationSec: res.clip.durationSec,
    sourceStartSec: res.clip.sourceStartSec ?? 0,
    trackId: res.clip.trackId,
  };
}

export function trimClip(
  project: ProjectState,
  input: { clipId: string; newStartSec: number; newEndSec: number },
): unknown {
  const res = trimClipMutation(project, input);
  if (!res.ok) return { error: res.error };
  return { ok: true, clip: res.clip };
}

export function splitClip(
  project: ProjectState,
  input: { clipId: string; splitAtSec: number },
): unknown {
  const res = splitClipAtPlayhead(project, input.clipId, input.splitAtSec);
  if (!res.ok) return { error: res.error };
  return { ok: true, firstClipId: res.firstClipId, secondClipId: res.secondClipId };
}

export function moveClip(
  project: ProjectState,
  input: { clipId: string; newTrackId: string; newStartSec: number },
): unknown {
  const res = moveClipMutation(project, input);
  if (!res.ok) return { error: res.error };
  return { ok: true, clip: res.clip };
}

export function deleteClip(project: ProjectState, clipId: string): unknown {
  const res = deleteClipMutation(project, clipId);
  if (!res.ok) return { error: res.error };
  return { ok: true };
}

export function rippleDeleteClip(project: ProjectState, clipId: string): unknown {
  const res = rippleDeleteClipMutation(project, clipId);
  if (!res.ok) return { error: res.error };
  return { ok: true, shiftedClips: res.shiftedClips };
}

export function duplicateClip(project: ProjectState, clipId: string): unknown {
  const res = duplicateClipMutation(project, clipId);
  if (!res.ok) return { error: res.error };
  return { ok: true, clipId: res.clipId, clip: res.clip };
}

export function addTrack(
  project: ProjectState,
  input: { type: "video" | "audio"; label?: string },
): unknown {
  const res = addTrackToProject(project, input);
  if (!res.ok) return { error: res.error };
  return { ok: true, track: res.track };
}

export function deleteTrack(project: ProjectState, trackId: string): unknown {
  const res = deleteTrackFromProject(project, trackId);
  if (!res.ok) return { error: res.error };
  return { ok: true, removedClips: res.removedClips };
}

export function renameProject(project: ProjectState, name: string): unknown {
  const clean = name.trim();
  if (!clean) return { error: "Project name cannot be empty" };
  project.name = clean;
  return { ok: true, name: project.name };
}

export function setPlayhead(project: ProjectState, sec: number): unknown {
  if (!Number.isFinite(sec) || sec < 0) return { error: "playheadSec must be >= 0" };
  project.playheadSec = sec;
  return { ok: true, playheadSec: project.playheadSec };
}

export function setSpeed(
  project: ProjectState,
  input: { clipId: string; speed: number },
): unknown {
  if (!findClipInProject(project, input.clipId)) return { error: "clip not found" };
  const meta = ensureClipMeta(project);
  const m = meta[input.clipId] ?? {};
  m.speed = Math.min(4, Math.max(0.25, input.speed));
  meta[input.clipId] = m;
  return { ok: true, speed: m.speed };
}

export function setVolume(
  project: ProjectState,
  input: { clipId: string; volumeDb: number; muted?: boolean },
): unknown {
  if (!findClipInProject(project, input.clipId)) return { error: "clip not found" };
  const meta = ensureClipMeta(project);
  const m = meta[input.clipId] ?? {};
  m.volumeDb = Math.min(12, Math.max(-60, input.volumeDb));
  if (input.muted !== undefined) m.muted = input.muted;
  meta[input.clipId] = m;
  return { ok: true, volumeDb: m.volumeDb, muted: m.muted ?? false };
}

export function setColor(
  project: ProjectState,
  input: {
    clipId: string;
    brightness?: number;
    contrast?: number;
    saturation?: number;
  },
): unknown {
  if (!findClipInProject(project, input.clipId)) return { error: "clip not found" };
  const meta = ensureClipMeta(project);
  const m = meta[input.clipId] ?? {};
  if (input.brightness !== undefined) {
    m.brightness = Math.min(1, Math.max(-1, input.brightness));
  }
  if (input.contrast !== undefined) {
    m.contrast = Math.min(3, Math.max(0, input.contrast));
  }
  if (input.saturation !== undefined) {
    m.saturation = Math.min(3, Math.max(0, input.saturation));
  }
  meta[input.clipId] = m;
  return {
    ok: true,
    brightness: m.brightness ?? 0,
    contrast: m.contrast ?? 1,
    saturation: m.saturation ?? 1,
  };
}

export function setTransform(
  project: ProjectState,
  input: { clipId: string } & Partial<ClipTransform>,
): unknown {
  const { clipId, ...patch } = input;
  const res = patchClipTransform(project, clipId, patch);
  if (!res.ok) return { error: res.error };
  return { ok: true, transform: res.transform };
}

export function clearClipEffect(
  project: ProjectState,
  input: {
    clipId: string;
    effect:
      | "all"
      | "speed"
      | "volume"
      | "color"
      | "fade"
      | "textOverlay"
      | "subtitles"
      | "normalizeLufs"
      | "transform";
  },
): unknown {
  if (!findClipInProject(project, input.clipId)) return { error: "clip not found" };
  const meta = ensureClipMeta(project);
  const m: ClipEffects & Record<string, unknown> = meta[input.clipId] ?? {};
  switch (input.effect) {
    case "all":
      delete meta[input.clipId];
      return { ok: true, cleared: "all" };
    case "speed":
      delete m.speed;
      break;
    case "volume":
      delete m.volumeDb;
      delete m.muted;
      delete m.duckUnderSpeechDb;
      break;
    case "color":
      delete m.brightness;
      delete m.contrast;
      delete m.saturation;
      break;
    case "fade":
      delete m.fadeInSec;
      delete m.fadeOutSec;
      break;
    case "textOverlay":
      delete m.textOverlay;
      break;
    case "subtitles":
      delete m.subtitles;
      delete m.subtitleCues;
      delete m.captionStyle;
      break;
    case "normalizeLufs":
      delete m.normalizeLufs;
      break;
    case "transform":
      delete m.transform;
      break;
  }
  meta[input.clipId] = m;
  return { ok: true, cleared: input.effect };
}

export function addFade(
  project: ProjectState,
  input: {
    clipId: string;
    fadeInSec?: number;
    fadeOutSec?: number;
  },
): unknown {
  if (!findClipInProject(project, input.clipId)) return { error: "clip not found" };
  if (input.fadeInSec == null && input.fadeOutSec == null) {
    return { error: "Provide at least fadeInSec or fadeOutSec" };
  }
  const meta = ensureClipMeta(project);
  const m = meta[input.clipId] ?? {};
  if (input.fadeInSec != null) m.fadeInSec = Math.max(0, input.fadeInSec);
  if (input.fadeOutSec != null) m.fadeOutSec = Math.max(0, input.fadeOutSec);
  meta[input.clipId] = m;
  return { ok: true, fadeInSec: m.fadeInSec ?? 0, fadeOutSec: m.fadeOutSec ?? 0 };
}

export function addTransition(
  project: ProjectState,
  input: {
    fromClipId: string;
    toClipId: string;
    type: "crossfade" | "cut";
    durationSec?: number;
  },
): unknown {
  if (input.fromClipId === input.toClipId) {
    return { error: "fromClipId and toClipId must be distinct clips" };
  }
  const fromFound = findClipInProject(project, input.fromClipId);
  const toFound = findClipInProject(project, input.toClipId);
  if (!fromFound || !toFound) {
    return { error: "Both fromClipId and toClipId must exist on the timeline" };
  }
  if (fromFound.track.id !== toFound.track.id) {
    return { error: "Clips must be on the same track to add a transition" };
  }
  const dur =
    input.type === "cut"
      ? 0
      : Math.min(
          5,
          Math.max(0.1, input.durationSec ?? 0.5),
          fromFound.clip.durationSec / 2,
          toFound.clip.durationSec / 2,
        );
  if (!project.transitions) project.transitions = [];
  const existingIdx = project.transitions.findIndex(
    (t) => t.fromClipId === input.fromClipId && t.toClipId === input.toClipId,
  );
  const transition = {
    id: existingIdx >= 0 ? project.transitions[existingIdx].id : randomUUID(),
    fromClipId: input.fromClipId,
    toClipId: input.toClipId,
    type: input.type,
    durationSec: dur,
  };
  if (existingIdx >= 0) project.transitions[existingIdx] = transition;
  else project.transitions.push(transition);

  return { ok: true, transition };
}

export function addTextOverlay(
  project: ProjectState,
  input: {
    clipId: string;
    text: string;
    startSec: number;
    endSec: number;
    x: "left" | "center" | "right";
    y: "top" | "center" | "bottom";
    fontSize?: number;
    color?: string;
  },
): unknown {
  const found = findClipInProject(project, input.clipId);
  if (!found) return { error: "clip not found" };
  const meta = ensureClipMeta(project);
  const m = meta[input.clipId] ?? {};
  m.textOverlay = normalizeTextOverlayInput(input, found.clip.durationSec);
  meta[input.clipId] = m;
  return { ok: true, textOverlay: m.textOverlay };
}

export function addSubtitles(
  project: ProjectState,
  input: { clipId: string; srtPathOrInline: string },
): unknown {
  if (!findClipInProject(project, input.clipId)) return { error: "clip not found" };
  const meta = ensureClipMeta(project);
  const m = meta[input.clipId] ?? {};
  m.subtitles = input.srtPathOrInline;
  meta[input.clipId] = m;
  return { ok: true };
}

export function normalizeAudio(
  project: ProjectState,
  input: { clipId: string; targetLufs: number },
): unknown {
  if (!findClipInProject(project, input.clipId)) return { error: "clip not found" };
  const meta = ensureClipMeta(project);
  const m = meta[input.clipId] ?? {};
  m.normalizeLufs = Math.min(-5, Math.max(-30, input.targetLufs));
  meta[input.clipId] = m;
  return { ok: true, targetLufs: m.normalizeLufs };
}

export function replaceTimelineAsset(
  project: ProjectState,
  input: { clipId: string; newAssetId: string },
): unknown {
  const found = findClipInProject(project, input.clipId);
  if (!found) return { error: "clip not found" };
  const asset = project.assets.find((a) => a.id === input.newAssetId);
  if (!asset) return { error: "asset not found" };
  found.clip.assetId = input.newAssetId;
  found.clip.sourceStartSec = 0;
  if (
    asset.mediaType !== "image" &&
    asset.durationSec != null &&
    asset.durationSec > 0 &&
    found.clip.durationSec > asset.durationSec
  ) {
    found.clip.durationSec = asset.durationSec;
  }
  return { ok: true, clip: found.clip };
}

export function cutSilences(
  project: ProjectState,
  clipId: string,
  silences: { startSec: number; endSec: number }[],
): unknown {
  const res = cutSilencesFromClip(project, clipId, silences);
  if (!res.ok) return { error: res.error };
  return res;
}

export function setCaptionStyle(
  project: ProjectState,
  input: { clipId: string; style: CaptionStyle },
): unknown {
  if (!findClipInProject(project, input.clipId)) return { error: "clip not found" };
  const meta = ensureClipMeta(project);
  const m = meta[input.clipId] ?? {};
  m.captionStyle = input.style;
  meta[input.clipId] = m;
  return { ok: true, clipId: input.clipId, captionStyle: m.captionStyle };
}

export function setDuck(
  project: ProjectState,
  input: { clipId: string; duckUnderSpeechDb: number },
): unknown {
  if (!findClipInProject(project, input.clipId)) return { error: "clip not found" };
  const meta = ensureClipMeta(project);
  const m = meta[input.clipId] ?? {};
  const db = Math.min(24, Math.max(0, input.duckUnderSpeechDb));
  if (db <= 0) delete m.duckUnderSpeechDb;
  else m.duckUnderSpeechDb = db;
  meta[input.clipId] = m;
  return { ok: true, clipId: input.clipId, duckUnderSpeechDb: db };
}
