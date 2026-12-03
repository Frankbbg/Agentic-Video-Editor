import { describe, expect, it } from "vitest";
import {
  DEFAULT_GEMINI_MODEL,
  DEFAULT_KIMI_MODEL,
  migrateModelSettings,
  modelSettingsSchema,
} from "@/settings/model-settings";

describe("migrateModelSettings", () => {
  it("upgrades obsolete Gemini 2.x and shut-down Gemini 3 preview ids", () => {
    for (const oldId of [
      "gemini-2.5-pro",
      "gemini-3.1-flash-lite-preview",
      "gemini-3.1-flash-live-preview",
      "gemini-3-pro-preview",
    ]) {
      const m = migrateModelSettings({
        provider: "gemini",
        geminiModel: oldId,
        kimiModel: DEFAULT_KIMI_MODEL,
        kimiBaseUrl: "https://api.moonshot.ai/v1",
        perProjectOverride: false,
      });
      expect(m.geminiModel).toBe(DEFAULT_GEMINI_MODEL);
    }
  });

  it("upgrades retired Kimi K2 / moonshot-v1 ids to active default", () => {
    for (const oldKimi of ["kimi-k2.5", "kimi-k2-0711-preview", "moonshot-v1-32k"]) {
      const m = migrateModelSettings({
        provider: "kimi",
        geminiModel: DEFAULT_GEMINI_MODEL,
        kimiModel: oldKimi,
        kimiBaseUrl: "https://api.moonshot.ai/v1",
        perProjectOverride: false,
      });
      expect(m.kimiModel).toBe(DEFAULT_KIMI_MODEL);
    }
  });

  it("preserves active Gemini & Kimi model ids", () => {
    const m = migrateModelSettings({
      provider: "gemini",
      geminiModel: "gemini-3.8-flash",
      kimiModel: "kimi-k3.1-pro-highspeed",
      kimiBaseUrl: "https://api.moonshot.ai/v1",
      perProjectOverride: false,
    });
    expect(m.geminiModel).toBe("gemini-3.8-flash");
    expect(m.kimiModel).toBe("kimi-k3.1-pro-highspeed");
  });

  it("modelSettingsSchema rejects disallowed Kimi base URL", () => {
    expect(() =>
      modelSettingsSchema.parse({
        provider: "kimi",
        geminiModel: DEFAULT_GEMINI_MODEL,
        kimiModel: DEFAULT_KIMI_MODEL,
        kimiBaseUrl: "https://evil.example/v1",
        perProjectOverride: false,
      }),
    ).toThrow();
  });
});
