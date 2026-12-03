import type {
  Clip,
  ClipEffects,
  ClipTransform,
  ProjectState,
  SubtitleCue,
  TextOverlay,
  Track,
} from "@/lib/project-types";
import { cuesToSrt, parseSrtToCues } from "@/lib/srt-text";

function newId(): string {
  return globalThis.crypto.randomUUID();
}

export function findClipInProject(
  project: ProjectState,
  clipId: string,
): { clip: Clip; track: Track; trackIndex: number; clipIndex: number } | null {
  for (let ti = 0; ti < project.tracks.length; ti++) {
    const track = project.tracks[ti];
    const ci = track.clips.findIndex((c) => c.id === clipId);
    if (ci >= 0) {
      return { clip: track.clips[ci], track, trackIndex: ti, clipIndex: ci };
    }
  }
  return null;
}

export function ensureClipMeta(
  project: ProjectState,
): Record<string, ClipEffects & Record<string, unknown>> {
  if (!project.clipMetadata) project.clipMetadata = {};
  return project.clipMetadata;
}

export function getClipSpeed(project: ProjectState, clipId: string): number {
  const raw = project.clipMetadata?.[clipId]?.speed;
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return 1;
  return Math.min(10, Math.max(0.1, raw));
}

export function addClipToTrack(
  project: ProjectState,
  input: {
    assetId: string;
    trackId: string;
    startSec?: number;
    durationSec?: number;
    sourceStartSec?: number;
    label?: string;
  },
): { ok: true; clipId: string; clip: Clip } | { ok: false; error: string } {
  const asset = project.assets.find((a) => a.id === input.assetId);
  if (!asset) return { ok: false, error: "asset not found" };
  const track = project.tracks.find((t) => t.id === input.trackId);
  if (!track) return { ok: false, error: "track not found" };

  const fallbackDur =
    asset.durationSec != null && asset.durationSec > 0
      ? asset.durationSec
      : asset.mediaType === "image"
        ? 5
        : 10;

  let dur: number;
  if (input.durationSec !== undefined) {
    if (!Number.isFinite(input.durationSec) || input.durationSec <= 0) {
      return { ok: false, error: "durationSec must be a positive number" };
    }
    dur = input.durationSec;
  } else {
    dur = fallbackDur;
  }

  const sourceStartSec =
    input.sourceStartSec != null && Number.isFinite(input.sourceStartSec)
      ? Math.max(0, input.sourceStartSec)
      : 0;

  if (
    asset.mediaType !== "image" &&
    asset.durationSec != null &&
    asset.durationSec > 0 &&
    sourceStartSec >= asset.durationSec
  ) {
    return {
      ok: false,
      error: `sourceStartSec (${sourceStartSec}s) exceeds asset duration (${asset.durationSec}s)`,
    };
  }

  let start: number;
  if (input.startSec != null && Number.isFinite(input.startSec)) {
    start = Math.max(0, input.startSec);
  } else {
    start = track.clips.reduce(
      (max, c) => Math.max(max, c.startSec + c.durationSec),
      0,
    );
  }

  const clip: Clip = {
    id: newId(),
    assetId: input.assetId,
    trackId: input.trackId,
    startSec: start,
    durationSec: dur,
    sourceStartSec,
    label: input.label ?? asset.filename,
  };
  track.clips.push(clip);
  return { ok: true, clipId: clip.id, clip };
}

export function trimClip(
  project: ProjectState,
  input: {
    clipId: string;
    newStartSec: number;
    newEndSec: number;
  },
): { ok: true; clip: Clip } | { ok: false; error: string } {
  const found = findClipInProject(project, input.clipId);
  if (!found) return { ok: false, error: "clip not found" };
  const { clip } = found;

  if (!Number.isFinite(input.newStartSec) || !Number.isFinite(input.newEndSec)) {
    return { ok: false, error: "trim bounds must be finite numbers" };
  }
  if (input.newStartSec < 0) {
    return { ok: false, error: "newStartSec must be >= 0" };
  }
  if (input.newEndSec <= input.newStartSec) {
    return { ok: false, error: "newEndSec must be greater than newStartSec" };
  }

  const speed = getClipSpeed(project, clip.id);
  const deltaStart = input.newStartSec - clip.startSec;
  const currentSourceStart = clip.sourceStartSec ?? 0;
  const nextSourceStart = currentSourceStart + deltaStart * speed;
  if (nextSourceStart < -1e-6) {
    return {
      ok: false,
      error: "Cannot trim earlier than the start of the source media",
    };
  }

  const newDur = input.newEndSec - input.newStartSec;
  const asset = project.assets.find((a) => a.id === clip.assetId);
  if (
    asset &&
    asset.mediaType !== "image" &&
    asset.durationSec != null &&
    asset.durationSec > 0
  ) {
    const neededSourceEnd = Math.max(0, nextSourceStart) + newDur * speed;
    if (neededSourceEnd > asset.durationSec + 0.05) {
      return {
        ok: false,
        error: `Trim end exceeds source asset duration (${asset.durationSec.toFixed(2)}s)`,
      };
    }
  }

  clip.startSec = input.newStartSec;
  clip.durationSec = newDur;
  clip.sourceStartSec = Math.max(0, nextSourceStart);
  return { ok: true, clip };
}

