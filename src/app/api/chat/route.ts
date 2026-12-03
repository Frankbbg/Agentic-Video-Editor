import { NextResponse } from "next/server";
import { z } from "zod";
import { parseJsonBody } from "@/lib/http-utils";
import {
  cancelConfirmationToken,
  consumeConfirmationToken,
} from "@/ai/orchestrator/confirmation-tokens";
import { runAgentTurn } from "@/ai/orchestrator/run-agent-turn";
import type { AgentStreamEvent, EditorContext } from "@/ai/providers/types";
import { summarizeToolResult } from "@/ai/providers/shared";
import {
  executeTool,
  isConfirmationRequiredResult,
  isMutatingTool,
} from "@/tools/execute-tool";
import type { ToolName } from "@/tools/schema";

export const runtime = "nodejs";
export const maxDuration = 120;

const messageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().max(32_000),
});

const editorContextSchema = z
  .object({
    selectedClipId: z.string().nullable().optional(),
    selectedTrackId: z.string().nullable().optional(),
    selectedMediaId: z.string().nullable().optional(),
    playheadSec: z.number().optional(),
  })
  .optional();

const bodySchema = z.object({
  messages: z.array(messageSchema).max(100).optional(),
  stream: z.boolean().optional(),
  editorContext: editorContextSchema,
  confirmToken: z.string().min(1).optional(),
  cancelToken: z.string().min(1).optional(),
});

function safeErrorDetail(raw: string): string | undefined {
  const redacted = raw
    .replace(
      /(api[_ -]?key|bearer|authorization|token)\s*[:=]?\s*\S+/gi,
      "$1 [hidden]",
    )
    .replace(/sk-[a-zA-Z0-9_-]{8,}/g, "[hidden]")
    .replace(/\s+/g, " ")
    .trim();
  if (!redacted) return undefined;
  return redacted.slice(0, 280);
}

function classifyError(e: unknown): {
  code: string;
  message: string;
  status: number;
  detail?: string;
} {
  const msg = e instanceof Error ? e.message : String(e);
  const lower = msg.toLowerCase();
  const detail = safeErrorDetail(msg);
  const pack = (code: string, message: string, status: number) => ({
    code,
    message,
    status,
    detail: detail && detail !== message ? detail : undefined,
  });
  if (
    lower.includes("api key") ||
    lower.includes("401") ||
    lower.includes("403") ||
    lower.includes("unauthorized") ||
    lower.includes("invalid_authentication")
  ) {
    return pack(
      "API_KEY_OR_AUTH",
      "Authentication failed. Check your API key in Settings and save again.",
      401,
    );
  }
  if (lower.includes("decrypt")) {
    return pack(
      "KEY_DECRYPT_ERROR",
      "Saved API key could not be decrypted. Re-enter and save your key in Settings.",
      500,
    );
  }
  if (lower.includes("rate") || lower.includes("429") || lower.includes("quota")) {
    return pack(
      "RATE_LIMIT",
      "The AI provider rate-limited this request. Wait briefly and try again.",
      429,
    );
  }
  if (lower.includes("abort") || lower.includes("timeout")) {
    return pack(
      "TIMEOUT_OR_ABORT",
      "The AI request timed out or was cancelled.",
      504,
    );
  }
  if (lower.includes("fetch") || lower.includes("network") || lower.includes("econn")) {
    return pack(
      "NETWORK",
      "Network error contacting the AI provider. Check your connection and Settings.",
      502,
    );
  }
  return pack(
    "PROVIDER_ERROR",
    "The AI provider returned an error.",
    500,
  );
}

function wantsSse(req: Request, streamFlag?: boolean): boolean {
  if (streamFlag === true) return true;
  const accept = req.headers.get("accept") ?? "";
  return accept.includes("text/event-stream");
}

function sseDataLine(event: AgentStreamEvent | Record<string, unknown>): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

function isToolOutputOk(output: unknown): boolean {
  if (!output || typeof output !== "object") return true;
  const o = output as Record<string, unknown>;
  return o.error == null;
}

function toolProjectMutated(name: ToolName, output: unknown): boolean {
  if (isConfirmationRequiredResult(output)) return false;
  return isMutatingTool(name) && isToolOutputOk(output);
}

