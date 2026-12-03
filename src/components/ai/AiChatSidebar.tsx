"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import type {
  AgentStreamEvent,
  EditorContext,
  PendingActionPayload,
} from "@/ai/providers/types";
import type { Asset } from "@/lib/project-types";

const SETTINGS_ERROR_CODES = new Set([
  "API_KEY_OR_AUTH",
  "KEY_DECRYPT_ERROR",
  "RATE_LIMIT",
  "PROVIDER_ERROR",
  "NETWORK",
]);

const STORAGE_MESSAGES = "veai-chat-messages-v1";
const STORAGE_INPUT = "veai-chat-input-v1";

export type ChatMessage = {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
};

/** Optional live editor selection/playhead passed into chat requests. */
export type EditorContextProp = EditorContext;

type ToolEvent = {
  id: string;
  kind: "start" | "result";
  name: string;
  args?: Record<string, unknown>;
  result?: unknown;
  ok?: boolean;
};

type PendingActionUi = PendingActionPayload & { id: string };

type AiChatSidebarProps = {
  assets: Asset[];
  messages: ChatMessage[];
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  loading: boolean;
  setLoading: (v: boolean) => void;
  onAfterAssistant: () => void | Promise<void>;
  editorContext?: EditorContextProp;
  onSeekToTime?: (sec: number) => void;
  onSelectClip?: (clipId: string) => void;
  abortControllerRef?: React.MutableRefObject<AbortController | null>;
};

const TIMECODE_RE =
  /(\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?|\d+(?:\.\d+)?\s*s\b)/gi;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function parseTimecodeToken(raw: string): number | null {
  const t = raw.trim().toLowerCase();
  if (t.endsWith("s")) {
    const n = parseFloat(t.slice(0, -1));
    return Number.isFinite(n) ? n : null;
  }
  const parts = t.split(":").map((p) => parseFloat(p));
  if (parts.some((n) => !Number.isFinite(n))) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

function formatMentionToken(asset: Asset): string {
  const safeName = asset.filename.replace(/,/g, "_");
  return `@{assetId:${asset.id},filename:${safeName}}`;
}

function splitTextWithTimecodes(
  text: string,
  onSeek?: (sec: number) => void,
): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  const re = new RegExp(TIMECODE_RE.source, TIMECODE_RE.flags);
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    const token = m[1];
    const sec = parseTimecodeToken(token);
    if (sec != null && onSeek) {
      nodes.push(
        <button
          key={`tc-${m.index}`}
          type="button"
          className="mx-0.5 rounded-lg bg-[var(--surface-2)] px-2 font-mono text-sm text-[var(--accent)] underline-offset-2 hover:underline"
          onClick={() => onSeek(sec)}
          title={`Seek to ${sec.toFixed(2)}s`}
        >
          {token}
        </button>,
      );
    } else {
      nodes.push(token);
    }
    last = m.index + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes.length ? nodes : [text];
}

function parseSseEvents(chunkBuffer: string): {
  events: AgentStreamEvent[];
  rest: string;
} {
  const events: AgentStreamEvent[] = [];
  const parts = chunkBuffer.split("\n\n");
  const rest = parts.pop() ?? "";
  for (const part of parts) {
    for (const line of part.split("\n")) {
      if (!line.startsWith("data: ")) continue;
      try {
        events.push(JSON.parse(line.slice(6)) as AgentStreamEvent);
      } catch {
        /* ignore malformed chunk */
      }
    }
  }
  return { events, rest };
}

const PROMPT_CHIPS: { label: string; prompt: string }[] = [
  {
    label: "Cut the dead air",
    prompt:
      "Cut the dead air. Use cut_silences on the selected clip, or on every clip on the main video track if nothing is selected. Tell me how much time you removed. Do not export.",
  },
  {
    label: "30s highlight",
    prompt:
      "Make a 30-second highlight reel. Watch frames with inspect_video_frames, transcribe speech and apply bold-center captions, cut silences, trim to about 30 seconds, normalize loudness, duck any music bed by about 12 dB, and add short fades between clips. Do not call queue_render until I confirm.",
  },
  {
    label: "Caption this",
    prompt:
      "Caption this. Transcribe the selected clip, or every clip on the main video track if nothing is selected, and apply bold-center captions. Do not export.",
  },
];

