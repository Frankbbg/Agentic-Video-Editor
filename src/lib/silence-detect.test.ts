import { describe, expect, it } from "vitest";
import { parseSilenceDetectStderr } from "@/lib/silence-detect";

describe("parseSilenceDetectStderr", () => {
  it("pairs silence_start with silence_end lines", () => {
    const stderr = `
[silencedetect @ 0x1] silence_start: 1.234
[silencedetect @ 0x1] silence_end: 2.5 | silence_duration: 1.266
[silencedetect @ 0x1] silence_start: 5
[silencedetect @ 0x1] silence_end: 6.25 | silence_duration: 1.25
`;
    expect(parseSilenceDetectStderr(stderr)).toEqual([
      { startSec: 1.234, endSec: 2.5, durationSec: 1.266 },
      { startSec: 5, endSec: 6.25, durationSec: 1.25 },
    ]);
  });

  it("returns empty array when no matches", () => {
    expect(parseSilenceDetectStderr("no silence here")).toEqual([]);
  });
});