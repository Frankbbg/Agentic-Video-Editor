import {
  FunctionCallingConfigMode,
  GoogleGenAI,
  type Content,
  type FunctionCall,
  type GenerateContentResponseUsageMetadata,
  type Part,
} from "@google/genai";
import { VIDEO_EDITOR_FUNCTION_DECLARATIONS } from "@/ai/tool-declarations";
import type {
  ChatTurnMessage,
  PendingActionPayload,
  ProviderTurnOptions,
  RunAgentResult,
  TokenUsage,
  ToolCallLog,
} from "@/ai/providers/types";
import { toGeminiFunctionResponseStruct } from "@/ai/providers/gemini-function-response";
import {
  combineAbortSignal,
  isToolName,
  summarizeToolResult,
} from "@/ai/providers/shared";
import {
  executeTool,
  isConfirmationRequiredResult,
  isMutatingTool,
} from "@/tools/execute-tool";

const MAX_TOOL_ROUNDS = 12;
const ROUND_TIMEOUT_MS = 90_000;

function toGeminiContents(messages: ChatTurnMessage[]): Content[] {
  const out: Content[] = [];
  for (const m of messages) {
    if (m.role === "system") continue;
    const role = m.role === "assistant" ? "model" : "user";
    out.push({ role, parts: [{ text: m.content }] });
  }
  return out;
}

/**
 * Extract only user-visible text parts (explicitly excluding Gemini 3 `{ thought: true }` parts).
 */
export function extractVisibleGeminiText(parts: Part[] | undefined): string {
  if (!parts?.length) return "";
  return parts
    .filter((p) => typeof p.text === "string" && p.thought !== true)
    .map((p) => p.text as string)
    .join("")
    .trim();
}

function isPlainTextOnlyPart(part: Part): boolean {
  const keys = Object.keys(part).filter(
    (k) => (part as Record<string, unknown>)[k] !== undefined,
  );
  return keys.length === 1 && keys[0] === "text" && typeof part.text === "string";
}

function appendCollectedPart(parts: Part[], part: Part): void {
  const last = parts[parts.length - 1];
  if (last && isPlainTextOnlyPart(last) && isPlainTextOnlyPart(part)) {
    parts[parts.length - 1] = { text: `${last.text ?? ""}${part.text ?? ""}` };
    return;
  }
  parts.push(part);
}

function isToolOutputOk(output: unknown): boolean {
  if (!output || typeof output !== "object") return true;
  const o = output as Record<string, unknown>;
  return o.error == null;
}

function sanitizeConfirmationForModel(output: {
  reason: string;
  pendingAction: { toolName: string; summary: string };
}): Record<string, unknown> {
  return {
    ok: false,
    error: "confirmation_required",
    reason: output.reason,
    toolName: output.pendingAction.toolName,
    summary: output.pendingAction.summary,
    note: "An interactive Approve / Cancel confirmation card is now shown to the user. Briefly explain the pending action and wait for them to click Approve or Cancel.",
  };
}

