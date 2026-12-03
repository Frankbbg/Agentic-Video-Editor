import { describe, expect, it } from "vitest";
import { projectStateSchema } from "@/lib/project-schema";

describe("projectStateSchema", () => {
  it("accepts minimal valid project", () => {
    const parsed = projectStateSchema.safeParse({
      id: "p1",
      name: "Test",
      assets: [],
      tracks: [
        {
          id: "v1",
          type: "video",
          label: "V1",
          clips: [],
        },
      ],
      playheadSec: 0,
      clipMetadata: {},
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects invalid uuid asset id", () => {
    const parsed = projectStateSchema.safeParse({
      id: "p1",
      name: "Test",
      assets: [
        {
          id: "not-uuid",
          filename: "a.mp4",
          storagePath: ".data/media/a.mp4",
        },
      ],
      tracks: [
        {
          id: "v1",
          type: "video",
          label: "V1",
          clips: [],
        },
      ],
      playheadSec: 0,
    });
    expect(parsed.success).toBe(false);
  });
});
