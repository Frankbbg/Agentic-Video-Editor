import { NextResponse } from "next/server";
import { z } from "zod";
import { parseJsonBody } from "@/lib/http-utils";
import {
  getGeminiApiKeyResult,
  getKimiApiKeyResult,
  readStoredSettings,
  updateSettingsAtomic,
} from "@/settings/api-keys";
import { modelSettingsObjectSchema } from "@/settings/model-settings";

export const runtime = "nodejs";

const postBodySchema = z.object({
  model: modelSettingsObjectSchema.partial().optional(),
  geminiApiKey: z.string().optional(),
  kimiApiKey: z.string().optional(),
});

async function buildPublicSettingsResponse() {
  const s = await readStoredSettings();
  const [gem, kimi] = await Promise.all([
    getGeminiApiKeyResult(),
    getKimiApiKeyResult(),
  ]);
  return {
    model: s.model,
    geminiKeySaved: Boolean(s.encryptedGeminiKey),
    kimiKeySaved: Boolean(s.encryptedKimiKey),
    geminiKeyCorrupted: gem.status === "decrypt_error",
    kimiKeyCorrupted: kimi.status === "decrypt_error",
  };
}

export async function GET() {
  try {
    return NextResponse.json(await buildPublicSettingsResponse());
  } catch (e) {
    console.error(e);
    return NextResponse.json(
      { error: "Failed to read settings" },
      { status: 500 },
    );
  }
}

export async function POST(req: Request) {
  const body = await parseJsonBody(req);
  if (!body.ok) return body.response;

  try {
    const parsed = postBodySchema.safeParse(body.data);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid body", details: parsed.error.flatten() },
        { status: 400 },
      );
    }
    await updateSettingsAtomic(parsed.data);
    return NextResponse.json({
      ok: true,
      ...(await buildPublicSettingsResponse()),
    });
  } catch (e) {
    console.error(e);
    if (e instanceof z.ZodError) {
      const first = e.issues[0];
      return NextResponse.json(
        { error: first?.message ?? "Invalid settings" },
        { status: 400 },
      );
    }
    return NextResponse.json({ error: "Save failed" }, { status: 500 });
  }
}
