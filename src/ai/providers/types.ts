export type ChatTurnMessage = {
  role: "user" | "assistant" | "system";
  content: string;
};

export type EditorContext = {
  selectedClipId?: string | null;
  selectedTrackId?: string | null;
  selectedMediaId?: string | null;
  playheadSec?: number;
};

export type TokenUsage = {
  promptTokens: number;
  outputTokens: number;
  totalTokens: number;
};

export type ToolCallLog = {
  name: string;
  args: Record<string, unknown>;
  result: unknown;
  ok: boolean;
  summary: string;
};

export type PendingActionPayload = {
  token: string;
  toolName: string;
  args: Record<string, unknown>;
  summary: string;
};

export type AgentStreamEvent =
  | { type: "token"; text: string }
  | { type: "tool_start"; name: string; args: Record<string, unknown> }
  | { type: "tool_result"; name: string; result: unknown; ok: boolean }
  | { type: "confirmation_required"; pendingAction: PendingActionPayload }
  | { type: "usage"; usage: TokenUsage }
  | {
      type: "done";
      reply: string;
      toolCalls: ToolCallLog[];
      usage?: TokenUsage;
      projectMutated: boolean;
    }
  | { type: "error"; error: string; code?: string; detail?: string };

export type ProviderTurnOptions = {
  signal?: AbortSignal;
  onEvent?: (ev: AgentStreamEvent) => void;
};

export type AgentTurnOptions = ProviderTurnOptions & {
  editorContext?: EditorContext;
};

export type ProviderTurnInput = {
  apiKey: string;
  modelId: string;
  systemInstruction: string;
  messages: ChatTurnMessage[];
  signal?: AbortSignal;
  onEvent?: (ev: AgentStreamEvent) => void;
};

export type AgentTurnInput = {
  messages: ChatTurnMessage[];
  editorContext?: EditorContext;
  signal?: AbortSignal;
  onEvent?: (ev: AgentStreamEvent) => void;
};

export type RunAgentResult = {
  assistantMessage: string;
  toolTrace?: string[];
  toolCalls?: ToolCallLog[];
  usage?: TokenUsage;
  projectMutated?: boolean;
  pendingActions?: PendingActionPayload[];
};
