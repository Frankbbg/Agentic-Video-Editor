"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  Clip,
  ClipEffects,
  ClipTransform,
  ProjectState,
  TextOverlay,
} from "@/lib/project-types";
import { formatTimeHMS } from "@/lib/time-format";
import { normalizeTextOverlayInput } from "@/lib/timeline-mutations";

type ClipTimingPatch = Partial<
  Pick<Clip, "startSec" | "durationSec" | "sourceStartSec">
>;

type ClipInspectorProps = {
  project: ProjectState;
  clipId: string | null;
  onBeginEdit?: () => void;
  onPreviewMetadata?: (clipId: string, patch: Partial<ClipEffects>) => void;
  onCommitMetadata?: (clipId: string, patch: Partial<ClipEffects>) => void;
  onPreviewClipTiming?: (clipId: string, patch: ClipTimingPatch) => void;
  onCommitClipTiming?: (clipId: string, patch: ClipTimingPatch) => void;
  onChangeMetadata?: (clipId: string, patch: Record<string, unknown>) => void;
};

type LocalDraft = {
  timelineIn: number;
  timelineOut: number;
  durationSec: number;
  sourceStartSec: number;
  speed: number;
  volumeDb: number;
  duckUnderSpeechDb: number;
  muted: boolean;
  normalizeLufs: number | null;
  fadeInSec: number;
  fadeOutSec: number;
  brightness: number;
  contrast: number;
  saturation: number;
  scale: number;
  transformX: number;
  transformY: number;
  rotation: number;
  opacity: number;
  cropTop: number;
  cropBottom: number;
  cropLeft: number;
  cropRight: number;
  text: string;
  x: TextOverlay["x"];
  y: TextOverlay["y"];
  fontSize: number;
  color: string;
  overlayStartSec: number;
  overlayEndSec: number;
};

const TEXT_DEBOUNCE_MS = 400;
const SPEED_PRESETS = [0.25, 0.5, 1, 1.5, 2, 4] as const;

function parseLegacyPosition(
  raw: Record<string, unknown>,
): { x: TextOverlay["x"]; y: TextOverlay["y"] } {
  const pos =
    typeof raw.position === "string" ? raw.position.toLowerCase() : "";

  let x: TextOverlay["x"] = "center";
  if (raw.x === "left" || raw.x === "center" || raw.x === "right") {
    x = raw.x;
  } else if (pos.includes("left")) {
    x = "left";
  } else if (pos.includes("right")) {
    x = "right";
  }

  let y: TextOverlay["y"] = "bottom";
  if (raw.y === "top" || raw.y === "center" || raw.y === "bottom") {
    y = raw.y;
  } else if (pos.includes("top")) {
    y = "top";
  } else if (pos.includes("center") || pos.includes("middle")) {
    y = "center";
  } else if (pos.includes("bottom")) {
    y = "bottom";
  }

  return { x, y };
}

function readTransform(meta: ClipEffects | undefined): ClipTransform {
  return meta?.transform && typeof meta.transform === "object"
    ? meta.transform
    : {};
}

