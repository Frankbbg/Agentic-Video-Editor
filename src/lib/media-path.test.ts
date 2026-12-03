import path from "path";
import { describe, expect, it } from "vitest";
import {
  resolveMediaFileAbsolutePath,
  validateRegisterableStoragePath,
} from "@/lib/media-path";
import { getMediaDir } from "@/lib/paths";

describe("media-path", () => {
  it("resolveMediaFileAbsolutePath accepts .data/media relative path", () => {
    const rel = path.join(".data", "media", "f.mp4");
    const abs = resolveMediaFileAbsolutePath(rel);
    expect(abs).toBe(path.resolve(getMediaDir(), "f.mp4"));
  });

  it("rejects path traversal outside media dir", () => {
    const rel = path.join(".data", "media", "..", "..", "etc", "passwd");
    expect(() => resolveMediaFileAbsolutePath(rel)).toThrow();
  });

  it("validateRegisterableStoragePath rejects disallowed extension", () => {
    const r = validateRegisterableStoragePath(
      path.join(".data", "media", "x.exe"),
    );
    expect(r.ok).toBe(false);
  });

  it("validateRegisterableStoragePath accepts allowed video file under media", () => {
    const rel = path.join(".data", "media", "clip.mp4").replace(/\\/g, "/");
    const r = validateRegisterableStoragePath(rel);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.canonicalRelative).toMatch(/\.data\/media\/clip\.mp4$/);
    }
  });
});
