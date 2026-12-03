# HTTP API reference

All routes live under `src/app/api/`. Unless stated, responses are JSON. Errors often use `{ error: string }` with 4xx/5xx status.

## `GET /api/project`

- **File**: `src/app/api/project/route.ts`
- **Response**: `{ project: ProjectState }` — see `src/lib/project-types.ts`.

## `GET` / `POST /api/settings`

- **File**: `src/app/api/settings/route.ts`
- **GET** returns safe fields: model-related settings plus booleans `geminiKeySaved`, `kimiKeySaved` (never raw keys).
- **POST** accepts partial `model` (Zod) and optional `geminiApiKey`, `kimiApiKey` (empty strings ignored). Persists encrypted keys via `src/settings/api-keys.ts`. Invalid model fields (including a disallowed **`kimiBaseUrl`**) return **400** with `{ error }` from Zod validation.

## `POST /api/test-connection`

- **File**: `src/app/api/test-connection/route.ts`
- **Body**: `{ provider: "gemini" | "kimi" }`
- **Behavior**: Uses stored keys and `readStoredSettings()` to probe the provider. On logical failure (e.g. missing key, HTTP error from provider), returns **200** with `{ ok: false, error }`. On unexpected server errors during the check, returns **502** with `{ ok: false, error: "Connection test failed." }` (details are logged server-side only).
- **Kimi**: `kimiBaseUrl` must pass **`assertKimiBaseUrl`** (allowlisted Moonshot hosts, `https` only) before any outbound request.

## `GET /api/health`

- **File**: `src/app/api/health/route.ts`
- **Response**: `{ ok, ffmpeg, ffprobe, dataDirWritable, encryptionConfigured }` — probes binaries on `PATH` and write access to `DATA_DIR` / `.data`.

## `POST /api/chat`

- **File**: `src/app/api/chat/route.ts`
- **Body**: `{ messages?, stream?, editorContext?, confirmToken?, cancelToken? }` — roles `user` | `assistant`; optional live editor selection/playhead in `editorContext`.
- **JSON response**: `{ assistantMessage, toolTrace? }` when `Accept` is not SSE.
- **SSE response**: When `stream: true` or `Accept: text/event-stream`, returns **`text/event-stream`** with typed `AgentStreamEvent` chunks (assistant deltas, tool start/result, pending confirmation cards). Client: `AiChatSidebar` consumes the stream without breaking history on errors.
- **Errors**: **500** with `{ error: string }` uses a **generic** client message; raw exception text is not returned (logged server-side).
- **Implementation**: `runAgentTurn` from `src/ai/orchestrator/run-agent-turn.ts`.

## `POST /api/export`

- **File**: `src/app/api/export/route.ts`
- **Body**: `{ outputFilename: string; format?: "mp4" | "webm" | "mov"; width?: number; height?: number }`
- **Response**: Job summary including `jobId`, `status`, `error`, `outputFormat`.
- **Side effect**: `enqueueRender` then optional inline `processOneJob` when `RENDER_INLINE !== "false"`.

## `GET /api/render/[jobId]`

- **File**: `src/app/api/render/[jobId]/route.ts`
- **Response**: `{ id, status, outputFilename, outputFormat, error, downloadReady }`
- **Runtime**: `nodejs`

## `GET /api/render/[jobId]/download`

- **File**: `src/app/api/render/[jobId]/download/route.ts`
- **Response**: Binary stream (`application/octet-stream`, attachment) when job completed and output path resolves under managed media directory.

## `POST /api/media/upload`

- **File**: `src/app/api/media/upload/route.ts`
- **Body**: `multipart/form-data`, field name **`file`** (repeatable in one request, or send one file per request as the editor does for bulk import).
- **Response**: **`200`** with `{ results: Array<{ ok: true; filename; asset } | { ok: false; filename; error }> }` — each file is processed independently; one failure does not fail the whole batch.
- **Notes**: `maxDuration` extended for large uploads; validates extension/MIME/size via `src/lib/media-upload.ts`. Only **malformed multipart / unreadable body** returns **400** with `{ error }`.

## `DELETE /api/media/asset/[assetId]`

- **File**: `src/app/api/media/asset/[assetId]/route.ts`
- **Params**: `assetId` must be a UUID.
- **Response**: `{ ok: true, removedClips: number }` or 404 if asset missing.
- **Behavior**: Updates `project.json` (removes asset + clips referencing it + `clipMetadata` keys), then deletes file on disk only if path is confined to `getMediaDir()` (`src/lib/fs-safe.ts`).

## `GET /api/media/file/[assetId]`

- **File**: `src/app/api/media/file/[assetId]/route.ts`
- **Response**: Full file or **206 Partial Content** when `Range` header is present (RFC 9110 byte ranges via `src/lib/byte-range.ts`); **416** when range unsatisfiable.

## Middleware (all `/api/*`)

- **`src/middleware.ts`**: Rejects cross-origin mutating requests (`CSRF_ORIGIN_MISMATCH` **403**); applies lightweight rate limits per route class (`chat`, `export`, `upload`, `default`).

## Pages (not under `/api`)

| Path | File | Notes |
|------|------|------|
| `/` | `src/app/page.tsx` | Renders `EditorShell` |
| `/settings` | `src/app/settings/page.tsx` | Client-only settings UI |

Root layout: `src/app/layout.tsx` (fonts, metadata, `suppressHydrationWarning` on `html`/`body` for extension-injected attributes).