function readDraftFromProject(
  clip: Clip | undefined,
  meta: (ClipEffects & Record<string, unknown>) | undefined,
): LocalDraft {
  const m = meta ?? {};
  const start = clip?.startSec ?? 0;
  const dur = clip?.durationSec ?? 5;
  const transform = readTransform(m);

  const volumeDb =
    typeof m.volumeDb === "number" && Number.isFinite(m.volumeDb)
      ? m.volumeDb
      : 0;
  const duckUnderSpeechDb =
    typeof m.duckUnderSpeechDb === "number" &&
    Number.isFinite(m.duckUnderSpeechDb)
      ? Math.min(24, Math.max(0, m.duckUnderSpeechDb))
      : 0;
  const brightness =
    typeof m.brightness === "number" && Number.isFinite(m.brightness)
      ? m.brightness
      : 0;
  const contrast =
    typeof m.contrast === "number" && Number.isFinite(m.contrast)
      ? m.contrast
      : 1;
  const saturation =
    typeof m.saturation === "number" && Number.isFinite(m.saturation)
      ? m.saturation
      : 1;
  const speed =
    typeof m.speed === "number" && Number.isFinite(m.speed) && m.speed > 0
      ? Math.min(10, Math.max(0.1, m.speed))
      : 1;
  const fadeInSec =
    typeof m.fadeInSec === "number" && Number.isFinite(m.fadeInSec)
      ? Math.max(0, m.fadeInSec)
      : 0;
  const fadeOutSec =
    typeof m.fadeOutSec === "number" && Number.isFinite(m.fadeOutSec)
      ? Math.max(0, m.fadeOutSec)
      : 0;
  const normalizeLufs =
    typeof m.normalizeLufs === "number" && Number.isFinite(m.normalizeLufs)
      ? m.normalizeLufs
      : null;

  const rawOverlay =
    m.textOverlay && typeof m.textOverlay === "object"
      ? (m.textOverlay as Record<string, unknown>)
      : null;

  const { x, y } = rawOverlay
    ? parseLegacyPosition(rawOverlay)
    : { x: "center" as const, y: "bottom" as const };

  const text =
    rawOverlay && typeof rawOverlay.text === "string" ? rawOverlay.text : "";
  const overlayStartSec =
    rawOverlay &&
    typeof rawOverlay.startSec === "number" &&
    Number.isFinite(rawOverlay.startSec)
      ? Math.max(0, rawOverlay.startSec)
      : 0;
  const overlayEndSec =
    rawOverlay &&
    typeof rawOverlay.endSec === "number" &&
    Number.isFinite(rawOverlay.endSec) &&
    rawOverlay.endSec > overlayStartSec
      ? rawOverlay.endSec
      : dur;
  const fontSize =
    rawOverlay &&
    typeof rawOverlay.fontSize === "number" &&
    Number.isFinite(rawOverlay.fontSize)
      ? Math.min(200, Math.max(10, rawOverlay.fontSize))
      : 36;
  const color =
    rawOverlay &&
    typeof rawOverlay.color === "string" &&
    rawOverlay.color.trim()
      ? rawOverlay.color
      : "#ffffff";

  return {
    timelineIn: start,
    timelineOut: start + dur,
    durationSec: dur,
    sourceStartSec: clip?.sourceStartSec ?? 0,
    speed,
    volumeDb,
    duckUnderSpeechDb,
    muted: Boolean(m.muted),
    normalizeLufs,
    fadeInSec,
    fadeOutSec,
    brightness,
    contrast,
    saturation,
    scale:
      typeof transform.scale === "number" && Number.isFinite(transform.scale)
        ? transform.scale
        : 1,
    transformX:
      typeof transform.x === "number" && Number.isFinite(transform.x)
        ? transform.x
        : 0,
    transformY:
      typeof transform.y === "number" && Number.isFinite(transform.y)
        ? transform.y
        : 0,
    rotation:
      typeof transform.rotation === "number" &&
      Number.isFinite(transform.rotation)
        ? transform.rotation
        : 0,
    opacity:
      typeof transform.opacity === "number" &&
      Number.isFinite(transform.opacity)
        ? Math.min(1, Math.max(0, transform.opacity))
        : 1,
    cropTop: transform.cropTop ?? 0,
    cropBottom: transform.cropBottom ?? 0,
    cropLeft: transform.cropLeft ?? 0,
    cropRight: transform.cropRight ?? 0,
    text,
    x,
    y,
    fontSize,
    color,
    overlayStartSec,
    overlayEndSec,
  };
}

function buildTextOverlayPatch(
  draft: LocalDraft,
  clipDurationSec: number,
): TextOverlay | undefined {
  if (!draft.text.trim()) {
    return undefined;
  }
  return normalizeTextOverlayInput(
    {
      text: draft.text,
      startSec: draft.overlayStartSec,
      endSec:
        draft.overlayEndSec > draft.overlayStartSec
          ? draft.overlayEndSec
          : clipDurationSec,
      x: draft.x,
      y: draft.y,
      fontSize: draft.fontSize,
      color: draft.color,
    },
    clipDurationSec,
  );
}

function buildTransformPatch(draft: LocalDraft): ClipTransform {
  return {
    scale: draft.scale,
    x: draft.transformX,
    y: draft.transformY,
    rotation: draft.rotation,
    opacity: draft.opacity,
    cropTop: draft.cropTop,
    cropBottom: draft.cropBottom,
    cropLeft: draft.cropLeft,
    cropRight: draft.cropRight,
  };
}

function buildEffectsPatch(draft: LocalDraft, clipDurationSec: number): Partial<ClipEffects> {
  return {
    speed: draft.speed,
    volumeDb: draft.volumeDb,
    muted: draft.muted,
    duckUnderSpeechDb:
      draft.duckUnderSpeechDb > 0 ? draft.duckUnderSpeechDb : undefined,
    ...(draft.normalizeLufs != null
      ? { normalizeLufs: draft.normalizeLufs }
      : { normalizeLufs: undefined }),
    fadeInSec: draft.fadeInSec > 0 ? draft.fadeInSec : undefined,
    fadeOutSec: draft.fadeOutSec > 0 ? draft.fadeOutSec : undefined,
    brightness: draft.brightness,
    contrast: draft.contrast,
    saturation: draft.saturation,
    textOverlay: buildTextOverlayPatch(draft, clipDurationSec),
    transform: buildTransformPatch(draft),
  };
}

