import { describe, expect, it } from "vitest";
import {
  assertDestructiveAllowed,
  checkDestructiveAction,
  lastUserMessageImpliesConfirm,
} from "@/ai/orchestrator/clarification-policy";

describe("clarification-policy", () => {
  it("detects confirm in last user message", () => {
    expect(
      lastUserMessageImpliesConfirm([
        { role: "assistant", content: "OK?" },
        { role: "user", content: "yes, proceed" },
      ]),
    ).toBe(true);
    expect(
      lastUserMessageImpliesConfirm([
        { role: "user", content: "maybe later" },
      ]),
    ).toBe(false);
  });

  it("skips strict gate when STRICT_CONFIRM off", () => {
    const prev = process.env.STRICT_CONFIRM;
    delete process.env.STRICT_CONFIRM;
    expect(() =>
      assertDestructiveAllowed("delete_clip", false, []),
    ).not.toThrow();
    process.env.STRICT_CONFIRM = prev;
  });

  it("blocks destructive tools when STRICT_CONFIRM on without confirm text", () => {
    const prev = process.env.STRICT_CONFIRM;
    process.env.STRICT_CONFIRM = "true";
    const result = checkDestructiveAction(
      "delete_clip",
      { clipId: "c1", userAcknowledgedRisk: true },
      [{ role: "user", content: "delete the clip please" }],
    );
    expect(result.allowed).toBe(false);
    if (!result.allowed) {
      expect(result.reason).toMatch(/STRICT_CONFIRM/);
    }
    process.env.STRICT_CONFIRM = prev;
  });

  it("allows destructive tools when STRICT_CONFIRM on and user confirmed", () => {
    const prev = process.env.STRICT_CONFIRM;
    process.env.STRICT_CONFIRM = "true";
    const result = checkDestructiveAction(
      "delete_clip",
      { clipId: "c1", userAcknowledgedRisk: true },
      [{ role: "user", content: "yes, proceed" }],
    );
    expect(result.allowed).toBe(true);
    process.env.STRICT_CONFIRM = prev;
  });
});
