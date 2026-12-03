import { NextResponse } from "next/server";
import { z } from "zod";
import { parseJsonBody } from "@/lib/http-utils";
import { readProject } from "@/lib/project-store";
import { detectSilencesInMedia } from "@/lib/silence-detect";
import * as PT from "@/tools/project-tools";

export const runtime = "nodejs";

const bodySchema = z.object({
  clipId: z.string().uuid(),
  noiseDb: z.number().max(0).optional(),
  minDurationSec: z.number().positive().optional(),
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

  const { clipId, noiseDb, minDurationSec } = parsed.data;
  const snapshot = await readProject();
  const resolved = PT.resolveClipSourceMedia(snapshot, clipId);
  if (!resolved.ok) {
    return NextResponse.json({ error: resolved.error }, { status: 404 });
  }

  try {
    const { silences } = await detectSilencesInMedia(resolved.absolutePath, {
      startSec: resolved.sourceStartSec,
      endSec: resolved.sourceEndSec,
      noiseDb,
      minDurationSec,
    });
    return NextResponse.json({ ok: true, clipId, silences });
  } catch (e) {
    console.error(e);
    return NextResponse.json(
      {
        error: e instanceof Error ? e.message : "Silence detection failed",
      },
      { status: 502 },
    );
  }
}