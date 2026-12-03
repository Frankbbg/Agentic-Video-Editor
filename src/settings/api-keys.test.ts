import fs from "fs/promises";
import os from "os";
import path from "path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getSettingsJsonPath } from "@/lib/paths";
import {
  readStoredSettings,
  updateSettingsAtomic,
} from "@/settings/api-keys";
import { decryptApiKey } from "@/security/encryption";

let tmpDataDir = "";
let prevDataDir: string | undefined;

beforeAll(async () => {
  prevDataDir = process.env.DATA_DIR;
  tmpDataDir = await fs.mkdtemp(
    path.join(os.tmpdir(), "video-editor-settings-test-"),
  );
  process.env.DATA_DIR = tmpDataDir;
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("API_KEY_ENCRYPTION_SECRET", "test-secret-32-chars-minimum!!");
});

afterAll(async () => {
  vi.unstubAllEnvs();
  if (prevDataDir === undefined) {
    delete process.env.DATA_DIR;
  } else {
    process.env.DATA_DIR = prevDataDir;
  }
  if (tmpDataDir) {
    await fs.rm(tmpDataDir, { recursive: true, force: true });
  }
});

describe("api-keys persistence", () => {
  it("encrypts keys and writes settings atomically", async () => {
    const stored = await updateSettingsAtomic({
      geminiApiKey: "sk-gemini-test",
      kimiApiKey: "sk-kimi-test",
    });
    expect(stored.encryptedGeminiKey).toBeDefined();
    expect(stored.encryptedKimiKey).toBeDefined();
    expect(stored.encryptedGeminiKey).not.toContain("sk-gemini-test");

    const reread = await readStoredSettings();
    expect(decryptApiKey(reread.encryptedGeminiKey!)).toBe("sk-gemini-test");
    expect(decryptApiKey(reread.encryptedKimiKey!)).toBe("sk-kimi-test");

    const raw = await fs.readFile(getSettingsJsonPath(), "utf-8");
    expect(raw).toContain("encryptedGeminiKey");
    expect(raw).not.toContain("sk-gemini-test");
  });
});