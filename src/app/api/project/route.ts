import { NextResponse } from "next/server";
import { z } from "zod";
import { parseJsonBody } from "@/lib/http-utils";
import { projectStateSchema } from "@/lib/project-schema";
import type { ProjectState } from "@/lib/project-types";
import { readProject, withProjectMutation } from "@/lib/project-store";

export const runtime = "nodejs";

const patchBodySchema = z.object({
  project: projectStateSchema,
  expectedRevision: z.number().int().nonnegative().optional(),
});

export async function GET() {
  try {
    const project = await readProject();
    return NextResponse.json(
      { project },
      { headers: { ETag: `"${project.revision ?? 0}"` } },
    );
  } catch (e) {
    console.error(e);
    return NextResponse.json(
      { error: "Failed to read project", code: "SERVER_ERROR" },
      { status: 500 },
    );
  }
}

export async function PATCH(req: Request) {
  const body = await parseJsonBody(req);
  if (!body.ok) return body.response;

  try {
    const parsed = patchBodySchema.safeParse(body.data);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: "Invalid project payload",
          code: "VALIDATION_ERROR",
          details: parsed.error.flatten(),
        },
        { status: 400 },
      );
    }
    const next = parsed.data.project as ProjectState;
    const ifMatchHeader = req.headers.get("if-match");
    const headerRev = ifMatchHeader
      ? Number.parseInt(ifMatchHeader.replace(/^W\/|^"|"$/g, ""), 10)
      : undefined;
    const expectedRev =
      parsed.data.expectedRevision ??
      (Number.isFinite(headerRev) ? headerRev : undefined);

    const outcome = await withProjectMutation(async (project) => {
      const currentRev = project.revision ?? 0;
      if (expectedRev !== undefined && expectedRev !== currentRev) {
        return { conflict: true as const, project: structuredClone(project) };
      }
      const before = JSON.stringify(project);
      project.id = next.id;
      project.name = next.name;
      project.assets = structuredClone(next.assets);
      project.tracks = structuredClone(next.tracks);
      project.playheadSec = next.playheadSec;
      project.aspectRatio = next.aspectRatio ?? project.aspectRatio ?? "16:9";
      project.transitions = structuredClone(next.transitions ?? []);
      project.clipMetadata = structuredClone(next.clipMetadata ?? {});
      const changed = JSON.stringify(project) !== before;
      const snapshot = structuredClone(project);
      snapshot.revision = changed ? currentRev + 1 : currentRev;
      return { conflict: false as const, project: snapshot };
    });

    if (outcome.conflict) {
      return NextResponse.json(
        {
          error: "Project has been updated on the server; refresh and retry.",
          code: "REVISION_CONFLICT",
          project: outcome.project,
        },
        {
          status: 409,
          headers: { ETag: `"${outcome.project.revision ?? 0}"` },
        },
      );
    }

    return NextResponse.json(
      { ok: true, project: outcome.project },
      { headers: { ETag: `"${outcome.project.revision ?? 0}"` } },
    );
  } catch (e) {
    console.error(e);
    return NextResponse.json(
      {
        error: e instanceof Error ? e.message : "Project update failed",
        code: "SERVER_ERROR",
      },
      { status: 500 },
    );
  }
}
