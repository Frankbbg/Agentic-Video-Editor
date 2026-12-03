import { z } from "zod";

export const toolNames = [
  "get_project_state",
  "list_assets",
  "inspect_asset",
  "probe_asset",
  "register_asset",
  "add_clip_to_timeline",
  "trim_clip",
  "split_clip",
  "move_clip",
  "duplicate_clip",
  "delete_clip",
  "ripple_delete",
  "add_track",
  "delete_track",
  "set_speed",
  "set_volume",
  "set_color",
  "set_transform",
  "clear_clip_effect",
  "add_fade",
  "add_transition",
  "add_text_overlay",
  "add_subtitles",
  "normalize_audio",
  "rename_project",
  "set_playhead",
  "queue_render",
  "check_render_status",
  "replace_timeline_asset",
  "inspect_video_frames",
  "transcribe_clip",
  "detect_silences",
  "cut_silences",
  "set_caption_style",
  "set_duck",
] as const;

export type ToolName = (typeof toolNames)[number];

export const getProjectStateArgs = z.object({});

export const listAssetsArgs = z.object({});

export const inspectAssetArgs = z.object({
  assetId: z.string().uuid().describe("UUID of the media asset to inspect."),
});

export const probeAssetArgs = z.object({
  assetId: z
    .string()
    .uuid()
    .describe(
      "UUID of the media asset whose file on disk should be re-probed with ffprobe.",
    ),
});

export const registerAssetArgs = z.object({
  filename: z
    .string()
    .min(1)
    .describe("Display filename for the registered asset."),
  storagePath: z
    .string()
    .min(1)
    .describe("Path resolving to an allowed media file under `.data/media`."),
  durationSec: z
    .number()
    .positive()
    .optional()
    .describe(
      "Optional explicit duration in seconds; auto-probed with ffprobe if omitted.",
    ),
});

export const addClipToTimelineArgs = z.object({
  assetId: z
    .string()
    .uuid()
    .describe("UUID of an existing asset from list_assets or get_project_state."),
  trackId: z
    .string()
    .min(1)
    .describe('Target track ID, e.g. "v1", "v2", or "a1".'),
  startSec: z
    .number()
    .min(0)
    .optional()
    .describe(
      "Absolute timeline start position in seconds. Omit to append after the last clip on the track.",
    ),
  durationSec: z
    .number()
    .positive()
    .optional()
    .describe(
      "Clip duration on the timeline in seconds. Omit to use the asset's full duration.",
    ),
  sourceStartSec: z
    .number()
    .min(0)
    .optional()
    .describe(
      "Source media in-point offset in seconds (defaults to 0).",
    ),
  label: z
    .string()
    .min(1)
    .max(256)
    .optional()
    .describe("Optional clip display label; defaults to the asset filename."),
});

export const trimClipArgs = z.object({
  clipId: z.string().uuid().describe("UUID of the timeline clip to trim."),
  newStartSec: z
    .number()
    .min(0)
    .describe("New absolute timeline start position in seconds."),
  newEndSec: z
    .number()
    .min(0)
    .describe("New absolute timeline end position in seconds (must exceed newStartSec)."),
});

export const splitClipArgs = z.object({
  clipId: z.string().uuid().describe("UUID of the timeline clip to split."),
  splitAtSec: z
    .number()
    .min(0)
    .describe(
      "Absolute timeline timestamp in seconds strictly inside the clip boundaries.",
    ),
});

export const moveClipArgs = z.object({
  clipId: z.string().uuid().describe("UUID of the timeline clip to move."),
  newTrackId: z
    .string()
    .min(1)
    .describe('Destination track ID, e.g. "v1", "v2", or "a1".'),
  newStartSec: z
    .number()
    .min(0)
    .describe("New absolute timeline start time in seconds."),
});

export const duplicateClipArgs = z.object({
  clipId: z
    .string()
    .uuid()
    .describe("UUID of the timeline clip to duplicate immediately after itself."),
});

export const deleteClipArgs = z.object({
  clipId: z
    .string()
    .uuid()
    .describe("UUID of the timeline clip to remove (leaves a gap)."),
  userAcknowledgedRisk: z
    .boolean()
    .optional()
    .describe(
      "Set to true only after the user explicitly confirms this destructive deletion.",
    ),
});