export function splitClipAtPlayhead(
  project: ProjectState,
  clipId: string,
  splitAtSec: number,
):
  | { ok: true; firstClipId: string; secondClipId: string }
  | { ok: false; error: string } {
  const found = findClipInProject(project, clipId);
  if (!found) return { ok: false, error: "clip not found" };
  const track = project.tracks[found.trackIndex];
  const clip = found.clip;
  const abs = splitAtSec;
  if (!Number.isFinite(abs) || abs <= clip.startSec || abs >= clip.startSec + clip.durationSec) {
    return { ok: false, error: "splitAtSec must be strictly inside clip" };
  }
  const firstDur = abs - clip.startSec;
  const secondDur = clip.durationSec - firstDur;
  const speed = getClipSpeed(project, clip.id);
  const firstSourceStart = clip.sourceStartSec ?? 0;
  const secondSourceStart = firstSourceStart + firstDur * speed;

  clip.durationSec = firstDur;
  clip.sourceStartSec = firstSourceStart;

  const second: Clip = {
    id: newId(),
    assetId: clip.assetId,
    trackId: clip.trackId,
    startSec: abs,
    durationSec: secondDur,
    sourceStartSec: secondSourceStart,
    label: clip.label ? `${clip.label} (2)` : undefined,
  };
  track.clips.splice(found.clipIndex + 1, 0, second);

  const meta = ensureClipMeta(project);
  const oldM = meta[clip.id];
  if (oldM) {
    const firstClone = structuredClone(oldM);
    const secondClone = structuredClone(oldM);
    // Do not duplicate edge fades onto the interior cut boundary.
    delete firstClone.fadeOutSec;
    delete secondClone.fadeInSec;
    if (firstClone.textOverlay) {
      firstClone.textOverlay = {
        ...firstClone.textOverlay,
        endSec: Math.min(firstClone.textOverlay.endSec, firstDur),
      };
    }
    if (secondClone.textOverlay) {
      const shiftedStart = Math.max(0, secondClone.textOverlay.startSec - firstDur);
      const shiftedEnd = Math.max(0, secondClone.textOverlay.endSec - firstDur);
      if (shiftedEnd > shiftedStart) {
        secondClone.textOverlay = {
          ...secondClone.textOverlay,
          startSec: shiftedStart,
          endSec: Math.min(secondDur, shiftedEnd),
        };
      } else {
        delete secondClone.textOverlay;
      }
    }
    meta[clip.id] = firstClone;
    meta[second.id] = secondClone;
  }

  return { ok: true, firstClipId: clip.id, secondClipId: second.id };
}

export function moveClip(
  project: ProjectState,
  input: { clipId: string; newTrackId: string; newStartSec: number },
): { ok: true; clip: Clip } | { ok: false; error: string } {
  const found = findClipInProject(project, input.clipId);
  if (!found) return { ok: false, error: "clip not found" };
  if (!input.newTrackId.trim()) return { ok: false, error: "newTrackId is required" };
  const track = project.tracks.find((t) => t.id === input.newTrackId);
  if (!track) return { ok: false, error: "track not found" };
  if (!Number.isFinite(input.newStartSec)) {
    return { ok: false, error: "newStartSec must be finite" };
  }
  const [removed] = project.tracks[found.trackIndex].clips.splice(found.clipIndex, 1);
  removed.trackId = input.newTrackId;
  removed.startSec = Math.max(0, input.newStartSec);
  track.clips.push(removed);
  return { ok: true, clip: removed };
}

