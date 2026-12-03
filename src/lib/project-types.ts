export type MediaType = "video" | "audio" | "image";

export type AspectRatioPreset = "16:9" | "9:16" | "1:1" | "4:5";

export type Asset = {
  id: string;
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
};

export type Clip = {
  id: string;
  assetId: string;
  trackId: string;
  /** Position on the timeline in seconds (>= 0). */
  startSec: number;
  /** Duration played on the timeline in seconds (> 0). */
  durationSec: number;
  /** Source media in-point offset in seconds (>= 0). Defaults to 0. */
  sourceStartSec?: number;
  label?: string;
};

export type TextOverlay = {
  text: string;
  /** Clip-relative start time in seconds (>= 0). */
  startSec: number;
  /** Clip-relative end time in seconds (> startSec). */
  endSec: number;
  x: "left" | "center" | "right";
  y: "top" | "center" | "bottom";
  fontSize?: number;
  color?: string;
};

export type ClipTransform = {
  scale?: number;
  x?: number;
  y?: number;
  rotation?: number;
  opacity?: number;
  cropTop?: number;
  cropBottom?: number;
  cropLeft?: number;
  cropRight?: number;
};

export type SubtitleCue = {
  startSec: number;
  endSec: number;
  text: string;
};

export type CaptionStyle = "lower-third" | "bold-center" | "outline";

export type ClipEffects = {
  speed?: number;
  volumeDb?: number;
  muted?: boolean;
  brightness?: number;
  contrast?: number;
  saturation?: number;
  fadeInSec?: number;
  fadeOutSec?: number;
  textOverlay?: TextOverlay;
  subtitles?: string;
  subtitleCues?: SubtitleCue[];
  /** Look used by preview and burned-in export captions. */
  captionStyle?: CaptionStyle;
  /** Lower this clip by this many dB while speech is present. 0 or unset is off. */
  duckUnderSpeechDb?: number;
  normalizeLufs?: number;
  transform?: ClipTransform;
};

export type Transition = {
  id: string;
  fromClipId: string;
  toClipId: string;
  type: "crossfade" | "cut";
  durationSec: number;
};

export type Track = {
  id: string;
  type: "video" | "audio";
  label: string;
  clips: Clip[];
  muted?: boolean;
  hidden?: boolean;
  locked?: boolean;
};

export type ProjectState = {
  id: string;
  name: string;
  assets: Asset[];
  tracks: Track[];
  playheadSec: number;
  aspectRatio?: AspectRatioPreset;
  transitions?: Transition[];
  /** Optimistic concurrency counter incremented on every persisted mutation. */
  revision?: number;
  /** Per-clip editor effects/metadata keyed by clip id. */
  clipMetadata?: Record<string, ClipEffects & Record<string, unknown>>;
};