export const rippleDeleteArgs = z.object({
  clipId: z
    .string()
    .uuid()
    .describe(
      "UUID of the timeline clip to remove while shifting later clips on the same track left to close the gap.",
    ),
  userAcknowledgedRisk: z
    .boolean()
    .optional()
    .describe(
      "Set to true only after the user explicitly confirms this destructive ripple deletion.",
    ),
});

export const addTrackArgs = z.object({
  type: z
    .enum(["video", "audio"])
    .describe('Track kind: "video" or "audio".'),
  label: z
    .string()
    .min(1)
    .max(32)
    .optional()
    .describe('Optional display label (e.g. "V3", "Music"). Auto-numbered if omitted.'),
});

export const deleteTrackArgs = z.object({
  trackId: z
    .string()
    .min(1)
    .describe('ID of the track to delete along with all its clips (e.g. "v2", "a1").'),
  userAcknowledgedRisk: z
    .boolean()
    .optional()
    .describe(
      "Set to true only after the user explicitly confirms deleting the track and its clips.",
    ),
});

export const setSpeedArgs = z.object({
  clipId: z.string().uuid().describe("UUID of the clip to adjust speed on."),
  speed: z
    .number()
    .positive()
    .max(10)
    .describe("Playback speed multiplier (clamped to 0.25–4.0 by the editor)."),
});

export const setVolumeArgs = z.object({
  clipId: z.string().uuid().describe("UUID of the clip to adjust audio level on."),
  volumeDb: z
    .number()
    .min(-60)
    .max(12)
    .describe("Gain adjustment in decibels from -60 to +12 (0 = unity)."),
  muted: z
    .boolean()
    .optional()
    .describe("Optional mute toggle for the clip audio."),
});

export const setColorArgs = z.object({
  clipId: z.string().uuid().describe("UUID of the clip to color-grade."),
  brightness: z
    .number()
    .min(-1)
    .max(1)
    .optional()
    .describe("Brightness offset from -1.0 (darkest) to 1.0 (brightest); 0 is neutral."),
  contrast: z
    .number()
    .min(0)
    .max(3)
    .optional()
    .describe("Contrast multiplier from 0.0 to 3.0; 1.0 is neutral."),
  saturation: z
    .number()
    .min(0)
    .max(3)
    .optional()
    .describe("Color saturation multiplier from 0.0 (grayscale) to 3.0; 1.0 is neutral."),
});

export const setTransformArgs = z.object({
  clipId: z.string().uuid().describe("UUID of the clip to transform."),
  scale: z
    .number()
    .min(0.1)
    .max(5)
    .optional()
    .describe("Uniform scale factor from 0.1 to 5.0 (1.0 = original size)."),
  x: z
    .number()
    .min(-2000)
    .max(2000)
    .optional()
    .describe("Horizontal offset in pixels (-2000 to 2000; 0 = centered)."),
  y: z
    .number()
    .min(-2000)
    .max(2000)
    .optional()
    .describe("Vertical offset in pixels (-2000 to 2000; 0 = centered)."),
  rotation: z
    .number()
    .min(-360)
    .max(360)
    .optional()
    .describe("Rotation angle in degrees (-360 to 360)."),
  opacity: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe("Opacity from 0.0 (transparent) to 1.0 (opaque)."),
  cropTop: z
    .number()
    .min(0)
    .max(0.45)
    .optional()
    .describe("Top crop fraction from 0 to 0.45."),
  cropBottom: z
    .number()
    .min(0)
    .max(0.45)
    .optional()
    .describe("Bottom crop fraction from 0 to 0.45."),
  cropLeft: z
    .number()
    .min(0)
    .max(0.45)
    .optional()
    .describe("Left crop fraction from 0 to 0.45."),
  cropRight: z
    .number()
    .min(0)
    .max(0.45)
    .optional()
    .describe("Right crop fraction from 0 to 0.45."),
});

export const clearClipEffectArgs = z.object({
  clipId: z.string().uuid().describe("UUID of the clip whose effect(s) to clear."),
  effect: z
    .enum([
      "all",
      "speed",
      "volume",
      "color",
      "fade",
      "textOverlay",
      "subtitles",
      "normalizeLufs",
      "transform",
    ])
    .describe('Which effect group to clear, or "all" to reset all effects on the clip.'),
});

export const addFadeArgs = z.object({
  clipId: z.string().uuid().describe("UUID of the clip to apply fade in/out to."),
  fadeInSec: z
    .number()
    .min(0)
    .optional()
    .describe("Fade-in duration in seconds from the start of the clip."),
  fadeOutSec: z
    .number()
    .min(0)
    .optional()
    .describe("Fade-out duration in seconds before the end of the clip."),
});

