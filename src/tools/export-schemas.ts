import type { FunctionDeclaration } from "@google/genai";
import { z } from "zod";
import {
  toolArgSchemas,
  toolDescriptions,
  toolNames,
  type ToolName,
} from "@/tools/schema";

export type OpenAiToolSpec = {
  type: "function";
  function: {
    name: ToolName;
    description: string;
    parameters: Record<string, unknown>;
  };
};

const STRIPPED_KEYS = new Set(["$schema", "additionalProperties"]);

function sanitizeJsonSchemaNode(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(sanitizeJsonSchemaNode);
  }
  if (!node || typeof node !== "object") {
    return node;
  }
  const src = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (STRIPPED_KEYS.has(k)) continue;
    out[k] = sanitizeJsonSchemaNode(v);
  }
  return out;
}

/**
 * Convert a Zod tool argument schema to a provider-compatible JSON Schema object
 * using Zod v4's built-in `z.toJSONSchema` (draft-2020-12, input representation
 * so fields with defaults remain optional for callers).
 */
export function toSanitizedToolJsonSchema(
  schema: z.ZodType,
): Record<string, unknown> {
  const raw = z.toJSONSchema(schema, {
    target: "draft-2020-12",
    io: "input",
  });
  const sanitized = sanitizeJsonSchemaNode(raw) as Record<string, unknown>;
  const properties =
    sanitized.properties && typeof sanitized.properties === "object"
      ? (sanitized.properties as Record<string, unknown>)
      : {};
  const required = Array.isArray(sanitized.required)
    ? (sanitized.required as string[])
    : [];
  return {
    ...sanitized,
    type: "object",
    properties,
    required,
  };
}

let cachedGeminiDeclarations: FunctionDeclaration[] | null = null;
let cachedOpenAiSpecs: OpenAiToolSpec[] | null = null;

/**
 * Export Gemini `@google/genai` `FunctionDeclaration[]` derived directly from `toolArgSchemas`.
 */
export function getGeminiToolDeclarations(): FunctionDeclaration[] {
  if (!cachedGeminiDeclarations) {
    cachedGeminiDeclarations = toolNames.map((name) => ({
      name,
      description: toolDescriptions[name],
      parametersJsonSchema: toSanitizedToolJsonSchema(toolArgSchemas[name]),
    }));
  }
  return cachedGeminiDeclarations;
}

/**
 * Export OpenAI / Moonshot Kimi-compatible function tool specs derived directly from `toolArgSchemas`.
 */
export function getOpenAiToolSpecs(): OpenAiToolSpec[] {
  if (!cachedOpenAiSpecs) {
    cachedOpenAiSpecs = toolNames.map((name) => ({
      type: "function",
      function: {
        name,
        description: toolDescriptions[name],
        parameters: toSanitizedToolJsonSchema(toolArgSchemas[name]),
      },
    }));
  }
  return cachedOpenAiSpecs;
}
