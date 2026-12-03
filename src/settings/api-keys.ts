import { randomUUID } from "crypto";
import fs from "fs/promises";
import path from "path";
import { z } from "zod";
import { decryptApiKey, encryptApiKey } from "@/security/encryption";
import { getDataDir, getSettingsJsonPath } from "@/lib/paths";
import {
  defaultModelSettings,
  migrateModelSettings,
  modelSettingsObjectSchema,
  modelSettingsSchema,
  type ModelSettings,
} from "@/settings/model-settings";

const storedSchema = z.object({
  model: modelSettingsSchema,
  encryptedGeminiKey: z.string().optional(),
  encryptedKimiKey: z.string().optional(),
});

export type StoredSettings = z.infer<typeof storedSchema>;

const emptyStored: StoredSettings = {
  model: defaultModelSettings,
};

let settingsChain: Promise<void> = Promise.resolve();

function runSettingsExclusive<T>(fn: () => Promise<T>): Promise<T> {
  const next = settingsChain.then(fn);
  settingsChain = next.then(
    () => {},
    () => {},
  );
  return next;
}

async function ensureDataDir(): Promise<void> {
  await fs.mkdir(getDataDir(), { recursive: true });
}

function recoverPreservedKeys(raw: unknown): Pick<StoredSettings, "encryptedGeminiKey" | "encryptedKimiKey"> {
  if (!raw || typeof raw !== "object") return {};
  const obj = raw as Record<string, unknown>;
  const out: Pick<StoredSettings, "encryptedGeminiKey" | "encryptedKimiKey"> = {};
  if (typeof obj.encryptedGeminiKey === "string" && obj.encryptedGeminiKey.length > 0) {
    out.encryptedGeminiKey = obj.encryptedGeminiKey;
  }
  if (typeof obj.encryptedKimiKey === "string" && obj.encryptedKimiKey.length > 0) {
    out.encryptedKimiKey = obj.encryptedKimiKey;
  }
  return out;
}

async function readStoredSettingsUnlocked(): Promise<StoredSettings> {
  await ensureDataDir();
  let rawText: string;
  try {
    rawText = await fs.readFile(getSettingsJsonPath(), "utf-8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      return structuredClone(emptyStored);
    }
    throw e;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error("settings.json contains invalid JSON; refusing to overwrite saved keys.");
  }

  const r = storedSchema.safeParse(parsed);
  if (r.success) {
    return {
      ...r.data,
      model: migrateModelSettings(r.data.model),
    };
  }

  // Schema drifted (e.g., an old model URL/field) — preserve encrypted keys while resetting invalid model fields.
  const preserved = recoverPreservedKeys(parsed);
  const rawModel =
    parsed && typeof parsed === "object" && "model" in parsed
      ? (parsed as { model?: unknown }).model
      : undefined;
  const looseModel = modelSettingsObjectSchema.partial().safeParse(rawModel);
  const candidate = {
    ...defaultModelSettings,
    ...(looseModel.success ? looseModel.data : {}),
  };
  const finalModel = modelSettingsSchema.safeParse(candidate);
  return {
    model: migrateModelSettings(
      finalModel.success ? finalModel.data : structuredClone(defaultModelSettings),
    ),
    ...preserved,
  };
}

async function writeStoredSettingsAtomic(s: StoredSettings): Promise<void> {
  await ensureDataDir();
  const target = getSettingsJsonPath();
  const tmp = path.join(getDataDir(), `.settings.${randomUUID()}.tmp.json`);
  const payload = JSON.stringify(s, null, 2);
  try {
    await fs.writeFile(tmp, payload, { encoding: "utf-8", mode: 0o600 });
    try {
      await fs.rename(tmp, target);
    } catch {
      await fs.copyFile(tmp, target);
      await fs.chmod(target, 0o600).catch(() => {});
      await fs.unlink(tmp).catch(() => {});
    }
  } catch (e) {
    await fs.unlink(tmp).catch(() => {});
    throw e;
  }
}