function PromptChips({
  disabled,
  onPick,
}: {
  disabled: boolean;
  onPick: (text: string) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {PROMPT_CHIPS.map((chip) => (
        <button
          key={chip.label}
          type="button"
          disabled={disabled}
          onClick={() => onPick(chip.prompt)}
          className="h-9 rounded-lg bg-[var(--surface-2)] px-3 text-sm text-[var(--text)] transition hover:bg-[var(--bg)] disabled:opacity-40"
        >
          {chip.label}
        </button>
      ))}
    </div>
  );
}

export function AiChatSidebar({
  assets,
  messages,
  setMessages,
  loading,
  setLoading,
  onAfterAssistant,
  editorContext,
  onSeekToTime,
  onSelectClip,
  abortControllerRef,
}: AiChatSidebarProps) {
  const [input, setInput] = useState("");
  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionFilter, setMentionFilter] = useState("");
  const [mentionIndex, setMentionIndex] = useState(0);
  const [streamingText, setStreamingText] = useState("");
  const [toolEvents, setToolEvents] = useState<ToolEvent[]>([]);
  const [pendingActions, setPendingActions] = useState<PendingActionUi[]>([]);
  const [uiError, setUiError] = useState<string | null>(null);
  const [uiErrorDetail, setUiErrorDetail] = useState<string | null>(null);
  const [uiErrorCode, setUiErrorCode] = useState<string | null>(null);
  const [uiErrorCount, setUiErrorCount] = useState(1);
  const [lastUserContent, setLastUserContent] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const localAbortRef = useRef<AbortController | null>(null);
  const abortRef = abortControllerRef ?? localAbortRef;
  const listboxId = useId();
  const chatInputId = useId();

  useEffect(() => {
    try {
      const draft = localStorage.getItem(STORAGE_INPUT);
      if (draft) setInput(draft);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_MESSAGES, JSON.stringify(messages));
    } catch {
      /* ignore */
    }
  }, [messages]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_INPUT, input);
    } catch {
      /* ignore */
    }
  }, [input]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages, streamingText, toolEvents, pendingActions, uiError, loading]);

  const mentionCandidates = useMemo(() => {
    const q = mentionFilter.toLowerCase();
    return assets.filter((a) => a.filename.toLowerCase().includes(q));
  }, [assets, mentionFilter]);

  useEffect(() => {
    if (mentionIndex >= mentionCandidates.length) {
      setMentionIndex(Math.max(0, mentionCandidates.length - 1));
    }
  }, [mentionCandidates.length, mentionIndex]);

  const insertMention = useCallback(
    (asset: Asset) => {
      const ta = textareaRef.current;
      const label = formatMentionToken(asset);
      if (!ta) {
        setInput((prev) => `${prev}${label} `);
        setMentionOpen(false);
        return;
      }
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const text = input;
      const before = text.slice(0, start);
      const after = text.slice(end);
      const at = before.lastIndexOf("@");
      const nextBefore = at >= 0 ? before.slice(0, at) : before;
      const inserted = `${nextBefore}${label} `;
      setInput(inserted + after);
      setMentionOpen(false);
      requestAnimationFrame(() => {
        const pos = inserted.length;
        ta.focus();
        ta.setSelectionRange(pos, pos);
      });
    },
    [input],
  );

  const pushError = useCallback(
    (message: string, extra?: { detail?: string; code?: string }) => {
      const detail = extra?.detail?.trim();
      setUiError((prev) => {
        if (prev === message) {
          setUiErrorCount((c) => c + 1);
          return prev;
        }
        setUiErrorCount(1);
        setUiErrorDetail(detail || null);
        setUiErrorCode(extra?.code ?? null);
        return message;
      });
    },
    [],
  );

  useEffect(() => {
    if (uiError) return;
    setUiErrorDetail(null);
    setUiErrorCode(null);
    setUiErrorCount(1);
  }, [uiError]);

  const handleStreamEvent = useCallback(
    (ev: AgentStreamEvent, opts?: { projectRefresh?: boolean }) => {
      switch (ev.type) {
        case "token":
          setStreamingText((t) => t + ev.text);
          break;
        case "tool_start":
          setToolEvents((prev) => [
            ...prev,
            {
              id: crypto.randomUUID(),
              kind: "start",
              name: ev.name,
              args: ev.args,
            },
          ]);
          break;
        case "tool_result":
          setToolEvents((prev) => [
            ...prev,
            {
              id: crypto.randomUUID(),
              kind: "result",
              name: ev.name,
              result: ev.result,
              ok: ev.ok,
            },
          ]);
          break;
        case "confirmation_required":
          setPendingActions((prev) => [
            ...prev,
            { ...ev.pendingAction, id: crypto.randomUUID() },
          ]);
          break;
        case "usage":
          break;
        case "done": {
          const reply = ev.reply || "(no reply)";
          setMessages((m) => [
            ...m,
            {
              id: crypto.randomUUID(),
              role: "assistant",
              content: reply,
            },
          ]);
          setStreamingText("");
          if (ev.projectMutated || opts?.projectRefresh) {
            void onAfterAssistant();
          }
          break;
        }
        case "error":
          pushError(ev.error, { detail: ev.detail, code: ev.code });
          setStreamingText("");
          break;
        default:
          break;
      }
    },
    [onAfterAssistant, pushError, setMessages],
  );

  const consumeSse = useCallback(
    async (res: Response, onEvent: (ev: AgentStreamEvent) => void) => {
      const reader = res.body?.getReader();
      if (!reader) throw new Error("No response body");
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const { events, rest } = parseSseEvents(buf);
        buf = rest;
        for (const ev of events) onEvent(ev);
      }
      if (buf.trim()) {
        const { events } = parseSseEvents(`${buf}\n\n`);
        for (const ev of events) onEvent(ev);
      }
    },
    [],
  );

  const runChatRequest = useCallback(
    async (payload: Record<string, unknown>, userContentForRetry?: string) => {
      setUiError(null);
      setStreamingText("");
      setLoading(true);

      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      const timeoutMs = 120_000;
      const tid = window.setTimeout(() => ac.abort(), timeoutMs);

      if (userContentForRetry) setLastUserContent(userContentForRetry);

      try {
        const r = await fetch("/api/chat", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "text/event-stream",
          },
          body: JSON.stringify({ ...payload, stream: true }),
          signal: ac.signal,
        });
        clearTimeout(tid);

        const contentType = r.headers.get("content-type") ?? "";
        if (contentType.includes("text/event-stream") && r.ok && r.body) {
          let sawDone = false;
          await consumeSse(r, (ev) => {
            if (ev.type === "done") sawDone = true;
            handleStreamEvent(ev);
          });
          if (!sawDone && !r.ok) {
            setUiError("Stream ended without completion.");
          }
          return;
        }

        const data = (await r.json()) as {
          assistantMessage?: string;
          error?: string;
          code?: string;
          technical?: string;
          toolTrace?: string[];
          details?: unknown;
          projectMutated?: boolean;
          detail?: string;
        };
        if (!r.ok) {
          const detail =
            data.detail ??
            (data.code === "VALIDATION_ERROR" && data.details
              ? JSON.stringify(data.details).slice(0, 280)
              : data.technical);
          pushError(data.error ?? "Request failed.", {
            detail,
            code: data.code,
          });
        } else {
          let t = data.assistantMessage ?? "";
          if (data.toolTrace?.length) {
            t += `\n\n— Tools —\n${data.toolTrace.join("\n")}`;
          }
          setMessages((m) => [
            ...m,
            { id: crypto.randomUUID(), role: "assistant", content: t },
          ]);
          if (data.projectMutated) await onAfterAssistant();
        }
      } catch (e) {
        clearTimeout(tid);
        const aborted = e instanceof Error && e.name === "AbortError";
        const msg = aborted
          ? "Request cancelled or timed out (120s)."
          : "The request failed before the provider replied.";
        pushError(msg, {
          detail: aborted ? undefined : e instanceof Error ? e.message : undefined,
          code: aborted ? "TIMEOUT_OR_ABORT" : "NETWORK",
        });
        setStreamingText("");
      } finally {
        setLoading(false);
        abortRef.current = null;
      }
    },
    [
      abortRef,
      consumeSse,
      handleStreamEvent,
      onAfterAssistant,
      pushError,
      setLoading,
      setMessages,
    ],
  );

  const sendMessage = useCallback(async () => {
    const text = input.trim();
    if (!text || loading) return;

    const userMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: "user",
      content: text,
    };
    setInput("");
    setMentionOpen(false);
    setMessages((m) => [...m, userMsg]);

    await runChatRequest(
      {
        messages: [...messages, userMsg].map(({ role, content }) => ({
          role,
          content,
        })),
        editorContext,
      },
      text,
    );
  }, [editorContext, input, loading, messages, runChatRequest, setMessages]);

  const sendPrompt = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || loading) return;
      const userMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: "user",
        content: trimmed,
      };
      setInput("");
      setMentionOpen(false);
      setMessages((m) => [...m, userMsg]);
      void runChatRequest(
        {
          messages: [...messages, userMsg].map(({ role, content }) => ({
            role,
            content,
          })),
          editorContext,
        },
        trimmed,
      );
    },
    [editorContext, loading, messages, runChatRequest, setMessages],
  );

  const retryLast = useCallback(() => {
    if (!lastUserContent || loading) return;
    const userMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: "user",
      content: lastUserContent,
    };
    setMessages((m) => [...m, userMsg]);
    void runChatRequest(
      {
        messages: [...messages, userMsg].map(({ role, content }) => ({
          role,
          content,
        })),
        editorContext,
      },
      lastUserContent,
    );
  }, [editorContext, lastUserContent, loading, messages, runChatRequest, setMessages]);

  const clearChat = useCallback(() => {
    abortRef.current?.abort();
    setMessages([]);
    setToolEvents([]);
    setPendingActions([]);
    setUiError(null);
    setStreamingText("");
    setLastUserContent(null);
    try {
      localStorage.removeItem(STORAGE_MESSAGES);
    } catch {
      /* ignore */
    }
  }, [abortRef, setMessages]);

  const cancelRequest = useCallback(() => {
    abortRef.current?.abort();
  }, [abortRef]);

  const approveAction = useCallback(
    async (action: PendingActionUi) => {
      setPendingActions((prev) => prev.filter((p) => p.id !== action.id));
      setLoading(true);
      try {
        const r = await fetch("/api/chat", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "text/event-stream",
          },
          body: JSON.stringify({ confirmToken: action.token, stream: true }),
        });
        if (r.status === 410) {
          setUiError("This confirmation expired. Ask the AI to try again.");
          return;
        }
        if (r.headers.get("content-type")?.includes("text/event-stream")) {
          await consumeSse(r, (ev) =>
            handleStreamEvent(ev, { projectRefresh: true }),
          );
        } else {
          const data = (await r.json()) as { projectMutated?: boolean; error?: string };
          if (data.error) setUiError(data.error);
          if (data.projectMutated) await onAfterAssistant();
        }
      } catch (e) {
        setUiError(e instanceof Error ? e.message : "Approve failed");
      } finally {
        setLoading(false);
      }
    },
    [consumeSse, handleStreamEvent, onAfterAssistant, setLoading],
  );

  const cancelAction = useCallback(
    async (action: PendingActionUi) => {
      setPendingActions((prev) => prev.filter((p) => p.id !== action.id));
      try {
        await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cancelToken: action.token }),
        });
      } catch {
        /* non-fatal */
      }
    },
    [],
  );

  const withTimecodes = useCallback(
    (children: React.ReactNode) =>
      onSeekToTime
        ? (Array.isArray(children) ? children : [children]).flatMap((child, i) =>
            typeof child === "string" ? (
              <span key={`tc-wrap-${i}`}>
                {splitTextWithTimecodes(child, onSeekToTime)}
              </span>
            ) : (
              child
            ),
          )
        : children,
    [onSeekToTime],
  );

  const markdownComponents = useMemo(
    () => ({
      p: ({ children }: { children?: React.ReactNode }) => (
        <p className="mb-2 whitespace-pre-wrap last:mb-0">
          {withTimecodes(children)}
        </p>
      ),
      li: ({ children }: { children?: React.ReactNode }) => (
        <li>{withTimecodes(children)}</li>
      ),
      code: ({ children }: { children?: React.ReactNode }) => {
        const t = String(children).replace(/\n$/, "");
        if (UUID_RE.test(t) && onSelectClip) {
          return (
            <button
              type="button"
              className="mx-0.5 rounded-lg bg-[var(--surface-2)] px-2 font-mono text-sm hover:text-[var(--accent)]"
              onClick={() => onSelectClip(t)}
              title="Select clip"
            >
              clip {t.slice(0, 8)}…
            </button>
          );
        }
        return (
          <code className="rounded-lg bg-[var(--surface-2)] px-2 font-mono text-sm">
            {children}
          </code>
        );
      },
      a: ({ href, children }: { href?: string; children?: React.ReactNode }) => (
        <a
          href={href}
          className="text-[var(--accent)] underline-offset-2 hover:underline"
          target="_blank"
          rel="noreferrer"
        >
          {children}
        </a>
      ),
    }),
    [onSelectClip, withTimecodes],
  );

  const renderMessageBody = useCallback(
    (content: string, role: ChatMessage["role"]) => {
      if (role === "user") {
        return (
          <p className="whitespace-pre-wrap font-sans text-base">{content}</p>
        );
      }
      return (
        <ReactMarkdown components={markdownComponents}>{content}</ReactMarkdown>
      );
    },
    [markdownComponents],
  );

  return (
    <>
      <div className="flex items-center justify-between gap-2 px-4 py-3">
        <span className="min-w-0 truncate text-base font-medium" title="AI Chat">
          AI Chat
        </span>
        <div className="flex shrink-0 gap-1">
          <button
            type="button"
            disabled={loading || !lastUserContent}
            onClick={retryLast}
            className="ui-quiet"
          >
            Retry
          </button>
          <button
            type="button"
            disabled={loading && messages.length === 0}
            onClick={clearChat}
            className="ui-quiet"
          >
            Clear
          </button>
        </div>
      </div>

      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto p-4 text-base"
      >
        {messages.length === 0 && !streamingText && (
          <p className="text-[var(--muted)]">
            Tell the AI what to edit. Type{" "}
            <kbd className="rounded bg-[var(--surface-2)] px-1">@</kbd> to
            reference imported media. Configure the model and API key in
            Settings.
          </p>
        )}
        {messages.length === 0 && !streamingText && (
          <div className="mt-4">
            <PromptChips disabled={loading} onPick={sendPrompt} />
          </div>
        )}

        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`mb-4 rounded-xl p-4 ${
              msg.role === "user"
                ? "bg-[var(--surface-2)]"
                : "bg-[var(--bg)]"
            }`}
          >
            <div className="mb-2 text-xs uppercase text-[var(--muted)]">
              {msg.role}
            </div>
            <div className="font-sans text-base">
              {renderMessageBody(msg.content, msg.role)}
            </div>
          </div>
        ))}

        {streamingText && (
          <div className="mb-4 rounded-xl bg-[var(--bg)] p-4">
            <div className="mb-2 text-xs uppercase text-[var(--muted)]">
              assistant (streaming)
            </div>
            <div className="font-sans text-base">
              <ReactMarkdown components={markdownComponents}>
                {streamingText}
              </ReactMarkdown>
            </div>
          </div>
        )}

        {toolEvents.length > 0 && (
          <div className="mb-4 rounded-xl bg-[var(--bg)] p-4">
            <div className="mb-2 text-sm uppercase text-[var(--muted)]">
              Tool activity
            </div>
            <ul className="space-y-2 text-sm text-[var(--muted)]">
              {toolEvents.slice(-12).map((te) => (
                <li key={te.id}>
                  {te.kind === "start" ? "▶" : te.ok ? "✓" : "✗"} {te.name}
                  {te.kind === "result" && !te.ok ? " (failed)" : ""}
                </li>
              ))}
            </ul>
          </div>
        )}

        {pendingActions.map((pa) => (
          <div
            key={pa.id}
            className="mb-4 rounded-xl bg-amber-950/20 p-4"
          >
            <div className="mb-2 text-sm font-semibold uppercase text-amber-500">
              Confirmation required
            </div>
            <p className="mb-2 text-base">{pa.summary}</p>
            <p className="mb-4 font-mono text-sm text-[var(--muted)]">
              {pa.toolName}
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={loading}
                onClick={() => void approveAction(pa)}
                className="ui-primary"
              >
                Approve
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={() => void cancelAction(pa)}
                className="ui-quiet text-[var(--text)]"
              >
                Cancel
              </button>
            </div>
          </div>
        ))}

        {uiError && (
          <div
            role="alert"
            className="mb-4 rounded-xl bg-red-950/70 p-4 text-sm text-red-50"
          >
            <p>
              {uiError}
              {uiErrorCount > 1 ? ` · repeated ${uiErrorCount} times` : ""}
            </p>
            {uiErrorDetail && (
              <p className="mt-2 text-[var(--text)]">{uiErrorDetail}</p>
            )}
            {(!uiErrorCode || SETTINGS_ERROR_CODES.has(uiErrorCode)) && (
              <Link
                href="/settings"
                className="mt-3 inline-flex h-9 items-center rounded-lg bg-[var(--surface-2)] px-3 text-sm text-[var(--text)]"
              >
                Open Settings
              </Link>
            )}
          </div>
        )}

        {loading && (
          <div className="flex items-center gap-4 text-[var(--muted)]">
            <span>Thinking…</span>
            <button
              type="button"
              onClick={cancelRequest}
              className="ui-quiet"
            >
              Cancel
            </button>
          </div>
        )}
      </div>

      <div className="relative p-4">
        {messages.length > 0 && !loading && (
          <div className="mb-2">
            <PromptChips disabled={loading} onPick={sendPrompt} />
          </div>
        )}
        {mentionOpen && mentionCandidates.length > 0 && (
          <ul
            id={listboxId}
            className="absolute bottom-full left-2 right-2 z-50 mb-1 max-h-40 overflow-y-auto rounded-md border border-[var(--border)] bg-[var(--surface)] py-1 shadow-lg"
            role="listbox"
            aria-label="Media assets"
          >
            {mentionCandidates.map((a, i) => (
              <li
                key={a.id}
                id={`${listboxId}-opt-${i}`}
                role="option"
                aria-selected={i === mentionIndex}
              >
                <button
                  type="button"
                  className={`w-full rounded-lg px-3 py-2 text-left text-sm ${
                    i === mentionIndex
                      ? "bg-[var(--surface-2)]"
                      : "hover:bg-[var(--surface-2)]"
                  }`}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => insertMention(a)}
                  onMouseEnter={() => setMentionIndex(i)}
                >
                  <span className="font-medium">{a.filename}</span>
                  <span className="ml-2 text-[var(--muted)]">
                    {a.id.slice(0, 8)}…
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <label htmlFor={chatInputId} className="sr-only">
          AI chat message
        </label>
        <textarea
          ref={textareaRef}
          id={chatInputId}
          value={input}
          role="combobox"
          aria-expanded={mentionOpen}
          aria-controls={mentionOpen ? listboxId : undefined}
          aria-activedescendant={
            mentionOpen && mentionCandidates.length > 0
              ? `${listboxId}-opt-${mentionIndex}`
              : undefined
          }
          aria-autocomplete="list"
          onChange={(e) => {
            const v = e.target.value;
            setInput(v);
            const pos = e.target.selectionStart;
            const before = v.slice(0, pos);
            const at = before.lastIndexOf("@");
            if (at >= 0) {
              const frag = before.slice(at + 1);
              if (!frag.includes(" ") && !frag.includes("\n")) {
                setMentionFilter(frag);
                setMentionOpen(true);
                setMentionIndex(0);
              } else {
                setMentionOpen(false);
              }
            } else {
              setMentionOpen(false);
            }
          }}
          onKeyDown={(e) => {
            if (mentionOpen && mentionCandidates.length > 0) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setMentionIndex((i) => (i + 1) % mentionCandidates.length);
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setMentionIndex(
                  (i) =>
                    (i - 1 + mentionCandidates.length) % mentionCandidates.length,
                );
                return;
              }
              if (e.key === "Enter" || e.key === "Tab") {
                e.preventDefault();
                insertMention(mentionCandidates[mentionIndex]!);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setMentionOpen(false);
                return;
              }
            }
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void sendMessage();
            }
          }}
          placeholder="Describe edits — @ to mention media"
          className="mb-4 min-h-24 w-full resize-none rounded-xl bg-[var(--bg)] px-3 py-3 text-base outline-hidden focus:ring-2 focus:ring-[var(--accent)]"
          rows={3}
        />
        <div className="flex items-center justify-end gap-3">
          {(loading || !input.trim()) && (
            <span className="text-sm text-[var(--muted)]">
              {loading ? "Wait for the reply to finish" : "Type a message to send"}
            </span>
          )}
          <button
            type="button"
            onClick={() => void sendMessage()}
            disabled={loading || !input.trim()}
            title={
              loading
                ? "Wait for the reply to finish"
                : !input.trim()
                  ? "Type a message to send"
                  : "Send message"
            }
            className="ui-quiet text-[var(--text)] ring-1 ring-[var(--border)]"
          >
            Send
          </button>
        </div>
      </div>
    </>
  );
}
