import { GoogleGenAI } from "@google/genai";
import { NextResponse } from "next/server";
import {
  GEMINI_MODEL_OPTIONS,
  KIMI_MODEL_OPTIONS,
  type ProviderId,
} from "@/settings/model-settings";
import { getGeminiApiKey, getKimiApiKey, getModelSettings } from "@/settings/api-keys";

export const runtime = "nodejs";

export type ModelOption = { id: string; label: string; source?: "live" | "static" };

async function discoverGeminiModels(): Promise<ModelOption[] | null> {
  const key = await getGeminiApiKey();
  if (!key) return null;
  try {
    const ai = new GoogleGenAI({ apiKey: key });
    const pager = await ai.models.list();
    const models: ModelOption[] = [];
    for await (const m of pager) {
      const name = m.name ?? "";
      const id = name.includes("/") ? name.split("/").pop()! : name;
      if (!id || !/^gemini/i.test(id)) continue;
      models.push({
        id,
        label: id,
        source: "live",
      });
    }
    return models.length > 0 ? models : null;
  } catch (e) {
    console.warn("[settings/models] Gemini list failed:", e);
    return null;
  }
}

async function discoverKimiModels(): Promise<ModelOption[] | null> {
  const [key, settings] = await Promise.all([
    getKimiApiKey(),
    getModelSettings(),
  ]);
  if (!key) return null;
  const base = settings.kimiBaseUrl.replace(/\/+$/, "");
  const url = `${base}/models`;
  try {
    const r = await fetch(url, {
      headers: { Authorization: `Bearer ${key}` },
      cache: "no-store",
    });
    if (!r.ok) return null;
    const data = (await r.json()) as {
      data?: Array<{ id?: string }>;
    };
    const rows = data.data ?? [];
    const models: ModelOption[] = rows
      .map((row) => row.id)
      .filter((id): id is string => typeof id === "string" && id.length > 0)
      .map((id) => ({ id, label: id, source: "live" as const }));
    return models.length > 0 ? models : null;
  } catch (e) {
    console.warn("[settings/models] Kimi list failed:", e);
    return null;
  }
}

function staticFallback(provider: ProviderId): ModelOption[] {
  const rows =
    provider === "gemini" ? GEMINI_MODEL_OPTIONS : KIMI_MODEL_OPTIONS;
  return rows.map((o) => ({ id: o.id, label: o.label, source: "static" }));
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const providerRaw = url.searchParams.get("provider");
  const provider: ProviderId =
    providerRaw === "kimi" ? "kimi" : "gemini";

  try {
    const live =
      provider === "gemini"
        ? await discoverGeminiModels()
        : await discoverKimiModels();
    const models = live ?? staticFallback(provider);
    return NextResponse.json({
      provider,
      models,
      source: live ? "live" : "static",
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json({
      provider,
      models: staticFallback(provider),
      source: "static",
      warning: "Live model discovery failed; using built-in list.",
    });
  }
}