import fs from "fs/promises";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getOrCreateThumbnail } from "@/lib/media-thumbnail";

export const runtime = "nodejs";

const assetIdSchema = z.string().uuid();

type Ctx = { params: Promise<{ assetId: string }> };

export async function GET(_req: Request, ctx: Ctx) {
  const { assetId: raw } = await ctx.params;
  const parsed = assetIdSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid asset id" }, { status: 400 });
  }

  const result = await getOrCreateThumbnail(parsed.data);
  if (!result.ok) {
    return NextResponse.json({ error: "Thumbnail not available" }, { status: 404 });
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