"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { KIMI_BASE_URL_PRESETS } from "@/settings/kimi-base-url";
import {
  GEMINI_MODEL_OPTIONS,
  KIMI_MODEL_OPTIONS,
  type ModelSettings,
} from "@/settings/model-settings";

type DiscoveredModelOption = { id: string; label: string; source?: string };

type SettingsResponse = {
  model: ModelSettings;
  geminiKeySaved: boolean;
  kimiKeySaved: boolean;
  geminiKeyCorrupted?: boolean;
  kimiKeyCorrupted?: boolean;
  error?: string;
};

type SaveResponse = {
  ok?: boolean;
  error?: string;
  details?: unknown;
  geminiKeySaved?: boolean;
  kimiKeySaved?: boolean;
  geminiKeyCorrupted?: boolean;
  kimiKeyCorrupted?: boolean;
  model?: ModelSettings;
};

export default function SettingsPage() {
  const providerSelectId = useId();
  const geminiModelId = useId();
  const geminiKeyId = useId();
  const kimiBaseUrlId = useId();
  const kimiModelId = useId();
  const kimiKeyId = useId();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [clearingKey, setClearingKey] = useState<"gemini" | "kimi" | null>(
    null,
  );
  const [testing, setTesting] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);
  const [connectionMessage, setConnectionMessage] = useState<{
    text: string;
    isError: boolean;
  } | null>(null);
  const [model, setModel] = useState<ModelSettings | null>(null);
  const [savedSignature, setSavedSignature] = useState<string | null>(null);
  const [geminiKeySaved, setGeminiKeySaved] = useState(false);
  const [kimiKeySaved, setKimiKeySaved] = useState(false);
  const [geminiKeyCorrupted, setGeminiKeyCorrupted] = useState(false);
  const [kimiKeyCorrupted, setKimiKeyCorrupted] = useState(false);
  const [geminiKey, setGeminiKey] = useState("");
  const [kimiKey, setKimiKey] = useState("");
  const [geminiModels, setGeminiModels] = useState<DiscoveredModelOption[]>(
    () => [...GEMINI_MODEL_OPTIONS],
  );
  const [kimiModels, setKimiModels] = useState<DiscoveredModelOption[]>(() => [
    ...KIMI_MODEL_OPTIONS,
  ]);
  const [modelsListSource, setModelsListSource] = useState<
    "live" | "static" | null
  >(null);

  const dirty = useMemo(() => {
    if (!model || savedSignature === null) return false;
    return (
      JSON.stringify(model) !== savedSignature ||
      geminiKey.trim().length > 0 ||
      kimiKey.trim().length > 0
    );
  }, [model, savedSignature, geminiKey, kimiKey]);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const r = await fetch("/api/settings", { cache: "no-store" });
      let data: Partial<SettingsResponse> = {};
      try {
        data = (await r.json()) as Partial<SettingsResponse>;
      } catch {
        /* non-JSON error body */
      }
      if (!r.ok || !data.model) {
        setLoadError(
          data.error ?? `Failed to load settings (HTTP ${r.status}).`,
        );
        return;
      }
      setModel(data.model);
      setSavedSignature(JSON.stringify(data.model));
      setGeminiKeySaved(Boolean(data.geminiKeySaved));
      setKimiKeySaved(Boolean(data.kimiKeySaved));
      setGeminiKeyCorrupted(Boolean(data.geminiKeyCorrupted));
      setKimiKeyCorrupted(Boolean(data.kimiKeyCorrupted));
      setGeminiKey("");
      setKimiKey("");
      setSaveMessage(null);
      setConnectionMessage(null);
    } catch (e) {
      setLoadError(
        e instanceof Error
          ? e.message
          : "Network error while loading settings.",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const refreshModelOptions = useCallback(async (provider: ModelSettings["provider"]) => {
    try {
      const r = await fetch(`/api/settings/models?provider=${provider}`, {
        cache: "no-store",
      });
      const data = (await r.json()) as {
        models?: DiscoveredModelOption[];
        source?: "live" | "static";
      };
      const rows = data.models?.length
        ? data.models
        : provider === "gemini"
          ? [...GEMINI_MODEL_OPTIONS]
          : [...KIMI_MODEL_OPTIONS];
      if (provider === "gemini") setGeminiModels(rows);
      else setKimiModels(rows);
      setModelsListSource(data.source ?? "static");
    } catch {
      if (provider === "gemini") setGeminiModels([...GEMINI_MODEL_OPTIONS]);
      else setKimiModels([...KIMI_MODEL_OPTIONS]);
      setModelsListSource("static");
    }
  }, []);

  const activeProvider = model?.provider;
  useEffect(() => {
    if (!activeProvider) return;
    void refreshModelOptions(activeProvider);
  }, [activeProvider, refreshModelOptions]);

  const save = async () => {
    if (!model) return;
    setSaving(true);
    setSaveMessage(null);
    try {
      const r = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          ...(geminiKey.trim() ? { geminiApiKey: geminiKey.trim() } : {}),
          ...(kimiKey.trim() ? { kimiApiKey: kimiKey.trim() } : {}),
        }),
      });
      let data: SaveResponse = {};
      try {
        data = (await r.json()) as SaveResponse;
      } catch {
        /* ignore non-JSON body */
      }
      if (!r.ok) {
        const extra =
          data.details != null ? ` ${JSON.stringify(data.details)}` : "";
        setSaveMessage({
          text: `${data.error ?? `Save failed (HTTP ${r.status})`}.${extra}`,
          isError: true,
        });
        return;
      }
      setGeminiKeySaved(Boolean(data.geminiKeySaved));
      setKimiKeySaved(Boolean(data.kimiKeySaved));
      setGeminiKeyCorrupted(Boolean(data.geminiKeyCorrupted));
      setKimiKeyCorrupted(Boolean(data.kimiKeyCorrupted));
      setGeminiKey("");
      setKimiKey("");
      if (data.model) {
        setModel(data.model);
        setSavedSignature(JSON.stringify(data.model));
      } else {
        setSavedSignature(JSON.stringify(model));
      }
      setSaveMessage({
        text: "Settings saved successfully.",
        isError: false,
      });
      setConnectionMessage(null);
    } catch (e) {
      setSaveMessage({
        text:
          e instanceof Error
            ? `Save failed: ${e.message}`
            : "Network error while saving settings.",
        isError: true,
      });
    } finally {
      setSaving(false);
    }
  };

  const clearKey = async (provider: "gemini" | "kimi") => {
    setClearingKey(provider);
    setSaveMessage(null);
    try {
      const payload =
        provider === "gemini" ? { geminiApiKey: "" } : { kimiApiKey: "" };
      const r = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      let data: SaveResponse = {};
      try {
        data = (await r.json()) as SaveResponse;
      } catch {
        /* ignore non-JSON body */
      }
      if (!r.ok) {
        setSaveMessage({
          text: data.error ?? `Could not clear API key (HTTP ${r.status}).`,
          isError: true,
        });
        return;
      }
      setGeminiKeySaved(Boolean(data.geminiKeySaved));
      setKimiKeySaved(Boolean(data.kimiKeySaved));
      setGeminiKeyCorrupted(Boolean(data.geminiKeyCorrupted));
      setKimiKeyCorrupted(Boolean(data.kimiKeyCorrupted));
      if (provider === "gemini") setGeminiKey("");
      else setKimiKey("");
      setSaveMessage({
        text:
          provider === "gemini"
            ? "Saved Gemini API key cleared."
            : "Saved Kimi / Moonshot API key cleared.",
        isError: false,
      });
      setConnectionMessage(null);
    } catch (e) {
      setSaveMessage({
        text:
          e instanceof Error
            ? `Failed to clear key: ${e.message}`
            : "Network error while clearing API key.",
        isError: true,
      });
    } finally {
      setClearingKey(null);
    }
  };

  const testConnection = async () => {
    if (!model) return;
    if (dirty) {
      setConnectionMessage({
        text: "Save your changes first — the connection test uses settings stored on the server.",
        isError: true,
      });
      return;
    }
    setTesting(true);
    setConnectionMessage(null);
    try {
      const r = await fetch("/api/test-connection", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: model.provider }),
      });
      let data: { ok?: boolean; error?: string; sample?: string } = {};
      try {
        data = (await r.json()) as typeof data;
      } catch {
        /* ignore non-JSON body */
      }
      if (r.ok && data.ok) {
        setConnectionMessage({
          text: `Connection OK. Sample: ${data.sample ?? "ok"}`,
          isError: false,
        });
      } else {
        setConnectionMessage({
          text: `Test failed: ${data.error ?? `HTTP ${r.status}`}. Verify your saved API key, model selection, and network connection.`,
          isError: true,
        });
      }
    } catch (e) {
      setConnectionMessage({
        text: `Test failed: ${e instanceof Error ? e.message : "Network error"}.`,
        isError: true,
      });
    } finally {
      setTesting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--bg)] text-[var(--text)]">
        Loading…
      </div>
    );
  }

  if (loadError || !model) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-[var(--bg)] p-8 text-[var(--text)]">
        <p className="max-w-md text-center text-base text-red-400" role="alert">
          {loadError ?? "Could not load settings."}
        </p>
        <div className="flex gap-3">
          <button
            type="button"
            onClick={() => void load()}
            className="ui-primary"
          >
            Retry
          </button>
          <Link
            href="/"
            className="ui-quiet text-[var(--text)]"
          >
            ← Back to Editor
          </Link>
        </div>
      </div>
    );
  }

  const corruptedLabels = [
    geminiKeyCorrupted ? "Google Gemini" : null,
    kimiKeyCorrupted ? "Kimi / Moonshot" : null,
  ].filter(Boolean);

  return (
    <div className="min-h-screen bg-[var(--bg)] p-8 text-[var(--text)]">
      <div className="ui-card mx-auto max-w-2xl">
        <div className="mb-6 flex items-center justify-between">
          <h1 className="text-xl font-semibold">Settings</h1>
          <div className="flex gap-4 text-sm">
            <Link href="/" className="text-[var(--muted)] hover:text-[var(--text)]">
              ← Editor
            </Link>
            <Link
              href="/export"
              className="text-[var(--muted)] hover:text-[var(--text)]"
            >
              Export
            </Link>
          </div>
        </div>

        {corruptedLabels.length > 0 && (
          <div
            className="mb-4 rounded-md border border-red-500/50 bg-red-500/10 px-3 py-2.5 text-sm text-red-200"
            role="alert"
          >
            <strong>Saved API key could not be decrypted</strong> (
            {corruptedLabels.join(" & ")}). This usually happens if{" "}
            <code className="rounded bg-black/30 px-1 text-xs">
              API_KEY_ENCRYPTION_SECRET
            </code>{" "}
            changed. Re-enter and save a new key or use <strong>Clear key</strong>{" "}
            below.
          </div>
        )}

        {dirty && (
          <div
            className="mb-4 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-100"
            role="status"
          >
            You have unsaved changes. Click <strong>Save</strong> to persist
            your provider, model, and API key settings.
          </div>
        )}

        <label htmlFor={providerSelectId} className="mb-2 block text-sm text-[var(--muted)]">
          AI provider
        </label>
        <select
          id={providerSelectId}
          value={model.provider}
          onChange={(e) =>
            setModel({
              ...model,
              provider: e.target.value as ModelSettings["provider"],
            })
          }
          className="ui-input mb-4 focus:ring-1 focus:ring-[var(--accent)]"
        >
          <option value="gemini">Google Gemini (Gemini 3.5 / 3.1 / 3.8)</option>
          <option value="kimi">
            Kimi / Moonshot (Kimi K3.x — OpenAI-compatible API)
          </option>
        </select>

        {modelsListSource && (
          <p className="mb-4 text-base text-[var(--muted)]">
            Model list:{" "}
            {modelsListSource === "live"
              ? "live from provider API"
              : "built-in fallback"}
            . Token usage totals appear in the AI chat panel during conversation.
          </p>
        )}

        {model.provider === "gemini" ? (
          <>
            <label htmlFor={geminiModelId} className="mb-2 block text-sm text-[var(--muted)]">
              Gemini model
            </label>
            <select
              id={geminiModelId}
              value={
                geminiModels.some((o) => o.id === model.geminiModel)
                  ? model.geminiModel
                  : "__custom__"
              }
              onChange={(e) => {
                const v = e.target.value;
                if (v !== "__custom__") {
                  setModel({ ...model, geminiModel: v });
                }
              }}
              className="ui-input mb-4 focus:ring-1 focus:ring-[var(--accent)]"
            >
              {geminiModels.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
              <option value="__custom__">Custom model ID…</option>
            </select>
            <label className="mb-2 block text-sm text-[var(--muted)]">
              Model ID (Gemini API)
            </label>
            <input
              value={model.geminiModel}
              onChange={(e) =>
                setModel({ ...model, geminiModel: e.target.value.trim() })
              }
              className="ui-input mb-4 font-mono focus:ring-1 focus:ring-[var(--accent)]"
              placeholder="e.g. gemini-3.5-flash"
            />
            <div className="mb-2 flex items-center justify-between">
              <label htmlFor={geminiKeyId} className="block text-sm text-[var(--muted)]">
                Google AI API key
              </label>
              {(geminiKeySaved || geminiKeyCorrupted) && (
                <button
                  type="button"
                  disabled={clearingKey !== null || saving}
                  onClick={() => void clearKey("gemini")}
                  className="ui-quiet text-red-300"
                >
                  {clearingKey === "gemini" ? "Clearing…" : "Clear key"}
                </button>
              )}
            </div>
            <input
              id={geminiKeyId}
              type="password"
              value={geminiKey}
              onChange={(e) => setGeminiKey(e.target.value)}
              placeholder={
                geminiKeyCorrupted
                  ? "Stored key unreadable — enter new key"
                  : geminiKeySaved
                    ? "•••••••• (saved — enter new to replace)"
                    : "Paste Google AI API key"
              }
              className="ui-input mb-4 font-mono focus:ring-1 focus:ring-[var(--accent)]"
            />
            <p className="mb-4 text-base text-[var(--muted)]">
              Keys are encrypted at rest. Set{" "}
              <code className="rounded bg-[var(--surface-2)] px-1">
                API_KEY_ENCRYPTION_SECRET
              </code>{" "}
              in production.
            </p>
          </>
        ) : (
          <>
            <label htmlFor={kimiBaseUrlId} className="mb-2 block text-sm text-[var(--muted)]">
              Kimi / Moonshot base URL
            </label>
            <input
              id={kimiBaseUrlId}
              value={model.kimiBaseUrl}
              onChange={(e) =>
                setModel({ ...model, kimiBaseUrl: e.target.value })
              }
              className="ui-input mb-4 font-mono focus:ring-1 focus:ring-[var(--accent)]"
            />
            <div className="mb-4 flex flex-wrap items-center gap-2 text-sm text-[var(--muted)]">
              <span>Endpoints:</span>
              {KIMI_BASE_URL_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() =>
                    setModel({ ...model, kimiBaseUrl: preset.url })
                  }
                  className={`h-9 rounded-lg px-3 text-sm transition ${
                    model.kimiBaseUrl.replace(/\/+$/, "") === preset.url
                      ? "bg-[var(--surface)] text-[var(--text)] ring-1 ring-[var(--border)]"
                      : "text-[var(--muted)] hover:bg-[var(--bg)]"
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <label htmlFor={kimiModelId} className="mb-2 block text-sm text-[var(--muted)]">
              Kimi model
            </label>
            <select
              id={kimiModelId}
              value={
                kimiModels.some((o) => o.id === model.kimiModel)
                  ? model.kimiModel
                  : "__custom__"
              }
              onChange={(e) => {
                const v = e.target.value;
                if (v !== "__custom__") {
                  setModel({ ...model, kimiModel: v });
                }
              }}
              className="ui-input mb-4 focus:ring-1 focus:ring-[var(--accent)]"
            >
              {kimiModels.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
              <option value="__custom__">Custom model ID…</option>
            </select>
            <label className="mb-2 block text-sm text-[var(--muted)]">
              Model ID (Moonshot API)
            </label>
            <input
              value={model.kimiModel}
              onChange={(e) =>
                setModel({ ...model, kimiModel: e.target.value.trim() })
              }
              className="ui-input mb-4 font-mono focus:ring-1 focus:ring-[var(--accent)]"
              placeholder="e.g. kimi-k3.1-pro"
            />
            <div className="mb-2 flex items-center justify-between">
              <label htmlFor={kimiKeyId} className="block text-sm text-[var(--muted)]">
                Kimi / Moonshot API key
              </label>
              {(kimiKeySaved || kimiKeyCorrupted) && (
                <button
                  type="button"
                  disabled={clearingKey !== null || saving}
                  onClick={() => void clearKey("kimi")}
                  className="ui-quiet text-red-300"
                >
                  {clearingKey === "kimi" ? "Clearing…" : "Clear key"}
                </button>
              )}
            </div>
            <input
              id={kimiKeyId}
              type="password"
              value={kimiKey}
              onChange={(e) => setKimiKey(e.target.value)}
              placeholder={
                kimiKeyCorrupted
                  ? "Stored key unreadable — enter new key"
                  : kimiKeySaved
                    ? "•••••••• (saved — enter new to replace)"
                    : "Paste Moonshot API key"
              }
              className="ui-input mb-4 font-mono focus:ring-1 focus:ring-[var(--accent)]"
            />
            <p className="mb-4 text-base text-[var(--muted)]">
              Supports global (<code className="rounded bg-[var(--surface-2)] px-1">api.moonshot.ai</code>) and Mainland China (<code className="rounded bg-[var(--surface-2)] px-1">api.moonshot.cn</code>) HTTPS endpoints.
            </p>
          </>
        )}

        <div className="mb-2 flex items-center gap-2 text-sm text-[var(--muted)]">
          <input
            type="checkbox"
            id="perproj"
            disabled
            checked={false}
            readOnly
            className="opacity-50"
          />
          <label htmlFor="perproj">
            Per-project overrides{" "}
            <span className="text-xs text-[var(--muted)]">(Coming soon)</span>
          </label>
        </div>

        <div className="mt-6 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving || clearingKey !== null || !dirty}
            className="ui-primary"
          >
            {saving ? "Saving…" : "Save"}
          </button>
          <button
            type="button"
            onClick={() => void testConnection()}
            disabled={testing || saving || clearingKey !== null}
            className="ui-quiet text-[var(--text)]"
          >
            {testing ? "Testing…" : "Test connection"}
          </button>
        </div>

        {saveMessage && (
          <p
            role={saveMessage.isError ? "alert" : "status"}
            className={`mt-4 text-sm ${
              saveMessage.isError ? "text-red-400" : "text-[var(--text)]"
            }`}
          >
            {saveMessage.text}
          </p>
        )}
        {connectionMessage && (
          <p
            role={connectionMessage.isError ? "alert" : "status"}
            className={`mt-2 text-sm ${
              connectionMessage.isError ? "text-red-400" : "text-emerald-300"
            }`}
          >
            {connectionMessage.text}
          </p>
        )}
      </div>
    </div>
  );
}
