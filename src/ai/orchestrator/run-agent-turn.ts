/**
 * Agent turn entry point: loads persisted model settings, enforces a token-budget
 * sliding window on conversation history, injects live editor context into the
 * master system prompt, and runs the provider-specific tool/streaming loop.
 */
import { runGeminiAgentTurn } from "@/ai/providers/gemini";
import { runKimiAgentTurn } from "@/ai/providers/kimi";
import type {
  AgentTurnInput,
  AgentTurnOptions,
  ChatTurnMessage,
  RunAgentResult,
} from "@/ai/providers/types";
import {
  buildVideoEditorMasterSystemPrompt,
  geminiProviderAddendum,
  kimiProviderAddendum,
} from "@/ai/system-prompts/video-editor-master";
import {
  getGeminiApiKeyResult,
  getKimiApiKeyResult,
  getModelSettings,
} from "@/settings/api-keys";

export const SLIDING_WINDOW_MAX_MESSAGES = 30;
export const SLIDING_WINDOW_MAX_CHARS = 24_000;

/**
 * Enforce a bounded character and turn-count sliding window over incoming chat
 * history so long editing sessions never blow up provider context limits.
 * Always preserves at least the most recent message and trims orphaned leading
 * assistant turns when older user messages were dropped.
 */
export function applyConversationSlidingWindow(
  messages: ChatTurnMessage[],
  options?: { maxMessages?: number; maxChars?: number },
): ChatTurnMessage[] {
  if (messages.length === 0) return [];
  const maxMessages = options?.maxMessages ?? SLIDING_WINDOW_MAX_MESSAGES;
  const maxChars = options?.maxChars ?? SLIDING_WINDOW_MAX_CHARS;

  const kept: ChatTurnMessage[] = [];
  let charCount = 0;

  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    const len = msg.content.length;
    if (kept.length > 0 && (kept.length >= maxMessages || charCount + len > maxChars)) {
      break;
    }
    kept.push(msg);
    charCount += len;
  }

  kept.reverse();

  // Drop orphaned leading assistant messages when earlier user messages were truncated
  // (Gemini requires the conversation history to start with a user turn).
  if (kept.length > 1) {
    const firstUserIdx = kept.findIndex((m) => m.role === "user");
    if (firstUserIdx > 0) {
      return kept.slice(firstUserIdx);
    }
  }

  return kept;
}

function makeConfigErrorResult(
  message: string,
  options?: AgentTurnOptions,
): RunAgentResult {
  options?.onEvent?.({ type: "token", text: message });
  options?.onEvent?.({
    type: "done",
    reply: message,
    toolCalls: [],
    projectMutated: false,
  });
  return {
    assistantMessage: message,
    toolCalls: [],
    projectMutated: false,
  };
}

export async function runAgentTurn(
  messages: ChatTurnMessage[],
  options?: AgentTurnOptions,
): Promise<RunAgentResult> {
  const model = await getModelSettings();
  const windowedMessages = applyConversationSlidingWindow(messages);
  const base = buildVideoEditorMasterSystemPrompt(options?.editorContext);

  if (model.provider === "gemini") {
    const keyRes = await getGeminiApiKeyResult();
    if (keyRes.status === "decrypt_error") {
      return makeConfigErrorResult(
        "Your saved Google Gemini API key could not be decrypted (the encryption secret may have changed). Open Settings and re-save your key.",
        options,
      );
    }
    if (keyRes.status === "missing") {
      return makeConfigErrorResult(
        "No Google Gemini API key configured. Open Settings, choose Gemini, paste your key, and save.",
        options,
      );
    }
    const system = `${base}\n\n${geminiProviderAddendum()}`;
    return runGeminiAgentTurn(
      keyRes.key,
      model.geminiModel,
      system,
      windowedMessages,
      {
        signal: options?.signal,
        onEvent: options?.onEvent,
      },
    );
  }

  const keyRes = await getKimiApiKeyResult();
  if (keyRes.status === "decrypt_error") {
    return makeConfigErrorResult(
      "Your saved Kimi / Moonshot API key could not be decrypted (the encryption secret may have changed). Open Settings and re-save your key.",
      options,
    );
  }
  if (keyRes.status === "missing") {
    return makeConfigErrorResult(
      "No Kimi / Moonshot API key configured. Open Settings, choose Kimi, paste your key, and save.",
      options,
    );
  }
  const system = `${base}\n\n${kimiProviderAddendum()}`;
  return runKimiAgentTurn(
    keyRes.key,
    model.kimiBaseUrl,
    model.kimiModel,
    system,
    windowedMessages,
    {
      signal: options?.signal,
      onEvent: options?.onEvent,
    },
  );
}

export async function runAgentTurnFromInput(
  input: AgentTurnInput,
): Promise<RunAgentResult> {
  return runAgentTurn(input.messages, {
    editorContext: input.editorContext,
    signal: input.signal,
    onEvent: input.onEvent,
  });
}