function SectionHeader({
  title,
  onReset,
}: {
  title: string;
  onReset?: () => void;
}) {
  return (
    <div className="mb-4 flex items-center justify-between gap-4">
      <h3 className="text-sm font-medium text-[var(--text)]">{title}</h3>
      {onReset && (
        <button
          type="button"
          className="ui-quiet"
          onClick={onReset}
        >
          Reset
        </button>
      )}
    </div>
  );
}

export const ClipInspector = memo(function ClipInspector({
  project,
  clipId,
  onBeginEdit,
  onPreviewMetadata,
  onCommitMetadata,
  onPreviewClipTiming,
  onCommitClipTiming,
  onChangeMetadata,
}: ClipInspectorProps) {
  const clip = useMemo<Clip | undefined>(() => {
    if (!clipId) return undefined;
    for (const t of project.tracks) {
      const c = t.clips.find((x) => x.id === clipId);
      if (c) return c;
    }
    return undefined;
  }, [project.tracks, clipId]);

  const storedMeta = clipId ? project.clipMetadata?.[clipId] : undefined;
  const clipDurationSec = clip?.durationSec ?? 5;

  const syncedDraft = useMemo(
    () => readDraftFromProject(clip, storedMeta),
    [clip, storedMeta],
  );

  const [draft, setDraft] = useState<LocalDraft>(syncedDraft);
  const draftRef = useRef<LocalDraft>(draft);
  draftRef.current = draft;

  const activeClipIdRef = useRef<string | null>(clipId);
  const gestureActiveRef = useRef(false);
  const sliderDraggingRef = useRef(false);
  const pendingMetaPatchRef = useRef<Partial<ClipEffects> | null>(null);
  const pendingTimingPatchRef = useRef<ClipTimingPatch | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const onBeginEditRef = useRef(onBeginEdit);
  onBeginEditRef.current = onBeginEdit;
  const onPreviewRef = useRef(onPreviewMetadata);
  onPreviewRef.current = onPreviewMetadata;
  const onCommitRef = useRef(onCommitMetadata);
  onCommitRef.current = onCommitMetadata;
  const onPreviewTimingRef = useRef(onPreviewClipTiming);
  onPreviewTimingRef.current = onPreviewClipTiming;
  const onCommitTimingRef = useRef(onCommitClipTiming);
  onCommitTimingRef.current = onCommitClipTiming;
  const onChangeFallbackRef = useRef(onChangeMetadata);
  onChangeFallbackRef.current = onChangeMetadata;

  const clearDebounce = useCallback(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const flushPendingCommit = useCallback(
    (targetClipId?: string | null) => {
      clearDebounce();
      const cid = targetClipId ?? activeClipIdRef.current;
      const metaPatch = pendingMetaPatchRef.current;
      const timingPatch = pendingTimingPatchRef.current;
      pendingMetaPatchRef.current = null;
      pendingTimingPatchRef.current = null;
      gestureActiveRef.current = false;
      sliderDraggingRef.current = false;

      if (!cid) return;

      if (timingPatch && onCommitTimingRef.current) {
        onCommitTimingRef.current(cid, timingPatch);
      }
      if (metaPatch) {
        if (onCommitRef.current) {
          onCommitRef.current(cid, metaPatch);
        } else if (onChangeFallbackRef.current) {
          onChangeFallbackRef.current(cid, metaPatch as Record<string, unknown>);
        }
      }
    },
    [clearDebounce],
  );

  useEffect(() => {
    const prevClipId = activeClipIdRef.current;
    if (
      prevClipId &&
      prevClipId !== clipId &&
      (pendingMetaPatchRef.current || pendingTimingPatchRef.current)
    ) {
      flushPendingCommit(prevClipId);
    }
    activeClipIdRef.current = clipId;
    setDraft(syncedDraft);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clipId, flushPendingCommit]);

  useEffect(() => {
    if (
      !gestureActiveRef.current &&
      !pendingMetaPatchRef.current &&
      !pendingTimingPatchRef.current
    ) {
      setDraft(syncedDraft);
    }
  }, [syncedDraft]);

  useEffect(() => {
    return () => {
      if (
        activeClipIdRef.current &&
        (pendingMetaPatchRef.current || pendingTimingPatchRef.current)
      ) {
        flushPendingCommit(activeClipIdRef.current);
      } else {
        clearDebounce();
      }
    };
  }, [flushPendingCommit, clearDebounce]);

  useEffect(() => {
    const onWinPointerUp = () => {
      if (!sliderDraggingRef.current) return;
      sliderDraggingRef.current = false;
      flushPendingCommit();
    };
    window.addEventListener("pointerup", onWinPointerUp);
    window.addEventListener("pointercancel", onWinPointerUp);
    return () => {
      window.removeEventListener("pointerup", onWinPointerUp);
      window.removeEventListener("pointercancel", onWinPointerUp);
    };
  }, [flushPendingCommit]);

  const beginEditIfNeeded = useCallback(() => {
    if (!gestureActiveRef.current) {
      gestureActiveRef.current = true;
      onBeginEditRef.current?.();
    }
  }, []);

  const previewMetaPatch = useCallback(
    (patch: Partial<ClipEffects>) => {
      const cid = activeClipIdRef.current;
      if (!cid) return;
      beginEditIfNeeded();
      pendingMetaPatchRef.current = {
        ...(pendingMetaPatchRef.current ?? {}),
        ...patch,
      };
      onPreviewRef.current?.(cid, patch);
    },
    [beginEditIfNeeded],
  );

  const previewTimingPatch = useCallback(
    (patch: ClipTimingPatch) => {
      const cid = activeClipIdRef.current;
      if (!cid) return;
      beginEditIfNeeded();
      pendingTimingPatchRef.current = {
        ...(pendingTimingPatchRef.current ?? {}),
        ...patch,
      };
      onPreviewTimingRef.current?.(cid, patch);
    },
    [beginEditIfNeeded],
  );

  const scheduleDebouncedCommit = useCallback(() => {
    clearDebounce();
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null;
      flushPendingCommit();
    }, TEXT_DEBOUNCE_MS);
  }, [clearDebounce, flushPendingCommit]);

  const applyDraftMeta = useCallback(
    (next: LocalDraft) => {
      setDraft(next);
      previewMetaPatch(buildEffectsPatch(next, next.durationSec));
    },
    [previewMetaPatch],
  );

  const handleSliderChange = (
    key: keyof Pick<
      LocalDraft,
      | "volumeDb"
      | "duckUnderSpeechDb"
      | "brightness"
      | "contrast"
      | "saturation"
      | "fadeInSec"
      | "fadeOutSec"
      | "scale"
      | "transformX"
      | "transformY"
      | "rotation"
      | "opacity"
      | "cropTop"
      | "cropBottom"
      | "cropLeft"
      | "cropRight"
    >,
    value: number,
  ) => {
    if (!Number.isFinite(value)) return;
    const next = { ...draftRef.current, [key]: value };
    applyDraftMeta(next);
    if (!sliderDraggingRef.current) {
      scheduleDebouncedCommit();
    }
  };

  const handleOverlayFieldChange = (
    updates: Partial<
      Pick<
        LocalDraft,
        "text" | "x" | "y" | "fontSize" | "color" | "overlayStartSec" | "overlayEndSec"
      >
    >,
    commitImmediately = false,
  ) => {
    const next: LocalDraft = { ...draftRef.current, ...updates };
    applyDraftMeta(next);
    if (commitImmediately) {
      flushPendingCommit();
    } else {
      scheduleDebouncedCommit();
    }
  };

  const commitTimingFromDraft = useCallback(
    (next: LocalDraft, commitNow = false) => {
      const patch: ClipTimingPatch = {
        startSec: next.timelineIn,
        durationSec: Math.max(0.1, next.durationSec),
        sourceStartSec: Math.max(0, next.sourceStartSec),
      };
      setDraft(next);
      previewTimingPatch(patch);
      if (commitNow) flushPendingCommit();
      else scheduleDebouncedCommit();
    },
    [flushPendingCommit, previewTimingPatch, scheduleDebouncedCommit],
  );

  const resetSection = useCallback(
    (keys: (keyof ClipEffects)[]) => {
      if (!clipId) return;
      beginEditIfNeeded();
      const patch: Partial<ClipEffects> = {};
      for (const k of keys) {
        patch[k] = undefined;
      }
      previewMetaPatch(patch);
      flushPendingCommit();
    },
    [beginEditIfNeeded, clipId, flushPendingCommit, previewMetaPatch],
  );

  const resetAllEffects = useCallback(() => {
    if (!clipId) return;
    beginEditIfNeeded();
    previewMetaPatch({
      speed: undefined,
      volumeDb: undefined,
      duckUnderSpeechDb: undefined,
      muted: undefined,
      normalizeLufs: undefined,
      fadeInSec: undefined,
      fadeOutSec: undefined,
      brightness: undefined,
      contrast: undefined,
      saturation: undefined,
      textOverlay: undefined,
      transform: undefined,
    });
    flushPendingCommit();
  }, [beginEditIfNeeded, clipId, flushPendingCommit, previewMetaPatch]);

  if (!clipId) {
    return (
      <p className="text-base text-[var(--muted)]">
        Select a clip on the timeline to edit timing, effects, and overlays.
      </p>
    );
  }

  if (!clip) {
    return <p className="text-base text-red-400">Clip not found.</p>;
  }

  const sliderHandlers = {
    onPointerDown: () => {
      sliderDraggingRef.current = true;
      beginEditIfNeeded();
    },
    onPointerUp: () => {
      sliderDraggingRef.current = false;
      flushPendingCommit();
    },
    onFocus: beginEditIfNeeded,
    onBlur: () => flushPendingCommit(),
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4">
        <p className="truncate text-base" title={clip.label}>
          {clip.label ?? clip.assetId.slice(0, 12)}
        </p>
        <button type="button" className="ui-quiet" onClick={resetAllEffects}>
          Reset all
        </button>
      </div>

      <section className="ui-card">
      <TimingSection
        draft={draft}
        commitTimingFromDraft={commitTimingFromDraft}
        beginEditIfNeeded={beginEditIfNeeded}
        flushPendingCommit={flushPendingCommit}
      />
      </section>

      <section className="ui-card">
      <SpeedSection
        draft={draft}
        applyDraftMeta={applyDraftMeta}
        flushPendingCommit={flushPendingCommit}
        resetSection={resetSection}
        beginEditIfNeeded={beginEditIfNeeded}
      />
      </section>

      <section className="ui-card">
      <div>
        <SectionHeader
          title="Audio"
          onReset={() =>
            resetSection([
              "volumeDb",
              "muted",
              "normalizeLufs",
              "duckUnderSpeechDb",
            ])
          }
        />
        <ButtonRowMuted
          muted={draft.muted}
          onChange={(muted) => {
            beginEditIfNeeded();
            applyDraftMeta({ ...draftRef.current, muted });
            flushPendingCommit();
          }}
        />
        <RangeRow
          id="inspector-volume"
          label="Volume (dB)"
          value={draft.volumeDb}
          display={`${draft.volumeDb} dB`}
          min={-60}
          max={12}
          step={1}
          sliderHandlers={sliderHandlers}
          onChange={(v) => handleSliderChange("volumeDb", v)}
        />
        <RangeRow
          id="inspector-duck"
          label="Duck under speech (dB)"
          value={draft.duckUnderSpeechDb}
          display={
            draft.duckUnderSpeechDb > 0
              ? `-${draft.duckUnderSpeechDb} dB`
              : "off"
          }
          min={0}
          max={24}
          step={1}
          sliderHandlers={sliderHandlers}
          onChange={(v) => handleSliderChange("duckUnderSpeechDb", v)}
        />
        <p className="mt-2 text-xs text-[var(--muted)]">
          Lowers this clip while speech is playing, then returns.
        </p>
        <label className="mt-4 block text-sm text-[var(--muted)]">
          Normalize LUFS target
          <input
            type="number"
            step={0.5}
            className="ui-input mt-2"
            value={draft.normalizeLufs ?? ""}
            placeholder="off"
            onFocus={beginEditIfNeeded}
            onBlur={() => flushPendingCommit()}
            onChange={(e) => {
              const raw = e.target.value.trim();
              const next = {
                ...draftRef.current,
                normalizeLufs: raw === "" ? null : parseFloat(raw),
              };
              applyDraftMeta(next);
              scheduleDebouncedCommit();
            }}
          />
        </label>
      </div>
      </section>

      <section className="ui-card">
      <FadesSection
        draft={draft}
        sliderHandlers={sliderHandlers}
        handleSliderChange={handleSliderChange}
        resetSection={resetSection}
        clipDurationSec={clipDurationSec}
      />
      </section>

      <section className="ui-card">
      <ColorSection
        draft={draft}
        sliderHandlers={sliderHandlers}
        handleSliderChange={handleSliderChange}
        resetSection={resetSection}
      />
      </section>

      <section className="ui-card">
      <TransformSection
        draft={draft}
        sliderHandlers={sliderHandlers}
        handleSliderChange={handleSliderChange}
        resetSection={resetSection}
      />
      </section>

      <section className="ui-card">
      <TextSection
        draft={draft}
        handleOverlayFieldChange={handleOverlayFieldChange}
        beginEditIfNeeded={beginEditIfNeeded}
        flushPendingCommit={flushPendingCommit}
        resetSection={resetSection}
        clipDurationSec={clipDurationSec}
      />
      </section>
    </div>
  );
});

