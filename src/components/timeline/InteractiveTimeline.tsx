"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ProjectState, Track } from "@/lib/project-types";
import { formatTimeHMS } from "@/lib/time-format";
import {
  IconEye,
  IconEyeOff,
  IconMore,
  IconMute,
  IconVolume,
} from "@/components/icons";

export const ASSET_DRAG_MIME = "application/x-video-editor-asset";
export const TRACK_HEADER_WIDTH_PX = 160;

const DRAG_THRESHOLD_PX = 4;
const SNAP_THRESHOLD_PX = 8;
const MIN_CLIP_SEC = 0.1;
const TICK_INTERVAL_CANDIDATES = [
  0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300,
] as const;

function pickRulerTickInterval(pxPerSec: number): number {
  const minLabelSpacingPx = 64;
  for (const step of TICK_INTERVAL_CANDIDATES) {
    if (step * pxPerSec >= minLabelSpacingPx) {
      return step;
    }
  }
  return 300;
}

function formatRulerTick(sec: number): string {
  const safe = Math.max(0, sec);
  const whole = Math.floor(safe);
  const frac = Math.round((safe - whole) * 10);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  const base = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return frac > 0 ? `${base}.${frac}` : base;
}

function collectSnapTargets(
  project: ProjectState,
  playheadSec: number,
  excludeClipId: string | null,
): number[] {
  const set = new Set<number>([0, playheadSec]);
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      if (clip.id === excludeClipId) continue;
      set.add(clip.startSec);
      set.add(clip.startSec + clip.durationSec);
    }
  }
  return [...set];
}

function snapSec(
  sec: number,
  targets: number[],
  pxPerSec: number,
  bypass: boolean,
): { sec: number; snapAt: number | null } {
  if (bypass || !Number.isFinite(sec)) {
    return { sec, snapAt: null };
  }
  const threshold = SNAP_THRESHOLD_PX / pxPerSec;
  let best: number | null = null;
  let bestDist = threshold;
  for (const t of targets) {
    const d = Math.abs(sec - t);
    if (d < bestDist) {
      bestDist = d;
      best = t;
    }
  }
  if (best !== null) return { sec: best, snapAt: best };
  return { sec, snapAt: null };
}

type PendingDragState = {
  clipId: string;
  originTrackId: string;
  originTrackType: Track["type"];
  currentTrackId: string;
  pointerId: number;
  startClientX: number;
  startClientY: number;
  offsetPx: number;
  active: boolean;
};

type TrimDragState = {
  clipId: string;
  edge: "left" | "right";
  pointerId: number;
  originStartSec: number;
  originEndSec: number;
  active: boolean;
};

type InteractiveTimelineProps = {
  project: ProjectState;
  playheadSec?: number;
  pxPerSec: number;
  selectedClipId: string | null;
  selectedTrackId: string | null;
  onSelectClip: (id: string | null) => void;
  onSelectTrack: (id: string) => void;
  onSeek: (sec: number) => void;
  onMoveClip: (clipId: string, newTrackId: string, newStartSec: number) => void;
  onDropAssetOnTrack: (
    assetId: string,
    trackId: string,
    startSec: number,
  ) => void;
  dragAssetId: string | null;
  setDragAssetId: (id: string | null) => void;
  onClipMoveStart?: () => void;
  onClipMoveEnd?: (didMove: boolean) => void;
  onTrimClipStart?: () => void;
  onTrimClip?: (clipId: string, newStartSec: number, newEndSec: number) => void;
  onTrimClipEnd?: (didTrim: boolean) => void;
  onPxPerSecChange?: (px: number) => void;
  onZoomToFit?: () => void;
  onToggleTrackMute?: (trackId: string) => void;
  onToggleTrackHidden?: (trackId: string) => void;
  onDeleteTrack?: (trackId: string) => void;
  onAddTrack?: (type: "video" | "audio") => void;
  onRippleDeleteClip?: (clipId: string) => void;
  onDuplicateClip?: (clipId: string) => void;
};

