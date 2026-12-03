import fs from "fs/promises";
import { NextResponse } from "next/server";
import { z } from "zod";
import { parseJsonBody } from "@/lib/http-utils";
import {
  deleteProjectById,
  getActiveProjectId,
  renameProjectById,
  setActiveProjectId,
} from "@/lib/multi-project-store";
import { getProjectJsonPathInDir } from "@/lib/paths";
import type { ProjectState } from "@/lib/project-types";

export const runtime = "nodejs";

const idSchema = z.string().uuid();

const patchBodySchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  activate: z.boolean().optional(),
});

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, ctx: Ctx) {
  const { id: raw } = await ctx.params;
  const idParsed = idSchema.safeParse(raw);
  if (!idParsed.success) {
    return NextResponse.json({ error: "Invalid project id" }, { status: 400 });
  }

  const jsonPath = getProjectJsonPathInDir(idParsed.data);
  try {
    const rawText = await fs.readFile(jsonPath, "utf-8");
    const project = JSON.parse(rawText) as ProjectState;
    const activeId = await getActiveProjectId();
    return NextResponse.json({
      project,
      active: activeId === idParsed.data,
    });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      return NextResponse.json({ error: "Project not found" }, { status: 404 });
    }
    console.error(e);
    return NextResponse.json(
      { error: "Failed to read project" },
      { status: 500 },
    );
  }
}

export async function PATCH(req: Request, ctx: Ctx) {
  const { id: raw } = await ctx.params;
  const idParsed = idSchema.safeParse(raw);
  if (!idParsed.success) {
    return NextResponse.json({ error: "Invalid project id" }, { status: 400 });
  }

  const body = await parseJsonBody(req);
  if (!body.ok) return body.response;

  const parsed = patchBodySchema.safeParse(body.data);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid body", details: parsed.error.flatten() },
      { status: 400 },
    );
  }

  try {
    if (parsed.data.name !== undefined) {
      const renamed = await renameProjectById(idParsed.data, parsed.data.name);
      if (!renamed.ok) {
        return NextResponse.json(
          { error: renamed.error },
          { status: renamed.status },
        );
      }
    }
    if (parsed.data.activate) {
      await setActiveProjectId(idParsed.data);
    }
    const activeId = await getActiveProjectId();
    return NextResponse.json({ ok: true, activeId });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      return NextResponse.json({ error: "Project not found" }, { status: 404 });
    }
    console.error(e);
    return NextResponse.json(
      { error: "Failed to update project" },
      { status: 500 },
    );
  }
}

export async function DELETE(_req: Request, ctx: Ctx) {
  const { id: raw } = await ctx.params;
  const idParsed = idSchema.safeParse(raw);
  if (!idParsed.success) {
    return NextResponse.json({ error: "Invalid project id" }, { status: 400 });
  }

  try {
    const result = await deleteProjectById(idParsed.data);
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error },
        { status: result.status },
      );
    }
    const activeId = await getActiveProjectId();
    return NextResponse.json({ ok: true, activeId });
  } catch (e) {
    console.error(e);
    return NextResponse.json(
      { error: "Failed to delete project" },
      { status: 500 },
    );
  }
}