function ButtonRowMuted({
  muted,
  onChange,
}: {
  muted: boolean;
  onChange: (muted: boolean) => void;
}) {
  return (
    <label className="mb-4 flex items-center gap-2 text-sm text-[var(--muted)]">
      <input
        type="checkbox"
        checked={muted}
        onChange={(e) => onChange(e.target.checked)}
        className="accent-[var(--accent)]"
      />
      Mute clip
    </label>
  );
}

function RangeRow({
  id,
  label,
  value,
  display,
  min,
  max,
  step,
  sliderHandlers,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  display: string;
  min: number;
  max: number;
  step: number;
  sliderHandlers: {
    onPointerDown: () => void;
    onPointerUp: () => void;
    onFocus: () => void;
    onBlur: () => void;
  };
  onChange: (v: number) => void;
}) {
  return (
    <>
      <div className="mb-2 flex items-center justify-between text-sm text-[var(--muted)]">
        <label htmlFor={id}>{label}</label>
        <span className="font-mono tabular-nums">{display}</span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        {...sliderHandlers}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="h-9 w-full accent-[var(--accent)]"
      />
    </>
  );
}

function TimingSection({
  draft,
  commitTimingFromDraft,
  beginEditIfNeeded,
  flushPendingCommit,
}: {
  draft: LocalDraft;
  commitTimingFromDraft: (next: LocalDraft, commitNow?: boolean) => void;
  beginEditIfNeeded: () => void;
  flushPendingCommit: () => void;
}) {
  const updateField = (field: keyof LocalDraft, raw: string, commit = false) => {
    const v = parseFloat(raw);
    if (!Number.isFinite(v)) return;
    const next = { ...draft };
    if (field === "timelineIn") {
      const delta = v - next.timelineIn;
      next.timelineIn = Math.max(0, v);
      next.timelineOut = next.timelineOut + delta;
      next.durationSec = Math.max(0.1, next.timelineOut - next.timelineIn);
    } else if (field === "timelineOut") {
      next.timelineOut = Math.max(next.timelineIn + 0.1, v);
      next.durationSec = next.timelineOut - next.timelineIn;
    } else if (field === "durationSec") {
      next.durationSec = Math.max(0.1, v);
      next.timelineOut = next.timelineIn + next.durationSec;
    } else if (field === "sourceStartSec") {
      next.sourceStartSec = Math.max(0, v);
    }
    commitTimingFromDraft(next, commit);
  };

  return (
    <div>
      <SectionHeader title="Timing" />
      <div className="grid grid-cols-2 gap-4 text-sm">
        {(
          [
            ["timelineIn", "In", draft.timelineIn],
            ["timelineOut", "Out", draft.timelineOut],
            ["durationSec", "Duration", draft.durationSec],
            ["sourceStartSec", "Source in", draft.sourceStartSec],
          ] as const
        ).map(([key, label, val]) => (
          <label key={key} className="text-[var(--muted)]">
            {label} (s)
            <input
              type="number"
              step={0.01}
              min={0}
              className="ui-input mt-2"
              value={Number(val.toFixed(3))}
              onFocus={beginEditIfNeeded}
              onBlur={() => flushPendingCommit()}
              onChange={(e) => updateField(key, e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  updateField(key, (e.target as HTMLInputElement).value, true);
                }
              }}
            />
          </label>
        ))}
      </div>
      <p className="mt-1 text-xs text-[var(--muted)]">
        {formatTimeHMS(draft.timelineIn)} → {formatTimeHMS(draft.timelineOut)}
      </p>
    </div>
  );
}

