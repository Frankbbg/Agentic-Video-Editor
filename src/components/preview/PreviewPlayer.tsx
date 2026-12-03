"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  IconFullscreen,
  IconLoop,
  IconMute,
  IconNextFrame,
  IconPause,
  IconPlay,
  IconPrevFrame,
  IconSplit,
  IconStop,
  IconVolume,
  TransportButton,
} from "@/components/icons";
import type {
  AspectRatioPreset,
  CaptionStyle,
  ClipTransform,
  MediaType,
  SubtitleCue,
  TextOverlay,
} from "@/lib/project-types";
import { parseSrtToCues } from "@/lib/srt-text";
import { formatTimeHMS } from "@/lib/time-format";

export type PreviewClip = {
  id?: string;
  assetId: string;
  startSec: number;
  durationSec: number;
  sourceStartSec?: number;
  speed?: number;
  volumeDb?: number;
  muted?: boolean;
  brightness?: number;
  contrast?: number;
  saturation?: number;
  textOverlay?: TextOverlay;
  trackId?: string;
  mediaType?: MediaType;
  transform?: ClipTransform;
  fadeInSec?: number;
  fadeOutSec?: number;
  subtitles?: string;
  subtitleCues?: SubtitleCue[];
  captionStyle?: CaptionStyle;
  duckUnderSpeechDb?: number;
};

export type SpeechInterval = { startSec: number; endSec: number };

type PreviewAudioClip = PreviewClip;

type PreviewPlayerProps = {
  /** Optional sorted list of clips on the preview track. When provided, the
   *  player treats `currentSec` as a timeline-absolute position and swaps the
   *  underlying <video> source at clip boundaries. */
  clips?: PreviewClip[];
  /** Fallback media URL used when there are no timeline clips (e.g. an
   *  asset-only preview from Media Library). May be null. */
  fallbackMediaUrl?: string | null;
  /** Timeline-absolute playhead in seconds. */
  currentSec: number;
  /** Total timeline duration in seconds (used for the scrub range). */
  durationSec: number;
  playing: boolean;
  onPlayStateChange: (playing: boolean) => void;
  /** Called for explicit user seeks (scrub slider, Stop button, etc.). */
  onSeek: (sec: number) => void;
  /** Called at ~60 FPS during continuous playback; falls back to `onSeek` if omitted. */
  onPlaybackTick?: (sec: number) => void;
  onDurationKnown?: (sec: number) => void;
  /** Optional stacked audio-track clips mixed during preview. */
  audioClips?: PreviewAudioClip[];
  /** Timeline ranges where speech is present, used to duck music. */
  speechIntervals?: SpeechInterval[];
  /** Canvas aspect ratio for the preview frame (defaults to 16:9). */
  aspectRatio?: AspectRatioPreset;
  /** Frames-per-second used for frame-step nudging (default 30). */
  playbackFps?: number;
  /** Split the clip under the playhead. */
  onSplit?: () => void;
  canSplit?: boolean;
  /** Drawn over the video stage only, not the transport row. */
  stageOverlay?: ReactNode;
};

type ResolvedSource =
  | { mode: "clip"; clipKey: string; assetId: string; clip: PreviewClip }
  | { mode: "gap" }
  | { mode: "asset"; url: string }
  | { mode: "empty" };

const DEFAULT_PLAYBACK_FPS = 30;

const gainNodesByMedia = new WeakMap<
  HTMLMediaElement,
  {
    ctx: AudioContext;
    gain: GainNode;
    source: MediaElementAudioSourceNode;
  }
>();

function clipKeyOf(clip: PreviewClip): string {
  return clip.id ?? `${clip.assetId}:${clip.startSec}`;
}

function findActiveClips(
  clips: PreviewClip[] | undefined,
  sec: number,
): PreviewClip[] {
  if (!clips?.length) return [];
  const active = clips.filter(
    (c) => sec >= c.startSec && sec < c.startSec + c.durationSec,
  );
  if (active.length > 0) return active;
  // Hold the outgoing frame when the playhead sits on a clip's out point.
  return clips.filter((c) => {
    const end = c.startSec + c.durationSec;
    return sec > c.startSec && Math.abs(sec - end) <= 0.0005;
  });
}

