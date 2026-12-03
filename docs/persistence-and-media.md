# Persistence, media, and security

## Filesystem layout (`src/lib/paths.ts`)

All durable server state is under **`getDataDir()`** — default `{process.cwd()}/.data`, overridable via **`DATA_DIR`** (used by Vitest and deployments):

| Helper | Path |
|--------|------|
| `getDataDir()` | `.data` |
| `getProjectJsonPath()` | `.data/project.json` |
| `getSettingsJsonPath()` | `.data/settings.json` |
| `getJobsDir()` | `.data/jobs` |
| `getMediaDir()` | `.data/media` |

The Next.js server’s cwd is typically the **repository root** in dev and production.

## Project state (`src/lib/project-store.ts`)

- **`readProject()`**: Ensures `.data` and `.data/media` exist; parses `project.json`; merges with `defaultProject` (defaults include two video tracks `v1`, `v2` if tracks missing).
- **`writeProject(project)`**: Writes formatted JSON behind a **serialization queue** using a **temp file + rename** (best-effort atomic replace on Windows via copy fallback).
- **`withProjectMutation(fn)`**: Runs **`read → fn(mutate project in memory) → write`** on the same queue so concurrent mutations don’t interleave reads/writes as easily.
- **`getMediaAbsolutePath(storagePath)`**: Resolves a path that must lie under **`getMediaDir()`** (via `src/lib/media-path.ts` / `resolvePathInsideDir`); throws if it escapes `.data/media`.

Media path helpers live in **`src/lib/media-path.ts`** (`validateRegisterableStoragePath`, etc.).

Canonical types: **`src/lib/project-types.ts`**.

### `ProjectState` (conceptual)

- `id`, `name`, `assets[]`, `tracks[]`, `playheadSec`, optional `clipMetadata`
- **Asset**: `id`, `filename`, `storagePath`, optional `durationSec`, `width`, `height`
- **Track**: `id`, `type` (`"video"` \| `"audio"`), `label`, `clips[]`
- **Clip**: `id`, `assetId`, `trackId`, `startSec`, `durationSec`, optional `label`
- **clipMetadata**: `Record<clipId, Record<string, unknown>>` — editor/render metadata (speed, fades, etc.)

## Settings (`src/settings/`)

- **`model-settings.ts`**: Zod schema for provider (`gemini` \| `kimi`), model ids, Kimi base URL (normalized + allowlisted via `src/settings/kimi-base-url.ts`); `GEMINI_MODEL_OPTIONS`, `KIMI_MODEL_OPTIONS`; `migrateModelSettings()` remaps obsolete Gemini 2.x ids to current defaults.
- **`api-keys.ts`**: Read/write `settings.json` fragments; encrypts API keys with `src/security/encryption.ts`.

Settings file is plain JSON on disk; **only API key fields are encrypted** (not the whole file).

## Encryption (`src/security/encryption.ts`)

- AES-256-GCM; key derived from `API_KEY_ENCRYPTION_SECRET` (SHA-256).
- When **`NODE_ENV=production`**, the env var must be set (**16+ characters**) or encrypt/decrypt throws.
- In non-production, if unset, a **fixed development default** is used — **unsafe for production**.

## Path safety (`src/lib/fs-safe.ts`)

- **`resolvePathInsideDir(candidate, rootDir)`**: Resolves absolute paths and throws if the result escapes `rootDir`. Used when deleting uploaded files and when serving downloads so only `.data/media` (or intended roots) is touched.

## Media upload (`src/lib/media-upload.ts`)

- **`validateUploadFile`**: Size cap (`MAX_UPLOAD_BYTES`), extension allowlist, MIME allowlist/prefixes.
- **`saveUploadAndRegisterAsset`**: Sanitized basename, UUID-prefixed disk name, write under `getMediaDir()`, `storagePath` like `.data/media/<uuid>-<name>.mp4` (forward slashes); appends the asset via **`withProjectMutation`**.
- **`probeVideoWithFfprobe`** (`src/lib/video-probe.ts`): After write, fills `durationSec`, `width`, `height` when `ffprobe` is on `PATH`; failures leave those fields unset.

## Asset removal (`src/lib/remove-asset.ts`)

- **`removeAssetFromState(project, assetId)`**: Pure function returning new state without the asset, without any clip referencing it, and with `clipMetadata` keys for removed clips deleted. Used by `DELETE /api/media/asset/[assetId]` inside **`withProjectMutation`**, then optional `unlink` when the file resolves under `getMediaDir()`.

## Related API routes

- Upload: `src/app/api/media/upload/route.ts`
- Delete: `src/app/api/media/asset/[assetId]/route.ts`
- Project read: `src/app/api/project/route.ts`