export const addTransitionArgs = z.object({
  fromClipId: z
    .string()
    .uuid()
    .describe("UUID of the outgoing clip on the same track."),
  toClipId: z
    .string()
    .uuid()
    .describe("UUID of the incoming clip on the same track."),
  type: z
    .enum(["crossfade", "cut"])
    .default("crossfade")
    .describe('Transition type: "crossfade" (dissolve) or "cut".'),
  durationSec: z
    .number()
    .min(0)
    .max(5)
    .optional()
    .describe("Crossfade duration in seconds (0.1–5.0, defaults to 0.5)."),
});

export const addTextOverlayArgs = z.object({
  clipId: z.string().uuid().describe("UUID of the clip to attach the text overlay to."),
  text: z
    .string()
    .min(1)
    .max(1000)
    .describe("Text content to display over the clip."),
  startSec: z
    .number()
    .min(0)
    .describe("Clip-relative start time in seconds (>= 0)."),
  endSec: z
    .number()
    .min(0)
    .describe("Clip-relative end time in seconds (> startSec)."),
  x: z
    .enum(["left", "center", "right"])
    .default("center")
    .describe("Horizontal alignment of the text overlay."),
  y: z
    .enum(["top", "center", "bottom"])
    .default("bottom")
    .describe("Vertical alignment of the text overlay."),
  fontSize: z
    .number()
    .min(10)
    .max(200)
    .optional()
    .describe("Optional font size in pixels (10–200)."),
  color: z
    .string()
    .max(32)
    .optional()
    .describe('Optional text color (e.g. "#ffffff", "yellow").'),
});

export const addSubtitlesArgs = z.object({
  clipId: z.string().uuid().describe("UUID of the clip to attach subtitles to."),
  srtPathOrInline: z
    .string()
    .min(1)
    .describe("Inline SRT subtitle text or path to an SRT file."),
});

export const normalizeAudioArgs = z.object({
  clipId: z.string().uuid().describe("UUID of the clip whose audio should be normalized."),
  targetLufs: z
    .number()
    .min(-30)
    .max(-5)
    .default(-16)
    .describe("Target integrated loudness in LUFS (-30 to -5; default -16 for web)."),
});

export const renameProjectArgs = z.object({
  name: z
    .string()
    .min(1)
    .max(256)
    .describe("New display name for the video project."),
});

export const setPlayheadArgs = z.object({
  playheadSec: z
    .number()
    .min(0)
    .describe("Absolute timeline timestamp in seconds to move the playhead to."),
});

export const queueRenderArgs = z.object({
  outputFilename: z
    .string()
    .min(1)
    .describe('Desired output filename (e.g. "final-cut.mp4").'),
  format: z
    .enum(["mp4", "webm", "mov"])
    .optional()
    .default("mp4")
    .describe(
      "Container/codec profile: mp4 (H.264+AAC), webm (VP9+Opus), or mov (H.264+AAC).",
    ),
  width: z
    .number()
    .int()
    .positive()
    .max(4096)
    .optional()
    .describe("Optional output video width in pixels (up to 4096)."),
  height: z
    .number()
    .int()
    .positive()
    .max(4096)
    .optional()
    .describe("Optional output video height in pixels (up to 4096)."),
  userAcknowledgedRisk: z
    .boolean()
    .optional()
    .describe(
      "Set to true only after the user explicitly confirms starting this FFmpeg export.",
    ),
});

export const checkRenderStatusArgs = z.object({
  jobId: z.string().uuid().describe("UUID of the render job to inspect."),
});

export const replaceTimelineAssetArgs = z.object({
  clipId: z.string().uuid().describe("UUID of the timeline clip whose source media to swap."),
  newAssetId: z
    .string()
    .uuid()
    .describe("UUID of the replacement asset from list_assets."),
  userAcknowledgedRisk: z
    .boolean()
    .optional()
    .describe(
      "Set to true only after the user explicitly confirms replacing the clip's source asset.",
    ),
});

