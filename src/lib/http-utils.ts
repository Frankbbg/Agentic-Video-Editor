import { NextResponse } from "next/server";

export type ParseJsonResult =
  | { ok: true; data: unknown }
  | { ok: false; response: NextResponse };

/**
 * Safely parse a JSON request body, returning HTTP 400 on malformed or empty JSON
 * rather than letting `req.json()` throw an uncaught 500 error.
 */
export async function parseJsonBody(req: Request): Promise<ParseJsonResult> {
  try {
    const data: unknown = await req.json();
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Invalid JSON request body", code: "INVALID_JSON" },
        { status: 400 },
      ),
    };
  }
}
