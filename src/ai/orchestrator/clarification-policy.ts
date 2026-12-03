/**
 * Detect explicit user consent for destructive / expensive operations.
 * Returns structured confirmation checks (which trigger interactive Approve/Cancel cards)
 * instead of throwing unhandled HTTP 500 errors during tool execution.
 */

const CONFIRM_RE = /\b(confirm|confirmed|yes\s*,?\s*proceed|go\s+ahead|do\s+it|approved)\b/i;

export function lastUserMessageImpliesConfirm(
  messages: { role: string; content: string }[],
): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "user" && CONFIRM_RE.test(m.content)) return true;
    if (m.role === "user") return false;
  }
  return false;
}

export function strictConfirmEnabled(): boolean {
  return process.env.STRICT_CONFIRM === "true";
}

export type DestructiveTool =
  | "delete_clip"
  | "ripple_delete"
  | "delete_track"
  | "replace_timeline_asset"
  | "queue_render";

const DESTRUCTIVE: DestructiveTool[] = [
  "delete_clip",
  "ripple_delete",
  "delete_track",
  "replace_timeline_asset",
  "queue_render",
];

export function isDestructiveTool(name: string): name is DestructiveTool {
  return DESTRUCTIVE.includes(name as DestructiveTool);
}

export type DestructiveCheckResult =
  | { allowed: true }
  | { allowed: false; reason: string; summary: string };

function shortId(value: unknown): string {
  if (typeof value !== "string" || !value) return "(unknown)";
  return value.length > 12 ? `${value.slice(0, 8)}…` : value;
}

export function formatDestructiveSummary(
  toolName: DestructiveTool,
  args: Record<string, unknown>,
): string {
  switch (toolName) {
    case "delete_clip":
      return `Delete clip ${shortId(args.clipId)} from the timeline`;
    case "ripple_delete":
      return `Ripple-delete clip ${shortId(args.clipId)} and shift later clips left`;
    case "delete_track":
      return `Delete track "${String(args.trackId ?? "")}" and all clips on it`;
    case "replace_timeline_asset":
      return `Replace source media on clip ${shortId(args.clipId)} with asset ${shortId(args.newAssetId)}`;
    case "queue_render": {
      const filename =
        typeof args.outputFilename === "string" ? args.outputFilename : "export.mp4";
      const format = typeof args.format === "string" ? args.format : "mp4";
      const dims =
        typeof args.width === "number" && typeof args.height === "number"
          ? `, ${args.width}x${args.height}`
          : "";
      return `Export timeline with FFmpeg to "${filename}" (${format}${dims})`;
    }
  }
}

/**
 * Structured confirmation gate used by `executeTool`.
 * Never throws; returns `{ allowed: false, reason, summary }` when user approval is required.
 */
export function checkDestructiveAction(
  toolName: string,
  args: Record<string, unknown>,
  messages: { role: string; content: string }[],
  options?: { confirmedByToken?: boolean },
): DestructiveCheckResult {
  if (!isDestructiveTool(toolName)) {
    return { allowed: true };
  }
  if (options?.confirmedByToken === true) {
    return { allowed: true };
  }

  const summary = formatDestructiveSummary(toolName, args);

  if (args.userAcknowledgedRisk !== true) {
    return {
      allowed: false,
      reason: `Destructive action "${toolName}" requires explicit user confirmation before executing.`,
      summary,
    };
  }

  if (strictConfirmEnabled() && !lastUserMessageImpliesConfirm(messages)) {
    return {
      allowed: false,
      reason: `STRICT_CONFIRM is enabled: user must explicitly confirm "${toolName}" (click Approve in the confirmation card or reply with confirmation).`,
      summary,
    };
  }

  return { allowed: true };
}

/**
 * Legacy throwing guard kept for backwards compatibility with callers/tests.
 */
export function assertDestructiveAllowed(
  toolName: string,
  userAcknowledgedRisk: boolean | undefined,
  messages: { role: string; content: string }[],
): void {
  if (!isDestructiveTool(toolName)) return;
  if (!strictConfirmEnabled()) return;
  if (userAcknowledgedRisk !== true) {
    throw new Error(
      `Destructive tool ${toolName}: set userAcknowledgedRisk=true only after the user explicitly agrees.`,
    );
  }
  if (!lastUserMessageImpliesConfirm(messages)) {
    throw new Error(
      `Destructive tool ${toolName}: user must reply with clear confirmation (e.g. "confirm" or "yes, proceed") in their latest user message. STRICT_CONFIRM is enabled.`,
    );
  }
}
