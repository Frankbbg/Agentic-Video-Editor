import type { ProjectState } from "@/lib/project-types";

export const defaultProjectState: ProjectState = {
  id: "default",
  name: "Untitled Project",
  assets: [],
  tracks: [
    { id: "v1", type: "video", label: "V1", clips: [] },
    { id: "v2", type: "video", label: "V2", clips: [] },
    { id: "a1", type: "audio", label: "A1", clips: [] },
  ],
  playheadSec: 0,
  aspectRatio: "16:9",
  transitions: [],
  revision: 0,
  clipMetadata: {},
};