function SpeedSection({
  draft,
  applyDraftMeta,
  flushPendingCommit,
  resetSection,
  beginEditIfNeeded,
}: {
  draft: LocalDraft;
  applyDraftMeta: (next: LocalDraft) => void;
  flushPendingCommit: () => void;
  resetSection: (keys: (keyof ClipEffects)[]) => void;
  beginEditIfNeeded: () => void;
}) {
  return (
    <div>
      <SectionHeader title="Speed" onReset={() => resetSection(["speed"])} />
      <div className="mb-4 grid grid-cols-6 gap-1">
        {SPEED_PRESETS.map((s) => (
          <button
            key={s}
            type="button"
            className={`h-9 rounded-lg text-sm tabular-nums ${
              Math.abs(draft.speed - s) < 0.01
                ? "bg-[var(--surface)] text-[var(--text)] ring-1 ring-[var(--border)]"
                : "text-[var(--muted)] hover:bg-[var(--bg)]"
            }`}
            onClick={() => {
              beginEditIfNeeded();
              applyDraftMeta({ ...draft, speed: s });
              flushPendingCommit();
            }}
          >
            {s}×
          </button>
        ))}
      </div>
      <input
        type="range"
        min={0.1}
        max={4}
        step={0.05}
        value={draft.speed}
        className="h-9 w-full accent-[var(--accent)]"
        onPointerDown={beginEditIfNeeded}
        onPointerUp={flushPendingCommit}
        onChange={(e) => {
          beginEditIfNeeded();
          applyDraftMeta({
            ...draft,
            speed: parseFloat(e.target.value),
          });
        }}
      />
    </div>
  );
}

