import { describe, expect, it, beforeEach } from "vitest";
import {
  CONFIRMATION_TOKEN_TTL_MS,
  cancelConfirmationToken,
  clearConfirmationTokens,
  consumeConfirmationToken,
  createConfirmationToken,
} from "@/ai/orchestrator/confirmation-tokens";

describe("confirmation tokens", () => {
  beforeEach(() => {
    clearConfirmationTokens();
  });

  it("creates a token bound to tool args", () => {
    const created = createConfirmationToken({
      toolName: "delete_clip",
      args: { clipId: "c1", userAcknowledgedRisk: false },
      summary: "Delete clip c1",
      now: 1_000,
    });
    expect(created.token).toMatch(/^[0-9a-f]{48}$/);
    expect(created.toolName).toBe("delete_clip");
    expect(created.args.clipId).toBe("c1");
  });

  it("consumes a token once (single-use)", () => {
    const created = createConfirmationToken({
      toolName: "ripple_delete",
      args: { clipId: "x" },
      summary: "Ripple delete",
      now: 5_000,
    });
    const first = consumeConfirmationToken(created.token, 5_100);
    expect(first?.toolName).toBe("ripple_delete");
    const second = consumeConfirmationToken(created.token, 5_200);
    expect(second).toBeNull();
  });

  it("rejects expired tokens past TTL", () => {
    const now = 10_000;
    const created = createConfirmationToken({
      toolName: "queue_render",
      args: { outputFilename: "out.mp4" },
      summary: "Render",
      now,
    });
    const expired = consumeConfirmationToken(
      created.token,
      now + CONFIRMATION_TOKEN_TTL_MS + 1,
    );
    expect(expired).toBeNull();
  });

  it("cancels a pending token", () => {
    const created = createConfirmationToken({
      toolName: "delete_track",
      args: { trackId: "t1" },
      summary: "Delete track",
      now: 0,
    });
    expect(cancelConfirmationToken(created.token)).toBe(true);
    expect(consumeConfirmationToken(created.token, 100)).toBeNull();
    expect(cancelConfirmationToken(created.token)).toBe(false);
  });
});