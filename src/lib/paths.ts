import path from "path";

/** Local data directory (gitignored). Override via `DATA_DIR` for deployments or isolated tests. */
export function getDataDir(): string {
  const configured = process.env.DATA_DIR?.trim();
  if (configured) {
    return path.resolve(configured);
  }
  return path.join(process.cwd(), ".data");
}

/** Legacy single-project path (used for one-time migration into `projects/`). */
export function getProjectJsonPath(): string {
  return path.join(getDataDir(), "project.json");
}

export function getProjectDir(projectId: string): string {
  return path.join(getProjectsDir(), projectId);
}

export function getProjectJsonPathInDir(projectId: string): string {
  return path.join(getProjectDir(projectId), "project.json");
}

export function getProjectsDir(): string {
  return path.join(getDataDir(), "projects");
}

export function getActiveProjectPointerPath(): string {
  return path.join(getDataDir(), "active-project.json");
}

export function getSettingsJsonPath(): string {
  return path.join(getDataDir(), "settings.json");
}

export function getJobsDir(): string {
  return path.join(getDataDir(), "jobs");
}

export function getMediaDir(): string {
  return path.join(getDataDir(), "media");
}

export function getRendersDir(): string {
  return path.join(getDataDir(), "renders");
}

export function getCacheDir(): string {
  return path.join(getDataDir(), "cache");
}
