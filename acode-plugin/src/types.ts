export type AgentExecutionMode = 'plan' | 'act';
export type PermissionMode = 'ask' | 'auto-edit' | 'full-auto';
export type UiLanguage = 'cs' | 'en';
export type AuthMethod = 'api_key' | 'oauth_loopback' | 'device_code' | 'none';
export type ProviderId =
  | 'anthropic'
  | 'openai'
  | 'gemini'
  | 'openrouter'
  | 'xai'
  | 'perplexity'
  | 'deepseek'
  | 'mistral'
  | 'groq'
  | 'custom';

export type WebSearchProviderId = 'tavily' | 'brave' | 'duckduckgo';

export interface ProviderDefinition {
  id: ProviderId;
  name: string;
  defaultBaseUrl: string;
  defaultModel: string;
  modelsEndpoint: string;
  supportsVision: boolean;
  supportsAudioInput: boolean;
  supportedAuth: AuthMethod[];
  subscriptionLabel?: string;
  defaultPricePer1MInput: number;
  defaultPricePer1MOutput: number;
}

export interface ProviderCredentials {
  providerId: ProviderId;
  authMethod: AuthMethod;
  apiKey?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresAt?: number;
  accountLabel?: string;
  baseUrl?: string;
  modelId?: string;
  pricePer1MInput?: number;
  pricePer1MOutput?: number;
}

export interface SttConfig {
  mode: 'native' | 'whisper_api' | 'gemini_audio';
  endpointUrl: string;
  model: string;
  language: string;
  maxSeconds: number;
}

export interface AgentSettings {
  language: UiLanguage;
  activeProvider: ProviderId;
  fallbackProvider?: ProviderId;
  executionMode: AgentExecutionMode;
  permissionMode: PermissionMode;
  maxSteps: number;
  maxTokens: number;
  temperature: number;
  customInstructions: string;
  webSearchProvider: WebSearchProviderId;
  webSearchApiKey?: string;
  stt: SttConfig;
  allowHiddenPaths: boolean;
  autoSummarizeThreshold: number;
  providers: Record<ProviderId, ProviderCredentials>;
}

export type TaskItemKind = 'searched' | 'read' | 'edited' | 'executed' | 'planned' | 'web';
export type TaskItemStatus = 'pending' | 'running' | 'completed' | 'failed' | 'awaiting_approval' | 'rejected';

export interface TaskChecklistItem {
  id: string;
  kind: TaskItemKind;
  label: string;
  target?: string;
  status: TaskItemStatus;
  detail?: string;
  timestamp: number;
}

export interface DiffHunk {
  id: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  header: string;
  lines: DiffLine[];
  status: 'pending' | 'accepted' | 'rejected';
}

export interface DiffLine {
  type: 'context' | 'add' | 'remove';
  content: string;
  oldLineNumber?: number;
  newLineNumber?: number;
}

export interface FileDiffPatch {
  path: string;
  beforeContent: string;
  afterContent: string;
  isNewFile: boolean;
  isDeleted: boolean;
  hunks: DiffHunk[];
}

export interface FileSnapshot {
  path: string;
  existed: boolean;
  content: string;
}

export interface Checkpoint {
  id: string;
  turnId: string;
  messageId: string;
  label: string;
  createdAt: number;
  files: FileSnapshot[];
}

export interface ChatAttachment {
  id: string;
  type: 'image' | 'file';
  name: string;
  mimeType: string;
  dataUrl?: string;
  textContent?: string;
}

export interface PlanStep {
  index: number;
  title: string;
  description: string;
  targetFiles: string[];
  requiresTerminal: boolean;
}

export interface AgentPlan {
  id: string;
  summary: string;
  steps: PlanStep[];
  status: 'awaiting_approval' | 'approved' | 'cancelled';
}

export interface ToolCallRecord {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result?: string;
  ok: boolean;
  requiresApproval?: boolean;
  approved?: boolean;
  durationMs: number;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: number;
  attachments?: ChatAttachment[];
  toolCalls?: ToolCallRecord[];
  plan?: AgentPlan;
  diffs?: FileDiffPatch[];
  checkpointId?: string;
  usage?: TokenUsage;
  providerUsed?: ProviderId;
  modelUsed?: string;
  isSummary?: boolean;
}

export interface ChatSession {
  id: string;
  title: string;
  projectRoot: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
  totalUsage: TokenUsage;
  checkpoints: Checkpoint[];
  tasks: TaskChecklistItem[];
}

export interface ApprovalRequest {
  id: string;
  kind: 'file_write' | 'file_delete' | 'terminal_command' | 'dangerous_command';
  title: string;
  description: string;
  commandOrPath: string;
  isDestructive: boolean;
  diff?: FileDiffPatch;
  resolve: (approved: boolean) => void;
}

export interface AgentSkill {
  name: string;
  description: string;
  filePath: string;
  instructions: string;
}

export interface CustomPromptTemplate {
  command: string;
  name: string;
  description: string;
  filePath: string;
  template: string;
}

export interface DiagnosticCheckResult {
  id: string;
  name: string;
  status: 'pass' | 'warn' | 'fail';
  latencyMs?: number;
  message: string;
  remediation?: string;
}

export interface FileSystemAdapter {
  getProjectRoot(): string;
  listDir(relPath: string): Promise<Array<{ name: string; path: string; isDirectory: boolean; size?: number }>>;
  readFile(relPath: string): Promise<string>;
  writeFile(relPath: string, content: string): Promise<void>;
  deleteFile(relPath: string): Promise<void>;
  renameOrMove(oldRelPath: string, newRelPath: string): Promise<void>;
  exists(relPath: string): Promise<boolean>;
  walkFiles(maxDepth?: number): Promise<string[]>;
  runTerminalCommand(command: string, cwdRel?: string): Promise<{ exitCode: number; stdout: string; stderr: string }>;
  isTerminalAvailable(): Promise<boolean>;
}
