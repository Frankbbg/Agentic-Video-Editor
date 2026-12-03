import { NextResponse } from "next/server";
import { z } from "zod";
import { parseJsonBody } from "@/lib/http-utils";
import { readProject, withProjectMutation } from "@/lib/project-store";
import { transcribeMediaFile } from "@/ai/transcription";
import { getGeminiApiKeyResult, readStoredSettings } from "@/settings/api-keys";
import * as PT from "@/tools/project-tools";

export const runtime = "nodejs";

const bodySchema = z.object({
  clipId: z.string().uuid(),
  applySubtitles: z.boolean().optional(),
});

export async function POST(req: Request) {
  const body = await parseJsonBody(req);
  if (!body.ok) return body.response;

  const parsed = bodySchema.safeParse(body.data);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const { clipId, applySubtitles } = parsed.data;

  const snapshot = await readProject();
  const resolved = PT.resolveClipSourceMedia(snapshot, clipId);
  if (!resolved.ok) {
    return NextResponse.json({ error: resolved.error }, { status: 404 });
  }

  const keyRes = await getGeminiApiKeyResult();
  if (keyRes.status !== "ok") {
    return NextResponse.json(
      {
        error:
          keyRes.status === "missing"
            ? "No Gemini API key saved. Add one in Settings."
            : "Saved Gemini API key could not be decrypted.",
      },
      { status: 400 },
    );
  }

  const settings = await readStoredSettings();

  try {
    const transcript = await transcribeMediaFile({
      absolutePath: resolved.absolutePath,
      apiKey: keyRes.key,
      modelId: settings.model.geminiModel,
      startSec: resolved.sourceStartSec,
      endSec: resolved.sourceEndSec,
      signal: req.signal,
    });

    if (applySubtitles) {
      const outcome = await withProjectMutation(async (p) => {
        const apply = PT.applySubtitleCues(p, { clipId, cues: transcript.cues });
        if (apply && typeof apply === "object" && "error" in apply) {
          return { error: (apply as { error: string }).error };
        }
        return { ok: true as const, project: structuredClone(p) };
      });
      if ("error" in outcome) {
        return NextResponse.json({ error: outcome.error }, { status: 400 });
      }
      return NextResponse.json({
        ok: true,
        cues: transcript.cues,
        rawText: transcript.rawText,
        project: outcome.project,
        subtitlesApplied: true,
      });
    }

    return NextResponse.json({
      ok: true,
      cues: transcript.cues,
      rawText: transcript.rawText,
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json(
      {
        error: e instanceof Error ? e.message : "Transcription failed",
      },
      { status: 502 },
    );
  }
}