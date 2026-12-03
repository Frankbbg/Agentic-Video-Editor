# Development, testing, and configuration

## Scripts (`package.json`)

| Script | Command | Purpose |
|--------|---------|---------|
| `dev` | `next dev` | Default dev server (webpack) |
| `dev:turbo` | `next dev --turbopack` | Optional Turbopack |
| `build` | `next build` | Production build |
| `start` | `next start` | Production server |
| `typecheck` | `tsc --noEmit` | TypeScript |
| `lint` | `eslint` | Lint |
| `test` | `vitest run` | Unit tests once |
| `test:watch` | `vitest` | Watch mode |
| `worker:render` | `tsx src/render/jobs/worker-cli.ts` | Process queued render jobs |

## Next.js config (`next.config.ts`)

- **`outputFileTracingRoot`**: Set to package directory so monorepo/parent lockfiles do not confuse tracing on Windows
- **`experimental.serverActions.bodySizeLimit`**: `"50mb"` for large uploads/actions

## Environment variables

| Variable | Where used | Purpose |
|----------|------------|---------|
| `API_KEY_ENCRYPTION_SECRET` | `src/security/encryption.ts` | Derive key for encrypted API keys in settings (**required** when `NODE_ENV=production`, min 16 chars) |
| `RENDER_INLINE` | `src/app/api/export/route.ts`, `src/tools/execute-tool.ts` | Default inline render; set to `"false"` to enqueue only |
| `RENDER_FFMPEG_TIMEOUT_MS` | `src/render/jobs/worker.ts` | FFmpeg max runtime (default 1h); `0` disables timeout |
| `STRICT_CONFIRM` | `src/ai/orchestrator/clarification-policy.ts` | When `"true"`, hard gate on destructive tools + user wording |

## Vitest layout

Tests live beside sources: `*.test.ts`. Examples:

- `src/lib/media-upload.test.ts`, `video-probe.test.ts`, `remove-asset.test.ts`
- `src/render/ffmpeg/build-command.test.ts`, `export-format.test.ts`
- `src/ai/providers/gemini-function-response.test.ts`
- `src/ai/orchestrator/clarification-policy.test.ts`
- `src/security/encryption.test.ts`
- `src/lib/media-path.test.ts`, `src/lib/byte-range.test.ts`, `src/lib/time-format.test.ts`
- `src/settings/kimi-base-url.test.ts`, `src/settings/api-keys.test.ts`, `src/tools/execute-tool.test.ts`, `src/tools/project-tools.test.ts`

Run **`npm test`** before merging risky changes to tools or FFmpeg planning.

## CI

GitHub Actions (`.github/workflows/ci.yml`) runs **`npm ci`**, installs **FFmpeg**, then runs typecheck, lint, **`npm test`**, and **`npm run build`** on pushes and pull requests to **`main`** / **`master`**. The FFmpeg install is required because `build-command.test.ts` generates a real clip and runs one export.

## Dev server

`npm run dev` uses webpack. Use `npm run dev:turbo` only when you want Turbopack.

A white page, a screen stuck on “Loading editor…”, or a CSS `404` (`[root-of-the-server]....css`) means the browser is loading scripts that are no longer on disk.

- **Wrong port:** If something else is already bound to port 3000, `next dev` may move to **3001**. Stop the stray `node` or `next` process, run `npm run dev` again, and use the URL it prints.
- **Stale cache:** Stop the dev server, delete `.next`, start `npm run dev` again, and hard refresh (Ctrl+Shift+R). This happens when `npm run build` writes into `.next` while the dev server is still running, and after a Turbopack restart that leaves old CSS chunks.

## Local data

- **`.data/`** is gitignored; delete it to reset project/settings/jobs/media
- If **`Cannot find module './NNN.js'`** or chunk errors appear, delete **`.next`** and rebuild (stale webpack output)

## External tools

- **FFmpeg** and **FFprobe** on `PATH` for render and upload metadata respectively

## User-facing README

The repository **`README.md`** covers setup, import, export, and worker usage. Dev-server recovery is in [Dev server](#dev-server) above. For the rest of the docs, start at [`docs/README.md`](README.md).
