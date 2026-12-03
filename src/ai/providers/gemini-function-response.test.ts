import { describe, expect, it } from "vitest";
import { toGeminiFunctionResponseStruct } from "@/ai/providers/gemini-function-response";

describe("toGeminiFunctionResponseStruct", () => {
  it("wraps arrays under result so response is never a top-level list", () => {
    const s = toGeminiFunctionResponseStruct([{ id: "a" }, { id: "b" }]);
    expect(Array.isArray(s)).toBe(false);
    expect(s).toEqual({
      result: [{ id: "a" }, { id: "b" }],
    });
  });

  it("wraps primitives", () => {
    expect(toGeminiFunctionResponseStruct(42)).toEqual({ result: 42 });
  });
});
