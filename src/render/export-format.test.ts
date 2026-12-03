import { describe, expect, it } from "vitest";
import { ensureOutputExtension } from "@/render/export-format";

describe("ensureOutputExtension", () => {
  it("replaces extension to match format", () => {
    expect(ensureOutputExtension("out.mp4", "webm")).toBe("out.webm");
  });

  it("adds extension when missing", () => {
    expect(ensureOutputExtension("myexport", "mov")).toBe("myexport.mov");
  });

  it("handles empty as export", () => {
    expect(ensureOutputExtension("   ", "mp4")).toBe("export.mp4");
    expect(ensureOutputExtension("", "webm")).toBe("export.webm");
  });

  it("handles dotfile and extension-only names without creating hidden files", () => {
    expect(ensureOutputExtension(".mp4", "mp4")).toBe("export.mp4");
    expect(ensureOutputExtension(".mp4", "webm")).toBe("export.webm");
    expect(ensureOutputExtension("..mp4", "mov")).toBe("export.mov");
    expect(ensureOutputExtension(".hidden", "mp4")).toBe("export.mp4");
    expect(ensureOutputExtension(".secret.mp4", "webm")).toBe("secret.webm");
    expect(ensureOutputExtension(".", "mp4")).toBe("export.mp4");
    expect(ensureOutputExtension("..", "mov")).toBe("export.mov");
    expect(ensureOutputExtension("...", "webm")).toBe("export.webm");
  });

  it("handles trailing dots without broken double extensions", () => {
    expect(ensureOutputExtension("foo.", "mp4")).toBe("foo.mp4");
    expect(ensureOutputExtension("foo...", "webm")).toBe("foo.webm");
    expect(ensureOutputExtension("foo..mp4", "mp4")).toBe("foo.mp4");
    expect(ensureOutputExtension("my.video.", "mov")).toBe("my.video.mov");
    expect(ensureOutputExtension("foo .mp4", "mp4")).toBe("foo.mp4");
  });

  it("strips directory segments and preserves multi-dot stems", () => {
    expect(ensureOutputExtension("nested/dir/clip.v1.mp4", "webm")).toBe(
      "clip.v1.webm",
    );
    expect(ensureOutputExtension("..\\evil\\final.mov", "mp4")).toBe(
      "final.mp4",
    );
    expect(ensureOutputExtension("/", "mp4")).toBe("export.mp4");
  });
});
