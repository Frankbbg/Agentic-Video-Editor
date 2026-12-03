import fs from "fs/promises";
import path from "path";
import { NextResponse } from "next/server";
import { z } from "zod";
import { resolvePathInsideDir } from "@/lib/fs-safe";
import { resolveMediaFileAbsolutePath } from "@/lib/media-path";
import { getMediaDir } from "@/lib/paths";
import { resetProjectToDefault } from "@/lib/project-store";
import { listJobs } from "@/render/jobs/job-store";

export const runtime = "nodejs";

const resetBodySchema = z.object({
  deleteUnreferencedMedia: z.boolean().optional().default(false),
});

function normalizePathKey(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

async function parseOptionalResetBody(
  req: Request,
): Promise<
  | { ok: true; deleteUnreferencedMedia: boolean }
  | { ok: false; response: NextResponse }
> {
  const raw = await req.text();
  if (!raw.trim()) {
    return { ok: true, deleteUnreferencedMedia: false };
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Invalid JSON request body", code: "INVALID_JSON" },
        { status: 400 },
      ),
    };
  }
  const parsed = resetBodySchema.safeParse(data);
  if (!parsed.success) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Invalid request body", details: parsed.error.flatten() },
        { status: 400 },
      ),
    };
  }
  return {
    ok: true,
    deleteUnreferencedMedia: parsed.data.deleteUnreferencedMedia,
  };
}

export async function POST(req: Request) {
  try {
    const body = await parseOptionalResetBody(req);
    if (!body.ok) return body.response;

    const project = await resetProjectToDefault();

    if (!body.deleteUnreferencedMedia) {
      return NextResponse.json({ ok: true, project });
    }

    const jobs = await listJobs();
    const hasActiveRender = jobs.some(
      (j) => j.status === "queued" || j.status === "running",
    );
    if (hasActiveRender) {
      return NextResponse.json({
        ok: true,
        project,
        purgedFiles: 0,
        purgeSkippedReason: "active_render",
      });
    }

    const mediaDir = getMediaDir();
    const referencedPaths = new Set<string>();
    for (const asset of project.assets) {
      try {
        const abs = resolveMediaFileAbsolutePath(asset.storagePath);
        referencedPaths.add(normalizePathKey(abs));
      } catch {
        // Ignore assets outside managed media dir
      }
    }

    let entries: import("fs").Dirent[];
    try {
      entries = await fs.readdir(mediaDir, { withFileTypes: true });
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") {
        return NextResponse.json({ ok: true, project, purgedFiles: 0 });
      }
      throw e;
    }

    let purgedFiles = 0;
    for (const entry of entries) {
      // Ignore dotfiles / temp files and non-regular entries (dirs, symlinks, etc.)
      if (entry.name.startsWith(".") || entry.name.endsWith(".tmp")) continue;
      if (!entry.isFile()) continue;

      let fullPath: string;
      try {
        fullPath = resolvePathInsideDir(
          path.join(mediaDir, entry.name),
          mediaDir,
        );
      } catch {
        continue;
      }

      if (referencedPaths.has(normalizePathKey(fullPath))) continue;

      try {
        await fs.unlink(fullPath);
        purgedFiles += 1;
      } catch (e) {
        const err = e as NodeJS.ErrnoException;
        if (err?.code !== "ENOENT") {
          console.warn(
            `[project/reset] Skipping purge for ${fullPath} (${err?.code ?? "unknown"}):`,
            err,
          );
        }
      }
    }

    return NextResponse.json({ ok: true, project, purgedFiles });
  } catch (e) {
    console.error(e);
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "Reset failed" },
      { status: 500 },
    );
  }
}
