import type { FunctionDeclaration } from "@google/genai";
import {
  getGeminiToolDeclarations,
  getOpenAiToolSpecs,
  type OpenAiToolSpec,
} from "@/tools/export-schemas";

/** Shared function declarations for Gemini (`@google/genai`), generated from `src/tools/schema.ts`. */
export const VIDEO_EDITOR_FUNCTION_DECLARATIONS: FunctionDeclaration[] =
  getGeminiToolDeclarations();

/** Shared OpenAI-compatible function specs for Kimi/Moonshot, generated from `src/tools/schema.ts`. */
export const OPENAI_TOOL_SPECS: OpenAiToolSpec[] = getOpenAiToolSpecs();

export { getGeminiToolDeclarations, getOpenAiToolSpecs, type OpenAiToolSpec };