function FadesSection({
  draft,
  sliderHandlers,
  handleSliderChange,
  resetSection,
  clipDurationSec,
}: {
  draft: LocalDraft;
  sliderHandlers: Parameters<typeof RangeRow>[0]["sliderHandlers"];
  handleSliderChange: (
    key: "fadeInSec" | "fadeOutSec",
    value: number,
  ) => void;
  resetSection: (keys: (keyof ClipEffects)[]) => void;
  clipDurationSec: number;
}) {
  const maxFade = Math.max(0.1, clipDurationSec / 2);
  return (
    <div>
      <SectionHeader
        title="Fades"
        onReset={() => resetSection(["fadeInSec", "fadeOutSec"])}
      />
      <RangeRow
        id="inspector-fade-in"
        label="Fade in (s)"
        value={draft.fadeInSec}
        display={draft.fadeInSec.toFixed(2)}
        min={0}
        max={maxFade}
        step={0.05}
        sliderHandlers={sliderHandlers}
        onChange={(v) => handleSliderChange("fadeInSec", v)}
      />
      <RangeRow
        id="inspector-fade-out"
        label="Fade out (s)"
        value={draft.fadeOutSec}
        display={draft.fadeOutSec.toFixed(2)}
        min={0}
        max={maxFade}
        step={0.05}
        sliderHandlers={sliderHandlers}
        onChange={(v) => handleSliderChange("fadeOutSec", v)}
      />
    </div>
  );
}

