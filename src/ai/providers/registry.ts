import {
  geminiProviderAddendum,
  kimiProviderAddendum,
  buildVideoEditorMasterSystemPrompt,
} from "@/ai/system-prompts/video-editor-master";
import type { ChatTurnMessage, RunAgentResult } from "@/ai/providers/types";
import { runGeminiAgentTurn } from "@/ai/providers/gemini";
import { runKimiAgentTurn } from "@/ai/providers/kimi";
import type { ModelSettings } from "@/settings/model-settings";
import {
  getGeminiApiKeyResult,
  getKimiApiKeyResult,
} from "@/settings/api-keys";

export async function runAgentWithSettings(
  settings: ModelSettings,
  messages: ChatTurnMessage[],
  options?: { signal?: AbortSignal },
): Promise<RunAgentResult> {
  const base = buildVideoEditorMasterSystemPrompt();

  if (settings.provider === "gemini") {
    const keyRes = await getGeminiApiKeyResult();
    if (keyRes.status === "decrypt_error") {
      return {
        assistantMessage:
          "Your saved Google Gemini API key could not be decrypted (the encryption secret may have changed). Open Settings and re-save your key.",
      };
    }
    if (keyRes.status === "missing") {
      return {
        assistantMessage:
          "No Google Gemini API key configured. Open Settings, choose Gemini, paste your key, and save.",
      };
    }
    const system = `${base}\n\n${geminiProviderAddendum()}`;
    return runGeminiAgentTurn(
      keyRes.key,
      settings.geminiModel,
      system,
      messages,
      options,
    );
  }

  const keyRes = await getKimiApiKeyResult();
  if (keyRes.status === "decrypt_error") {
    return {
      assistantMessage:
        "Your saved Kimi / Moonshot API key could not be decrypted (the encryption secret may have changed). Open Settings and re-save your key.",
    };
  }
  if (keyRes.status === "missing") {
    return {
      assistantMessage:
        "No Kimi / Moonshot API key configured. Open Settings, choose Kimi, paste your key, and save.",
    };
  }
  const system = `${base}\n\n${kimiProviderAddendum()}`;
  return runKimiAgentTurn(
    keyRes.key,
    settings.kimiBaseUrl,
    settings.kimiModel,
    system,
    messages,
    options,
  );
}
