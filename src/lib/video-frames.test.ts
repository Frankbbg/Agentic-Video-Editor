import { describe, expect, it } from "vitest";
import { framePathToCacheRef } from "@/lib/video-frames";

describe("video-frames helpers", () => {
  it("formats cache refs without absolute paths", () => {
    expect(framePathToCacheRef("abc-123", 0)).toBe("frames/abc-123/frame-001.jpg");
    expect(framePathToCacheRef("abc-123", 7)).toBe("frames/abc-123/frame-008.jpg");
  });
});