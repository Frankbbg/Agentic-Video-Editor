/**
 * Gemini 3+ expects `functionResponse.response` to be a protobuf Struct (JSON object).
 * A top-level JSON array is invalid ("cannot start list"). Wrap everything under `result`.
 * @see https://ai.google.dev/gemini-api/docs/function-calling
 */
export function toGeminiFunctionResponseStruct(
  output: unknown,
): Record<string, unknown> {
  return { result: toGeminiJsonValue(output) };
}

function toGeminiJsonValue(value: unknown): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (typeof value === "number" && !Number.isFinite(value)) {
    return null;
  }
  if (Array.isArray(value)) {
    return value.map(toGeminiJsonValue);
  }
  if (typeof value === "object") {
    const o = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(o)) {
      out[k] = toGeminiJsonValue(o[k]);
    }
    return out;
  }
  return value;
}

export type FunctionCallWithId = {
  name: string;
  args: object;
  id?: string;
};