function assetUrl(assetId: string): string {
  return `/api/media/file/${encodeURIComponent(assetId)}`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clampSpeed(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return 1;
  return Math.min(10, Math.max(0.1, raw));
}

function computeClipSourceOffset(clip: PreviewClip, timelineSec: number): number {
  const speed = clampSpeed(clip.speed);
  const offset =
    (clip.sourceStartSec ?? 0) + (timelineSec - clip.startSec) * speed;
  return Math.max(0, Number.isFinite(offset) ? offset : 0);
}

function clampToMediaDuration(offset: number, mediaDuration: number): number {
  const safe = Math.max(0, Number.isFinite(offset) ? offset : 0);
  if (Number.isFinite(mediaDuration) && mediaDuration > 0) {
    return Math.min(safe, Math.max(0, mediaDuration - 0.01));
  }
  return safe;
}

function findActiveClip(
  clips: PreviewClip[] | undefined,
  sec: number,
): PreviewClip | null {
  const active = findActiveClips(clips, sec);
  return active[0] ?? null;
}

function resolveSource(
  clips: PreviewClip[] | undefined,
  fallbackMediaUrl: string | null | undefined,
  currentSec: number,
): ResolvedSource {
  if (clips && clips.length > 0) {
    const active = findActiveClip(clips, currentSec);
    if (active) {
      const clipKey = clipKeyOf(active);
      return { mode: "clip", clipKey, assetId: active.assetId, clip: active };
    }
    return { mode: "gap" };
  }
  if (fallbackMediaUrl) {
    return { mode: "asset", url: fallbackMediaUrl };
  }
  return { mode: "empty" };
}

function overlayAlignmentClasses(
  x: TextOverlay["x"],
  y: TextOverlay["y"],
): string {
  const horiz =
    x === "left"
      ? "items-start text-left"
      : x === "right"
        ? "items-end text-right"
        : "items-center text-center";
  const vert =
    y === "top"
      ? "justify-start"
      : y === "center"
        ? "justify-center"
        : "justify-end";
  return `${horiz} ${vert}`;
}

function clipVisualOpacity(clip: PreviewClip, localSec: number): number {
  const base = clamp(
    typeof clip.transform?.opacity === "number" ? clip.transform.opacity : 1,
    0,
    1,
  );
  const fadeIn =
    typeof clip.fadeInSec === "number" && clip.fadeInSec > 0
      ? Math.min(1, localSec / clip.fadeInSec)
      : 1;
  const fadeOut =
    typeof clip.fadeOutSec === "number" && clip.fadeOutSec > 0
      ? Math.min(
          1,
          Math.max(0, (clip.durationSec - localSec) / clip.fadeOutSec),
        )
      : 1;
  return base * fadeIn * fadeOut;
}

function clipFilterStyle(clip: PreviewClip): React.CSSProperties | undefined {
  const b =
    typeof clip.brightness === "number" && Number.isFinite(clip.brightness)
      ? Math.max(0, 1 + clip.brightness)
      : 1;
  const c =
    typeof clip.contrast === "number" && Number.isFinite(clip.contrast)
      ? Math.max(0, clip.contrast)
      : 1;
  const s =
    typeof clip.saturation === "number" && Number.isFinite(clip.saturation)
      ? Math.max(0, clip.saturation)
      : 1;
  if (b === 1 && c === 1 && s === 1) return undefined;
  return { filter: `brightness(${b}) contrast(${c}) saturate(${s})` };
}

function clipTransformStyle(clip: PreviewClip): React.CSSProperties {
  const t = clip.transform;
  const scale = typeof t?.scale === "number" ? Math.max(0.05, t.scale) : 1;
  const x = typeof t?.x === "number" ? t.x : 0;
  const y = typeof t?.y === "number" ? t.y : 0;
  const rot = typeof t?.rotation === "number" ? t.rotation : 0;
  return {
    transform: `translate(${x}px, ${y}px) scale(${scale}) rotate(${rot}deg)`,
    transformOrigin: "center center",
  };
}

function clipCues(clip: PreviewClip): SubtitleCue[] {
  if (clip.subtitleCues?.length) return clip.subtitleCues;
  if (clip.subtitles) return parseSrtToCues(clip.subtitles);
  return [];
}

function resolveSubtitleCue(
  clip: PreviewClip,
  timelineSec: number,
): { text: string; style?: CaptionStyle } | null {
  const localSec = timelineSec - clip.startSec;
  for (const cue of clipCues(clip)) {
    if (localSec >= cue.startSec && localSec <= cue.endSec) {
      return { text: cue.text, style: clip.captionStyle };
    }
  }
  return null;
}

function duckedVolumeDb(
  clip: PreviewClip,
  timelineSec: number,
  speech: SpeechInterval[],
): number {
  const base =
    typeof clip.volumeDb === "number" && Number.isFinite(clip.volumeDb)
      ? clip.volumeDb
      : 0;
  const duck = clip.duckUnderSpeechDb;
  if (typeof duck !== "number" || !Number.isFinite(duck) || duck <= 0) return base;
  const talking = speech.some(
    (iv) => timelineSec >= iv.startSec && timelineSec < iv.endSec,
  );
  return talking ? base - duck : base;
}

function captionChrome(style: CaptionStyle | undefined): {
  wrap: string;
  text: string;
} {
  if (style === "bold-center") {
    return {
      wrap: "pointer-events-none absolute inset-0 z-30 flex items-center justify-center px-8 text-center",
      text: "max-w-3xl whitespace-pre-wrap text-3xl font-black text-white drop-shadow-[0_2px_8px_rgba(0,0,0,0.85)]",
    };
  }
  if (style === "outline") {
    return {
      wrap: "pointer-events-none absolute bottom-10 left-0 right-0 z-30 flex justify-center px-6 text-center",
      text: "max-w-3xl whitespace-pre-wrap text-2xl font-bold text-white [text-shadow:-1px_-1px_0_#000,1px_-1px_0_#000,-1px_1px_0_#000,1px_1px_0_#000,0_2px_6px_rgba(0,0,0,0.8)]",
    };
  }
  return {
    wrap: "pointer-events-none absolute bottom-8 left-0 right-0 z-30 flex justify-center px-6",
    text: "max-w-3xl whitespace-pre-wrap rounded bg-black/65 px-3 py-1.5 text-center text-base font-medium text-white shadow",
  };
}

function applyMediaGain(
  el: HTMLMediaElement,
  volumeDb: number,
  muted: boolean,
  masterLinear: number,
) {
  let wired = gainNodesByMedia.get(el);
  if (!wired) {
    const Ctx =
      typeof window !== "undefined"
        ? window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext })
            .webkitAudioContext
        : undefined;
    if (!Ctx) {
      if (muted || volumeDb <= -60) {
        el.muted = true;
      } else {
        el.muted = false;
        el.volume = Math.min(1, Math.max(0, masterLinear));
      }
      return;
    }
    const ctx = new Ctx();
    const source = ctx.createMediaElementSource(el);
    const gain = ctx.createGain();
    source.connect(gain);
    gain.connect(ctx.destination);
    wired = { ctx, gain, source };
    gainNodesByMedia.set(el, wired);
  }
  void wired.ctx.resume();
  if (muted || volumeDb <= -60 || masterLinear <= 0) {
    wired.gain.gain.value = 0;
    el.muted = true;
    return;
  }
  el.muted = false;
  const clipGain = Math.pow(10, volumeDb / 20);
  wired.gain.gain.value = Math.min(2, Math.max(0, clipGain * masterLinear));
}

