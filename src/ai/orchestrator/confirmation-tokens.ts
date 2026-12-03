import crypto from "crypto";
import type { ToolName } from "@/tools/schema";

export const CONFIRMATION_TOKEN_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_TOKENS = 500;

export type PendingConfirmationAction = {
  token: string;
  toolName: ToolName;
  args: Record<string, unknown>;
  summary: string;
  createdAt: number;
};

type GlobalTokenStore = {
  __veaiConfirmationTokens?: Map<string, PendingConfirmationAction>;
};

function getTokenMap(): Map<string, PendingConfirmationAction> {
  const g = globalThis as unknown as GlobalTokenStore;
  if (!g.__veaiConfirmationTokens) {
    g.__veaiConfirmationTokens = new Map();
  }
  return g.__veaiConfirmationTokens;
}

function pruneExpiredTokens(now: number): void {
  const store = getTokenMap();
  for (const [token, entry] of store.entries()) {
    if (now - entry.createdAt > CONFIRMATION_TOKEN_TTL_MS) {
      store.delete(token);
    }
  }
  while (store.size >= MAX_PENDING_TOKENS) {
    const oldestKey = store.keys().next().value;
    if (!oldestKey) break;
    store.delete(oldestKey);
  }
}

/**
 * Create a single-use random confirmation token bound to an exact destructive tool call.
 */
export function createConfirmationToken(input: {
  toolName: ToolName;
  args: Record<string, unknown>;
  summary: string;
  now?: number;
}): PendingConfirmationAction {
  const now = input.now ?? Date.now();
  pruneExpiredTokens(now);
  const token = crypto.randomBytes(24).toString("hex");
  const entry: PendingConfirmationAction = {
    token,
    toolName: input.toolName,
    args: structuredClone(input.args),
    summary: input.summary,
    createdAt: now,
  };
  getTokenMap().set(token, entry);
  return structuredClone(entry);
}

/**
 * Verify, remove (single-use), and return the pending action for `token`.
 * Returns `null` if unknown, already consumed, or expired beyond the 10-minute TTL.
 */
export function consumeConfirmationToken(
  token: string,
  now: number = Date.now(),
): PendingConfirmationAction | null {
  if (!token || typeof token !== "string") return null;
  const store = getTokenMap();
  const entry = store.get(token);
  if (!entry) return null;
  store.delete(token);
  if (now - entry.createdAt > CONFIRMATION_TOKEN_TTL_MS) {
    return null;
  }
  return structuredClone(entry);
}

/**
 * Cancel and remove a pending confirmation token.
 */
export function cancelConfirmationToken(token: string): boolean {
  if (!token || typeof token !== "string") return false;
  return getTokenMap().delete(token);
}

/**
 * Clear all in-memory confirmation tokens (intended for unit tests).
 */
export function clearConfirmationTokens(): void {
  getTokenMap().clear();
}