export async function runGeminiAgentTurn(
  apiKey: string,
  modelId: string,
  systemInstruction: string,
  messages: ChatTurnMessage[],
  options?: ProviderTurnOptions,
): Promise<RunAgentResult> {
  const ai = new GoogleGenAI({ apiKey });
  const contents = toGeminiContents(messages);
  const toolTrace: string[] = [];
  const toolCalls: ToolCallLog[] = [];
  const pendingActions: PendingActionPayload[] = [];
  const usage: TokenUsage = { promptTokens: 0, outputTokens: 0, totalTokens: 0 };
  let projectMutated = false;
  let lastRoundText = "";
  let emittedVisibleTokens = false;

  const finalize = (reply: string): RunAgentResult => {
    options?.onEvent?.({
      type: "done",
      reply,
      toolCalls,
      usage,
      projectMutated,
    });
    return {
      assistantMessage: reply,
      toolTrace,
      toolCalls,
      usage,
      projectMutated,
      ...(pendingActions.length > 0 ? { pendingActions } : {}),
    };
  };

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    if (options?.signal?.aborted) {
      throw new Error("Request aborted");
    }

    const roundSignal = combineAbortSignal(options?.signal, ROUND_TIMEOUT_MS);
    const requestParams = {
      model: modelId,
      contents,
      config: {
        systemInstruction,
        tools: [{ functionDeclarations: VIDEO_EDITOR_FUNCTION_DECLARATIONS }],
        toolConfig: {
          functionCallingConfig: { mode: FunctionCallingConfigMode.AUTO },
        },
        abortSignal: roundSignal,
      },
    };

    let blockReason: string | undefined;
    let finishReason: string | undefined;
    let roundUsage: GenerateContentResponseUsageMetadata | undefined;
    let modelParts: Part[] = [];
    let calls: FunctionCall[] = [];
    let fallbackResponseText = "";

    if (options?.onEvent) {
      const stream = await ai.models.generateContentStream(requestParams);
      let emittedThisRound = false;

      for await (const chunk of stream) {
        if (options.signal?.aborted) {
          throw new Error("Request aborted");
        }
        if (chunk.usageMetadata) {
          roundUsage = chunk.usageMetadata;
        }
        if (chunk.promptFeedback?.blockReason) {
          blockReason = chunk.promptFeedback.blockReason;
        }
        const cand = chunk.candidates?.[0];
        if (cand?.finishReason) {
          finishReason = cand.finishReason;
        }
        const chunkParts = cand?.content?.parts ?? [];
        for (const part of chunkParts) {
          appendCollectedPart(modelParts, part);
          if (part.functionCall) {
            calls.push(part.functionCall);
          }
          if (
            typeof part.text === "string" &&
            part.thought !== true &&
            part.text.length > 0
          ) {
            if (!emittedThisRound && emittedVisibleTokens) {
              options.onEvent({ type: "token", text: "\n\n" });
            }
            emittedThisRound = true;
            emittedVisibleTokens = true;
            options.onEvent({ type: "token", text: part.text });
          }
        }
      }
    } else {
      const response = await ai.models.generateContent(requestParams);
      roundUsage = response.usageMetadata;
      blockReason = response.promptFeedback?.blockReason;
      const cand = response.candidates?.[0];
      finishReason = cand?.finishReason;
      modelParts = cand?.content?.parts ? [...cand.content.parts] : [];
      calls = response.functionCalls ?? [];
      fallbackResponseText = response.text?.trim() ?? "";
    }

    if (roundUsage) {
      usage.promptTokens += roundUsage.promptTokenCount ?? 0;
      usage.outputTokens += roundUsage.candidatesTokenCount ?? 0;
      usage.totalTokens += roundUsage.totalTokenCount ?? 0;
      options?.onEvent?.({ type: "usage", usage: { ...usage } });
    }

    if (blockReason) {
      return finalize(`Generation blocked: ${blockReason}`);
    }

    if (
      finishReason &&
      finishReason !== "STOP" &&
      finishReason !== "MAX_TOKENS" &&
      finishReason !== "FINISH_REASON_UNSPECIFIED"
    ) {
      return finalize(
        `Generation stopped (${finishReason}). Rephrase your request or try again.`,
      );
    }

    if (modelParts.length === 0 && calls.length === 0) {
      return finalize(
        "The model returned no content. Try again or check API quota / model name.",
      );
    }

    const roundText = extractVisibleGeminiText(modelParts);
    if (modelParts.length > 0) {
      // Preserve full parts (including thoughtSignature) for multi-round tool replay.
      contents.push({ role: "model", parts: modelParts });
    }

    if (calls.length === 0) {
      const finalText = roundText || fallbackResponseText || "(No response text)";
      return finalize(finalText);
    }

    if (roundText) {
      lastRoundText = roundText;
    }

    const ctxMessages = messages.map((m) => ({
      role: m.role,
      content: m.content,
    }));

    const responseParts: Part[] = [];
    for (const call of calls) {
      if (options?.signal?.aborted) {
        throw new Error("Request aborted");
      }
      const name = call.name ?? "";
      const args = (call.args ?? {}) as Record<string, unknown>;
      const buildFnResp = (payload: Record<string, unknown>): Part => ({
        functionResponse: {
          name,
          response: payload,
          ...(call.id ? { id: call.id } : {}),
        },
      });

      options?.onEvent?.({ type: "tool_start", name, args });

      if (!isToolName(name)) {
        const errOut = { error: "unknown_tool" };
        const summary = summarizeToolResult(errOut);
        toolTrace.push(`${name}(${JSON.stringify(args)}) -> ${summary}`);
        toolCalls.push({ name, args, result: errOut, ok: false, summary });
        options?.onEvent?.({
          type: "tool_result",
          name,
          result: errOut,
          ok: false,
        });
        responseParts.push(buildFnResp(toGeminiFunctionResponseStruct(errOut)));
        continue;
      }

      const output = await executeTool(name, args, { messages: ctxMessages });
      const summary = summarizeToolResult(output);

      if (isConfirmationRequiredResult(output)) {
        pendingActions.push(output.pendingAction);
        options?.onEvent?.({
          type: "confirmation_required",
          pendingAction: output.pendingAction,
        });
        const safeModelOutput = sanitizeConfirmationForModel(output);
        toolTrace.push(`${name}(${JSON.stringify(args)}) -> ${summary}`);
        toolCalls.push({
          name,
          args,
          result: safeModelOutput,
          ok: false,
          summary,
        });
        options?.onEvent?.({
          type: "tool_result",
          name,
          result: safeModelOutput,
          ok: false,
        });
        responseParts.push(
          buildFnResp(toGeminiFunctionResponseStruct(safeModelOutput)),
        );
        continue;
      }

      const ok = isToolOutputOk(output);
      if (ok && isMutatingTool(name)) {
        projectMutated = true;
      }

      toolTrace.push(`${name}(${JSON.stringify(args)}) -> ${summary}`);
      toolCalls.push({ name, args, result: output, ok, summary });
      options?.onEvent?.({
        type: "tool_result",
        name,
        result: output,
        ok,
      });
      responseParts.push(buildFnResp(toGeminiFunctionResponseStruct(output)));
    }

    contents.push({ role: "user", parts: responseParts });
  }

  return finalize(
    lastRoundText ||
      "Stopped after maximum tool rounds. Simplify the request or continue in a new message.",
  );
}
