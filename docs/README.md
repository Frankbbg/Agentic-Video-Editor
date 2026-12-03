# Agent documentation index

This folder describes the **Video Editor AI Website** codebase for AI coding agents and human maintainers. All paths are relative to the repository root unless noted.

## How to use these docs

1. Start with [architecture.md](./architecture.md) for stack, goals, and the high-level request flow.
2. Jump by task:
   - **Changing HTTP behavior** → [http-api.md](./http-api.md)
   - **Timeline / assets / disk** → [persistence-and-media.md](./persistence-and-media.md)
   - **Chat, models, function calling** → [ai-orchestration.md](./ai-orchestration.md)
   - **Tool names and args** → [tools-reference.md](./tools-reference.md)
   - **FFmpeg export and jobs** → [render-pipeline.md](./render-pipeline.md)
   - **React UI** → [frontend.md](./frontend.md)
   - **Tests, scripts, env** → [development.md](./development.md)

## Conventions for agents

- **Source of truth for types**: `src/lib/project-types.ts` (timeline), `src/render/jobs/types.ts` (jobs), `src/settings/model-settings.ts` (AI UI model list).
- **Single editor UI component**: `src/components/EditorShell.tsx` (large file: chat, timeline, media, export).
- **Server data root**: `process.cwd()/.data/` — see `src/lib/paths.ts`.
- **Do not cite subagent IDs** from Cursor; cite file paths and this index instead.

## Document map

| File | Contents |
|------|----------|
| [architecture.md](./architecture.md) | Purpose, stack, top-level flows, folder roles |
| [http-api.md](./http-api.md) | Every `src/app/api/**/route.ts` contract |
| [persistence-and-media.md](./persistence-and-media.md) | `project.json`, settings, encryption, upload, probe, delete |
| [ai-orchestration.md](./ai-orchestration.md) | Chat pipeline, Gemini vs Kimi, prompts, destructive policy |
| [tools-reference.md](./tools-reference.md) | Tool catalog aligned with `src/tools/schema.ts` |
| [render-pipeline.md](./render-pipeline.md) | Job lifecycle, FFmpeg args, formats, worker |
| [frontend.md](./frontend.md) | Pages, EditorShell flows, client fetch assumptions |
| [development.md](./development.md) | `package.json` scripts, Vitest layout, env vars |
