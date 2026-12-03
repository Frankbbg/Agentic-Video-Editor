import { describe, expect, it } from "vitest";
import { defaultProjectState } from "@/lib/project-defaults";
import type { ProjectState } from "@/lib/project-types";
import {
  addClipToTimeline,
  deleteClip,
  listAssets,
  registerAsset,
} from "@/tools/project-tools";

function cloneProject(): ProjectState {
  return structuredClone(defaultProjectState);
}

describe("project-tools mutations", () => {
  it("registerAsset and listAssets", () => {
    const p = cloneProject();
    const reg = registerAsset(p, {
      filename: "clip.mp4",
      storagePath: "/data/media/clip.mp4",
      durationSec: 12,
    }) as { ok: boolean; assetId: string };
    expect(reg.ok).toBe(true);
    const listed = listAssets(p) as { id: string; filename: string }[];
    expect(listed.some((a) => a.id === reg.assetId)).toBe(true);
  });

  it("addClipToTimeline places clip on track", () => {
    const p = cloneProject();
    const { assetId } = registerAsset(p, {
      filename: "a.mp4",
      storagePath: "/data/media/a.mp4",
      durationSec: 5,
    }) as { assetId: string };
    const added = addClipToTimeline(p, {
      assetId,
      trackId: "v1",
      startSec: 0,
      durationSec: 3,
    }) as { ok: boolean; clipId: string };
    expect(added.ok).toBe(true);
    const v1 = p.tracks.find((t) => t.id === "v1");
    expect(v1?.clips.some((c) => c.id === added.clipId)).toBe(true);
  });

  it("deleteClipTool removes clip", () => {
    const p = cloneProject();
    const { assetId } = registerAsset(p, {
      filename: "b.mp4",
      storagePath: "/data/media/b.mp4",
    }) as { assetId: string };
    const { clipId } = addClipToTimeline(p, {
      assetId,
      trackId: "v1",
    }) as { clipId: string };
    const del = deleteClip(p, clipId) as { ok?: boolean };
    expect(del.ok).toBe(true);
    expect(p.tracks[0]!.clips.some((c) => c.id === clipId)).toBe(false);
  });
});