async function handleConfirmToken(
  confirmToken: string,
  sse: boolean,
  signal?: AbortSignal,
): Promise<Response> {
  const pending = consumeConfirmationToken(confirmToken);
  if (!pending) {
    return NextResponse.json(
      { error: "Confirmation token expired or already used", code: "TOKEN_GONE" },
      { status: 410 },
    );
  }

  const args = {
    ...pending.args,
    userAcknowledgedRisk: true as const,
  };

  if (sse) {
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const encoder = new TextEncoder();
        let closed = false;
        const push = (ev: AgentStreamEvent | Record<string, unknown>) => {
          if (closed || signal?.aborted) return;
          try {
            controller.enqueue(encoder.encode(sseDataLine(ev)));
          } catch {
            closed = true;
          }
        };
        try {
          push({
            type: "tool_start",
            name: pending.toolName,
            args,
          });
          const result = await executeTool(pending.toolName, args, {
            messages: [],
            confirmedByToken: true,
          });
          const ok = isToolOutputOk(result) && !isConfirmationRequiredResult(result);
          push({
            type: "tool_result",
            name: pending.toolName,
            result,
            ok,
          });
          if (isConfirmationRequiredResult(result)) {
            push({
              type: "confirmation_required",
              pendingAction: result.pendingAction,
            });
          }
          const summary = summarizeToolResult(result);
          const projectMutated = toolProjectMutated(pending.toolName, result);
          push({
            type: "done",
            reply: ok
              ? `Approved: ${pending.summary}\n${summary}`
              : `Action failed: ${summary}`,
            toolCalls: [
              {
                name: pending.toolName,
                args,
                result,
                ok,
                summary,
              },
            ],
            projectMutated,
          });
        } catch (e) {
          const { code, message, detail } = classifyError(e);
          push({ type: "error", error: message, code, detail });
        } finally {
          if (!closed) {
            closed = true;
            try {
              controller.close();
            } catch {
              /* already closed */
            }
          }
        }
      },
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
      },
    });
  }

  const result = await executeTool(pending.toolName, args, {
    messages: [],
    confirmedByToken: true,
  });
  const ok = isToolOutputOk(result) && !isConfirmationRequiredResult(result);
  const projectMutated = toolProjectMutated(pending.toolName, result);
  return NextResponse.json({
    ok,
    toolName: pending.toolName,
    result,
    projectMutated,
    pendingAction: isConfirmationRequiredResult(result)
      ? result.pendingAction
      : undefined,
  });
}

export async function POST(req: Request) {
  const body = await parseJsonBody(req);
  if (!body.ok) return body.response;

  try {
    const parsed = bodySchema.safeParse(body.data);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Invalid request body",
          code: "VALIDATION_ERROR",
          details: parsed.error.flatten(),
        },
        { status: 400 },
      );
    }

    const {
      messages: rawMessages,
      stream: streamFlag,
      editorContext,
      confirmToken,
      cancelToken,
    } = parsed.data;

    if (cancelToken) {
      cancelConfirmationToken(cancelToken);
      return NextResponse.json({ ok: true, cancelled: true });
    }

    const sse = wantsSse(req, streamFlag);

    if (confirmToken) {
      return handleConfirmToken(confirmToken, sse, req.signal);
    }

    const messages = rawMessages ?? [];
    if (messages.length < 1) {
      return NextResponse.json(
        { error: "messages required", code: "VALIDATION_ERROR" },
        { status: 400 },
      );
    }

    if (sse) {
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const encoder = new TextEncoder();
          let closed = false;
          const push = (ev: AgentStreamEvent) => {
            if (closed || req.signal.aborted) return;
            try {
              controller.enqueue(encoder.encode(sseDataLine(ev)));
            } catch {
              closed = true;
            }
          };
          try {
            await runAgentTurn(messages, {
              signal: req.signal,
              editorContext: editorContext as EditorContext | undefined,
              onEvent: push,
            });
          } catch (e) {
            const { code, message, detail } = classifyError(e);
            push({ type: "error", error: message, code, detail });
          } finally {
            if (!closed) {
              closed = true;
              try {
                controller.close();
              } catch {
                /* already closed */
              }
            }
          }
        },
      });
      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        },
      });
    }

    const result = await runAgentTurn(messages, {
      signal: req.signal,
      editorContext: editorContext as EditorContext | undefined,
    });
    return NextResponse.json(result);
  } catch (e) {
    console.error(e);
    const { code, message, status, detail } = classifyError(e);
    const payload: Record<string, unknown> = { error: message, code, detail };
    if (process.env.NODE_ENV !== "production" && detail) {
      payload.technical = detail;
    }
    return NextResponse.json(payload, { status });
  }
}