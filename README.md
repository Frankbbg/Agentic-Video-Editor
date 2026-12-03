# Video Editor AI Website

Next.js **15.5** agentic video editor: **SSE AI chat** drives **function-calling** tools that mutate a multi-track **timeline**, with **FFmpeg** export on the server.

## Setup

```bash
npm install
npm run dev
```

Open the URL printed in the terminal (usually [http://localhost:3000](http://localhost:3000)). Configure **Settings** → provider (**Google Gemini** via `@google/genai` or **Kimi / Moonshot K3.x**), model, and API key.

Requires **Node ≥ 22**.

### Dev server: 500 errors or CSS `404` (`[root-of-the-server]....css`)

- **Wrong port / zombie process:** If something else is already bound to port 3000, `next dev` may move to **3001**. Stop stray `node`/`next` processes, then run `npm run dev` again and use the printed URL.
- **Stale Turbopack chunks:** With `npm run dev:turbo`, hard refresh after restart can 404 old CSS chunks. Stop dev, delete `.next`, restart, hard refresh (Ctrl+Shift+R).
- **Default bundler:** `npm run dev` uses webpack. Use `npm run dev:turbo` only when you want Turbopack.

## Import media

- In the **Media** panel, click **Import footage**, or drop files onto an empty project or an empty track. Multi-select is supported.
- Allowed extensions: `.mp4`, `.mov`, `.webm`, `.mkv`, `.m4v`, `.avi`, `.mp3`, `.wav`, `.aac`, `.m4a`, `.png`, `.jpg`, `.jpeg`, `.webp` (see [`src/lib/media-accept.ts`](src/lib/media-accept.ts)).
- Files live under `.data/media/` (or `DATA_DIR`) and are registered as project assets. Drag an asset onto a timeline track to place a clip.
- **Duration and resolution** come from **`ffprobe`** on `PATH` (ships with FFmpeg).

## Editor

- The **preview** fills the center. One control row under it covers play (Space / K), stop (.), frame step (J / L), loop (Shift+L), split (S), and mute (M). The clock is the project duration, which is the end of the last clip.
- **File** holds New, Open, Save, and Save As. Edits autosave. Undo and Redo are in the top bar (Ctrl+Z, Ctrl+Shift+Z, Ctrl+Y).
- The **timeline** shows thumbnails or waveforms, fits the zoom when media is added, and says “Drop media here” on an empty track. Delete for a track is in that track’s menu and asks for confirmation.
- The **Inspector** edits the selected clip: timing, speed, audio (including ducking under speech), fades, color, transform, and text.
- **AI Chat** streams tool calls. Type `@` to mention media. Provider errors name the cause and link to Settings. Destructive tools ask for confirmation before they run.
- **`GET /api/health`** checks ffmpeg, ffprobe, and the data directory.

## Export video

- Header **Export** opens the render settings. The same panel links to the full export page at `/export`.
- Configure format, resolution, frame rate, and quality, then **Render**. When the job finishes, play it in the app or **Download** it.
- FFmpeg builds a **multi-track** `filter_complex` (not V1-only). See [`docs/render-pipeline.md`](docs/render-pipeline.md).
- API: `POST /api/export`; poll `GET /api/render/[jobId]`; download `GET /api/render/[jobId]/download`.

## Environment

| Variable | Purpose |
|----------|---------|
| `DATA_DIR` | Override `.data/` root (tests and deployments) |
| `NODE_ENV` | In **`production`**, `API_KEY_ENCRYPTION_SECRET` must be set (16+ chars) |
| `API_KEY_ENCRYPTION_SECRET` | Encrypt stored API keys at rest |
| `STRICT_CONFIRM` | `true` → destructive tools need explicit user confirm text + `userAcknowledgedRisk` |
| `RENDER_INLINE` | Default inline processing; `false` to enqueue only (run `npm run worker:render`) |
| `RENDER_FFMPEG_TIMEOUT_MS` | FFmpeg max runtime (default 1h); `0` disables |

### Kimi base URL

Settings **`kimiBaseUrl`** is restricted to allowlisted Moonshot hosts, `https` only (SSRF guard).

## Security middleware

`src/middleware.ts` on `/api/*`: same-origin CSRF check on mutating methods; token-bucket rate limits for chat/export/upload.

## Render worker

```bash
npm run worker:render
```

Requires **ffmpeg** and **ffprobe** on `PATH`.

## Tests & quality

```bash
npm run typecheck
npm run lint
npm test
npm audit
npm run build
```

Vitest uses isolated temp **`DATA_DIR`** in filesystem tests (jobs, settings keys, uploads). See [`docs/development.md`](docs/development.md).

## Documentation

| Doc | Topic |
|-----|--------|
| [`docs/architecture.md`](docs/architecture.md) | Stack and data flow |
| [`docs/http-api.md`](docs/http-api.md) | REST + SSE chat |
| [`docs/frontend.md`](docs/frontend.md) | Editor shell & a11y |
| [`docs/ai-orchestration.md`](docs/ai-orchestration.md) | Providers & tools |
| [`docs/tools-reference.md`](docs/tools-reference.md) | Tool catalog |
| [`docs/render-pipeline.md`](docs/render-pipeline.md) | FFmpeg jobs |
| [`docs/persistence-and-media.md`](docs/persistence-and-media.md) | `.data/` layout |

Project data persists under **`.data/`**. That directory and `.env` are gitignored, so local projects, media, and saved API keys stay on your machine when the source is published.