export async function readStoredSettings(): Promise<StoredSettings> {
  return runSettingsExclusive(() => readStoredSettingsUnlocked());
}

export async function writeStoredSettings(s: StoredSettings): Promise<void> {
  await runSettingsExclusive(() => writeStoredSettingsAtomic(s));
}

export async function getModelSettings(): Promise<ModelSettings> {
  const s = await readStoredSettings();
  return s.model;
}

export async function setModelSettings(model: ModelSettings): Promise<void> {
  await runSettingsExclusive(async () => {
    const s = await readStoredSettingsUnlocked();
    s.model = modelSettingsSchema.parse(model);
    await writeStoredSettingsAtomic(s);
  });
}

export async function setGeminiApiKey(plain: string | null): Promise<void> {
  await runSettingsExclusive(async () => {
    const s = await readStoredSettingsUnlocked();
    const trimmed = plain?.trim() ?? "";
    if (!trimmed) delete s.encryptedGeminiKey;
    else s.encryptedGeminiKey = encryptApiKey(trimmed);
    await writeStoredSettingsAtomic(s);
  });
}

export async function setKimiApiKey(plain: string | null): Promise<void> {
  await runSettingsExclusive(async () => {
    const s = await readStoredSettingsUnlocked();
    const trimmed = plain?.trim() ?? "";
    if (!trimmed) delete s.encryptedKimiKey;
    else s.encryptedKimiKey = encryptApiKey(trimmed);
    await writeStoredSettingsAtomic(s);
  });
}

/**
 * Atomically update model settings and/or API keys in a single serialized write transaction.
 */
export async function updateSettingsAtomic(patch: {
  model?: Partial<ModelSettings>;
  geminiApiKey?: string;
  kimiApiKey?: string;
}): Promise<StoredSettings> {
  return runSettingsExclusive(async () => {
    const s = await readStoredSettingsUnlocked();
    if (patch.model) {
      s.model = migrateModelSettings(
        modelSettingsSchema.parse({ ...s.model, ...patch.model }),
      );
    }
    if (patch.geminiApiKey !== undefined) {
      const trimmed = patch.geminiApiKey.trim();
      if (!trimmed) delete s.encryptedGeminiKey;
      else s.encryptedGeminiKey = encryptApiKey(trimmed);
    }
    if (patch.kimiApiKey !== undefined) {
      const trimmed = patch.kimiApiKey.trim();
      if (!trimmed) delete s.encryptedKimiKey;
      else s.encryptedKimiKey = encryptApiKey(trimmed);
    }
    await writeStoredSettingsAtomic(s);
    return structuredClone(s);
  });
}

export type DecryptedKeyResult =
  | { status: "ok"; key: string }
  | { status: "missing" }
  | { status: "decrypt_error"; error: string };

export async function getGeminiApiKeyResult(): Promise<DecryptedKeyResult> {
  const s = await readStoredSettings();
  if (!s.encryptedGeminiKey) return { status: "missing" };
  try {
    return { status: "ok", key: decryptApiKey(s.encryptedGeminiKey) };
  } catch (e) {
    return {
      status: "decrypt_error",
      error: e instanceof Error ? e.message : "Failed to decrypt Gemini API key",
    };
  }
}

export async function getKimiApiKeyResult(): Promise<DecryptedKeyResult> {
  const s = await readStoredSettings();
  if (!s.encryptedKimiKey) return { status: "missing" };
  try {
    return { status: "ok", key: decryptApiKey(s.encryptedKimiKey) };
  } catch (e) {
    return {
      status: "decrypt_error",
      error: e instanceof Error ? e.message : "Failed to decrypt Kimi API key",
    };
  }
}

export async function getGeminiApiKey(): Promise<string | null> {
  const r = await getGeminiApiKeyResult();
  return r.status === "ok" ? r.key : null;
}

export async function getKimiApiKey(): Promise<string | null> {
  const r = await getKimiApiKeyResult();
  return r.status === "ok" ? r.key : null;
}
