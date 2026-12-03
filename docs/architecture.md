# Architecture

## Purpose

A **Next.js 15.5 (App Router)** app that combines:

- A **browser-based video editor shell** (timeline, media bin, export).
- An **AI chat** that calls **function tools** to mutate a **JSON timeline** on the server and to **queue FFmpeg renders**.

There is no database: state lives in **`.data/`** on the filesystem next to the process working directory.

## Stack

| Layer | Technology |
|-------|------------|
| Framework | Next.js 15.5, React 19, TypeScript (Node ≥ 22) |
| Styling | Tailwind CSS 4 (`@tailwindcss/postcss`, design tokens in `@theme inline`) |
| Validation | Zod 4 (API bodies, tool args, settings) |
| AI — Google | `@google/genai` (Gemini function calling + streaming) |
| AI — Kimi | `fetch` to OpenAI-compatible Chat Completions (Moonshot / Kimi K3.x) |
| Middleware | `src/middleware.ts` — same-origin CSRF guard + token-bucket rate limits on `/api/*` |
| Render | Child process `ffmpeg` / `ffprobe` on `PATH`; multi-track `filter_complex` |

## High-level flows

```mermaid
flowchart LR
  subgraph client [Browser]
    ES[EditorShell]
    ST[Settings page]
  end
  subgraph next [Next.js server]
    API[API routes]
    AG[runAgentTurn + providers]
    EX[executeTool]
    PS[project-store]
  end
  subgraph disk [.data]
    PJ[project.json]
    SJ[settings.json]
    MD[media/]
    JOBS[jobs/]
  end
  ES --> API
  ST --> API
  API --> AG
  AG --> EX
  EX --> PS
  PS --> PJ
  PS --> MD
  API --> JOBS
```

1. **Editor load**: `GET /api/project` → `readProject()` → JSON timeline + assets.
2. **Chat**: `POST /api/chat` with message array → `runAgentTurn` → provider loop → `executeTool` for each model tool call → **`withProjectMutation`** for mutating tools (or render enqueue) → assistant text + optional `toolTrace`.
3. **Upload**: `POST /api/media/upload` (multipart `file`) → write under `.data/media/` → optional `ffprobe` metadata → append asset to `project.json`.
4. **Remove asset**: `DELETE /api/media/asset/[assetId]` → strip asset + dependent clips from project → `unlink` file if under `.data/media/`.
5. **Export**: `POST /api/export` → `enqueueRender` → job JSON under `.data/jobs/` → `processOneJob` (inline by default) runs `ffmpeg` → `GET .../download` streams output.

## Top-level directory roles

| Path | Role |
|------|------|
| `src/app/` | App Router: `page.tsx`, `layout.tsx`, `settings/page.tsx`, `api/*/route.ts` |
| `src/components/` | `EditorShell.tsx` — main client UI |
| `src/lib/` | Paths, project store, media upload, video probe, remove-asset, fs-safe helpers |
| `src/ai/` | Providers (Gemini, Kimi), registry, orchestrator entry, system prompts, tool declarations |
| `src/tools/` | Zod schemas, `executeTool` dispatcher, `project-tools` mutations |
| `src/render/` | Export format enum, FFmpeg command builder, job enqueue/worker/store |
| `src/settings/` | Model settings schema, options lists, migration from obsolete Gemini ids, API key persistence |
| `src/security/` | AES-GCM helpers for stored API keys |

## Important coupling points

- **V1-only export**: `buildFfmpegFilterComplexExport` in `src/render/ffmpeg/build-command.ts` targets the first video track’s clips (documented in UI copy).
- **Tool side effects**: Mutating tools persist via **`withProjectMutation`** (serialized read/write); read-only tools use **`readProject`** only. The UI refreshes project after successful chat/upload/delete.
- **Gemini function responses**: Must use struct-safe payloads; see `src/ai/providers/gemini-function-response.ts` and [ai-orchestration.md](./ai-orchestration.md).
