import { NextResponse } from "next/server";
import { z } from "zod";
import { parseJsonBody } from "@/lib/http-utils";
import {
  createProject,
  getActiveProjectId,
  listProjectSummaries,
} from "@/lib/multi-project-store";

export const runtime = "nodejs";

const postBodySchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
});

export async function GET() {
  try {
    const [activeId, projects] = await Promise.all([
      getActiveProjectId(),
      listProjectSummaries(),
    ]);
    return NextResponse.json({ activeId, projects });
  } catch (e) {
    console.error(e);
    return NextResponse.json(
      { error: "Failed to list projects" },
      { status: 500 },
    );
  }
}

export async function POST(req: Request) {
  const body = await parseJsonBody(req);
  if (!body.ok) return body.response;

  const parsed = postBodySchema.safeParse(body.data);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  try {
    const created = await createProject(parsed.data.name);
    return NextResponse.json({
      ok: true,
      activeId: created.id,
      project: created.project,
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json(
      { error: "Failed to create project" },
      { status: 500 },
    );
  }
}