export const inspectVideoFramesArgs = z
  .object({
    clipId: z
      .string()
      .uuid()
      .optional()
      .describe("UUID of a timeline clip whose source media should be sampled."),
    assetId: z
      .string()
      .uuid()
      .optional()
      .describe("UUID of a library asset (full file) when no clip is specified."),
    startSec: z
      .number()
      .min(0)
      .optional()
      .describe("Source media start time in seconds for the frame window."),
    endSec: z
      .number()
      .min(0)
      .optional()
      .describe("Source media end time in seconds for the frame window."),
    maxFrames: z
      .number()
      .int()
      .min(1)
      .max(16)
      .optional()
      .describe("Maximum JPEG keyframes to extract (default 8, max 16)."),
  })
  .refine((d) => Boolean(d.clipId || d.assetId), {
    message: "Provide clipId or assetId",
  });

export const captionStyleSchema = z
  .enum(["lower-third", "bold-center", "outline"])
  .describe(
    "Caption look shared by preview and export: lower-third, bold-center, or outline.",
  );

export const transcribeClipArgs = z.object({
  clipId: z.string().uuid().describe("UUID of the timeline clip to transcribe."),
  applySubtitles: z
    .boolean()
    .optional()
    .describe(
      "When true, write returned cues into clipMetadata.subtitleCues for this clip.",
    ),
  captionStyle: captionStyleSchema
    .optional()
    .describe("Caption style to store on the clip when applying subtitles."),
});

export const detectSilencesArgs = z.object({
  clipId: z.string().uuid().describe("UUID of the timeline clip to analyze."),
  noiseDb: z
    .number()
    .max(0)
    .optional()
    .describe("Silence noise threshold in dB (default -40)."),
  minDurationSec: z
    .number()
    .positive()
    .optional()
    .describe("Minimum silence duration in seconds (default 0.35)."),
});

export const cutSilencesArgs = z.object({
  clipId: z
    .string()
    .uuid()
    .describe("UUID of the timeline clip whose dead air should be removed."),
  noiseDb: z
    .number()
    .max(0)
    .optional()
    .describe("Silence noise threshold in dB (default -40)."),
  minDurationSec: z
    .number()
    .positive()
    .optional()
    .describe("Minimum silence duration in seconds (default 0.35)."),
});

export const setCaptionStyleArgs = z.object({
  clipId: z.string().uuid().describe("UUID of the clip whose captions to style."),
  style: captionStyleSchema,
});

export const setDuckArgs = z.object({
  clipId: z
    .string()
    .uuid()
    .describe("UUID of the music or other audio clip to duck under speech."),
  duckUnderSpeechDb: z
    .number()
    .min(0)
    .max(24)
    .describe(
      "How many dB to lower this clip while speech is playing. 0 turns ducking off.",
    ),
});

export const toolArgSchemas: Record<ToolName, z.ZodType> = {
  get_project_state: getProjectStateArgs,
  list_assets: listAssetsArgs,
  inspect_asset: inspectAssetArgs,
  probe_asset: probeAssetArgs,
  register_asset: registerAssetArgs,
  add_clip_to_timeline: addClipToTimelineArgs,
  trim_clip: trimClipArgs,
  split_clip: splitClipArgs,
  move_clip: moveClipArgs,
  duplicate_clip: duplicateClipArgs,
  delete_clip: deleteClipArgs,
  ripple_delete: rippleDeleteArgs,
  add_track: addTrackArgs,
  delete_track: deleteTrackArgs,
  set_speed: setSpeedArgs,
  set_volume: setVolumeArgs,
  set_color: setColorArgs,
  set_transform: setTransformArgs,
  clear_clip_effect: clearClipEffectArgs,
  add_fade: addFadeArgs,
  add_transition: addTransitionArgs,
  add_text_overlay: addTextOverlayArgs,
  add_subtitles: addSubtitlesArgs,
  normalize_audio: normalizeAudioArgs,
  rename_project: renameProjectArgs,
  set_playhead: setPlayheadArgs,
  queue_render: queueRenderArgs,
  check_render_status: checkRenderStatusArgs,
  replace_timeline_asset: replaceTimelineAssetArgs,
  inspect_video_frames: inspectVideoFramesArgs,
  transcribe_clip: transcribeClipArgs,
  detect_silences: detectSilencesArgs,
  cut_silences: cutSilencesArgs,
  set_caption_style: setCaptionStyleArgs,
  set_duck: setDuckArgs,
};

