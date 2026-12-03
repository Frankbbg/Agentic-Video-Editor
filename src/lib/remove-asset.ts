import type { ProjectState } from "@/lib/project-types";

export type RemoveAssetFromStateResult =
  | {
      ok: true;
      state: ProjectState & { clipMetadata: NonNullable<ProjectState["clipMetadata"]> };
      storagePathForDelete: string;
      removedClips: number;
    }
  | { ok: false; error: string };

/**
 * Drop an asset from the project, remove every timeline clip that references it,
 * and strip matching `clipMetadata` keys. Does not touch disk.
 */
export function removeAssetFromState(
  project: ProjectState,
  assetId: string,
): RemoveAssetFromStateResult {
  const asset = project.assets.find((a) => a.id === assetId);
  if (!asset) return { ok: false, error: "Asset not found" };

  const removedClipIds: string[] = [];
  const tracks = project.tracks.map((t) => ({
    ...t,
    clips: t.clips.filter((c) => {
      if (c.assetId === assetId) {
        removedClipIds.push(c.id);
        return false;
      }
      return true;
    }),
  }));

  const clipMetadata = { ...project.clipMetadata };
  for (const id of removedClipIds) {
    delete clipMetadata[id];
  }

  const assets = project.assets.filter((a) => a.id !== assetId);

  return {
    ok: true,
    state: {
      ...project,
      tracks,
      assets,
      clipMetadata,
    },
    storagePathForDelete: asset.storagePath,
    removedClips: removedClipIds.length,
  };
}
