import { describe, expect, it } from "vitest";
import { queueRenderArgs } from "@/tools/schema";

describe("queueRenderArgs", () => {
  it("defaults format to mp4", () => {
    const r = queueRenderArgs.parse({ outputFilename: "x.mp4" });
    expect(r.format).toBe("mp4");
  });

  it("accepts webm", () => {
    const r = queueRenderArgs.parse({
      outputFilename: "x.webm",
      format: "webm",
    });
    expect(r.format).toBe("webm");
  });
});