function ColorSection({
  draft,
  sliderHandlers,
  handleSliderChange,
  resetSection,
}: {
  draft: LocalDraft;
  sliderHandlers: Parameters<typeof RangeRow>[0]["sliderHandlers"];
  handleSliderChange: (
    key: "brightness" | "contrast" | "saturation",
    value: number,
  ) => void;
  resetSection: (keys: (keyof ClipEffects)[]) => void;
}) {
  return (
    <div>
      <SectionHeader
        title="Color"
        onReset={() =>
          resetSection(["brightness", "contrast", "saturation"])
        }
      />
      <RangeRow
        id="inspector-brightness"
        label="Brightness"
        value={draft.brightness}
        display={draft.brightness.toFixed(2)}
        min={-1}
        max={1}
        step={0.05}
        sliderHandlers={sliderHandlers}
        onChange={(v) => handleSliderChange("brightness", v)}
      />
      <RangeRow
        id="inspector-contrast"
        label="Contrast"
        value={draft.contrast}
        display={draft.contrast.toFixed(2)}
        min={0}
        max={2}
        step={0.05}
        sliderHandlers={sliderHandlers}
        onChange={(v) => handleSliderChange("contrast", v)}
      />
      <RangeRow
        id="inspector-saturation"
        label="Saturation"
        value={draft.saturation}
        display={draft.saturation.toFixed(2)}
        min={0}
        max={3}
        step={0.05}
        sliderHandlers={sliderHandlers}
        onChange={(v) => handleSliderChange("saturation", v)}
      />
    </div>
  );
}

function TransformSection({
  draft,
  sliderHandlers,
  handleSliderChange,
  resetSection,
}: {
  draft: LocalDraft;
  sliderHandlers: Parameters<typeof RangeRow>[0]["sliderHandlers"];
  handleSliderChange: (
    key:
      | "scale"
      | "transformX"
      | "transformY"
      | "rotation"
      | "opacity"
      | "cropTop"
      | "cropBottom"
      | "cropLeft"
      | "cropRight",
    value: number,
  ) => void;
  resetSection: (keys: (keyof ClipEffects)[]) => void;
}) {
  return (
    <div>
      <SectionHeader title="Transform" onReset={() => resetSection(["transform"])} />
      <RangeRow
        id="inspector-scale"
        label="Scale"
        value={draft.scale}
        display={draft.scale.toFixed(2)}
        min={0.1}
        max={3}
        step={0.05}
        sliderHandlers={sliderHandlers}
        onChange={(v) => handleSliderChange("scale", v)}
      />
      <RangeRow
        id="inspector-tx"
        label="X offset"
        value={draft.transformX}
        display={draft.transformX.toFixed(0)}
        min={-500}
        max={500}
        step={1}
        sliderHandlers={sliderHandlers}
        onChange={(v) => handleSliderChange("transformX", v)}
      />
      <RangeRow
        id="inspector-ty"
        label="Y offset"
        value={draft.transformY}
        display={draft.transformY.toFixed(0)}
        min={-500}
        max={500}
        step={1}
        sliderHandlers={sliderHandlers}
        onChange={(v) => handleSliderChange("transformY", v)}
      />
      <RangeRow
        id="inspector-rotation"
        label="Rotation°"
        value={draft.rotation}
        display={draft.rotation.toFixed(0)}
        min={-180}
        max={180}
        step={1}
        sliderHandlers={sliderHandlers}
        onChange={(v) => handleSliderChange("rotation", v)}
      />
      <RangeRow
        id="inspector-opacity"
        label="Opacity"
        value={draft.opacity}
        display={draft.opacity.toFixed(2)}
        min={0}
        max={1}
        step={0.02}
        sliderHandlers={sliderHandlers}
        onChange={(v) => handleSliderChange("opacity", v)}
      />
      <p className="mb-1 mt-2 text-xs text-[var(--muted)]">Crop (0–0.5)</p>
      {(["cropTop", "cropBottom", "cropLeft", "cropRight"] as const).map(
        (key) => (
          <RangeRow
            key={key}
            id={`inspector-${key}`}
            label={key.replace("crop", "")}
            value={draft[key]}
            display={draft[key].toFixed(2)}
            min={0}
            max={0.5}
            step={0.01}
            sliderHandlers={sliderHandlers}
            onChange={(v) => handleSliderChange(key, v)}
          />
        ),
      )}
    </div>
  );
}

