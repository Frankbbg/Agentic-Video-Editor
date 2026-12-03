import fs from "fs/promises";
import { GoogleGenAI } from "@google/genai";
import type { ProjectState } from "@/lib/project-types";
import {
  resolveMediaFileAbsolutePath,
  validateRegisterableStoragePath,
} from "@/lib/media-path";
import { readProject, withProjectMutation } from "@/lib/project-store";
import { probeVideoWithFfprobe } from "@/lib/video-probe";
import { extractVideoFrames, framePathToCacheRef } from "@/lib/video-frames";
import { detectSilencesInMedia } from "@/lib/silence-detect";
import { transcribeMediaFile } from "@/ai/transcription";
import { getGeminiApiKey, readStoredSettings } from "@/settings/api-keys";
import { checkDestructiveAction } from "@/ai/orchestrator/clarification-policy";
import { createConfirmationToken } from "@/ai/orchestrator/confirmation-tokens";
import { enqueueRender } from "@/render/jobs/enqueue";
import { readJob } from "@/render/jobs/job-store";
import { processOneJob } from "@/render/jobs/worker";
import type { ToolName } from "@/tools/schema";
import { toolArgSchemas } from "@/tools/schema";
import * as PT from "@/tools/project-tools";

export type ToolContext = {
  messages: { role: string; content: string }[];
  confirmedByToken?: boolean;
};

export type ConfirmationRequiredResult = {
  ok: false;
  error: "confirmation_required";
  reason: string;
  pendingAction: {
    token: string;
    toolName: ToolName;
    args: Record<string, unknown>;
    summary: string;
  };
};

const READ_ONLY_TOOLS = new Set<ToolName>([
  "get_project_state",
  "list_assets",
  "inspect_asset",
  "check_render_status",
  "inspect_video_frames",
  "detect_silences",
]);

export function isMutatingTool(name: ToolName): boolean {
  return !READ_ONLY_TOOLS.has(name);
}

export function isConfirmationRequiredResult(
  value: unknown,
): value is ConfirmationRequiredResult {
  if (!value || typeof value !== "object") return false;
  const o = value as Record<string, unknown>;
  if (o.ok !== false || o.error !== "confirmation_required") return false;
  const pa = o.pendingAction;
  if (!pa || typeof pa !== "object") return false;
  const p = pa as Record<string, unknown>;
  return (
    typeof p.token === "string" &&
    typeof p.toolName === "string" &&
    typeof p.summary === "string"
  );
}

async function withReadOnlyProject<T>(
  fn: (p: ProjectState) => T | Promise<T>,
): Promise<T> {
  const project = await readProject();
  return fn(project);
}

async function withMutatingProject<T>(
  fn: (p: ProjectState) => T | Promise<T>,
): Promise<T> {
  return withProjectMutation(async (project) => fn(project));
}

/** Optionally process render job inline (dev convenience). */
function maybeProcessRenderAsync(jobId: string): void {
  if (process.env.RENDER_INLINE !== "false") {
    setImmediate(() => {
      void processOneJob(jobId);
    });
  }
}

function gateDestructive(
  name: ToolName,
  args: Record<string, unknown>,
  ctx: ToolContext,
): ConfirmationRequiredResult | null {
  const check = checkDestructiveAction(name, args, ctx.messages, {
    confirmedByToken: ctx.confirmedByToken,
  });
  if (check.allowed) return null;
  const pending = createConfirmationToken({
    toolName: name,
    args,
    summary: check.summary,
  });
  return {
    ok: false,
    error: "confirmation_required",
    reason: check.reason,
    pendingAction: {
      token: pending.token,
      toolName: pending.toolName,
      args: pending.args,
      summary: pending.summary,
    },
  };
}

