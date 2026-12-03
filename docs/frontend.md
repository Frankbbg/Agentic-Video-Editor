# Frontend and client behavior

## Pages

| Route | Source | Description |
|-------|--------|-------------|
| `/` | `src/app/page.tsx` | Client page: shows a short loading shell, then mounts `EditorShell` after hydration (avoids SSR/hydration issues with extension-injected DOM attributes) |
| `/settings` | `src/app/settings/page.tsx` | Client component: provider, models, keys, save, test connection |

## Root layout (`src/app/layout.tsx`)

- Geist font variables, dark `className` on `<html>`, default metadata title
- **`suppressHydrationWarning`** on `<html>` and `<body>` to tolerate browser extensions injecting attributes

## Editor shell (`src/components/EditorShell.tsx`)

Single large client component responsible for:

- **State**: Local `ProjectState` (initialized from a static default, then **`GET /api/project`** on mount and after mutations)
- **Chat**: `messages` array; **`POST /api/chat`** with full history + new user message; displays `assistantMessage` and optional tool trace; **refreshes project** after success
- **Media**: hidden file input → **`POST /api/media/upload`** (multipart `file`); per-asset **Remove** → **`DELETE /api/media/asset/:id`** with `window.confirm`
- **Export**: popover with filename + format → **`POST /api/export`** → poll **`GET /api/render/:jobId`** ~900ms until terminal state → download link to **`/api/render/:jobId/download`**
- **Timeline UI**: interactive multi-track timeline (`InteractiveTimeline`) — scrub, zoom, clip drag/trim, mute/hide tracks, keyboard shortcuts
- **Transcript tab**: `TranscriptPanel` in the left sidebar (when enabled in shell)
- **Layout**: `h-dvh` root; collapsible left (AI/transcript) and right (media + inspector) panels on small viewports; tablist semantics on left tabs
- **A11y**: focus traps on confirm/export/help dialogs; `useId()` label wiring in settings/export; visible `focus-visible:ring` with `outline-hidden`

### Client assumptions

- All `fetch` URLs are **relative** (`/api/...`) — same origin as the Next app
- Chat history is persisted in **localStorage** (`veai-chat-messages-v1`) and restored on reload; draft input uses `veai-chat-input-v1`
- No React Query/SWR; project is refetched manually after upload, delete, and successful chat

## Settings page behavior

- Load: **`GET /api/settings`**
- Save: **`POST /api/settings`** with model fields and optional non-empty keys
- Test: saves first, then **`POST /api/test-connection`** with `{ provider }`

## Styling

- Tailwind v4 with CSS variables such as `--border`, `--accent`, `--surface-2`, `--muted` (defined in global styles imported from layout)
