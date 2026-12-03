import { NextResponse } from "next/server";
import { z } from "zod";
import { GoogleGenAI } from "@google/genai";
import { parseJsonBody } from "@/lib/http-utils";
import {
  getGeminiApiKeyResult,
  getKimiApiKeyResult,
  readStoredSettings,
} from "@/settings/api-keys";
import { assertKimiBaseUrl } from "@/settings/kimi-base-url";

export const runtime = "nodejs";

const TEST_TIMEOUT_MS = 25_000;

const bodySchema = z.object({
  provider: z.enum(["gemini", "kimi"]),
});

export async function POST(req: Request) {
  const body = await parseJsonBody(req);
  if (!body.ok) return body.response;

  const parsed = bodySchema.safeParse(body.data);
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: "Invalid body" }, { status: 400 });
  }
  const { provider } = parsed.data;

  try {
    if (provider === "gemini") {
      const keyRes = await getGeminiApiKeyResult();
      if (keyRes.status === "decrypt_error") {
        return NextResponse.json({
          ok: false,
          error:
            "Saved Gemini API key could not be decrypted. Re-enter and save your key.",
        });
      }
      if (keyRes.status === "missing") {
        return NextResponse.json({
          ok: false,
          error: "No Gemini API key saved.",
        });
      }
      const s = await readStoredSettings();
      const ai = new GoogleGenAI({ apiKey: keyRes.key });
      const result = await ai.models.generateContent({
        model: s.model.geminiModel,
        contents: [{ role: "user", parts: [{ text: "Reply with exactly: ok" }] }],
        config: {
          abortSignal: AbortSignal.timeout(TEST_TIMEOUT_MS),
        },
      });
      const text = (result.text ?? "ok").slice(0, 100);
      return NextResponse.json({ ok: true, sample: text });
    }

    const keyRes = await getKimiApiKeyResult();
    if (keyRes.status === "decrypt_error") {
      return NextResponse.json({
        ok: false,
        error:
          "Saved Kimi / Moonshot API key could not be decrypted. Re-enter and save your key.",
      });
    }
    if (keyRes.status === "missing") {
      return NextResponse.json({
        ok: false,
        error: "No Kimi / Moonshot API key saved.",
      });
    }
    const s = await readStoredSettings();
    const base = assertKimiBaseUrl(s.model.kimiBaseUrl).replace(/\/$/, "");
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${keyRes.key}`,
      },
      body: JSON.stringify({
        model: s.model.kimiModel,
        messages: [{ role: "user", content: "Reply with exactly: ok" }],
        max_completion_tokens: 64,
      }),
    });
    if (!res.ok) {
      const t = await res.text();
      return NextResponse.json({
        ok: false,
        error: `HTTP ${res.status}: ${t.slice(0, 200)}`,
      });
    }
    const data = (await res.json()) as {
      choices?: Array<{
        message?: { content?: string | null; reasoning_content?: string | null };
      }>;
    };
    const msg = data.choices?.[0]?.message;
    const sample = msg?.content?.trim() || (msg?.reasoning_content ? "ok" : "ok");
    return NextResponse.json({ ok: true, sample: sample.slice(0, 80) });
  } catch (e) {
    console.error(e);
    return NextResponse.json(
      {
        ok: false,
        error: "Connection test failed. Verify your API key, model, and network.",
      },
      { status: 502 },
    );
  }
}