export async function executeTool(
  name: ToolName,
  rawArgs: unknown,
  ctx: ToolContext,
): Promise<unknown> {
  const schema = toolArgSchemas[name];
  const parsed = schema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    return { error: "invalid_args", details: parsed.error.flatten() };
  }
  const args = parsed.data as Record<string, unknown>;

  switch (name) {
    case "get_project_state":
      return withReadOnlyProject((p) => PT.getProjectState(p));
    case "list_assets":
      return withReadOnlyProject((p) => PT.listAssets(p));
    case "inspect_asset":
      return withReadOnlyProject((p) =>
        PT.inspectAsset(p, (args as { assetId: string }).assetId),
      );
    case "probe_asset": {
      const assetId = (args as { assetId: string }).assetId;
      const snapshot = await readProject();
      const existing = snapshot.assets.find((a) => a.id === assetId);
      if (!existing) {
        return { error: `Asset not found: ${assetId}` };
      }
      let absPath: string;
      try {
        absPath = resolveMediaFileAbsolutePath(existing.storagePath);
      } catch {
        return { error: "Asset storagePath is outside the managed media directory" };
      }
      try {
        await fs.access(absPath);
      } catch {
        return { error: "Media file not found on disk" };
      }
      const probed = await probeVideoWithFfprobe(absPath);
      if (Object.keys(probed).length === 0) {
        return {
          error:
            "ffprobe returned no stream metadata (ffprobe may be unavailable or file unreadable)",
        };
      }
      return withMutatingProject((proj) => {
        const target = proj.assets.find((a) => a.id === assetId);
        if (!target) return { error: `Asset not found: ${assetId}` };
        if (probed.durationSec != null) target.durationSec = probed.durationSec;
        if (probed.width != null) target.width = probed.width;
        if (probed.height != null) target.height = probed.height;
        if (probed.hasAudio != null) target.hasAudio = probed.hasAudio;
        if (probed.fps != null) target.fps = probed.fps;
        if (probed.audioSampleRate != null) {
          target.audioSampleRate = probed.audioSampleRate;
        }
        if (probed.rotation != null) target.rotation = probed.rotation;
        if (probed.mediaType != null) target.mediaType = probed.mediaType;
        return { ok: true, asset: structuredClone(target) };
      });
    }
    case "register_asset": {
      const rawPath = (args as { storagePath: string }).storagePath;
      const norm = validateRegisterableStoragePath(rawPath);
      if (!norm.ok) {
        return { error: norm.error };
      }
      try {
        await fs.access(norm.absolute);
      } catch {
        return { error: "Media file not found at storagePath" };
      }
      const probed = await probeVideoWithFfprobe(norm.absolute).catch(() => ({}));
      const p = probed as {
        durationSec?: number;
        width?: number;
        height?: number;
        hasAudio?: boolean;
        fps?: number;
        audioSampleRate?: number;
        rotation?: number;
        mediaType?: "video" | "audio" | "image";
      };
      return withMutatingProject((proj) =>
        PT.registerAsset(proj, {
          filename: (args as { filename: string }).filename,
          storagePath: norm.canonicalRelative,
          durationSec:
            (args as { durationSec?: number }).durationSec ?? p.durationSec,
          width: p.width,
          height: p.height,
          hasAudio: p.hasAudio,
          fps: p.fps,
          audioSampleRate: p.audioSampleRate,
          rotation: p.rotation,
          mediaType: p.mediaType,
        }),
      );
    }
    case "add_clip_to_timeline":
      return withMutatingProject((p) =>
        PT.addClipToTimeline(
          p,
          args as Parameters<typeof PT.addClipToTimeline>[1],
        ),
      );
    case "trim_clip":
      return withMutatingProject((p) =>
        PT.trimClip(p, args as Parameters<typeof PT.trimClip>[1]),
      );
    case "split_clip":
      return withMutatingProject((p) =>
        PT.splitClip(p, args as Parameters<typeof PT.splitClip>[1]),
      );
    case "move_clip":
      return withMutatingProject((p) =>
        PT.moveClip(p, args as Parameters<typeof PT.moveClip>[1]),
      );
    case "duplicate_clip":
      return withMutatingProject((p) =>
        PT.duplicateClip(p, (args as { clipId: string }).clipId),
      );
    case "delete_clip": {
      const blocked = gateDestructive(name, args, ctx);
      if (blocked) return blocked;
      return withMutatingProject((p) =>
        PT.deleteClip(p, (args as { clipId: string }).clipId),
      );
    }
    case "ripple_delete": {
      const blocked = gateDestructive(name, args, ctx);
      if (blocked) return blocked;
      return withMutatingProject((p) =>
        PT.rippleDeleteClip(p, (args as { clipId: string }).clipId),
      );
    }
    case "add_track":
      return withMutatingProject((p) =>
        PT.addTrack(p, args as Parameters<typeof PT.addTrack>[1]),
      );
    case "delete_track": {
      const blocked = gateDestructive(name, args, ctx);
      if (blocked) return blocked;
      return withMutatingProject((p) =>
        PT.deleteTrack(p, (args as { trackId: string }).trackId),
      );
    }
    case "set_speed":
      return withMutatingProject((p) =>
        PT.setSpeed(p, args as Parameters<typeof PT.setSpeed>[1]),
      );
    case "set_volume":
      return withMutatingProject((p) =>
        PT.setVolume(p, args as Parameters<typeof PT.setVolume>[1]),
      );
    case "set_color":
      return withMutatingProject((p) =>
        PT.setColor(p, args as Parameters<typeof PT.setColor>[1]),
      );
    case "set_transform":
      return withMutatingProject((p) =>
        PT.setTransform(p, args as Parameters<typeof PT.setTransform>[1]),
      );
    case "clear_clip_effect":
      return withMutatingProject((p) =>
        PT.clearClipEffect(p, args as Parameters<typeof PT.clearClipEffect>[1]),
      );
    case "add_fade":
      return withMutatingProject((p) =>
        PT.addFade(p, args as Parameters<typeof PT.addFade>[1]),
      );
    case "add_transition":
      return withMutatingProject((p) =>
        PT.addTransition(p, args as Parameters<typeof PT.addTransition>[1]),
      );
    case "add_text_overlay":
      return withMutatingProject((p) =>
        PT.addTextOverlay(p, args as Parameters<typeof PT.addTextOverlay>[1]),
      );
    case "add_subtitles":
      return withMutatingProject((p) =>
        PT.addSubtitles(p, args as Parameters<typeof PT.addSubtitles>[1]),
      );
    case "normalize_audio":
      return withMutatingProject((p) =>
        PT.normalizeAudio(p, args as Parameters<typeof PT.normalizeAudio>[1]),
      );
    case "rename_project":
      return withMutatingProject((p) =>
        PT.renameProject(p, (args as { name: string }).name),
      );
    case "set_playhead":
      return withMutatingProject((p) =>
        PT.setPlayhead(p, (args as { playheadSec: number }).playheadSec),
      );
    case "replace_timeline_asset": {
      const blocked = gateDestructive(name, args, ctx);
      if (blocked) return blocked;
      return withMutatingProject((p) =>
        PT.replaceTimelineAsset(
          p,
          args as Parameters<typeof PT.replaceTimelineAsset>[1],
        ),
      );
    }
    case "queue_render": {
      const blocked = gateDestructive(name, args, ctx);
      if (blocked) return blocked;
      const { jobId } = await enqueueRender({
        outputFilename: (args as { outputFilename: string }).outputFilename,
        format: (args as { format?: "mp4" | "webm" | "mov" }).format,
        width: (args as { width?: number }).width,
        height: (args as { height?: number }).height,
      });
      maybeProcessRenderAsync(jobId);
      const job = await readJob(jobId);
      return { jobId, status: job?.status, error: job?.error };
    }
    case "check_render_status": {
      const jobId = (args as { jobId: string }).jobId;
      const job = await readJob(jobId);
      if (!job) return { error: "job not found" };
      return {
        id: job.id,
        status: job.status,
        outputPath: job.outputPath,
        error: job.error,
      };
    }
    case "inspect_video_frames": {
      const a = args as {
        clipId?: string;
        assetId?: string;
        startSec?: number;
        endSec?: number;
        maxFrames?: number;
      };
      const snapshot = await readProject();
      let absolutePath: string;
      let startSec = a.startSec;
      let endSec = a.endSec;
      if (a.clipId) {
        const resolved = PT.resolveClipSourceMedia(snapshot, a.clipId);
        if (!resolved.ok) return { error: resolved.error };
        absolutePath = resolved.absolutePath;
        if (startSec == null) startSec = resolved.sourceStartSec;
        if (endSec == null) endSec = resolved.sourceEndSec;
      } else if (a.assetId) {
        const asset = snapshot.assets.find((x) => x.id === a.assetId);
        if (!asset) return { error: `Asset not found: ${a.assetId}` };
        try {
          absolutePath = resolveMediaFileAbsolutePath(asset.storagePath);
        } catch {
          return { error: "Asset storagePath is outside the managed media directory" };
        }
        if (endSec == null && asset.durationSec != null) {
          endSec = asset.durationSec;
        }
      } else {
        return { error: "Provide clipId or assetId" };
      }
      try {
        await fs.access(absolutePath);
      } catch {
        return { error: "Media file not found on disk" };
      }
      let batch;
      try {
        batch = await extractVideoFrames(absolutePath, {
          startSec,
          endSec,
          maxFrames: a.maxFrames,
        });
      } catch (e) {
        return {
          error: e instanceof Error ? e.message : "Frame extraction failed",
        };
      }
      const frames = batch.frames.map((f, i) => ({
        cacheRef: framePathToCacheRef(batch.batchId, i),
        timeSec: f.timeSec,
      }));
      let visionSummary: string | undefined;
      let visionNote: string | undefined;
      const apiKey = await getGeminiApiKey();
      if (apiKey && batch.frames.length > 0) {
        try {
          const settings = await readStoredSettings();
          const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> =
            [
              {
                text: "Summarize what is visible across these video keyframes in 2–4 concise sentences. Do not mention file paths.",
              },
            ];
          for (const fr of batch.frames.slice(0, 8)) {
            const buf = await fs.readFile(fr.path);
            parts.push({
              inlineData: { mimeType: "image/jpeg", data: buf.toString("base64") },
            });
          }
          const ai = new GoogleGenAI({ apiKey });
          const response = await ai.models.generateContent({
            model: settings.model.geminiModel,
            contents: [{ role: "user", parts }],
          });
          visionSummary = (response.text ?? "").trim() || undefined;
        } catch {
          visionNote = "Vision summary unavailable (Gemini request failed).";
        }
      } else if (!apiKey) {
        visionNote = "Vision summary unavailable (no Gemini API key).";
      }
      return {
        ok: true,
        batchId: batch.batchId,
        cachePath: batch.cachePath,
        frameCount: frames.length,
        frames,
        visionSummary,
        visionNote,
      };
    }
    case "transcribe_clip": {
      const { clipId, applySubtitles, captionStyle } = args as {
        clipId: string;
        applySubtitles?: boolean;
        captionStyle?: "lower-third" | "bold-center" | "outline";
      };
      const snapshot = await readProject();
      const resolved = PT.resolveClipSourceMedia(snapshot, clipId);
      if (!resolved.ok) return { error: resolved.error };
      const apiKey = await getGeminiApiKey();
      if (!apiKey) {
        return { error: "No Gemini API key configured for transcription" };
      }
      const settings = await readStoredSettings();
      let transcript;
      try {
        transcript = await transcribeMediaFile({
          absolutePath: resolved.absolutePath,
          apiKey,
          modelId: settings.model.geminiModel,
          startSec: resolved.sourceStartSec,
          endSec: resolved.sourceEndSec,
        });
      } catch (e) {
        return {
          error: e instanceof Error ? e.message : "Transcription failed",
        };
      }
      if (applySubtitles) {
        return withMutatingProject((p) => {
          const apply = PT.applySubtitleCues(p, {
            clipId,
            cues: transcript.cues,
            captionStyle,
          });
          if (apply && typeof apply === "object" && "error" in apply) {
            return apply;
          }
          return {
            ok: true,
            clipId,
            cueCount: transcript.cues.length,
            rawText: transcript.rawText,
            subtitlesApplied: true,
          };
        });
      }
      return {
        ok: true,
        clipId,
        cueCount: transcript.cues.length,
        cues: transcript.cues,
        rawText: transcript.rawText,
      };
    }
    case "detect_silences": {
      const a = args as {
        clipId: string;
        noiseDb?: number;
        minDurationSec?: number;
      };
      const snapshot = await readProject();
      const resolved = PT.resolveClipSourceMedia(snapshot, a.clipId);
      if (!resolved.ok) return { error: resolved.error };
      try {
        await fs.access(resolved.absolutePath);
      } catch {
        return { error: "Media file not found on disk" };
      }
      try {
        const { silences } = await detectSilencesInMedia(resolved.absolutePath, {
          startSec: resolved.sourceStartSec,
          endSec: resolved.sourceEndSec,
          noiseDb: a.noiseDb,
          minDurationSec: a.minDurationSec,
        });
        return { ok: true, clipId: a.clipId, silences };
      } catch (e) {
        return {
          error: e instanceof Error ? e.message : "Silence detection failed",
        };
      }
    }
    case "cut_silences": {
      const a = args as {
        clipId: string;
        noiseDb?: number;
        minDurationSec?: number;
      };
      const snapshot = await readProject();
      const resolved = PT.resolveClipSourceMedia(snapshot, a.clipId);
      if (!resolved.ok) return { error: resolved.error };
      try {
        await fs.access(resolved.absolutePath);
      } catch {
        return { error: "Media file not found on disk" };
      }
      let silences: { startSec: number; endSec: number }[];
      try {
        const detected = await detectSilencesInMedia(resolved.absolutePath, {
          startSec: resolved.sourceStartSec,
          endSec: resolved.sourceEndSec,
          noiseDb: a.noiseDb,
          minDurationSec: a.minDurationSec,
        });
        silences = detected.silences;
      } catch (e) {
        return {
          error: e instanceof Error ? e.message : "Silence detection failed",
        };
      }
      return withMutatingProject((p) => PT.cutSilences(p, a.clipId, silences));
    }
    case "set_caption_style":
      return withMutatingProject((p) =>
        PT.setCaptionStyle(
          p,
          args as Parameters<typeof PT.setCaptionStyle>[1],
        ),
      );
    case "set_duck":
      return withMutatingProject((p) =>
        PT.setDuck(p, args as Parameters<typeof PT.setDuck>[1]),
      );
    default:
      return { error: `unhandled tool ${name}` };
  }
}