export const toolDescriptions: Record<ToolName, string> = {
  get_project_state:
    "Return the full timeline project state: assets, tracks, clips, transitions, clipMetadata, and playheadSec. Call before planning edits.",
  list_assets:
    "List all imported media assets with their id, filename, mediaType, durationSec, width, height, hasAudio, and fps.",
  inspect_asset: "Inspect detailed metadata for a single media asset by UUID.",
  probe_asset:
    "Re-run ffprobe on an existing asset's media file on disk and refresh its duration, resolution, fps, audio, rotation, and mediaType metadata in the project.",
  register_asset:
    "Register an existing media file located under `.data/media` (allowed media extensions only) into the project library.",
  add_clip_to_timeline:
    "Create a new clip on a track from an existing asset. Omit startSec to append after the last clip on that track; omit durationSec to use the asset's full duration. Supports optional sourceStartSec and label. Never invent asset or track IDs.",
  trim_clip:
    "Trim a timeline clip by setting its new absolute start and end positions in seconds (updates sourceStartSec automatically).",
  split_clip:
    "Split one timeline clip into two clips at an absolute timeline timestamp splitAtSec strictly inside the clip.",
  move_clip:
    "Move an existing timeline clip to a different track and/or new absolute start time in seconds.",
  duplicate_clip:
    "Duplicate an existing timeline clip (including its effects/metadata) immediately after the original clip on the same track.",
  delete_clip:
    "Delete a clip from the timeline (leaving a gap). Destructive: confirm with user first or let the confirmation card appear.",
  ripple_delete:
    "Delete a clip from the timeline and shift all later clips on the same track left to close the gap. Destructive: confirm with user first or let the confirmation card appear.",
  add_track:
    "Add a new video or audio track to the timeline (auto-numbered if label is omitted).",
  delete_track:
    "Delete a track and all clips on it from the timeline (cannot delete the last remaining track). Destructive: confirm with user first or let the confirmation card appear.",
  set_speed:
    "Set playback speed multiplier on a clip (0.25 to 4.0 recommended; reflected in preview and export).",
  set_volume:
    "Set clip audio volume in decibels (-60 to +12 dB) and optionally toggle muted.",
  set_color:
    "Adjust clip color grading: brightness (-1 to 1), contrast (0 to 3), and/or saturation (0 to 3).",
  set_transform:
    "Adjust clip spatial transform and framing: scale, x/y pixel offset, rotation degrees, opacity (0–1), and cropTop/cropBottom/cropLeft/cropRight fractions.",
  clear_clip_effect:
    "Clear a specific effect group (speed, volume, color, fade, textOverlay, subtitles, normalizeLufs, transform) or all effects on a clip.",
  add_fade:
    "Set video/audio fade-in and/or fade-out duration in seconds on a clip.",
  add_transition:
    "Add or update a crossfade or cut transition between two clips on the same track.",
  add_text_overlay:
    "Add or update a timed text overlay on a clip with alignment (x/y) and optional fontSize and color (rendered in preview and export).",
  add_subtitles:
    "Attach inline SRT subtitle content or an SRT path to a clip.",
  normalize_audio:
    "Set target integrated loudness in LUFS (-30 to -5, default -16) for FFmpeg audio loudness normalization.",
  rename_project: "Rename the current video editing project.",
  set_playhead:
    "Move the timeline playhead to a specific absolute time in seconds.",
  queue_render:
    "Queue a server-side FFmpeg export job. Expensive: confirm first, then immediately return the jobId so the UI can track progress (never poll check_render_status in a loop).",
  check_render_status:
    "Check the current status of a specific render job by jobId (only use when the user asks about an existing job).",
  replace_timeline_asset:
    "Swap the source media asset referenced by a timeline clip. Destructive: confirm with user first or let the confirmation card appear.",
  inspect_video_frames:
    "Extract JPEG keyframes from a clip's source media (or a library asset) for visual analysis. Returns cache-relative frame ids and optional Gemini vision summary; never exposes absolute server paths.",
  transcribe_clip:
    "Transcribe speech in a clip's source audio via Gemini. Optionally apply subtitle cues to clipMetadata when applySubtitles is true, and set captionStyle (lower-third, bold-center, or outline).",
  detect_silences:
    "Run FFmpeg silencedetect on a clip's source audio and return silence ranges without editing the timeline.",
  cut_silences:
    "Detect silence in a clip and ripple-remove it so later clips on that track slide together. Undoable. Prefer this over detect_silences plus manual trims when the user wants dead air gone.",
  set_caption_style:
    "Set the burned-in caption look on a clip (lower-third, bold-center, or outline) so preview and export match.",
  set_duck:
    "Lower an audio clip by duckUnderSpeechDb (0–24, 0 clears it) whenever speech clips are playing. Honored in preview and export.",
};
