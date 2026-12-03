import { getOpenAiToolSpecs, type OpenAiToolSpec } from "@/ai/tool-declarations";
import type {
  ChatTurnMessage,
  PendingActionPayload,
  ProviderTurnOptions,
  RunAgentResult,
  TokenUsage,
  ToolCallLog,
} from "@/ai/providers/types";
import {
  combineAbortSignal,
  isToolName,
  summarizeToolResult,
} from "@/ai/providers/shared";
import { assertKimiBaseUrl } from "@/settings/kimi-base-url";
import {
  executeTool,
  isConfirmationRequiredResult,
  isMutatingTool,
} from "@/tools/execute-tool";

const MAX_TOOL_ROUNDS = 12;
const ROUND_TIMEOUT_MS = 90_000;

/** OpenAI-compatible tool definitions derived from the unified Zod tool schemas. */
export const KIMI_OPENAI_TOOLS: OpenAiToolSpec[] = getOpenAiToolSpecs();

type KimiToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

type KimiApiMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | {
      role: "assistant";
      content: string | null;
      reasoning_content?: string | null;
      tool_calls?: KimiToolCall[];
    }
  | { role: "tool"; tool_call_id: string; content: string };

type KimiUsagePayload = {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
};

type KimiStreamDeltaToolCall = {
  index?: number;
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
};

type KimiSseChunk = {
  usage?: KimiUsagePayload;
  choices?: Array<{
    delta?: {
      role?: string;
      content?: string | null;
      reasoning_content?: string | null;
      tool_calls?: KimiStreamDeltaToolCall[];
    };
  }>;
};

export type ParsedKimiRoundMessage = {
  content: string | null;
  reasoning_content?: string | null;
  toolCalls: KimiToolCall[];
  usage?: KimiUsagePayload;
};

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

/**
 * Parse an OpenAI-compatible SSE stream from Kimi/Moonshot, streaming visible content
 * tokens live while preserving `reasoning_content` verbatim and assembling chunked `tool_calls`.
 */
export async function consumeKimiSseStream(
  body: ReadableStream<Uint8Array>,
  options?: {
    signal?: AbortSignal;
    onToken?: (text: string) => void;
  },
): Promise<ParsedKimiRoundMessage> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const contentParts: string[] = [];
  const reasoningParts: string[] = [];
  let hasReasoningString = false;
  let sawNullReasoning = false;
  let latestUsage: KimiUsagePayload | undefined;

  const toolCallMap = new Map<
    number,
    { id: string; type: string; name: string; arguments: string }
  >();

  const processDataPayload = (rawData: string) => {
    const trimmed = rawData.trim();
    if (!trimmed || trimmed === "[DONE]") return;
    let parsed: KimiSseChunk;
    try {
      parsed = JSON.parse(trimmed) as KimiSseChunk;
    } catch {
      return;
    }
    if (parsed.usage) {
      latestUsage = parsed.usage;
    }
    const delta = parsed.choices?.[0]?.delta;
    if (!delta) return;

    if (typeof delta.content === "string" && delta.content.length > 0) {
      contentParts.push(delta.content);
      options?.onToken?.(delta.content);
    }
    if (typeof delta.reasoning_content === "string") {
      hasReasoningString = true;
      reasoningParts.push(delta.reasoning_content);
    } else if (delta.reasoning_content === null) {
      sawNullReasoning = true;
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = typeof tc.index === "number" ? tc.index : toolCallMap.size;
        const entry = toolCallMap.get(idx) ?? {
          id: "",
          type: "function",
          name: "",
          arguments: "",
        };
        if (typeof tc.id === "string" && tc.id) entry.id = tc.id;
        if (typeof tc.type === "string" && tc.type) entry.type = tc.type;
        if (typeof tc.function?.name === "string") {
          entry.name += tc.function.name;
        }
        if (typeof tc.function?.arguments === "string") {
          entry.arguments += tc.function.arguments;
        }
        toolCallMap.set(idx, entry);
      }
    }
  };

  try {
    while (true) {
      if (options?.signal?.aborted) {
        throw new Error("Request aborted");
      }
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (line.startsWith("data:")) {
          processDataPayload(line.slice(5));
        }
      }
    }
    const tail = buffer + decoder.decode();
    for (const line of tail.split(/\r?\n/)) {
      if (line.startsWith("data:")) {
        processDataPayload(line.slice(5));
      }
    }
  } finally {
    reader.releaseLock();
  }

  const toolCalls: KimiToolCall[] = Array.from(toolCallMap.entries())
    .sort(([a], [b]) => a - b)
    .map(([, tc]) => tc)
    .filter((tc) => tc.type === "function" && Boolean(tc.id) && Boolean(tc.name))
    .map((tc) => ({
      id: tc.id,
      type: "function" as const,
      function: {
        name: tc.name,
        arguments: tc.arguments || "{}",
      },
    }));

  const fullContent = contentParts.join("");
  const result: ParsedKimiRoundMessage = {
    content: contentParts.length > 0 ? fullContent : null,
    toolCalls,
    ...(latestUsage ? { usage: latestUsage } : {}),
  };
  if (hasReasoningString) {
    result.reasoning_content = reasoningParts.join("");
  } else if (sawNullReasoning) {
    result.reasoning_content = null;
  }
  return result;
}