export function InteractiveTimeline({
  project,
  playheadSec,
  pxPerSec,
  selectedClipId,
  selectedTrackId,
  onSelectClip,
  onSelectTrack,
  onSeek,
  onMoveClip,
  onDropAssetOnTrack,
  dragAssetId,
  setDragAssetId,
  onClipMoveStart,
  onClipMoveEnd,
  onTrimClipStart,
  onTrimClip,
  onTrimClipEnd,
  onPxPerSecChange,
  onZoomToFit,
  onToggleTrackMute,
  onToggleTrackHidden,
  onDeleteTrack,
  onAddTrack,
  onRippleDeleteClip,
  onDuplicateClip,
}: InteractiveTimelineProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const rulerRef = useRef<HTMLDivElement>(null);
  const trackBodyRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const scrubbingPointerIdRef = useRef<number | null>(null);
  const dragStateRef = useRef<PendingDragState | null>(null);
  const trimStateRef = useRef<TrimDragState | null>(null);
  const [activeDragClipId, setActiveDragClipId] = useState<string | null>(null);
  const dragListenerCleanupRef = useRef<(() => void) | null>(null);
  const trimListenerCleanupRef = useRef<(() => void) | null>(null);
  const [snapGuideSec, setSnapGuideSec] = useState<number | null>(null);
  const [trackMenu, setTrackMenu] = useState<{
    trackId: string;
    x: number;
    y: number;
  } | null>(null);
  const trackMenuRef = useRef<HTMLDivElement>(null);
  const [laneViewportPx, setLaneViewportPx] = useState(480);

  const projectRef = useRef(project);
  projectRef.current = project;

  const tracksRef = useRef(project.tracks);
  tracksRef.current = project.tracks;

  const onMoveClipRef = useRef(onMoveClip);
  onMoveClipRef.current = onMoveClip;

  const onClipMoveStartRef = useRef(onClipMoveStart);
  onClipMoveStartRef.current = onClipMoveStart;

  const onClipMoveEndRef = useRef(onClipMoveEnd);
  onClipMoveEndRef.current = onClipMoveEnd;

  const onTrimClipRef = useRef(onTrimClip);
  onTrimClipRef.current = onTrimClip;

  const onTrimClipStartRef = useRef(onTrimClipStart);
  onTrimClipStartRef.current = onTrimClipStart;

  const onTrimClipEndRef = useRef(onTrimClipEnd);
  onTrimClipEndRef.current = onTrimClipEnd;

  const onSelectClipRef = useRef(onSelectClip);
  onSelectClipRef.current = onSelectClip;

  const onSelectTrackRef = useRef(onSelectTrack);
  onSelectTrackRef.current = onSelectTrack;

  const pxPerSecRef = useRef(pxPerSec);
  pxPerSecRef.current = pxPerSec;

  const currentPlayheadSec =
    typeof playheadSec === "number" && Number.isFinite(playheadSec)
      ? Math.max(0, playheadSec)
      : Math.max(0, project.playheadSec);

  const playheadRef = useRef(currentPlayheadSec);
  playheadRef.current = currentPlayheadSec;

  const hitTestTrackId = useCallback(
    (clientY: number, originTrackType: Track["type"], fallbackTrackId: string): string => {
      const tracks = tracksRef.current;
      let anyMatch: string | null = null;
      for (const track of tracks) {
        const el = trackBodyRefs.current.get(track.id);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (clientY >= rect.top && clientY <= rect.bottom) {
          if (track.type === originTrackType) {
            return track.id;
          }
          if (anyMatch === null) {
            anyMatch = track.id;
          }
        }
      }
      return anyMatch ?? fallbackTrackId;
    },
    [],
  );

  const detachDragListeners = useCallback(() => {
    dragListenerCleanupRef.current?.();
    dragListenerCleanupRef.current = null;
  }, []);

  const endClipDrag = useCallback(
    (pointerId: number) => {
      const drag = dragStateRef.current;
      if (!drag || drag.pointerId !== pointerId) return;
      const didMove = drag.active;
      const movedClipId = drag.clipId;
      const movedTrackId = drag.currentTrackId;
      dragStateRef.current = null;
      setActiveDragClipId(null);
      setSnapGuideSec(null);
      detachDragListeners();
      if (didMove) {
        onSelectClipRef.current(movedClipId);
        onSelectTrackRef.current(movedTrackId);
        onClipMoveEndRef.current?.(true);
      }
    },
    [detachDragListeners],
  );

  // Listeners attach inside pointerdown. An effect would run after a fast
  // click's pointerup, leave the drag armed, and the next click would move the clip.
  const attachClipDragListeners = useCallback(
    (pointerId: number) => {
      detachDragListeners();

      const onPointerMove = (e: PointerEvent) => {
        const drag = dragStateRef.current;
        if (!drag || e.pointerId !== drag.pointerId) return;

        if (e.buttons === 0) {
          endClipDrag(e.pointerId);
          return;
        }

        if (!drag.active) {
          const dist = Math.hypot(
            e.clientX - drag.startClientX,
            e.clientY - drag.startClientY,
          );
          if (dist < DRAG_THRESHOLD_PX) return;
          drag.active = true;
          setActiveDragClipId(drag.clipId);
          onClipMoveStartRef.current?.();
        }

        const targetTrackId = hitTestTrackId(
          e.clientY,
          drag.originTrackType,
          drag.currentTrackId,
        );
        const targetTrack = tracksRef.current.find((t) => t.id === targetTrackId);
        if (targetTrack?.locked) return;

        const targetEl =
          trackBodyRefs.current.get(targetTrackId) ??
          trackBodyRefs.current.get(drag.currentTrackId);
        if (!targetEl) return;

        drag.currentTrackId = targetTrackId;
        const rect = targetEl.getBoundingClientRect();
        const x = e.clientX - rect.left + targetEl.scrollLeft - drag.offsetPx;
        const rawStart = Math.max(0, x / pxPerSecRef.current);
        const targets = collectSnapTargets(
          projectRef.current,
          playheadRef.current,
          drag.clipId,
        );
        const { sec: snappedStart, snapAt } = snapSec(
          rawStart,
          targets,
          pxPerSecRef.current,
          e.altKey,
        );
        setSnapGuideSec(snapAt);
        onMoveClipRef.current(drag.clipId, targetTrackId, snappedStart);
      };

      const finishDrag = (e: PointerEvent) => {
        if (e.pointerId !== pointerId) return;
        endClipDrag(e.pointerId);
      };

      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", finishDrag);
      window.addEventListener("pointercancel", finishDrag);
      dragListenerCleanupRef.current = () => {
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", finishDrag);
        window.removeEventListener("pointercancel", finishDrag);
      };
    },
    [detachDragListeners, endClipDrag, hitTestTrackId],
  );

  useEffect(() => detachDragListeners, [detachDragListeners]);

  const detachTrimListeners = useCallback(() => {
    trimListenerCleanupRef.current?.();
    trimListenerCleanupRef.current = null;
  }, []);

  const endClipTrim = useCallback(
    (pointerId: number) => {
      const trim = trimStateRef.current;
      if (!trim || trim.pointerId !== pointerId) return;
      const didTrim = trim.active;
      trimStateRef.current = null;
      setSnapGuideSec(null);
      detachTrimListeners();
      onTrimClipEndRef.current?.(didTrim);
    },
    [detachTrimListeners],
  );

  const attachClipTrimListeners = useCallback(
    (pointerId: number) => {
      detachTrimListeners();

      const onPointerMove = (e: PointerEvent) => {
        const trim = trimStateRef.current;
        if (!trim || e.pointerId !== trim.pointerId) return;
        if (e.buttons === 0) {
          endClipTrim(e.pointerId);
          return;
        }
        if (!trim.active) {
          trim.active = true;
          onTrimClipStartRef.current?.();
        }
        const trackEl = trackBodyRefs.current;
        let body: HTMLDivElement | undefined;
        for (const track of tracksRef.current) {
          if (track.clips.some((c) => c.id === trim.clipId)) {
            body = trackEl.get(track.id);
            break;
          }
        }
        if (!body) return;
        const rect = body.getBoundingClientRect();
        const x = e.clientX - rect.left + body.scrollLeft;
        const sec = x / pxPerSecRef.current;
        const targets = collectSnapTargets(
          projectRef.current,
          playheadRef.current,
          trim.clipId,
        );

        let newStart = trim.originStartSec;
        let newEnd = trim.originEndSec;
        if (trim.edge === "left") {
          const raw = Math.min(sec, trim.originEndSec - MIN_CLIP_SEC);
          const { sec: snapped } = snapSec(
            Math.max(0, raw),
            targets,
            pxPerSecRef.current,
            e.altKey,
          );
          newStart = snapped;
          setSnapGuideSec(
            Math.abs(snapped - raw) < SNAP_THRESHOLD_PX / pxPerSecRef.current
              ? snapped
              : null,
          );
        } else {
          const raw = Math.max(sec, trim.originStartSec + MIN_CLIP_SEC);
          const { sec: snapped, snapAt } = snapSec(
            raw,
            targets,
            pxPerSecRef.current,
            e.altKey,
          );
          newEnd = snapped;
          setSnapGuideSec(snapAt);
        }
        onTrimClipRef.current?.(trim.clipId, newStart, newEnd);
      };

      const finishTrim = (e: PointerEvent) => {
        if (e.pointerId !== pointerId) return;
        endClipTrim(e.pointerId);
      };

      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", finishTrim);
      window.addEventListener("pointercancel", finishTrim);
      trimListenerCleanupRef.current = () => {
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", finishTrim);
        window.removeEventListener("pointercancel", finishTrim);
      };
    },
    [detachTrimListeners, endClipTrim],
  );

  useEffect(() => detachTrimListeners, [detachTrimListeners]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      setLaneViewportPx(Math.max(160, el.clientWidth - TRACK_HEADER_WIDTH_PX));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!trackMenu) return;
    const onDoc = (e: PointerEvent) => {
      if (trackMenuRef.current?.contains(e.target as Node)) return;
      setTrackMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setTrackMenu(null);
    };
    window.addEventListener("pointerdown", onDoc);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDoc);
      window.removeEventListener("keydown", onKey);
    };
  }, [trackMenu]);

  const contentEnd = Math.max(
    0,
    ...project.tracks.flatMap((t) =>
      t.clips.map((c) => c.startSec + c.durationSec),
    ),
  );
  const durationSec = contentEnd > 0 ? contentEnd + 2 : 8;

  const trackBodyWidthPx = Math.max(480, Math.ceil(durationSec * pxPerSec));
  const totalRowWidthPx = TRACK_HEADER_WIDTH_PX + trackBodyWidthPx;

  const tickInterval = useMemo(
    () => pickRulerTickInterval(pxPerSec),
    [pxPerSec],
  );

  const rulerTicks = useMemo(() => {
    const count = Math.floor(durationSec / tickInterval) + 1;
    const list: number[] = [];
    for (let i = 0; i <= count; i++) {
      const t = Math.round(i * tickInterval * 1000) / 1000;
      if (t <= durationSec + 0.001) {
        list.push(t);
      }
    }
    return list;
  }, [durationSec, tickInterval]);

  const seekFromClientX = useCallback(
    (clientX: number, el: HTMLElement) => {
      const rect = el.getBoundingClientRect();
      const x = clientX - rect.left + el.scrollLeft;
      const sec = Math.max(0, Math.min(durationSec, x / pxPerSec));
      onSeek(sec);
    },
    [durationSec, onSeek, pxPerSec],
  );

  const playheadLeftPx = currentPlayheadSec * pxPerSec;
  const snapGuideLeftPx =
    snapGuideSec != null ? snapGuideSec * pxPerSec : null;

  const handleWheel = useCallback(
    (e: React.WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      if (!onPxPerSecChange) return;
      e.preventDefault();
      const step = e.deltaY < 0 ? 1 : -1;
      const next = Math.min(32, Math.max(2, pxPerSec + step));
      onPxPerSecChange(next);
    },
    [onPxPerSecChange, pxPerSec],
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-4 text-sm text-[var(--muted)]">
        <span className="text-[var(--text)]">Snap</span>
        <span title="Hold Alt to bypass magnetic snap">On · Alt bypasses snap</span>
        {onAddTrack && (
          <>
            <button
              type="button"
              className="ui-quiet text-[var(--text)]"
              onClick={() => onAddTrack("video")}
            >
              Add video
            </button>
            <button
              type="button"
              className="ui-quiet text-[var(--text)]"
              onClick={() => onAddTrack("audio")}
            >
              Add audio
            </button>
          </>
        )}
        {onZoomToFit && (
          <button
            type="button"
            className="ui-quiet text-[var(--text)]"
            onClick={onZoomToFit}
          >
            Zoom fit
          </button>
        )}
        {selectedClipId && onDuplicateClip && (
          <button
            type="button"
            className="ui-quiet text-[var(--text)]"
            onClick={() => onDuplicateClip(selectedClipId)}
          >
            Duplicate
          </button>
        )}
        {selectedClipId && onRippleDeleteClip && (
          <button
            type="button"
            className="ui-quiet text-[var(--text)]"
            onClick={() => onRippleDeleteClip(selectedClipId)}
          >
            Ripple delete
          </button>
        )}
      </div>

      <div
        ref={scrollRef}
        className="timeline-scroll overflow-x-auto pb-2"
        onWheel={handleWheel}
      >
        <div
          className="mb-2 flex items-stretch"
          style={{ width: `${totalRowWidthPx}px` }}
        >
          <div className="w-[160px] shrink-0" aria-hidden />
          <div
            ref={rulerRef}
            role="slider"
            tabIndex={0}
            aria-orientation="horizontal"
            aria-label="Timeline scrub"
            aria-valuemin={0}
            aria-valuemax={Math.round(durationSec * 1000)}
            aria-valuenow={Math.round(currentPlayheadSec * 1000)}
            className="relative h-8 flex-1 cursor-pointer select-none touch-none border-b border-[var(--border)] focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-[var(--accent)]"
            onPointerDown={(e) => {
              if (e.pointerType === "mouse" && e.button !== 0) return;
              scrubbingPointerIdRef.current = e.pointerId;
              e.currentTarget.setPointerCapture(e.pointerId);
              seekFromClientX(e.clientX, e.currentTarget);
            }}
            onPointerMove={(e) => {
              if (scrubbingPointerIdRef.current !== e.pointerId) return;
              seekFromClientX(e.clientX, e.currentTarget);
            }}
            onPointerUp={(e) => {
              if (scrubbingPointerIdRef.current === e.pointerId) {
                scrubbingPointerIdRef.current = null;
              }
            }}
            onPointerCancel={(e) => {
              if (scrubbingPointerIdRef.current === e.pointerId) {
                scrubbingPointerIdRef.current = null;
              }
            }}
            onLostPointerCapture={(e) => {
              if (scrubbingPointerIdRef.current === e.pointerId) {
                scrubbingPointerIdRef.current = null;
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowLeft") {
                e.preventDefault();
                onSeek(Math.max(0, currentPlayheadSec - (e.shiftKey ? 5 : 1)));
              } else if (e.key === "ArrowRight") {
                e.preventDefault();
                onSeek(
                  Math.min(
                    durationSec,
                    currentPlayheadSec + (e.shiftKey ? 5 : 1),
                  ),
                );
              }
            }}
          >
            {rulerTicks.map((t) => (
              <div
                key={t}
                className="pointer-events-none absolute top-0 bottom-0"
                style={{ left: `${t * pxPerSec}px` }}
              >
                <div className="h-2.5 w-px bg-[var(--border)]" />
                <span className="absolute top-3 left-1 whitespace-nowrap font-mono text-xs tabular-nums text-[var(--muted)]">
                  {formatRulerTick(t)}
                </span>
              </div>
            ))}
            {snapGuideLeftPx != null && (
              <div
                className="pointer-events-none absolute top-0 bottom-0 z-20 w-px bg-cyan-400/80"
                style={{ left: `${snapGuideLeftPx}px` }}
                aria-hidden
              />
            )}
            <div
              className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-[var(--playhead)]"
              style={{ left: `${playheadLeftPx}px` }}
              aria-hidden
            />
          </div>
        </div>

        {project.tracks.map((track) => (
          <div
            key={track.id}
            role="list"
            className={`mb-1 flex min-h-12 items-stretch rounded-lg py-1 ${
              selectedTrackId === track.id
                ? "bg-[var(--surface-2)]/40 ring-1 ring-inset ring-[var(--accent)]/50"
                : ""
            } ${track.hidden ? "opacity-50" : ""}`}
            style={{ width: `${totalRowWidthPx}px` }}
            onClick={() => onSelectTrack(track.id)}
            onDragOver={(e) => {
              if (track.locked) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = "copy";
            }}
            onDrop={(e) => {
              if (track.locked) return;
              e.preventDefault();
              const aid =
                e.dataTransfer.getData(ASSET_DRAG_MIME) ||
                e.dataTransfer.getData("text/plain") ||
                e.dataTransfer.getData("assetId") ||
                dragAssetId ||
                undefined;
              if (!aid) return;
              const rect = e.currentTarget.querySelector(
                "[data-track-body]",
              ) as HTMLElement | null;
              if (!rect) return;
              const inner = rect.getBoundingClientRect();
              const x = e.clientX - inner.left;
              const raw = Math.max(0, x / pxPerSec);
              const targets = collectSnapTargets(
                project,
                currentPlayheadSec,
                null,
              );
              const { sec: startSec } = snapSec(
                raw,
                targets,
                pxPerSec,
                e.altKey,
              );
              onDropAssetOnTrack(aid, track.id, startSec);
              setDragAssetId(null);
            }}
          >
            <div
              className={`flex w-[160px] shrink-0 items-center gap-0.5 rounded-lg px-1 text-sm font-medium ${
                selectedTrackId === track.id
                  ? "text-[var(--text)]"
                  : "text-[var(--muted)]"
              }`}
              onClick={(e) => e.stopPropagation()}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setTrackMenu({ trackId: track.id, x: e.clientX, y: e.clientY });
              }}
            >
              <span className="min-w-0 flex-1 truncate" title={track.label}>
                {track.label}
              </span>
              {onToggleTrackMute && (
                <button
                  type="button"
                  title={track.muted ? "Unmute track" : "Mute track"}
                  aria-label={track.muted ? "Unmute track" : "Mute track"}
                  aria-pressed={Boolean(track.muted)}
                  className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                    track.muted
                      ? "bg-[var(--surface-2)] text-[var(--text)] ring-1 ring-[var(--border)]"
                      : "text-[var(--text)] hover:bg-[var(--surface-2)]"
                  }`}
                  onClick={() => onToggleTrackMute(track.id)}
                >
                  {track.muted ? <IconMute /> : <IconVolume />}
                </button>
              )}
              {onToggleTrackHidden && track.type === "video" && (
                <button
                  type="button"
                  title={track.hidden ? "Show track" : "Hide track"}
                  aria-label={track.hidden ? "Show track" : "Hide track"}
                  aria-pressed={Boolean(track.hidden)}
                  className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                    track.hidden
                      ? "bg-[var(--surface-2)] text-[var(--text)] ring-1 ring-[var(--border)]"
                      : "text-[var(--text)] hover:bg-[var(--surface-2)]"
                  }`}
                  onClick={() => onToggleTrackHidden(track.id)}
                >
                  {track.hidden ? <IconEyeOff /> : <IconEye />}
                </button>
              )}
              <button
                type="button"
                title="Track menu"
                aria-label={`Track menu for ${track.label}`}
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--text)] hover:bg-[var(--surface-2)]"
                onClick={(e) => {
                  e.stopPropagation();
                  const rect = e.currentTarget.getBoundingClientRect();
                  setTrackMenu({
                    trackId: track.id,
                    x: rect.left,
                    y: rect.bottom + 4,
                  });
                }}
              >
                <IconMore />
              </button>
            </div>
            <div
              data-track-body
              ref={(el) => {
                if (el) trackBodyRefs.current.set(track.id, el);
                else trackBodyRefs.current.delete(track.id);
              }}
              className="relative min-h-12 flex-1 rounded-lg bg-[var(--bg)]"
              onPointerDown={(e) => {
                if ((e.target as HTMLElement).closest("[data-clip]")) return;
                onSelectClip(null);
                seekFromClientX(e.clientX, e.currentTarget);
              }}
            >
              {snapGuideLeftPx != null && (
                <div
                  className="pointer-events-none absolute top-0 bottom-0 z-30 w-px bg-cyan-400/70"
                  style={{ left: `${snapGuideLeftPx}px` }}
                  aria-hidden
                />
              )}
              <div
                className="pointer-events-none absolute top-0 bottom-0 z-10 w-0.5 bg-[var(--playhead)]"
                style={{ left: `${playheadLeftPx}px` }}
                aria-hidden
              />
              {track.clips.length === 0 && (
                <div
                  className="pointer-events-none sticky left-0 z-[1] flex h-12 items-center justify-center text-sm text-[var(--muted)]"
                  style={{ width: laneViewportPx }}
                >
                  Drop media here
                </div>
              )}
              {track.clips.map((clip) => {
                const asset = project.assets.find((a) => a.id === clip.assetId);
                const filmstrip =
                  asset &&
                  (asset.mediaType === "video" || asset.mediaType === "image")
                    ? `/api/media/thumbnail/${asset.id}`
                    : asset?.mediaType === "audio"
                      ? `/api/media/waveform/${asset.id}`
                      : null;
                const clipName = clip.label ?? clip.assetId;
                const left = clip.startSec * pxPerSec;
                const w = Math.max(10, clip.durationSec * pxPerSec);
                const selected = clip.id === selectedClipId;
                const isDragging = clip.id === activeDragClipId;
                return (
                  <button
                    key={clip.id}
                    type="button"
                    tabIndex={0}
                    data-clip
                    aria-pressed={selected}
                    title={`${clipName} — ${formatTimeHMS(clip.startSec)}–${formatTimeHMS(clip.startSec + clip.durationSec)}`}
                    className={`group absolute top-1 bottom-1 overflow-hidden rounded-lg px-2 text-left text-xs leading-snug touch-none transition focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                      isDragging
                        ? "z-20 cursor-grabbing border-[var(--accent)] bg-[var(--surface-2)] opacity-90 ring-2 ring-[var(--accent)]"
                        : selected
                          ? "cursor-grab border-[var(--accent)] bg-[var(--surface-2)] ring-1 ring-[var(--accent)]"
                          : "cursor-grab border-[var(--border)] bg-[var(--surface-2)] hover:border-[var(--muted)]"
                    }`}
                    style={{ left, width: w }}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectClip(clip.id);
                      onSelectTrack(track.id);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        e.stopPropagation();
                        onSelectClip(clip.id);
                        onSelectTrack(track.id);
                      }
                    }}
                    onPointerDown={(e) => {
                      if (track.locked) return;
                      if (e.pointerType === "mouse" && e.button !== 0) return;
                      if ((e.target as HTMLElement).closest("[data-trim-handle]")) {
                        return;
                      }
                      e.stopPropagation();
                      e.currentTarget.focus();
                      e.currentTarget.setPointerCapture(e.pointerId);
                      const rect = e.currentTarget.getBoundingClientRect();
                      dragStateRef.current = {
                        clipId: clip.id,
                        originTrackId: track.id,
                        originTrackType: track.type,
                        currentTrackId: track.id,
                        pointerId: e.pointerId,
                        startClientX: e.clientX,
                        startClientY: e.clientY,
                        offsetPx: e.clientX - rect.left,
                        active: false,
                      };
                      attachClipDragListeners(e.pointerId);
                    }}
                  >
                    {selected && onTrimClip && !track.locked && (
                      <>
                        <span
                          data-trim-handle
                          role="presentation"
                          className="absolute top-0 bottom-0 left-0 z-10 w-1.5 cursor-ew-resize bg-[var(--accent)]/80 opacity-80 hover:opacity-100"
                          onPointerDown={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            trimStateRef.current = {
                              clipId: clip.id,
                              edge: "left",
                              pointerId: e.pointerId,
                              originStartSec: clip.startSec,
                              originEndSec: clip.startSec + clip.durationSec,
                              active: false,
                            };
                            attachClipTrimListeners(e.pointerId);
                          }}
                        />
                        <span
                          data-trim-handle
                          role="presentation"
                          className="absolute top-0 right-0 bottom-0 z-10 w-1.5 cursor-ew-resize bg-[var(--accent)]/80 opacity-80 hover:opacity-100"
                          onPointerDown={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            trimStateRef.current = {
                              clipId: clip.id,
                              edge: "right",
                              pointerId: e.pointerId,
                              originStartSec: clip.startSec,
                              originEndSec: clip.startSec + clip.durationSec,
                              active: false,
                            };
                            attachClipTrimListeners(e.pointerId);
                          }}
                        />
                      </>
                    )}
                    {filmstrip && (
                      // Timeline filmstrip uses the media thumbnail route.
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={filmstrip}
                        alt=""
                        draggable={false}
                        className="pointer-events-none absolute inset-0 h-full w-full object-cover"
                      />
                    )}
                    <span
                      className="relative z-[1] block truncate bg-black/60 px-1 text-[var(--text)]"
                      title={clipName}
                    >
                      {clipName}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      {trackMenu && (
        <div
          ref={trackMenuRef}
          role="menu"
          className="fixed z-50 min-w-44 rounded-xl bg-[var(--surface-2)] p-1 shadow-lg"
          style={{
            left: Math.max(8, Math.min(trackMenu.x, window.innerWidth - 188)),
            top: Math.max(8, Math.min(trackMenu.y, window.innerHeight - 56)),
          }}
        >
          {onDeleteTrack && project.tracks.length > 1 ? (
            <button
              type="button"
              role="menuitem"
              className="w-full rounded-lg px-3 py-2 text-left text-sm text-[var(--text)] hover:bg-[var(--surface)]"
              onClick={() => {
                const id = trackMenu.trackId;
                setTrackMenu(null);
                onDeleteTrack(id);
              }}
            >
              Delete track…
            </button>
          ) : (
            <p className="px-3 py-2 text-sm text-[var(--muted)]">This is the only track</p>
          )}
        </div>
      )}
    </div>
  );
}