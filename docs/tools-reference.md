# Tools reference

Tool names and Zod schemas live in **`src/tools/schema.ts`**. Execution is **`src/tools/execute-tool.ts`**; timeline mutations are **`src/tools/project-tools.ts`**.

Invalid arguments return `{ error: "invalid_args", details: ... }` from `executeTool` (no throw).

## Catalog

| Tool | Arguments | Implementation notes |
|------|-----------|----------------------|
| `get_project_state` | none | Returns full `ProjectState` |
| `list_assets` | none | `{ id, filename, durationSec, width, height }` with `null` for unknowns |
| `inspect_asset` | `assetId` (UUID) | Single asset or error object |
| `register_asset` | `filename`, `storagePath`, optional `durationSec` | **`storagePath`** must resolve under **`.data/media`** with an allowed video extension; file must exist. Stored path is normalized to a canonical relative form. Does not run ffprobe |
| `trim_clip` | `clipId`, `newStartSec`, `newEndSec` | `project-tools.ts` |
| `split_clip` | `clipId`, `splitAtSec` | |
| `move_clip` | `clipId`, `newTrackId`, `newStartSec` | |
| `delete_clip` | `clipId`, optional `userAcknowledgedRisk` | **Destructive** — `checkDestructiveAction` / `STRICT_CONFIRM` |
| `ripple_delete` | `clipId`, optional `userAcknowledgedRisk` | **Destructive** |
| `delete_track` | `trackId`, optional `userAcknowledgedRisk` | **Destructive** |
| `set_speed` | `clipId`, `speed` (0–10] | Metadata for render |
| `set_volume` | `clipId`, `volumeDb` [-60, 12] | |
| `add_fade` | `clipId`, optional `fadeInSec`, `fadeOutSec` | |
| `add_transition` | `fromClipId`, `toClipId`, optional `type`, `durationSec` | |
| `add_text_overlay` | `clipId`, `text`, `startSec`, `endSec`, optional `x`, `y` | |
| `add_subtitles` | `clipId`, `srtPathOrInline` | |
| `normalize_audio` | `clipId`, optional `targetLufs` | Default -16 LUFS |
| `queue_render` | `outputFilename`, optional `format`, `width`, `height`, `userAcknowledgedRisk` | **Destructive** gate; `enqueueRender` + optional inline worker |
| `check_render_status` | `jobId` (UUID) | Reads job JSON |
| `replace_timeline_asset` | `clipId`, `newAssetId`, optional `userAcknowledgedRisk` | **Destructive** gate |

## Persistence pattern

Most tools use **`withProject`** in `execute-tool.ts`: `readProject` → mutate in memory via `project-tools` → `writeProject`.

Render tools call **`src/render/jobs/enqueue.ts`** and **`src/render/jobs/job-store.ts`** without necessarily rewriting the full project.

## Adding a new tool

1. Add name to `toolNames` and a Zod schema + `toolArgSchemas` entry in `schema.ts`.
2. Implement handler in `project-tools.ts` (or render module) and branch in `execute-tool.ts`.
3. Add Gemini declaration in `tool-declarations.ts` and a matching entry in `kimi.ts` `KIMI_OPENAI_TOOLS`.
4. If destructive, document in prompts and optionally wire `assertDestructiveAllowed` in `execute-tool.ts`.
