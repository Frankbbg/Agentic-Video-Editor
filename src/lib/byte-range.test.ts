import { describe, expect, it } from "vitest";
import { parseSingleByteRange } from "@/lib/byte-range";

describe("parseSingleByteRange (RFC 9110)", () => {
  const size = 1000;

  it("parses bytes=start-end", () => {
    expect(parseSingleByteRange("bytes=0-99", size)).toEqual({
      ok: true,
      start: 0,
      end: 99,
    });
    expect(parseSingleByteRange("bytes=500-999", size)).toEqual({
      ok: true,
      start: 500,
      end: 999,
    });
  });

  it("parses open-ended bytes=start-", () => {
    expect(parseSingleByteRange("bytes=500-", size)).toEqual({
      ok: true,
      start: 500,
      end: 999,
    });
  });

  it("parses suffix bytes=-n", () => {
    expect(parseSingleByteRange("bytes=-100", size)).toEqual({
      ok: true,
      start: 900,
      end: 999,
    });
  });

  it("rejects invalid ranges", () => {
    expect(parseSingleByteRange("bytes=", size)).toEqual({ ok: false });
    expect(parseSingleByteRange("bytes=1000-", size)).toEqual({ ok: false });
    expect(parseSingleByteRange("bytes=50-40", size)).toEqual({ ok: false });
    expect(parseSingleByteRange("invalid", size)).toEqual({ ok: false });
  });
});