export function deleteClip(
  project: ProjectState,
  clipId: string,
): { ok: true } | { ok: false; error: string } {
  for (const t of project.tracks) {
    const i = t.clips.findIndex((c) => c.id === clipId);
    if (i >= 0) {
      t.clips.splice(i, 1);
      const meta = ensureClipMeta(project);
      delete meta[clipId];
      if (project.transitions?.length) {
        project.transitions = project.transitions.filter(
          (tr) => tr.fromClipId !== clipId && tr.toClipId !== clipId,
        );
      }
      return { ok: true };
    }
  }
  return { ok: false, error: "clip not found" };
}

export function rippleDeleteClip(
  project: ProjectState,
  clipId: string,
): { ok: true; shiftedClips: number } | { ok: false; error: string } {
  const found = findClipInProject(project, clipId);
  if (!found) return { ok: false, error: "clip not found" };
  const { clip, track } = found;
  const removedEnd = clip.startSec + clip.durationSec;
  const shift = clip.durationSec;
  deleteClip(project, clipId);
  let shiftedClips = 0;
  for (const other of track.clips) {
    if (other.startSec >= removedEnd - 1e-6) {
      other.startSec = Math.max(0, other.startSec - shift);
      shiftedClips += 1;
    }
  }
  return { ok: true, shiftedClips };
}

export function duplicateClip(
  project: ProjectState,
  clipId: string,
): { ok: true; clipId: string; clip: Clip } | { ok: false; error: string } {
  const found = findClipInProject(project, clipId);
  if (!found) return { ok: false, error: "clip not found" };
  const { clip, track } = found;
  const copy: Clip = {
    ...structuredClone(clip),
    id: newId(),
    startSec: clip.startSec + clip.durationSec,
    label: clip.label ? `${clip.label} (copy)` : undefined,
  };
  track.clips.push(copy);
  const meta = ensureClipMeta(project);
  if (meta[clip.id]) {
    meta[copy.id] = structuredClone(meta[clip.id]);
  }
  return { ok: true, clipId: copy.id, clip: copy };
}

export function addTrackToProject(
  project: ProjectState,
  input: { type: "video" | "audio"; label?: string; id?: string },
): { ok: true; track: Track } | { ok: false; error: string } {
  const prefix = input.type === "video" ? "v" : "a";
  let num = 1;
  while (project.tracks.some((t) => t.id === `${prefix}${num}`)) {
    num += 1;
  }
  const id = input.id?.trim() || `${prefix}${num}`;
  if (project.tracks.some((t) => t.id === id)) {
    return { ok: false, error: `Track "${id}" already exists` };
  }
  const label = input.label?.trim() || `${prefix.toUpperCase()}${num}`;
  const track: Track = { id, type: input.type, label, clips: [] };
  project.tracks.push(track);
  return { ok: true, track };
}

export function deleteTrackFromProject(
  project: ProjectState,
  trackId: string,
): { ok: true; removedClips: number } | { ok: false; error: string } {
  if (project.tracks.length <= 1) {
    return { ok: false, error: "Cannot delete the last remaining track" };
  }
  const idx = project.tracks.findIndex((t) => t.id === trackId);
  if (idx < 0) return { ok: false, error: "track not found" };
  const [removed] = project.tracks.splice(idx, 1);
  const meta = ensureClipMeta(project);
  for (const c of removed.clips) {
    delete meta[c.id];
    if (project.transitions?.length) {
      project.transitions = project.transitions.filter(
        (tr) => tr.fromClipId !== c.id && tr.toClipId !== c.id,
      );
    }
  }
  return { ok: true, removedClips: removed.clips.length };
}

export function normalizeTextOverlayInput(
  input: Partial<TextOverlay> & { text: string },
  fallbackDurationSec: number,
): TextOverlay {
  const x =
    input.x === "left" || input.x === "center" || input.x === "right"
      ? input.x
      : "center";
  const y =
    input.y === "top" || input.y === "center" || input.y === "bottom"
      ? input.y
      : "bottom";
  const startSec = Math.max(0, Number.isFinite(input.startSec) ? (input.startSec as number) : 0);
  const rawEnd = Number.isFinite(input.endSec) ? (input.endSec as number) : fallbackDurationSec;
  const endSec = rawEnd > startSec ? rawEnd : Math.max(startSec + 0.1, fallbackDurationSec);
  return {
    text: input.text,
    startSec,
    endSec,
    x,
    y,
    ...(input.fontSize != null ? { fontSize: input.fontSize } : {}),
    ...(input.color ? { color: input.color } : {}),
  };
}

