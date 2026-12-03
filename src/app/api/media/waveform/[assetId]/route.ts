import fs from "fs/promises";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getOrCreateWaveform } from "@/lib/media-waveform";

export const runtime = "nodejs";

const assetIdSchema = z.string().uuid();

type Ctx = { params: Promise<{ assetId: string }> };

export async function GET(_req: Request, ctx: Ctx) {
  const { assetId: raw } = await ctx.params;
  const parsed = assetIdSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid asset id" }, { status: 400 });
  }

  const result = await getOrCreateWaveform(parsed.data);
  if (!result.ok) {
    return NextResponse.json({ error: "Waveform not available" }, { status: 404 });
  }

  const body = await fs.readFile(result.filePath);
  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": result.mime,
      "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
    },
  });
}