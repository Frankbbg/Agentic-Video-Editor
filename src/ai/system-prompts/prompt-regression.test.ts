import { describe, expect, it } from "vitest";
import {
  buildVideoEditorMasterSystemPrompt,
  geminiProviderAddendum,
  kimiProviderAddendum,
} from "@/ai/system-prompts/video-editor-master";
/**
 * Lightweight regression: prompts stay long and include critical policy phrases.
 */
describe("prompt regression", () => {
  it("master prompt includes workflow and safety", () => {
    const p = buildVideoEditorMasterSystemPrompt();
    expect(p.length).toBeGreaterThan(2000);
    expect(p).toContain("get_project_state");
    expect(p).toContain("queue_render");
    expect(p).toContain("Never invent");
    expect(p).toContain("Tool calling policy");
  });

  it("provider addenda are non-empty", () => {
    expect(geminiProviderAddendum().length).toBeGreaterThan(50);
    expect(kimiProviderAddendum().length).toBeGreaterThan(50);
  });
});
