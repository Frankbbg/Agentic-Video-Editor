import fs from "fs/promises";
import { NextResponse } from "next/server";
import { z } from "zod";
import { resolvePathInsideDir } from "@/lib/fs-safe";
import { resolveMediaFileAbsolutePath } from "@/lib/media-path";
import { getMediaDir } from "@/lib/paths";
import { withProjectMutation } from "@/lib/project-store";
import { removeAssetFromState } from "@/lib/remove-asset";
import { listJobs } from "@/render/jobs/job-store";

export const runtime = "nodejs";

const assetIdSchema = z.string().uuid();

type Ctx = { params: Promise<{ assetId: string }> };

export async function DELETE(_req: Request, ctx: Ctx) {
  const { assetId: raw } = await ctx.params;
  const idParsed = assetIdSchema.safeParse(raw);
  if (!idParsed.success) {
    return NextResponse.json({ error: "Invalid asset id" }, { status: 400 });
  }

  const payload = await withProjectMutation(async (project) => {
    const exists = project.assets.some((a) => a.id === idParsed.data);
    if (!exists) {
      return { kind: "notfound" as const, error: "Asset not found" };
    }

    const jobs = await listJobs();
    const hasActiveRender = jobs.some(
      (j) => j.status === "queued" || j.status === "running",
    );
    if (hasActiveRender) {
      return { kind: "active_render" as const };
    }

    const result = removeAssetFromState(project, idParsed.data);
    if (!result.ok) {
      return { kind: "notfound" as const, error: result.error };
    }
    Object.assign(project, result.state);
    return {
      kind: "ok" as const,
      storagePathForDelete: result.storagePathForDelete,
      removedClips: result.removedClips,
    };
  });

  if (payload.kind === "notfound") {
    return NextResponse.json({ error: payload.error }, { status: 404 });
  }

  if (payload.kind === "active_render") {
    return NextResponse.json(
      {
        error: "Cannot delete asset while a render job is queued or running",
        code: "RENDER_IN_PROGRESS",
      },
      { status: 409 },
    );
  }

  let fileDeleted = false;
  let warning: string | undefined;

  let safePath: string | null = null;
  try {
    const abs = resolveMediaFileAbsolutePath(payload.storagePathForDelete);
    safePath = resolvePathInsideDir(abs, getMediaDir());
  } catch (e) {
    console.warn(
      "[media/asset DELETE] Skipping disk unlink for path outside managed media dir:",
      payload.storagePathForDelete,
      e,
    );
    warning =
      "Asset removed from project, but file path was outside managed media directory and was not deleted.";
  }

  if (safePath) {
    try {
      await fs.unlink(safePath);
      fileDeleted = true;
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      if (err?.code === "ENOENT") {
        fileDeleted = true;
      } else {
        console.error(
          `[media/asset DELETE] Failed to unlink ${safePath} (${err?.code ?? "unknown"}):`,
          err,
        );
        warning = `Asset removed from project, but deleting file from disk failed (${err?.code ?? "I/O error"}).`;
      }
    }
  }

  return NextResponse.json({
    ok: true,
    removedClips: payload.removedClips,
    fileDeleted,
    ...(warning ? { warning } : {}),
  });
}
