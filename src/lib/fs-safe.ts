import fs from "fs/promises";
import path from "path";

/**
 * Resolve `candidate` lexically and ensure it is strictly inside `rootDir`
 * (rejects `rootDir` itself, `..` traversal, and cross-drive/absolute escapes,
 * while permitting filenames that merely begin with `..` like `..intro.mp4`).
 */
export function resolvePathInsideDir(candidate: string, rootDir: string): string {
  const resolved = path.resolve(candidate);
  const root = path.resolve(rootDir);
  const rel = path.relative(root, resolved);
  if (
    rel === "" ||
    rel === ".." ||
    rel.startsWith(`..${path.sep}`) ||
    path.isAbsolute(rel)
  ) {
    throw new Error("Path escapes allowed directory");
  }
  return resolved;
}

/**
 * Resolve `candidate` and verify its real filesystem path (following symlinks / NTFS junctions)
 * remains strictly inside the real path of `rootDir`.
 */
export async function resolveRealPathInsideDir(
  candidate: string,
  rootDir: string,
): Promise<string> {
  const lexical = resolvePathInsideDir(candidate, rootDir);
  const rootReal = await fs.realpath(path.resolve(rootDir));
  let targetReal: string;
  try {
    targetReal = await fs.realpath(lexical);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      const parentReal = await fs.realpath(path.dirname(lexical));
      const leaf = path.basename(lexical);
      targetReal = path.join(parentReal, leaf);
    } else {
      throw e;
    }
  }
  return resolvePathInsideDir(targetReal, rootReal);
}