function TextSection({
  draft,
  handleOverlayFieldChange,
  beginEditIfNeeded,
  flushPendingCommit,
  resetSection,
  clipDurationSec,
}: {
  draft: LocalDraft;
  handleOverlayFieldChange: (
    updates: Partial<
      Pick<
        LocalDraft,
        | "text"
        | "x"
        | "y"
        | "fontSize"
        | "color"
        | "overlayStartSec"
        | "overlayEndSec"
      >
    >,
    commitImmediately?: boolean,
  ) => void;
  beginEditIfNeeded: () => void;
  flushPendingCommit: () => void;
  resetSection: (keys: (keyof ClipEffects)[]) => void;
  clipDurationSec: number;
}) {
  return (
    <div>
      <SectionHeader title="Text overlay" onReset={() => resetSection(["textOverlay"])} />
      <textarea
        value={draft.text}
        onFocus={beginEditIfNeeded}
        onBlur={() => flushPendingCommit()}
        onChange={(e) => handleOverlayFieldChange({ text: e.target.value })}
        placeholder="Title or caption…"
        rows={2}
        className="ui-input"
      />
      <div className="mt-2 grid grid-cols-2 gap-2">
        <label className="text-sm text-[var(--muted)]">
          Start (s)
          <input
            type="number"
            step={0.05}
            min={0}
            max={clipDurationSec}
            value={Number(draft.overlayStartSec.toFixed(3))}
            className="ui-input mt-2"
            onFocus={beginEditIfNeeded}
            onBlur={() => flushPendingCommit()}
            onChange={(e) =>
              handleOverlayFieldChange({
                overlayStartSec: parseFloat(e.target.value) || 0,
              })
            }
          />
        </label>
        <label className="text-sm text-[var(--muted)]">
          End (s)
          <input
            type="number"
            step={0.05}
            min={0}
            max={clipDurationSec}
            value={Number(draft.overlayEndSec.toFixed(3))}
            className="ui-input mt-2"
            onFocus={beginEditIfNeeded}
            onBlur={() => flushPendingCommit()}
            onChange={(e) =>
              handleOverlayFieldChange({
                overlayEndSec: parseFloat(e.target.value) || clipDurationSec,
              })
            }
          />
        </label>
        <label className="text-sm text-[var(--muted)]">
          Font size
          <input
            type="number"
            min={10}
            max={200}
            value={draft.fontSize}
            className="ui-input mt-2"
            onFocus={beginEditIfNeeded}
            onBlur={() => flushPendingCommit()}
            onChange={(e) =>
              handleOverlayFieldChange({
                fontSize: parseInt(e.target.value, 10) || 36,
              })
            }
          />
        </label>
        <label className="text-sm text-[var(--muted)]">
          Color
          <input
            type="color"
            value={draft.color}
            className="mt-0.5 h-8 w-full cursor-pointer rounded border border-[var(--border)] bg-[var(--bg)]"
            onFocus={beginEditIfNeeded}
            onChange={(e) =>
              handleOverlayFieldChange({ color: e.target.value }, true)
            }
          />
        </label>
        <label className="text-sm text-[var(--muted)]">
          Horizontal
          <select
            value={draft.x}
            onFocus={beginEditIfNeeded}
            onChange={(e) =>
              handleOverlayFieldChange(
                { x: e.target.value as TextOverlay["x"] },
                true,
              )
            }
            className="ui-input mt-2"
          >
            <option value="left">Left</option>
            <option value="center">Center</option>
            <option value="right">Right</option>
          </select>
        </label>
        <label className="text-sm text-[var(--muted)]">
          Vertical
          <select
            value={draft.y}
            onFocus={beginEditIfNeeded}
            onChange={(e) =>
              handleOverlayFieldChange(
                { y: e.target.value as TextOverlay["y"] },
                true,
              )
            }
            className="ui-input mt-2"
          >
            <option value="top">Top</option>
            <option value="center">Center</option>
            <option value="bottom">Bottom</option>
          </select>
        </label>
      </div>
    </div>
  );
}