export function patchClipTransform(
  project: ProjectState,
  clipId: string,
  patch: Partial<ClipTransform>,
): { ok: true; transform: ClipTransform } | { ok: false; error: string } {
  if (!findClipInProject(project, clipId)) return { ok: false, error: "clip not found" };
  const meta = ensureClipMeta(project);
  const m = meta[clipId] ?? {};
  const next: ClipTransform = { ...(m.transform ?? {}), ...patch };
  m.transform = next;
  meta[clipId] = m;
  return { ok: true, transform: next };
}

export type SilenceSpan = { startSec: number; endSec: number };

export type CutSilencesResult =
  | {
      ok: true;
      changed: boolean;
      beforeDurationSec: number;
      afterDurationSec: number;
      removedSec: number;
      clipIds: string[];
      shiftedClips: number;
    }
  | { ok: false; error: string };

type KeepRange = { start: number; end: number };

/**
 * Invert silence ranges inside a source window into the pieces worth keeping.
 * `padSec` pulls each silence edge back so a cut does not eat the first word.
 */
export function keepRangesAfterSilences(
  windowStart: number,
  windowEnd: number,
  silences: SilenceSpan[],
  options?: { padSec?: number; minKeepSec?: number },
): KeepRange[] {
  const pad = options?.padSec ?? 0.05;
  const minKeep = options?.minKeepSec ?? 0.08;
  if (!(windowEnd > windowStart)) return [];

  const cuts = silences
    .map((s) => ({
      start: Math.max(windowStart, s.startSec + pad),
      end: Math.min(windowEnd, s.endSec - pad),
    }))
    .filter((s) => s.end - s.start > 0.02)
    .sort((a, b) => a.start - b.start);

  const merged: KeepRange[] = [];
  for (const cut of cuts) {
    const last = merged[merged.length - 1];
    if (last && cut.start <= last.end) {
      last.end = Math.max(last.end, cut.end);
    } else {
      merged.push({ start: cut.start, end: cut.end });
    }
  }

  const keeps: KeepRange[] = [];
  let cursor = windowStart;
  for (const cut of merged) {
    if (cut.start - cursor >= minKeep) {
      keeps.push({ start: cursor, end: cut.start });
    }
    cursor = Math.max(cursor, cut.end);
  }
  if (windowEnd - cursor >= minKeep) {
    keeps.push({ start: cursor, end: windowEnd });
  }
  return keeps;
}

function overlapLocal(
  localStart: number,
  localEnd: number,
  origSourceStart: number,
  speed: number,
  keepStart: number,
  keepEnd: number,
  newDur: number,
): { startSec: number; endSec: number } | null {
  const sourceA = origSourceStart + localStart * speed;
  const sourceB = origSourceStart + localEnd * speed;
  const os = Math.max(sourceA, keepStart);
  const oe = Math.min(sourceB, keepEnd);
  if (oe - os < 0.05) return null;
  const startSec = Math.max(0, (os - keepStart) / speed);
  const endSec = Math.min(newDur, (oe - keepStart) / speed);
  if (endSec - startSec < 0.05) return null;
  return { startSec, endSec };
}

function sliceMetaForKeep(
  meta: ClipEffects | undefined,
  origSourceStart: number,
  speed: number,
  keepStart: number,
  keepEnd: number,
  newDur: number,
  edge: "first" | "middle" | "last" | "only",
): ClipEffects | undefined {
  if (!meta) return undefined;
  const next: ClipEffects = structuredClone(meta);
  if (edge !== "first" && edge !== "only") delete next.fadeInSec;
  if (edge !== "last" && edge !== "only") delete next.fadeOutSec;

  const rawCues: SubtitleCue[] = next.subtitleCues?.length
    ? next.subtitleCues
    : next.subtitles
      ? parseSrtToCues(next.subtitles)
      : [];
  if (rawCues.length || next.subtitleCues || next.subtitles) {
    const cues: SubtitleCue[] = [];
    for (const cue of rawCues) {
      const mapped = overlapLocal(
        cue.startSec,
        cue.endSec,
        origSourceStart,
        speed,
        keepStart,
        keepEnd,
        newDur,
      );
      if (!mapped || !cue.text.trim()) continue;
      cues.push({ ...cue, startSec: mapped.startSec, endSec: mapped.endSec });
    }
    if (cues.length) {
      next.subtitleCues = cues;
      next.subtitles = cuesToSrt(cues);
    } else {
      delete next.subtitleCues;
      delete next.subtitles;
    }
  }

  if (next.textOverlay) {
    const mapped = overlapLocal(
      next.textOverlay.startSec,
      next.textOverlay.endSec,
      origSourceStart,
      speed,
      keepStart,
      keepEnd,
      newDur,
    );
    if (!mapped) delete next.textOverlay;
    else {
      next.textOverlay = {
        ...next.textOverlay,
        startSec: mapped.startSec,
        endSec: mapped.endSec,
      };
    }
  }

  return next;
}

