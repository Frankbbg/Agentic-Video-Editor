import { execFile } from "child_process";
import { randomUUID } from "crypto";
import fs from "fs/promises";
import path from "path";
import { NextResponse } from "next/server";
import { getDataDir } from "@/lib/paths";
import { isEncryptionConfiguredForProduction } from "@/security/encryption";

export const runtime = "nodejs";

const BINARY_CHECK_TIMEOUT_MS = 5000;

type BinaryCheckResult = {
  ok: boolean;
  version?: string;
};

function checkBinaryVersion(bin: "ffmpeg" | "ffprobe"): Promise<BinaryCheckResult> {
  return new Promise((resolve) => {
    execFile(
      bin,
      ["-version"],
      {
        timeout: BINARY_CHECK_TIMEOUT_MS,
        windowsHide: true,
        maxBuffer: 1024 * 64,
      },
      (err, stdout) => {
        if (err) {
          resolve({ ok: false });
          return;
        }
        const firstLine = (stdout || "")
          .split(/\r?\n/)
          .map((l) => l.trim())
          .find(Boolean);
        resolve(firstLine ? { ok: true, version: firstLine } : { ok: true });
      },
    );
  });
}

async function checkDataDirWritable(): Promise<boolean> {
  const dataDir = getDataDir();
  const probeFile = path.join(dataDir, `.health-${randomUUID()}.tmp`);
  try {
    await fs.mkdir(dataDir, { recursive: true });
    await fs.writeFile(probeFile, "ok", "utf-8");
    await fs.unlink(probeFile).catch(() => {});
    return true;
  } catch {
    await fs.unlink(probeFile).catch(() => {});
    return false;
  }
}

export async function GET() {
  const [ffmpeg, ffprobe, dataDirWritable] = await Promise.all([
    checkBinaryVersion("ffmpeg"),
    checkBinaryVersion("ffprobe"),
    checkDataDirWritable(),
  ]);
  const encryptionConfigured = isEncryptionConfiguredForProduction();
  const ok = ffmpeg.ok && ffprobe.ok && dataDirWritable;

  return NextResponse.json(
    {
      ok,
      ffmpeg,
      ffprobe,
      encryptionConfigured,
      dataDirWritable,
      timestamp: new Date().toISOString(),
    },
    { status: ok ? 200 : 503 },
  );
}
