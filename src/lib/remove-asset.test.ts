import { describe, expect, it } from "vitest";
import type { ProjectState } from "@/lib/project-types";
import { removeAssetFromState } from "@/lib/remove-asset";

const baseProject = (): ProjectState => ({
  id: "default",
  name: "P",
  assets: [
    {
      id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      filename: "a.mp4",
      storagePath: ".data/media/a.mp4",
    },
    {
      id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
      filename: "b.mp4",
      storagePath: ".data/media/b.mp4",
    },
  ],
  tracks: [
    {
      id: "v1",
      type: "video",
      label: "V1",
      clips: [
        {
          id: "cccccccc-cccc-cccc-cccc-cccccccccccc",
          assetId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
          trackId: "v1",
          startSec: 0,
          durationSec: 5,
        },
      ],
    },
  ],
  playheadSec: 0,
  clipMetadata: {
    "cccccccc-cccc-cccc-cccc-cccccccccccc": { speed: 1 },
  },
});

describe("removeAssetFromState", () => {
  it("removes asset, clips, and clipMetadata", () => {
    const p = baseProject();
    const r = removeAssetFromState(p, "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.state.assets).toHaveLength(1);
    expect(r.state.assets[0].id).toBe("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb");
    expect(r.state.tracks[0].clips).toHaveLength(0);
    expect(r.state.clipMetadata["cccccccc-cccc-cccc-cccc-cccccccccccc"]).toBeUndefined();
    expect(r.removedClips).toBe(1);
    expect(r.storagePathForDelete).toBe(".data/media/a.mp4");
  });

  it("returns error when asset missing", () => {
    const r = removeAssetFromState(baseProject(), "00000000-0000-0000-0000-000000000000");
    expect(r).toEqual({ ok: false, error: "Asset not found" });
  });
});
