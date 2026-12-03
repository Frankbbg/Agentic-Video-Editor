import { z } from "zod";
import { resolveMediaFileAbsolutePath } from "@/lib/media-path";

const MAX_CLIP_METADATA_BYTES = 512 * 1024;

export const mediaTypeSchema = z.enum(["video", "audio", "image"]);
export const aspectRatioSchema = z.enum(["16:9", "9:16", "1:1", "4:5"]);

export const textOverlaySchema = z.object({
  text: z.string().max(1000),
  startSec: z.number().finite().nonnegative(),
  endSec: z.number().finite().nonnegative(),
  x: z.enum(["left", "center", "right"]).default("center"),
  y: z.enum(["top", "center", "bottom"]).default("bottom"),
  fontSize: z.number().finite().min(10).max(200).optional(),
  color: z.string().max(32).optional(),
});

export const clipTransformSchema = z.object({
  scale: z.number().finite().min(0.1).max(5).optional(),
  x: z.number().finite().min(-2000).max(2000).optional(),
  y: z.number().finite().min(-2000).max(2000).optional(),
  rotation: z.number().finite().min(-360).max(360).optional(),
  opacity: z.number().finite().min(0).max(1).optional(),
  cropTop: z.number().finite().min(0).max(0.45).optional(),
  cropBottom: z.number().finite().min(0).max(0.45).optional(),
  cropLeft: z.number().finite().min(0).max(0.45).optional(),
  cropRight: z.number().finite().min(0).max(0.45).optional(),
});

export const subtitleCueSchema = z.object({
  startSec: z.number().finite().nonnegative(),
  endSec: z.number().finite().nonnegative(),
  text: z.string().max(500),
});

export const transitionSchema = z.object({
  id: z.string().min(1).max(64),
  fromClipId: z.string().uuid(),
  toClipId: z.string().uuid(),
  type: z.enum(["crossfade", "cut"]),
  durationSec: z.number().finite().min(0).max(5),
});

/** Validates project JSON from client PATCH with path confinement & referential integrity. */
export const assetSchema = z.object({
  id: z.string().uuid(),
  filename: z.string().min(1).max(512),
  storagePath: z
    .string()
    .min(1)
    .max(2048)
    .superRefine((val, ctx) => {
      try {
        resolveMediaFileAbsolutePath(val);
      } catch {
        ctx.addIssue({
          code: "custom",
          message: "Asset storagePath must stay inside managed media directory",
        });
      }
    }),
  mediaType: mediaTypeSchema.optional(),
  durationSec: z.number().finite().nonnegative().optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  hasAudio: z.boolean().optional(),
  fps: z.number().finite().positive().max(240).optional(),
  audioSampleRate: z.number().int().positive().optional(),
  rotation: z.number().finite().optional(),
});

export const clipSchema = z.object({
  id: z.string().uuid(),
  assetId: z.string().uuid(),
  trackId: z.string().min(1).max(64),
  startSec: z.number().finite().nonnegative(),
  durationSec: z.number().finite().positive(),
  sourceStartSec: z.number().finite().nonnegative().optional(),
  label: z.string().max(256).optional(),
});

export const trackSchema = z.object({
  id: z.string().min(1).max(64),
  type: z.enum(["video", "audio"]),
  label: z.string().min(1).max(32),
  clips: z.array(clipSchema),
  muted: z.boolean().optional(),
  hidden: z.boolean().optional(),
  locked: z.boolean().optional(),
});

export const projectStateSchema = z
  .object({
    id: z.string().min(1).max(128),
    name: z.string().min(1).max(256),
    assets: z.array(assetSchema).max(1000),
    tracks: z.array(trackSchema).min(1).max(64),
    playheadSec: z.number().finite().nonnegative(),
    aspectRatio: aspectRatioSchema.optional(),
    transitions: z.array(transitionSchema).max(500).optional(),
    revision: z.number().int().nonnegative().optional(),
    clipMetadata: z
      .record(z.string(), z.record(z.string(), z.unknown()))
      .optional(),
  })
  .superRefine((project, ctx) => {
    const assetIds = new Set<string>();
    for (let i = 0; i < project.assets.length; i++) {
      const a = project.assets[i];
      if (assetIds.has(a.id)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate asset id: ${a.id}`,
          path: ["assets", i, "id"],
        });
      }
      assetIds.add(a.id);
    }

    const trackIds = new Set<string>();
    const clipIds = new Set<string>();
    for (let tIdx = 0; tIdx < project.tracks.length; tIdx++) {
      const track = project.tracks[tIdx];
      if (trackIds.has(track.id)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate track id: ${track.id}`,
          path: ["tracks", tIdx, "id"],
        });
      }
      trackIds.add(track.id);

      for (let cIdx = 0; cIdx < track.clips.length; cIdx++) {
        const clip = track.clips[cIdx];
        if (clipIds.has(clip.id)) {
          ctx.addIssue({
            code: "custom",
            message: `Duplicate clip id: ${clip.id}`,
            path: ["tracks", tIdx, "clips", cIdx, "id"],
          });
        }
        clipIds.add(clip.id);

        if (clip.trackId !== track.id) {
          ctx.addIssue({
            code: "custom",
            message: `Clip trackId "${clip.trackId}" does not match containing track "${track.id}"`,
            path: ["tracks", tIdx, "clips", cIdx, "trackId"],
          });
        }

        if (!assetIds.has(clip.assetId)) {
          ctx.addIssue({
            code: "custom",
            message: `Clip references unknown assetId "${clip.assetId}"`,
            path: ["tracks", tIdx, "clips", cIdx, "assetId"],
          });
        }
      }
    }

    if (project.clipMetadata) {
      const serialized = JSON.stringify(project.clipMetadata);
      if (serialized.length > MAX_CLIP_METADATA_BYTES) {
        ctx.addIssue({
          code: "custom",
          message: "clipMetadata exceeds maximum allowed size",
          path: ["clipMetadata"],
        });
      }
    }
  });

export type ProjectStateInput = z.infer<typeof projectStateSchema>;
