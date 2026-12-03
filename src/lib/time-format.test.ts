import { describe, expect, it } from "vitest";
import { formatTimeHMS } from "@/lib/time-format";

describe("formatTimeHMS", () => {
  it("formats zero and negative as 00:00:00.000", () => {
    expect(formatTimeHMS(0)).toBe("00:00:00.000");
    expect(formatTimeHMS(-1)).toBe("00:00:00.000");
    expect(formatTimeHMS(Number.NaN)).toBe("00:00:00.000");
  });

  it("formats sub-second precision with millisecond rollover", () => {
    expect(formatTimeHMS(1.0005)).toBe("00:00:01.001");
    expect(formatTimeHMS(59.999)).toBe("00:00:59.999");
  });

  it("formats hours and minutes", () => {
    expect(formatTimeHMS(3661.25)).toBe("01:01:01.250");
  });
});