# AI orchestration and providers

## Entry point

1. **`POST /api/chat`** → `src/app/api/chat/route.ts`
2. **`runAgentTurn(messages)`** → `src/ai/orchestrator/run-agent-turn.ts` loads model settings (`getModelSettings` from `src/settings/api-keys.ts`) and calls **`runAgentWithSettings`**.
3. **`runAgentWithSettings`** → `src/ai/providers/registry.ts` builds the system prompt and dispatches to **Gemini** or **Kimi** loop.

## System prompt assembly

- **Base**: `buildVideoEditorMasterSystemPrompt()` in `src/ai/system-prompts/video-editor-master.ts`
- **Policies**: `src/ai/system-prompts/tool-policies.ts` (injected / referenced in master prompt — ask for missing details, call `get_project_state` before edits, destructive-tool etiquette)
- **Provider addenda**: `geminiProviderAddendum()` / `kimiProviderAddendum()` in `video-editor-master.ts`

## Provider loops (max 12 tool rounds)

Both providers:

1. Send conversation + tool definitions to the model.
2. If the model returns tool calls, execute each via **`executeTool(name, rawArgs, { messages })`** in `src/tools/execute-tool.ts`.
3. Append tool results to the conversation and repeat until the model returns text or rounds exhaust.

**Context messages**: The third argument to `executeTool` is the **original** chat messages array; used by `assertDestructiveAllowed` to inspect the latest user text when `STRICT_CONFIRM` is on.

### Gemini (`src/ai/providers/gemini.ts`)

- SDK: `@google/genai`
- Tool schemas: `VIDEO_EDITOR_FUNCTION_DECLARATIONS` in `src/ai/tool-declarations.ts` (Google `SchemaType` / `FunctionDeclaration`)
- History conversion: `toGeminiContents` — **drops client `system` role messages** from the contents array (system instruction is set on the model separately)
- **Function responses**: Wrapped for protobuf Struct compatibility in **`src/ai/providers/gemini-function-response.ts`** (`toGeminiFunctionResponseStruct`). Top-level arrays must not be sent raw as `response`. Include **`id`** on `functionResponse` when the model supplies a call id (Gemini 3).

### Kimi / Moonshot (`src/ai/providers/kimi.ts`)

- Transport: `fetch` to `{kimiBaseUrl}/chat/completions` OpenAI-style
- Tool definitions: parallel **`KIMI_OPENAI_TOOLS`** array in the same file
- Tool results: `role: "tool"` messages with stringified JSON output

### Shared types

- **`src/ai/providers/types.ts`**: `ChatTurnMessage`, etc.

## Destructive / expensive tool gating

**Prompt-level**: Encourages confirmation and `userAcknowledgedRisk` for `delete_clip`, `replace_timeline_asset`, `queue_render` (see `tool-policies.ts` and tool descriptions in `tool-declarations.ts`).

**Code-level** (`src/ai/orchestrator/clarification-policy.ts`):

- When **`process.env.STRICT_CONFIRM === "true"`**, `assertDestructiveAllowed(toolName, userAcknowledgedRisk, messages)` requires:
  - `userAcknowledgedRisk === true`, and
  - Latest **user** message matches confirmation heuristics (`lastUserMessageImpliesConfirm`).
- **Call sites** in `execute-tool.ts`: `delete_clip`, `replace_timeline_asset`, `queue_render`.
- On failure the function **throws** → chat route may surface **500** with message text (not a structured tool error).

Tests: `src/ai/orchestrator/clarification-policy.test.ts`, `src/ai/system-prompts/prompt-regression.test.ts`.

## Tool declaration sources of truth

- Gemini: `src/ai/tool-declarations.ts`
- Kimi: inline in `src/ai/providers/kimi.ts`
- Validation at execution: `src/tools/schema.ts` (`toolArgSchemas` must stay aligned with both)

## Inline render from tools

`execute-tool.ts` mirrors the export API: after `queue_render`, **`maybeProcessRenderAsync`** schedules `processOneJob` unless `RENDER_INLINE === "false"`.
