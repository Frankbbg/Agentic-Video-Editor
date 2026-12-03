import { describe, expect, it } from "vitest";
import { VIDEO_EDITOR_FUNCTION_DECLARATIONS } from "@/ai/tool-declarations";
import {
  getGeminiToolDeclarations,
  getOpenAiToolSpecs,
} from "@/tools/export-schemas";
import { toolDescriptions, toolNames } from "@/tools/schema";

describe("export-schemas parity", () => {
  it("exports one spec per tool name for Gemini and OpenAI", () => {
    const gemini = getGeminiToolDeclarations();
    const openai = getOpenAiToolSpecs();
    expect(gemini).toHaveLength(toolNames.length);
    expect(openai).toHaveLength(toolNames.length);
    expect(gemini.map((d) => d.name).sort()).toEqual([...toolNames].sort());
    expect(openai.map((s) => s.function.name).sort()).toEqual([
      ...toolNames,
    ].sort());
  });

  it("matches shared tool-declarations cache", () => {
    expect(VIDEO_EDITOR_FUNCTION_DECLARATIONS).toHaveLength(toolNames.length);
    expect(VIDEO_EDITOR_FUNCTION_DECLARATIONS.map((d) => d.name)).toEqual(
      getGeminiToolDeclarations().map((d) => d.name),
    );
  });

  it("includes descriptions and object parameters for every tool", () => {
    for (const name of toolNames) {
      const gem = getGeminiToolDeclarations().find((d) => d.name === name);
      const oai = getOpenAiToolSpecs().find((s) => s.function.name === name);
      expect(gem?.description).toBe(toolDescriptions[name]);
      expect(oai?.function.description).toBe(toolDescriptions[name]);
      const gemSchema = gem?.parametersJsonSchema as Record<string, unknown>;
      const oaiSchema = oai?.function.parameters as Record<string, unknown>;
      expect(gemSchema.type).toBe("object");
      expect(oaiSchema.type).toBe("object");
      expect(gemSchema.properties).toBeTruthy();
      expect(oaiSchema.properties).toBeTruthy();
    }
  });
});