export async function runKimiAgentTurn(
  apiKey: string,
  baseUrl: string,
  modelId: string,
  systemInstruction: string,
  messages: ChatTurnMessage[],
  options?: ProviderTurnOptions,
): Promise<RunAgentResult> {
  const safeBase = assertKimiBaseUrl(baseUrl);
  const url = `${safeBase.replace(/\/$/, "")}/chat/completions`;
  const openAiMessages: KimiApiMessage[] = [
    { role: "system", content: systemInstruction },
    ...messages
      .filter((m) => m.role !== "system")
      .map(
        (m): KimiApiMessage => ({
          role: m.role as "user" | "assistant",
          content: m.content,
        }),
      ),
  ];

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

    const wantsStream = Boolean(options?.onEvent);
    const roundSignal = combineAbortSignal(options?.signal, ROUND_TIMEOUT_MS);

    // Omit hardcoded `temperature` — Kimi K2.5+/K3 thinking models reject non-default temperatures.
    const res = await fetch(url, {
      method: "POST",
      redirect: "error",
      signal: roundSignal,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: modelId,
        messages: openAiMessages,
        tools: KIMI_OPENAI_TOOLS,
        tool_choice: "auto",
        ...(wantsStream ? { stream: true } : {}),
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      return finalize(`Kimi API error ${res.status}: ${errText.slice(0, 500)}`);
    }

    const contentType = res.headers.get("content-type") ?? "";
    let parsedRound: ParsedKimiRoundMessage;

    if (wantsStream && contentType.includes("text/event-stream") && res.body) {
      let emittedThisRound = false;
      parsedRound = await consumeKimiSseStream(res.body, {
        signal: options?.signal,
        onToken: (text) => {
          if (!emittedThisRound && emittedVisibleTokens) {
            options?.onEvent?.({ type: "token", text: "\n\n" });
          }
          emittedThisRound = true;
          emittedVisibleTokens = true;
          options?.onEvent?.({ type: "token", text });
        },
      });
    } else {
      const data = (await res.json()) as {
        usage?: KimiUsagePayload;
        choices?: Array<{
          message?: {
            role: string;
            content: string | null;
            reasoning_content?: string | null;
            tool_calls?: Array<{
              id: string;
              type: string;
              function?: { name: string; arguments: string };
            }>;
          };
        }>;
      };

      const msg = data.choices?.[0]?.message;
      if (!msg) {
        return finalize("Empty response from Kimi API.");
      }

      const validCalls: KimiToolCall[] = (msg.tool_calls ?? [])
        .filter(
          (tc): tc is KimiToolCall =>
            tc.type === "function" &&
            typeof tc.id === "string" &&
            Boolean(tc.function?.name),
        )
        .map((tc) => ({
          id: tc.id,
          type: "function" as const,
          function: {
            name: tc.function.name,
            arguments: tc.function.arguments ?? "{}",
          },
        }));

      parsedRound = {
        content: msg.content ?? null,
        toolCalls: validCalls,
        ...(msg.reasoning_content !== undefined
          ? { reasoning_content: msg.reasoning_content }
          : {}),
        ...(data.usage ? { usage: data.usage } : {}),
      };

      const fallbackText = parsedRound.content?.trim() ?? "";
      if (wantsStream && fallbackText) {
        if (emittedVisibleTokens) {
          options?.onEvent?.({ type: "token", text: "\n\n" });
        }
        emittedVisibleTokens = true;
        options?.onEvent?.({ type: "token", text: fallbackText });
      }
    }

    if (parsedRound.usage) {
      usage.promptTokens += parsedRound.usage.prompt_tokens ?? 0;
      usage.outputTokens += parsedRound.usage.completion_tokens ?? 0;
      usage.totalTokens += parsedRound.usage.total_tokens ?? 0;
      options?.onEvent?.({ type: "usage", usage: { ...usage } });
    }

    const roundText = parsedRound.content?.trim() ?? "";
    const validFunctionCalls = parsedRound.toolCalls;

    if (validFunctionCalls.length === 0) {
      return finalize(roundText || "(No content)");
    }

    if (roundText) lastRoundText = roundText;

    // Echo `reasoning_content` verbatim — required by Kimi K2.5+/K3 thinking models across tool rounds.
    const assistantMsg: KimiApiMessage = {
      role: "assistant",
      content: parsedRound.content ?? null,
      tool_calls: validFunctionCalls,
      ...(parsedRound.reasoning_content !== undefined
        ? { reasoning_content: parsedRound.reasoning_content }
        : {}),
    };
    openAiMessages.push(assistantMsg);

    const ctxMessages = messages.map((m) => ({
      role: m.role,
      content: m.content,
    }));

    for (const tc of validFunctionCalls) {
      if (options?.signal?.aborted) {
        throw new Error("Request aborted");
      }
      const name = tc.function.name;
      let output: unknown;
      let parsedArgs: Record<string, unknown> = {};
      let parseFailed = false;
      try {
        const rawParsed: unknown = JSON.parse(tc.function.arguments || "{}");
        parsedArgs =
          rawParsed && typeof rawParsed === "object" && !Array.isArray(rawParsed)
            ? (rawParsed as Record<string, unknown>)
            : {};
      } catch {
        parseFailed = true;
        output = {
          error: "invalid_json_arguments",
          message:
            "Tool call arguments could not be parsed as valid JSON. Retry with valid JSON.",
        };
      }

      options?.onEvent?.({ type: "tool_start", name, args: parsedArgs });

      if (!parseFailed) {
        if (!isToolName(name)) {
          output = { error: "unknown_tool" };
        } else {
          output = await executeTool(name, parsedArgs, { messages: ctxMessages });
        }
      }

      const summary = summarizeToolResult(output);

      if (isConfirmationRequiredResult(output)) {
        pendingActions.push(output.pendingAction);
        options?.onEvent?.({
          type: "confirmation_required",
          pendingAction: output.pendingAction,
        });
        const safeModelOutput = sanitizeConfirmationForModel(output);
        toolTrace.push(
          `${name}(${JSON.stringify(parsedArgs)}) -> ${summary}`,
        );
        toolCalls.push({
          name,
          args: parsedArgs,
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
        openAiMessages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify(safeModelOutput),
        });
        continue;
      }

      const ok = !parseFailed && isToolOutputOk(output);
      if (ok && isToolName(name) && isMutatingTool(name)) {
        projectMutated = true;
      }

      toolTrace.push(
        `${name}(${parseFailed ? "<invalid json>" : JSON.stringify(parsedArgs)}) -> ${summary}`,
      );
      toolCalls.push({
        name,
        args: parsedArgs,
        result: output,
        ok,
        summary,
      });
      options?.onEvent?.({
        type: "tool_result",
        name,
        result: output,
        ok,
      });
      openAiMessages.push({
        role: "tool",
        tool_call_id: tc.id,
        content: JSON.stringify(output),
      });
    }
  }

  return finalize(
    lastRoundText ||
      "Stopped after maximum tool rounds. Continue in a new message.",
  );
}