export function PreviewPlayer({
  clips,
  fallbackMediaUrl,
  currentSec,
  durationSec,
  playing,
  onPlayStateChange,
  onSeek,
  onPlaybackTick,
  onDurationKnown,
  audioClips,
  speechIntervals,
  aspectRatio = "16:9",
  playbackFps = DEFAULT_PLAYBACK_FPS,
  onSplit,
  canSplit = false,
  stageOverlay,
}: PreviewPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const overlayVideoRefs = useRef<Map<string, HTMLVideoElement>>(new Map());
  const audioRefs = useRef<Map<string, HTMLAudioElement>>(new Map());
  const [localDuration, setLocalDuration] = useState(0);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [loopPlayback, setLoopPlayback] = useState(false);
  const [masterMuted, setMasterMuted] = useState(false);
  const [masterVolume, setMasterVolume] = useState(1);

  const rafRef = useRef<number | null>(null);
  const lastRafTimeRef = useRef<number | null>(null);
  const loadedUrlRef = useRef<string | null>(null);
  const lastReportedPlayheadRef = useRef<number>(-1);
  const videoErrorRef = useRef<string | null>(null);
  videoErrorRef.current = videoError;

  const hasTimelineClips = Boolean(clips && clips.length > 0);
  const hasAnyMedia = hasTimelineClips || Boolean(fallbackMediaUrl);

  const source = useMemo(
    () => resolveSource(clips, fallbackMediaUrl ?? null, currentSec),
    [clips, fallbackMediaUrl, currentSec],
  );

  const stackedClips = useMemo(
    () => findActiveClips(clips, currentSec),
    [clips, currentSec],
  );

  const masterLinear = masterMuted ? 0 : masterVolume;

  const maxClipEnd = useMemo(() => {
    if (!clips || clips.length === 0) return 0;
    return clips.reduce((m, c) => Math.max(m, c.startSec + c.durationSec), 0);
  }, [clips]);

  // Timeline clips own the clock. A selected asset can set the range only when the project is empty.
  const timelineEndSec = useMemo(() => {
    const projectEnd = Math.max(0, durationSec, maxClipEnd);
    if (projectEnd > 0) return projectEnd;
    return Math.max(0, localDuration);
  }, [durationSec, maxClipEnd, localDuration]);

  const scrubMaxSec = Math.max(timelineEndSec, 0.001);
  const shownSec = Math.min(Math.max(0, currentSec), timelineEndSec);

  const clipsRef = useRef<PreviewClip[] | undefined>(clips);
  clipsRef.current = clips;

  const currentSecRef = useRef(currentSec);
  currentSecRef.current = currentSec;

  const playingRef = useRef(playing);
  playingRef.current = playing;

  const timelineEndRef = useRef(timelineEndSec);
  timelineEndRef.current = timelineEndSec;

  const fallbackMediaUrlRef = useRef(fallbackMediaUrl ?? null);
  fallbackMediaUrlRef.current = fallbackMediaUrl ?? null;

  const onSeekRef = useRef(onSeek);
  onSeekRef.current = onSeek;

  const onPlaybackTickRef = useRef(onPlaybackTick ?? onSeek);
  onPlaybackTickRef.current = onPlaybackTick ?? onSeek;

  const onPlayStateChangeRef = useRef(onPlayStateChange);
  onPlayStateChangeRef.current = onPlayStateChange;

  const activeClip = source.mode === "clip" ? source.clip : null;
  const activeClipRef = useRef<PreviewClip | null>(activeClip);
  activeClipRef.current = activeClip;

  // Stable identity for active clip/asset so effects NEVER re-run on every frame tick.
  const activeMediaKey =
    source.mode === "clip"
      ? `clip:${source.clipKey}:${source.assetId}`
      : source.mode === "asset"
        ? `asset:${source.url}`
        : "none";

  const activeMediaKeyRef = useRef(activeMediaKey);
  activeMediaKeyRef.current = activeMediaKey;

  const mediaUrl =
    source.mode === "clip"
      ? assetUrl(source.assetId)
      : source.mode === "asset"
        ? source.url
        : null;

  const mediaUrlRef = useRef(mediaUrl);
  mediaUrlRef.current = mediaUrl;

  const computeTargetSourceOffset = useCallback((sec: number): number | null => {
    const clip = activeClipRef.current;
    if (clip) {
      return computeClipSourceOffset(clip, sec);
    }
    if (!clipsRef.current?.length && fallbackMediaUrlRef.current) {
      return Math.max(0, sec);
    }
    return null;
  }, []);

  const syncVideoElementToSec = useCallback(
    (sec: number, force = false) => {
      const v = videoRef.current;
      if (!v || v.readyState < 1) return;
      const rawOffset = computeTargetSourceOffset(sec);
      if (rawOffset === null) return;
      const clamped = clampToMediaDuration(rawOffset, v.duration);
      if (force || Math.abs(v.currentTime - clamped) > 0.08) {
        try {
          v.currentTime = clamped;
        } catch {
          /* ignore if media is not seekable yet */
        }
      }
    },
    [computeTargetSourceOffset],
  );

  // Effect 1: Load/unload <video> src ONLY when mediaUrl actually changes.
  useEffect(() => {
    const v = videoRef.current;
    setVideoError(null);
    if (!v) {
      loadedUrlRef.current = null;
      return;
    }
    if (!mediaUrl) {
      loadedUrlRef.current = null;
      v.pause();
      if (v.hasAttribute("src")) {
        v.removeAttribute("src");
        v.load();
      }
      setLocalDuration(0);
      return;
    }
    if (loadedUrlRef.current !== mediaUrl) {
      loadedUrlRef.current = mediaUrl;
      v.pause();
      v.src = mediaUrl;
      v.load();
    }
  }, [mediaUrl]);

  // Effect 2: Play / pause <video> ONLY when `playing`, `activeMediaKey`, or `mediaUrl` changes.
  // NEVER depends on `currentSec`, so video.play() is not spammed 60x/sec during playback.
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    if (!playing || !mediaUrl || activeMediaKey === "none") {
      v.pause();
      return;
    }
    if (videoErrorRef.current) {
      v.pause();
      return;
    }
    syncVideoElementToSec(currentSecRef.current);
    const playPromise = v.play();
    if (playPromise) {
      void playPromise.catch((err: unknown) => {
        if (err instanceof Error && err.name === "AbortError") return;
        if (!playingRef.current) return;
        onPlayStateChangeRef.current(false);
      });
    }
  }, [playing, activeMediaKey, mediaUrl, syncVideoElementToSec]);

  // Effect 3: Sync video currentTime on deliberate seeks / scrubs (skip ticks we just emitted).
  useEffect(() => {
    if (activeMediaKey === "none") return;
    if (
      playingRef.current &&
      Math.abs(currentSec - lastReportedPlayheadRef.current) < 0.001
    ) {
      return;
    }
    syncVideoElementToSec(currentSec);
  }, [currentSec, activeMediaKey, syncVideoElementToSec]);

  // Effect 4: Apply live playback rate and audio volume/mute without triggering play/pause.
  const activeSpeed = clampSpeed(activeClip?.speed);
  const activeVolumeDb =
    typeof activeClip?.volumeDb === "number" && Number.isFinite(activeClip.volumeDb)
      ? activeClip.volumeDb
      : 0;
  const activeMuted = Boolean(activeClip?.muted);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    try {
      v.playbackRate = activeSpeed;
    } catch {
      /* ignore unsupported playbackRate */
    }
    applyMediaGain(v, activeVolumeDb, activeMuted, masterLinear);
  }, [activeSpeed, activeVolumeDb, activeMuted, activeMediaKey, masterLinear]);

  useEffect(() => {
    const list = audioClips ?? [];
    const speech = speechIntervals ?? [];
    for (const clip of list) {
      const el = audioRefs.current.get(clipKeyOf(clip));
      if (!el) continue;
      const inside =
        currentSec + 0.001 >= clip.startSec &&
        currentSec < clip.startSec + clip.durationSec - 0.001;
      const db = duckedVolumeDb(clip, currentSec, speech);
      applyMediaGain(el, db, Boolean(clip.muted) || !inside, masterLinear);
      if (!inside || clip.muted) {
        if (!el.paused) el.pause();
        continue;
      }
      const offset = clampToMediaDuration(
        computeClipSourceOffset(clip, currentSec),
        el.duration,
      );
      const driftLimit = playing ? 0.25 : 0.08;
      if (el.readyState >= 1 && Math.abs(el.currentTime - offset) > driftLimit) {
        try {
          el.currentTime = offset;
        } catch {
          /* ignore if media is not seekable yet */
        }
      }
      try {
        el.playbackRate = clampSpeed(clip.speed);
      } catch {
        /* ignore unsupported playbackRate */
      }
      if (playing) {
        if (el.paused) void el.play().catch(() => undefined);
      } else if (!el.paused) {
        el.pause();
      }
    }
  }, [audioClips, currentSec, masterLinear, playing, speechIntervals]);

  useEffect(() => {
    const overlays = stackedClips.slice(1);
    for (const clip of overlays) {
      const el = overlayVideoRefs.current.get(clipKeyOf(clip));
      if (!el) continue;
      const off = computeClipSourceOffset(clip, currentSecRef.current);
      try {
        el.currentTime = clampToMediaDuration(off, el.duration);
      } catch {
        /* ignore */
      }
      if (playingRef.current) {
        const spd = clampSpeed(clip.speed);
        try {
          el.playbackRate = spd;
        } catch {
          /* ignore */
        }
        void el.play().catch(() => undefined);
      } else {
        el.pause();
      }
    }
  }, [stackedClips, playing, currentSec]);

  const emitPlaybackPosition = useCallback((nextSec: number) => {
    const clamped = Math.max(0, nextSec);
    lastReportedPlayheadRef.current = clamped;
    currentSecRef.current = clamped;
    onPlaybackTickRef.current(clamped);
  }, []);

  // RAF playback loop: syncs from <video> inside clips and uses wall-clock over gaps.
  const tick = useCallback(
    (now: number) => {
      if (!playingRef.current) return;
      const dtSec =
        lastRafTimeRef.current !== null
          ? Math.min(0.1, Math.max(0, (now - lastRafTimeRef.current) / 1000))
          : 0;
      lastRafTimeRef.current = now;

      const v = videoRef.current;
      const cs = clipsRef.current;
      const cur = currentSecRef.current;
      const endCeiling = timelineEndRef.current;

      if (cs && cs.length > 0) {
        const clip = findActiveClip(cs, cur);
        if (clip) {
          const clipEnd = clip.startSec + clip.durationSec;
          const speed = clampSpeed(clip.speed);
          const sourceStart = clip.sourceStartSec ?? 0;

          let nextTimelinePos: number | null = null;
          if (
            v &&
            !v.paused &&
            !v.ended &&
            !v.seeking &&
            v.readyState >= 2 &&
            !videoErrorRef.current
          ) {
            const fromVideo =
              clip.startSec + Math.max(0, v.currentTime - sourceStart) / speed;
            // Guard against stale video.currentTime right after a clip switch.
            if (Math.abs(fromVideo - cur) < Math.max(0.5, speed * 0.5)) {
              nextTimelinePos = fromVideo;
            }
          } else if (v && v.ended) {
            // Source media ended earlier than clip duration: advance with wall clock.
            nextTimelinePos = cur + dtSec;
          }

          if (nextTimelinePos !== null) {
            if (nextTimelinePos >= clipEnd - 0.015) {
              if (clipEnd >= endCeiling - 0.015) {
                if (loopPlayback) {
                  emitPlaybackPosition(0);
                  return;
                }
                emitPlaybackPosition(endCeiling);
                playingRef.current = false;
                onPlayStateChangeRef.current(false);
                return;
              }
              emitPlaybackPosition(clipEnd);
            } else {
              emitPlaybackPosition(nextTimelinePos);
            }
          }
        } else {
          // Timeline gap (before first clip, between clips, or after last clip):
          // advance cleanly via wall-clock without freezing.
          const candidate = cur + dtSec;
          const nextClip = cs.find(
            (c) => c.startSec > cur + 0.0005 && c.startSec <= candidate,
          );
          if (nextClip) {
            emitPlaybackPosition(nextClip.startSec);
          } else if (candidate >= endCeiling - 0.01) {
            if (loopPlayback) {
              emitPlaybackPosition(0);
              return;
            }
            emitPlaybackPosition(endCeiling);
            playingRef.current = false;
            onPlayStateChangeRef.current(false);
            return;
          } else {
            emitPlaybackPosition(candidate);
          }
        }
      } else if (fallbackMediaUrlRef.current) {
        if (v && !v.paused && !v.ended && v.readyState >= 2) {
          emitPlaybackPosition(v.currentTime);
        } else if (v && v.ended) {
          playingRef.current = false;
          onPlayStateChangeRef.current(false);
          return;
        }
      } else {
        // Empty timeline: advance clock up to timelineEndSec cleanly.
        const candidate = cur + dtSec;
        if (candidate >= endCeiling - 0.01) {
          emitPlaybackPosition(endCeiling);
          playingRef.current = false;
          onPlayStateChangeRef.current(false);
          return;
        }
        emitPlaybackPosition(candidate);
      }

      rafRef.current = requestAnimationFrame(tick);
    },
    [emitPlaybackPosition, loopPlayback],
  );

  useEffect(() => {
    if (playing) {
      lastRafTimeRef.current = performance.now();
      rafRef.current = requestAnimationFrame(tick);
    } else {
      lastRafTimeRef.current = null;
      if (rafRef.current != null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    }
    return () => {
      if (rafRef.current != null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      lastRafTimeRef.current = null;
    };
  }, [playing, tick]);

  const onLoadedMetadata = () => {
    const v = videoRef.current;
    if (!v) return;
    const d = v.duration;
    if (Number.isFinite(d) && d > 0) {
      setLocalDuration(d);
      onDurationKnown?.(d);
    }
    syncVideoElementToSec(currentSecRef.current, true);
  };

  const onCanPlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (
      playingRef.current &&
      v.paused &&
      activeMediaKeyRef.current !== "none" &&
      mediaUrlRef.current &&
      !videoErrorRef.current
    ) {
      syncVideoElementToSec(currentSecRef.current);
      void v.play().catch((err: unknown) => {
        if (err instanceof Error && err.name === "AbortError") return;
        if (!playingRef.current) return;
        onPlayStateChangeRef.current(false);
      });
    }
  };

  const onEnded = () => {
    const cs = clipsRef.current;
    if (!cs || cs.length === 0) {
      playingRef.current = false;
      onPlayStateChangeRef.current(false);
      return;
    }
    const cur = currentSecRef.current;
    const clip = findActiveClip(cs, cur);
    const clipEnd = clip ? clip.startSec + clip.durationSec : cur;
    if (clipEnd >= timelineEndRef.current - 0.015) {
      emitPlaybackPosition(timelineEndRef.current);
      playingRef.current = false;
      onPlayStateChangeRef.current(false);
    } else {
      emitPlaybackPosition(clipEnd);
    }
  };

  const onVideoError = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    // Ignore spurious error events triggered while clearing src attribute.
    if (!mediaUrlRef.current) return;
    const mediaErr = e.currentTarget.error;
    let message: string;
    if (
      mediaErr?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED ||
      mediaErr?.code === MediaError.MEDIA_ERR_DECODE
    ) {
      message =
        "This video format or codec is not supported by browser preview (for example .mkv, .avi, or HEVC). Timeline editing and FFmpeg export will still work.";
    } else if (mediaErr?.code === MediaError.MEDIA_ERR_NETWORK) {
      message =
        "Network error loading preview media. Check that the server is running and try again.";
    } else {
      message =
        "Unable to play this video in browser preview. FFmpeg export may still succeed.";
    }
    setVideoError(message);
    if (playingRef.current) {
      playingRef.current = false;
      onPlayStateChangeRef.current(false);
    }
  };

  const handleTogglePlay = () => {
    if (!playing && currentSecRef.current >= timelineEndRef.current - 0.02) {
      onSeek(0);
    }
    onPlayStateChange(!playing);
  };

  const handleStop = () => {
    // Stop cleanly: cancel RAF, pause <video>, update playing state, and reset playhead to 0.
    playingRef.current = false;
    lastRafTimeRef.current = null;
    if (rafRef.current != null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    const v = videoRef.current;
    if (v) {
      v.pause();
      const clipAtZero = findActiveClip(clipsRef.current, 0);
      if (clipAtZero && mediaUrlRef.current === assetUrl(clipAtZero.assetId)) {
        const target = clampToMediaDuration(
          computeClipSourceOffset(clipAtZero, 0),
          v.duration,
        );
        try {
          v.currentTime = target;
        } catch {
          /* ignore */
        }
      } else if (!clipsRef.current?.length && fallbackMediaUrlRef.current) {
        try {
          v.currentTime = 0;
        } catch {
          /* ignore */
        }
      }
    }
    lastReportedPlayheadRef.current = -1;
    currentSecRef.current = 0;
    onPlayStateChange(false);
    onSeek(0);
  };

  const videoFilterStyle = useMemo<React.CSSProperties | undefined>(() => {
    if (!activeClip) return undefined;
    const b =
      typeof activeClip.brightness === "number" &&
      Number.isFinite(activeClip.brightness)
        ? Math.max(0, 1 + activeClip.brightness)
        : 1;
    const c =
      typeof activeClip.contrast === "number" &&
      Number.isFinite(activeClip.contrast)
        ? Math.max(0, activeClip.contrast)
        : 1;
    const s =
      typeof activeClip.saturation === "number" &&
      Number.isFinite(activeClip.saturation)
        ? Math.max(0, activeClip.saturation)
        : 1;
    if (b === 1 && c === 1 && s === 1) return undefined;
    return {
      filter: `brightness(${b}) contrast(${c}) saturate(${s})`,
    };
  }, [activeClip]);

  const activeTextOverlays = useMemo(() => {
    return stackedClips
      .map((clip) => {
        const ov = clip.textOverlay;
        if (!ov?.text.trim()) return null;
        const localSec = currentSec - clip.startSec;
        if (localSec < ov.startSec || localSec > ov.endSec) return null;
        return { clip, ov };
      })
      .filter(Boolean) as { clip: PreviewClip; ov: TextOverlay }[];
  }, [stackedClips, currentSec]);

  const activeSubtitle = useMemo(() => {
    for (let i = stackedClips.length - 1; i >= 0; i--) {
      const cue = resolveSubtitleCue(stackedClips[i], currentSec);
      if (cue) return cue;
    }
    return null;
  }, [stackedClips, currentSec]);

  const frameStep = useCallback(
    (direction: -1 | 1) => {
      const step = 1 / Math.max(1, playbackFps);
      const next = Math.max(
        0,
        Math.min(timelineEndRef.current, currentSecRef.current + direction * step),
      );
      onSeekRef.current(next);
    },
    [playbackFps],
  );

  const toggleFullscreen = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
      return;
    }
    void el.requestFullscreen?.();
  }, []);

  const stopRef = useRef(handleStop);
  stopRef.current = handleStop;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const tag = t?.tagName;
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        t?.isContentEditable
      ) {
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === ".") {
        e.preventDefault();
        stopRef.current();
      } else if (!e.shiftKey && (e.key === "m" || e.key === "M")) {
        e.preventDefault();
        setMasterMuted((v) => !v);
      } else if (e.shiftKey && (e.key === "l" || e.key === "L")) {
        e.preventDefault();
        setLoopPlayback((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col bg-black">
      <div
        ref={containerRef}
        data-aspect={aspectRatio}
        className="relative min-h-0 w-full flex-1 overflow-hidden bg-black"
      >
        {stackedClips.map((clip, index) => {
          if (index === 0) return null;
          const localSec = currentSec - clip.startSec;
          const isImage = clip.mediaType === "image";
          const url = assetUrl(clip.assetId);
          const style: React.CSSProperties = {
            zIndex: index + 1,
            opacity: clipVisualOpacity(clip, localSec),
            ...clipTransformStyle(clip),
            ...clipFilterStyle(clip),
          };
          if (isImage) {
            return (
              // Timeline image stills use direct media URLs (not static imports).
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={clipKeyOf(clip)}
                src={url}
                alt=""
                className="pointer-events-none absolute inset-0 h-full w-full object-contain"
                style={style}
              />
            );
          }
          return (
            <video
              key={clipKeyOf(clip)}
              ref={(node) => {
                const key = clipKeyOf(clip);
                if (node) overlayVideoRefs.current.set(key, node);
                else overlayVideoRefs.current.delete(key);
              }}
              className="pointer-events-none absolute inset-0 h-full w-full object-contain"
              style={style}
              src={url}
              playsInline
              muted
            />
          );
        })}
        <video
          ref={videoRef}
          className={`absolute inset-0 z-[1] h-full w-full object-contain ${
            source.mode === "clip" || source.mode === "asset"
              ? "block"
              : "hidden"
          }`}
          style={{
            ...videoFilterStyle,
            ...(activeClip
              ? {
                  opacity: clipVisualOpacity(
                    activeClip,
                    currentSec - activeClip.startSec,
                  ),
                  ...clipTransformStyle(activeClip),
                }
              : undefined),
          }}
          playsInline
          onLoadedMetadata={onLoadedMetadata}
          onCanPlay={onCanPlay}
          onEnded={onEnded}
          onError={onVideoError}
        />

        {source.mode === "empty" && (
          <div className="absolute inset-0 flex items-center justify-center px-6 text-center text-sm text-[var(--muted)]">
            Select media or a timeline clip to preview
          </div>
        )}

        {activeTextOverlays.map(({ clip, ov }) => (
          <div
            key={`${clipKeyOf(clip)}-txt`}
            className={`pointer-events-none absolute inset-0 z-20 flex flex-col p-6 ${overlayAlignmentClasses(
              ov.x,
              ov.y,
            )}`}
            aria-hidden
          >
            <span
              className="max-w-full whitespace-pre-wrap rounded bg-black/50 px-2.5 py-1 font-semibold shadow"
              style={{
                fontSize: ov.fontSize
                  ? `${Math.min(72, Math.max(12, ov.fontSize * 0.65))}px`
                  : "20px",
                color: ov.color || "#ffffff",
              }}
            >
              {ov.text}
            </span>
          </div>
        ))}

        {activeSubtitle && !videoError && (
          <div className={captionChrome(activeSubtitle.style).wrap} aria-live="polite">
            <span className={captionChrome(activeSubtitle.style).text}>
              {activeSubtitle.text}
            </span>
          </div>
        )}

        {(audioClips ?? []).map((clip) => (
          <audio
            key={`audio-${clipKeyOf(clip)}`}
            ref={(node) => {
              const key = clipKeyOf(clip);
              if (node) audioRefs.current.set(key, node);
              else audioRefs.current.delete(key);
            }}
            src={assetUrl(clip.assetId)}
            preload="auto"
            className="hidden"
          />
        ))}

        {videoError && (source.mode === "clip" || source.mode === "asset") && (
          <div
            role="alert"
            className="absolute inset-0 flex flex-col items-center justify-center bg-black/85 p-6 text-center"
          >
            <p className="max-w-md text-sm font-medium text-amber-200">
              Preview unavailable for this clip
            </p>
            <p className="mt-1.5 max-w-md text-xs text-[var(--muted)]">
              {videoError}
            </p>
          </div>
        )}
        {stageOverlay}
      </div>

      <div className="flex h-12 shrink-0 items-center gap-1.5 overflow-hidden border-t border-[var(--border)] bg-[var(--surface)] px-3">
        <TransportButton
          title={playing ? "Pause (Space)" : "Play (Space)"}
          onClick={handleTogglePlay}
          disabled={!hasAnyMedia}
        >
          {playing ? <IconPause /> : <IconPlay />}
        </TransportButton>
        <TransportButton
          title="Stop (.)"
          onClick={handleStop}
          disabled={!hasAnyMedia && currentSec === 0}
        >
          <IconStop />
        </TransportButton>
        <TransportButton title="Previous frame (J)" onClick={() => frameStep(-1)}>
          <IconPrevFrame />
        </TransportButton>
        <TransportButton title="Next frame (L)" onClick={() => frameStep(1)}>
          <IconNextFrame />
        </TransportButton>
        <TransportButton
          title="Loop (Shift+L)"
          pressed={loopPlayback}
          onClick={() => setLoopPlayback((v) => !v)}
        >
          <IconLoop />
        </TransportButton>
        {onSplit && (
          <TransportButton
            title={
              canSplit
                ? "Split at playhead (S)"
                : "Move the playhead inside a clip to split (S)"
            }
            onClick={onSplit}
            disabled={!canSplit}
          >
            <IconSplit />
          </TransportButton>
        )}
        <TransportButton
          title={masterMuted ? "Unmute (M)" : "Mute (M)"}
          pressed={masterMuted}
          onClick={() => setMasterMuted((v) => !v)}
        >
          {masterMuted ? <IconMute /> : <IconVolume />}
        </TransportButton>
        <label className="flex min-w-0 flex-1 items-center gap-2 text-sm text-[var(--text)]">
          <span className="shrink-0">Position</span>
          <input
            type="range"
            min={0}
            max={scrubMaxSec}
            step={0.01}
            value={Math.min(shownSec, scrubMaxSec)}
            aria-label="Position"
            aria-valuetext={`${formatTimeHMS(shownSec)} of ${formatTimeHMS(timelineEndSec)}`}
            onChange={(e) => {
              const t = parseFloat(e.target.value);
              if (Number.isFinite(t)) onSeek(Math.min(timelineEndSec, Math.max(0, t)));
            }}
            className="min-w-0 flex-1"
          />
          <span className="shrink-0 font-mono tabular-nums">
            {formatTimeHMS(shownSec)} / {formatTimeHMS(timelineEndSec)}
          </span>
        </label>
        <label className="flex shrink-0 items-center gap-2 text-sm text-[var(--text)]">
          <span>Volume</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={masterVolume}
            aria-label="Volume"
            onChange={(e) => setMasterVolume(parseFloat(e.target.value))}
            className="w-16"
          />
          <span className="w-10 tabular-nums">{Math.round(masterVolume * 100)}%</span>
        </label>
        <TransportButton title="Fullscreen" onClick={toggleFullscreen}>
          <IconFullscreen />
        </TransportButton>
      </div>
    </div>
  );
}