function writeClipMeta(
  project: ProjectState,
  clipId: string,
  meta: ClipEffects | undefined,
) {
  const store = ensureClipMeta(project);
  if (!meta || Object.keys(meta).length === 0) {
    delete store[clipId];
    return;
  }
  store[clipId] = meta;
}

/**
 * Remove silence ranges from one clip and close the gap on that track.
 * The first remaining piece keeps the original clip id so the selection stays put.
 */
export function cutSilencesFromClip(
  project: ProjectState,
  clipId: string,
  silences: SilenceSpan[],
  options?: { padSec?: number; minKeepSec?: number },
): CutSilencesResult {
  const found = findClipInProject(project, clipId);
  if (!found) return { ok: false, error: "clip not found" };
  const clip = found.clip;
  if (!(clip.durationSec > 0)) {
    return { ok: false, error: "clip has no duration" };
  }

  const speed = getClipSpeed(project, clipId);
  const sourceStart = clip.sourceStartSec ?? 0;
  const sourceEnd = sourceStart + clip.durationSec * speed;
  const keeps = keepRangesAfterSilences(sourceStart, sourceEnd, silences, options);
  if (keeps.length === 0) {
    return {
      ok: false,
      error: "This clip is entirely silence, so it was left in place.",
    };
  }

  const beforeDurationSec = clip.durationSec;
  const planned = keeps.map((keep) => ({
    keep,
    durationSec: (keep.end - keep.start) / speed,
  }));
  const afterDurationSec = planned.reduce((sum, part) => sum + part.durationSec, 0);
  const removedSec = beforeDurationSec - afterDurationSec;
  if (removedSec < 0.05) {
    return {
      ok: true,
      changed: false,
      beforeDurationSec,
      afterDurationSec: beforeDurationSec,
      removedSec: 0,
      clipIds: [clipId],
      shiftedClips: 0,
    };
  }

  const meta = project.clipMetadata?.[clipId];
  const originalEnd = clip.startSec + clip.durationSec;
  const newClips: Clip[] = [];
  let cursor = clip.startSec;
  for (let i = 0; i < planned.length; i++) {
    const part = planned[i];
    const edge =
      planned.length === 1
        ? "only"
        : i === 0
          ? "first"
          : i === planned.length - 1
            ? "last"
            : "middle";
    const id = i === 0 ? clip.id : newId();
    newClips.push({
      id,
      assetId: clip.assetId,
      trackId: clip.trackId,
      startSec: cursor,
      durationSec: part.durationSec,
      sourceStartSec: part.keep.start,
      ...(clip.label ? { label: clip.label } : {}),
    });
    writeClipMeta(
      project,
      id,
      sliceMetaForKeep(
        meta,
        sourceStart,
        speed,
        part.keep.start,
        part.keep.end,
        part.durationSec,
        edge,
      ),
    );
    cursor += part.durationSec;
  }

  const track = found.track;
  const before = track.clips.slice(0, found.clipIndex);
  const after = track.clips.slice(found.clipIndex + 1);
  let shiftedClips = 0;
  for (const later of after) {
    if (later.startSec >= originalEnd - 1e-6) {
      later.startSec = Math.max(0, later.startSec - removedSec);
      shiftedClips += 1;
    }
  }
  track.clips = [...before, ...newClips, ...after];

  if (project.transitions && newClips.length > 1) {
    const lastId = newClips[newClips.length - 1].id;
    for (const transition of project.transitions) {
      if (transition.fromClipId === clipId) transition.fromClipId = lastId;
    }
  }

  return {
    ok: true,
    changed: true,
    beforeDurationSec,
    afterDurationSec,
    removedSec,
    clipIds: newClips.map((c) => c.id),
    shiftedClips,
  };
}
