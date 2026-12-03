import { beforeEach, describe, expect, it, vi } from "vitest";
import * as projectStore from "@/lib/project-store";
import { executeTool } from "@/tools/execute-tool";

const emptyCtx = { messages: [] as { role: string; content: string }[] };

describe("executeTool", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("does not use withProjectMutation for read-only get_project_state", async () => {
    const spy = vi.spyOn(projectStore, "withProjectMutation");
    vi.spyOn(projectStore, "readProject").mockResolvedValue({
      id: "default",
      name: "T",
      assets: [],
      tracks: [
        { id: "v1", type: "video" as const, label: "V1", clips: [] },
        { id: "v2", type: "video" as const, label: "V2", clips: [] },
      ],
      playheadSec: 0,
      clipMetadata: {},
    });
    await executeTool("get_project_state", {}, emptyCtx);
    expect(spy).not.toHaveBeenCalled();
  });

  it("uses withProjectMutation for trim_clip", async () => {
    const spy = vi.spyOn(projectStore, "withProjectMutation").mockImplementation(
      async (fn) => {
        const p = {
          id: "default",
          name: "T",
          assets: [],
          tracks: [
            { id: "v1", type: "video" as const, label: "V1", clips: [] },
            { id: "v2", type: "video" as const, label: "V2", clips: [] },
          ],
          playheadSec: 0,
          clipMetadata: {},
        };
        return fn(p);
      },
    );
    const out = await executeTool(
      "trim_clip",
      {
        clipId: "00000000-0000-4000-8000-000000000001",
        newStartSec: 0,
        newEndSec: 1,
      },
      emptyCtx,
    );
    expect(spy).toHaveBeenCalledOnce();
    expect(out).toEqual({ error: "clip not found" });
  });
});
