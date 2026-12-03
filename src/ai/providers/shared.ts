import { toolNames, type ToolName } from "@/tools/schema";

export function isToolName(name: string): name is ToolName {
  return (toolNames as readonly string[]).includes(name);
}

export function summarizeToolResult(out: unknown): string {
  if (out && typeof out === "object") {
    const o = out as Record<string, unknown>;
    if (typeof o.error === "string") return `error: ${o.error}`;
    if (typeof o.firstClipId === "string" && typeof o.secondClipId === "string") {
      return `ok (split ${o.firstClipId.slice(0, 8)}… / ${o.secondClipId.slice(0, 8)}…)`;
    }
    if (typeof o.clipId === "string") return `ok (clipId ${o.clipId.slice(0, 8)}…)`;
    if (typeof o.assetId === "string") return `ok (assetId ${o.assetId.slice(0, 8)}…)`;
    if (typeof o.jobId === "string") {
      const status = typeof o.status === "string" ? ` ${o.status}` : "";
      return `ok (jobId ${o.jobId.slice(0, 8)}…${status})`;
    }
    if (o.ok === true) return "ok";
  }
  return "ok";
}

export function combineAbortSignal(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number,
): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!callerSignal) return timeoutSignal;
  return AbortSignal.any([callerSignal, timeoutSignal]);
}
