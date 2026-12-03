import { describe, expect, it } from "vitest";
import {
  MAX_TOTAL_UPLOAD_BYTES,
  MAX_UPLOAD_BYTES,
  getExtensionLower,
  sanitizeUploadBasename,
  validateUploadFile,
} from "@/lib/media-upload";

describe("media-upload", () => {
  it("exports positive MAX_UPLOAD_BYTES and MAX_TOTAL_UPLOAD_BYTES", () => {
    expect(MAX_UPLOAD_BYTES).toBeGreaterThan(0);
    expect(MAX_TOTAL_UPLOAD_BYTES).toBeGreaterThanOrEqual(MAX_UPLOAD_BYTES);
  });

  it("validateUploadFile accepts video/mp4 with allowed extension", () => {
    const r = validateUploadFile({
      name: "clip.mp4",
      type: "video/mp4",
      size: 1024,
    });
    expect(r).toEqual({ ok: true });
  });

  it("validateUploadFile accepts audio and image types", () => {
    expect(
      validateUploadFile({ name: "a.mp3", type: "audio/mpeg", size: 100 }).ok,
    ).toBe(true);
    expect(
      validateUploadFile({ name: "still.png", type: "image/png", size: 100 }).ok,
    ).toBe(true);
  });

  it("validateUploadFile rejects bad extension", () => {
    const r = validateUploadFile({
      name: "x.exe",
      type: "application/octet-stream",
      size: 10,
    });
    expect(r.ok).toBe(false);
  });

  it("validateUploadFile rejects empty and oversized files", () => {
    expect(
      validateUploadFile({ name: "clip.mp4", type: "video/mp4", size: 0 }).ok,
    ).toBe(false);
    expect(
      validateUploadFile({
        name: "clip.mp4",
        type: "video/mp4",
        size: MAX_UPLOAD_BYTES + 1,
      }).ok,
    ).toBe(false);
  });

  it("getExtensionLower is case-insensitive and handles Windows paths", () => {
    expect(getExtensionLower("A.MP4")).toBe(".mp4");
    expect(getExtensionLower("C:\\Users\\Alice.Dir\\clip.MOV")).toBe(".mov");
    expect(getExtensionLower("C:\\Users\\Alice.Dir\\noext")).toBe("");
    expect(getExtensionLower(".mp4")).toBe("");
    expect(getExtensionLower("...")).toBe("");
  });

  it("sanitizeUploadBasename strips POSIX and Windows path segments", () => {
    expect(sanitizeUploadBasename("../../evil.mp4")).toBe("evil.mp4");
    expect(sanitizeUploadBasename("..\\..\\evil.mp4")).toBe("evil.mp4");
    expect(
      sanitizeUploadBasename("C:\\Users\\Alice\\Videos\\clip (1).mp4"),
    ).toBe("clip (1).mp4");
    expect(
      sanitizeUploadBasename("\\\\server\\share\\folder\\demo.webm"),
    ).toBe("demo.webm");
    expect(
      sanitizeUploadBasename("C:/Users/Alice\\Nested/final.mov"),
    ).toBe("final.mov");
  });

  it("sanitizeUploadBasename preserves extension when truncating names > 200 chars", () => {
    const longMp4 = `${"a".repeat(250)}.mp4`;
    const outMp4 = sanitizeUploadBasename(longMp4);
    expect(outMp4.length).toBeLessThanOrEqual(200);
    expect(outMp4.endsWith(".mp4")).toBe(true);
    expect(getExtensionLower(outMp4)).toBe(".mp4");
    expect(outMp4).toBe(`${"a".repeat(196)}.mp4`);

    const longWebm = `C:\\deep\\folder\\${"b".repeat(220)}.WEBM`;
    const outWebm = sanitizeUploadBasename(longWebm);
    expect(outWebm.length).toBeLessThanOrEqual(200);
    expect(outWebm.endsWith(".WEBM")).toBe(true);
    expect(getExtensionLower(outWebm)).toBe(".webm");

    const longNoExt = "c".repeat(260);
    const outNoExt = sanitizeUploadBasename(longNoExt);
    expect(outNoExt.length).toBe(200);
  });

  it("sanitizeUploadBasename handles empty and dot-only names gracefully", () => {
    expect(sanitizeUploadBasename("")).toBe("upload");
    expect(sanitizeUploadBasename("   ")).toBe("upload");
    expect(sanitizeUploadBasename(".")).toBe("upload");
    expect(sanitizeUploadBasename("..")).toBe("upload");
    expect(sanitizeUploadBasename("...")).toBe("upload");
    expect(sanitizeUploadBasename("///")).toBe("upload");
    expect(sanitizeUploadBasename("\\\\\\")).toBe("upload");
    expect(sanitizeUploadBasename("C:\\Users\\..")).toBe("upload");
  });
});
