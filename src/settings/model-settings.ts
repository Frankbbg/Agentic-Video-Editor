import { z } from "zod";
import { assertKimiBaseUrl } from "@/settings/kimi-base-url";

export const providerSchema = z.enum(["gemini", "kimi"]);
export type ProviderId = z.infer<typeof providerSchema>;

/** Current default Gemini API model id (GA). */
export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash";
/** Current default Kimi / Moonshot API model id. */
export const DEFAULT_KIMI_MODEL = "kimi-k3.1-pro";

/** Plain object schema (supports `.partial()` on API bodies before merge + parse). */
export const modelSettingsObjectSchema = z.object({
  provider: providerSchema,
  /** Gemini API model id */
  geminiModel: z.string().trim().min(1).default(DEFAULT_GEMINI_MODEL),
  /** Kimi / Moonshot model id */
  kimiModel: z.string().trim().min(1).default(DEFAULT_KIMI_MODEL),
  /** OpenAI-compatible base URL for Kimi (Moonshot). */
  kimiBaseUrl: z.string().default("https://api.moonshot.ai/v1"),
  /** Reserved for per-project model overrides. */
  perProjectOverride: z.boolean().default(false),
});

export const modelSettingsSchema = modelSettingsObjectSchema
  .superRefine((data, ctx) => {
    try {
      assertKimiBaseUrl(data.kimiBaseUrl);
    } catch (e) {
      ctx.addIssue({
        code: "custom",
        message: e instanceof Error ? e.message : "Invalid Kimi base URL",
        path: ["kimiBaseUrl"],
      });
    }
  })
  .transform((data) => ({
    ...data,
    kimiBaseUrl: assertKimiBaseUrl(data.kimiBaseUrl),
  }));

export type ModelSettings = z.infer<typeof modelSettingsSchema>;

export const defaultModelSettings: ModelSettings = {
  provider: "gemini",
  geminiModel: DEFAULT_GEMINI_MODEL,
  kimiModel: DEFAULT_KIMI_MODEL,
  kimiBaseUrl: "https://api.moonshot.ai/v1",
  perProjectOverride: false,
};

/** Active Gemini models compatible with `generateContent` + function calling. */
export const GEMINI_MODEL_OPTIONS = [
  {
    id: "gemini-3.5-flash",
    label: "Gemini 3.5 Flash (Recommended)",
  },
  {
    id: "gemini-3.5-flash-lite",
    label: "Gemini 3.5 Flash-Lite (Fast)",
  },
  {
    id: "gemini-3.1-pro-preview",
    label: "Gemini 3.1 Pro (Preview)",
  },
  {
    id: "gemini-3.8-flash",
    label: "Gemini 3.8 Flash",
  },
] as const;

/** Active Kimi / Moonshot chat & tool-calling models (API key required). */
export const KIMI_MODEL_OPTIONS = [
  { id: "kimi-k3.1-pro", label: "Kimi K3.1 Pro (Recommended)" },
  { id: "kimi-k3.1-pro-highspeed", label: "Kimi K3.1 Pro Highspeed" },
  { id: "kimi-k3", label: "Kimi K3" },
] as const;

const OBSOLETE_GEMINI_IDS = new Set([
  "gemini-3-pro-preview",
  "gemini-3.1-flash-lite-preview",
  "gemini-3.1-flash-live-preview",
  "gemini-2.5-pro",
  "gemini-2.5-flash",
  "gemini-2.0-flash",
  "gemini-2.0-flash-thinking-exp",
  "gemini-1.5-pro",
  "gemini-1.5-flash",
]);

const OBSOLETE_KIMI_IDS = new Set([
  "kimi-k2.5",
  "kimi-k2-0711-preview",
  "moonshot-v1-8k",
  "moonshot-v1-32k",
  "moonshot-v1-128k",
]);

/** Map saved settings to current active defaults when a retired Gemini or Kimi id is stored. */
export function migrateModelSettings(model: ModelSettings): ModelSettings {
  let geminiModel = model.geminiModel;
  if (
    OBSOLETE_GEMINI_IDS.has(geminiModel) ||
    /^gemini-1\.5-/.test(geminiModel) ||
    /^gemini-2\./.test(geminiModel)
  ) {
    geminiModel = DEFAULT_GEMINI_MODEL;
  }

  let kimiModel = model.kimiModel;
  if (OBSOLETE_KIMI_IDS.has(kimiModel) || /^moonshot-v1-/.test(kimiModel)) {
    kimiModel = DEFAULT_KIMI_MODEL;
  }

  return { ...model, geminiModel, kimiModel };
}
