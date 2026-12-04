import type { AgentSettings, ProviderId } from '../types';
import type { StorageBackend } from '../storage/chatStore';
import { getDefaultStorageBackend } from '../storage/chatStore.ts';
import { PROVIDER_CATALOG } from './providerCatalog.ts';
import { redactSecrets } from '../security/sandboxGuard.ts';

export interface FreeOpenModelSpec {
  id: string;
  label: string;
  providerId: ProviderId;
  modelId: string;
  baseUrl: string;
  tier: 'server_ready' | 'free_cloud' | 'local_open_weight';
  family: 'qwen3' | 'qwen2.5-coder' | 'kimi-k3-code' | 'deepseek' | 'llama3' | 'codestral' | 'gemini';
  contextWindow: number;
  supportsTools: boolean;
  supportsVision: boolean;
  pricePer1MInput: number;
  pricePer1MOutput: number;
  description: string;
}

export const FREE_OPEN_MODELS: FreeOpenModelSpec[] = [
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen (Server Gateway · Free/Auto)',
    providerId: 'gemini',
    modelId: 'gemini-4-hydrogen',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    tier: 'server_ready',
    family: 'gemini',
    contextWindow: 1_000_000,
    supportsTools: true,
    supportsVision: true,
    pricePer1MInput: 0,
    pricePer1MOutput: 0,
    description: 'Primary server-orchestrated coding & agent model ready out of the box.',
  },
  {
    id: 'gemini-3.1-flash-lite',
    label: 'Gemini 3.1 Flash Lite (Ultra-Low Latency)',
    providerId: 'gemini',
    modelId: 'gemini-3.1-flash-lite',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    tier: 'server_ready',
    family: 'gemini',
    contextWindow: 1_000_000,
    supportsTools: true,
    supportsVision: true,
    pricePer1MInput: 0,
    pricePer1MOutput: 0,
    description: 'Fast lightweight Gemini route for rapid multi-step tool turns.',
  },
  {
    id: 'qwen3-coder-free',
    label: 'Qwen3 Coder 480B A35B (OpenRouter · Free)',
    providerId: 'openrouter',
    modelId: 'qwen/qwen3-coder:free',
    baseUrl: 'https://openrouter.ai/api/v1',
    tier: 'free_cloud',
    family: 'qwen3',
    contextWindow: 262_144,
    supportsTools: true,
    supportsVision: false,
    pricePer1MInput: 0,
    pricePer1MOutput: 0,
    description: 'Flagship open-weight MoE coding model on OpenRouter free tier.',
  },
  {
    id: 'qwen3-32b-free',
    label: 'Qwen3 32B Reasoning (OpenRouter · Free)',
    providerId: 'openrouter',
    modelId: 'qwen/qwen3-32b:free',
    baseUrl: 'https://openrouter.ai/api/v1',
    tier: 'free_cloud',
    family: 'qwen3',
    contextWindow: 131_072,
    supportsTools: true,
    supportsVision: false,
    pricePer1MInput: 0,
    pricePer1MOutput: 0,
    description: 'Balanced open-weight Qwen3 reasoning & planning model.',
  },
  {
    id: 'qwen25-coder-32b-free',
    label: 'Qwen2.5-Coder 32B Instruct (OpenRouter · Free)',
    providerId: 'openrouter',
    modelId: 'qwen/qwen-2.5-coder-32b-instruct:free',
    baseUrl: 'https://openrouter.ai/api/v1',
    tier: 'free_cloud',
    family: 'qwen2.5-coder',
    contextWindow: 32_768,
    supportsTools: true,
    supportsVision: false,
    pricePer1MInput: 0,
    pricePer1MOutput: 0,
    description: 'Proven open-weight specialist for refactoring, diffs, and unit tests.',
  },
  {
    id: 'kimi-k3-code-free',
    label: 'Kimi K3 Code / K2 Instruct (Free / Bridge)',
    providerId: 'openrouter',
    modelId: 'moonshotai/kimi-k2:free',
    baseUrl: 'https://openrouter.ai/api/v1',
    tier: 'free_cloud',
    family: 'kimi-k3-code',
    contextWindow: 131_072,
    supportsTools: true,
    supportsVision: false,
    pricePer1MInput: 0,
    pricePer1MOutput: 0,
    description: 'Agentic Kimi K3 Code / K2 open-weight coding route for multi-file edits.',
  },
  {
    id: 'deepseek-r1-free',
    label: 'DeepSeek R1 Open-Weight (OpenRouter · Free)',
    providerId: 'openrouter',
    modelId: 'deepseek/deepseek-r1:free',
    baseUrl: 'https://openrouter.ai/api/v1',
    tier: 'free_cloud',
    family: 'deepseek',
    contextWindow: 163_840,
    supportsTools: true,
    supportsVision: false,
    pricePer1MInput: 0,
    pricePer1MOutput: 0,
    description: 'Deep open-weight chain-of-thought architecture & root-cause analysis.',
  },
  {
    id: 'deepseek-v3-free',
    label: 'DeepSeek V3 0324 (OpenRouter · Free)',
    providerId: 'openrouter',
    modelId: 'deepseek/deepseek-chat-v3-0324:free',
    baseUrl: 'https://openrouter.ai/api/v1',
    tier: 'free_cloud',
    family: 'deepseek',
    contextWindow: 163_840,
    supportsTools: true,
    supportsVision: false,
    pricePer1MInput: 0,
    pricePer1MOutput: 0,
    description: 'High-speed open-weight DeepSeek V3 code synthesis model.',
  },
  {
    id: 'llama33-70b-groq',
    label: 'Llama 3.3 70B Versatile (Groq · Free Tier)',
    providerId: 'groq',
    modelId: 'llama-3.3-70b-versatile',
    baseUrl: 'https://api.groq.com/openai/v1',
    tier: 'free_cloud',
    family: 'llama3',
    contextWindow: 128_000,
    supportsTools: true,
    supportsVision: false,
    pricePer1MInput: 0,
    pricePer1MOutput: 0,
    description: 'Ultra-fast Groq LPU free-tier execution for open-weight Llama 3.3.',
  },
  {
    id: 'codestral-mistral',
    label: 'Codestral Latest (Mistral · Free Dev Tier)',
    providerId: 'mistral',
    modelId: 'codestral-latest',
    baseUrl: 'https://api.mistral.ai/v1',
    tier: 'free_cloud',
    family: 'codestral',
    contextWindow: 256_000,
    supportsTools: true,
    supportsVision: false,
    pricePer1MInput: 0,
    pricePer1MOutput: 0,
    description: 'Mistral open-weight/dev-tier code generation and FIM specialist.',
  },
  {
    id: 'ollama-qwen25-coder-14b',
    label: 'Qwen2.5-Coder 14B (Ollama Local 127.0.0.1 · $0)',
    providerId: 'custom',
    modelId: 'qwen2.5-coder:14b',
    baseUrl: 'http://127.0.0.1:11434/v1',
    tier: 'local_open_weight',
    family: 'qwen2.5-coder',
    contextWindow: 32_768,
    supportsTools: true,
    supportsVision: false,
    pricePer1MInput: 0,
    pricePer1MOutput: 0,
    description: '100% offline Termux / desktop Ollama open-weight coding model.',
  },
  {
    id: 'ollama-qwen3-8b',
    label: 'Qwen3 8B (Ollama Local 127.0.0.1 · $0)',
    providerId: 'custom',
    modelId: 'qwen3:8b',
    baseUrl: 'http://127.0.0.1:11434/v1',
    tier: 'local_open_weight',
    family: 'qwen3',
    contextWindow: 40_960,
    supportsTools: true,
    supportsVision: false,
    pricePer1MInput: 0,
    pricePer1MOutput: 0,
    description: 'Compact local Qwen3 model ideal for mobile Termux/Ollama execution.',
  },
  {
    id: 'ollama-kimi-k3-code',
    label: 'Kimi K3 Code (Ollama / Local Proxy · $0)',
    providerId: 'custom',
    modelId: 'kimi-k3-code',
    baseUrl: 'http://127.0.0.1:11434/v1',
    tier: 'local_open_weight',
    family: 'kimi-k3-code',
    contextWindow: 131_072,
    supportsTools: true,
    supportsVision: false,
    pricePer1MInput: 0,
    pricePer1MOutput: 0,
    description: 'Local or Kimi-Code bridge endpoint compatible with OpenAI tool calls.',
  },
];

export type CircuitState = 'closed' | 'open' | 'half_open';

export interface GatewayNodeHealth {
  providerId: ProviderId;
  state: CircuitState;
  consecutiveFailures: number;
  successCount: number;
  errorCount: number;
  avgLatencyMs: number;
  circuitOpenUntil: number;
  lastError?: string;
  lastSuccessAt?: number;
  score: number;
}

export interface GatewayRouteCandidate {
  providerId: ProviderId;
  modelId: string;
  baseUrl: string;
  priority: 'primary' | 'fallback' | 'regenerative_backup';
  healthScore: number;
}

export interface GatewayAttemptTrace {
  providerId: ProviderId;
  modelId: string;
  priority: GatewayRouteCandidate['priority'];
  attemptNumber: number;
  latencyMs: number;
  ok: boolean;
  error?: string;
}

export interface GatewayExecutionTrace {
  selectedProvider: ProviderId;
  selectedModel: string;
  recoveredViaFailover: boolean;
  attempts: GatewayAttemptTrace[];
  totalLatencyMs: number;
}

export interface GatewayExecuteOptions {
  maxRetriesPerRoute?: number;
  baseBackoffMs?: number;
  signal?: AbortSignal;
  allowRegenerativeBackup?: boolean;
}

export function applyModelSelection(settings: AgentSettings, spec: FreeOpenModelSpec): AgentSettings {
  const existingCreds = settings.providers[spec.providerId] ?? {
    providerId: spec.providerId,
    authMethod: spec.providerId === 'custom' ? 'none' : 'api_key',
  };

  return {
    ...settings,
    activeProvider: spec.providerId,
    providers: {
      ...settings.providers,
      [spec.providerId]: {
        ...existingCreds,
        providerId: spec.providerId,
        baseUrl: spec.baseUrl,
        modelId: spec.modelId,
        pricePer1MInput: spec.pricePer1MInput,
        pricePer1MOutput: spec.pricePer1MOutput,
      },
    },
  };
}

export function isTransientGatewayError(errMsg: string): boolean {
  return /(429|500|502|503|504|rate|quota|timeout|econnrefused|network|unavailable|overloaded|fetch failed)/i.test(
    errMsg
  );
}

export class AdaptiveMultiGateway {
  private readonly storageKey = 'acode_ai_agent_pro_gateway_health_v1';
  private storage: StorageBackend;

  constructor(storage?: StorageBackend) {
    this.storage = storage ?? getDefaultStorageBackend();
  }

  getNodeHealth(providerId: ProviderId, now = Date.now()): GatewayNodeHealth {
    const all = this.loadAllHealth();
    const node = all[providerId] ?? {
      providerId,
      state: 'closed' as CircuitState,
      consecutiveFailures: 0,
      successCount: 0,
      errorCount: 0,
      avgLatencyMs: 0,
      circuitOpenUntil: 0,
      score: 95,
    };

    if (node.state === 'open' && now >= node.circuitOpenUntil) {
      node.state = 'half_open';
      node.score = Math.max(45, node.score);
    }
    return node;
  }

  getAllHealth(now = Date.now()): GatewayNodeHealth[] {
    const ids = Object.keys(PROVIDER_CATALOG) as ProviderId[];
    return ids.map((id) => this.getNodeHealth(id, now)).sort((a, b) => b.score - a.score);
  }

  resetAllCircuits(): void {
    this.storage.removeItem(this.storageKey);
  }

  recordSuccess(providerId: ProviderId, latencyMs: number, now = Date.now()): GatewayNodeHealth {
    const all = this.loadAllHealth();
    const prev = this.getNodeHealth(providerId, now);
    const totalPrev = prev.avgLatencyMs * prev.successCount;
    const nextSuccess = prev.successCount + 1;
    const nextAvgLatency = Math.round((totalPrev + Math.max(1, latencyMs)) / nextSuccess);

    const updated: GatewayNodeHealth = {
      providerId,
      state: 'closed',
      consecutiveFailures: 0,
      successCount: nextSuccess,
      errorCount: prev.errorCount,
      avgLatencyMs: nextAvgLatency,
      circuitOpenUntil: 0,
      lastSuccessAt: now,
      score: this.computeScore('closed', nextSuccess, prev.errorCount, nextAvgLatency),
    };

    all[providerId] = updated;
    this.saveAllHealth(all);
    return updated;
  }

  recordFailure(providerId: ProviderId, errorMsg: string, now = Date.now()): GatewayNodeHealth {
    const all = this.loadAllHealth();
    const prev = this.getNodeHealth(providerId, now);
    const nextConsecutive = prev.consecutiveFailures + 1;
    const nextErrors = prev.errorCount + 1;

    // Open circuit breaker after 2 consecutive failures with exponential cooldown (30s..300s)
    const shouldOpen = nextConsecutive >= 2;
    const cooldownMs = shouldOpen ? Math.min(300_000, 30_000 * Math.pow(2, nextConsecutive - 2)) : 0;
    const nextState: CircuitState = shouldOpen ? 'open' : 'closed';

    const updated: GatewayNodeHealth = {
      providerId,
      state: nextState,
      consecutiveFailures: nextConsecutive,
      successCount: prev.successCount,
      errorCount: nextErrors,
      avgLatencyMs: prev.avgLatencyMs,
      circuitOpenUntil: shouldOpen ? now + cooldownMs : 0,
      lastError: redactSecrets(errorMsg).slice(0, 140),
      lastSuccessAt: prev.lastSuccessAt,
      score: this.computeScore(nextState, prev.successCount, nextErrors, prev.avgLatencyMs),
    };

    all[providerId] = updated;
    this.saveAllHealth(all);
    return updated;
  }

  rankCandidateRoutes(
    settings: AgentSettings,
    options: { allowRegenerativeBackup?: boolean; now?: number } = {}
  ): GatewayRouteCandidate[] {
    const now = options.now ?? Date.now();
    const allowBackup = options.allowRegenerativeBackup ?? true;
    const seen = new Set<ProviderId>();
    const candidates: GatewayRouteCandidate[] = [];

    const pushCandidate = (providerId: ProviderId, priority: GatewayRouteCandidate['priority']) => {
      if (seen.has(providerId)) return;
      seen.add(providerId);
      const creds = settings.providers[providerId];
      const def = PROVIDER_CATALOG[providerId];
      if (!def) return;
      const health = this.getNodeHealth(providerId, now);
      candidates.push({
        providerId,
        modelId: creds?.modelId || def.defaultModel,
        baseUrl: creds?.baseUrl || def.defaultBaseUrl,
        priority,
        healthScore: health.score,
      });
    };

    pushCandidate(settings.activeProvider, 'primary');
    if (settings.fallbackProvider && settings.fallbackProvider !== settings.activeProvider) {
      pushCandidate(settings.fallbackProvider, 'fallback');
    }

    if (allowBackup) {
      // Regenerative backups ranked by health score: Gemini server route, OpenRouter free tier, Groq, Custom Ollama
      const backupPool: ProviderId[] = ['gemini', 'openrouter', 'groq', 'custom'];
      const scoredBackups = backupPool
        .filter((pid) => !seen.has(pid))
        .filter((pid) => {
          if (pid === 'gemini') return true;
          if (pid === 'custom') return Boolean(settings.providers.custom?.baseUrl);
          const creds = settings.providers[pid];
          return Boolean(creds?.apiKey || creds?.accessToken);
        })
        .sort((a, b) => this.getNodeHealth(b, now).score - this.getNodeHealth(a, now).score);

      for (const pid of scoredBackups) {
        pushCandidate(pid, 'regenerative_backup');
      }
    }

    // Prefer closed / half_open circuits first; keep open circuits only as last-resort probes if all are open
    const healthyOrHalfOpen = candidates.filter((c) => this.getNodeHealth(c.providerId, now).state !== 'open');
    return healthyOrHalfOpen.length > 0 ? healthyOrHalfOpen : candidates;
  }

  async executeWithAdaptiveRouting<T>(
    settings: AgentSettings,
    executor: (route: GatewayRouteCandidate) => Promise<T>,
    options: GatewayExecuteOptions = {}
  ): Promise<{ result: T; trace: GatewayExecutionTrace }> {
    const routes = this.rankCandidateRoutes(settings, {
      allowRegenerativeBackup: options.allowRegenerativeBackup ?? true,
    });
    const maxRetries = Math.max(0, options.maxRetriesPerRoute ?? 1);
    const baseBackoffMs = Math.max(10, options.baseBackoffMs ?? 120);
    const attempts: GatewayAttemptTrace[] = [];
    const totalStart = Date.now();
    let lastError: Error | null = null;

    for (const route of routes) {
      for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
        if (options.signal?.aborted) {
          throw new Error('Request cancelled by user.');
        }

        const start = Date.now();
        try {
          const result = await executor(route);
          const latencyMs = Date.now() - start;
          this.recordSuccess(route.providerId, latencyMs);
          attempts.push({
            providerId: route.providerId,
            modelId: route.modelId,
            priority: route.priority,
            attemptNumber: attempt,
            latencyMs,
            ok: true,
          });
          return {
            result,
            trace: {
              selectedProvider: route.providerId,
              selectedModel: route.modelId,
              recoveredViaFailover: route.priority !== 'primary' || attempt > 1,
              attempts,
              totalLatencyMs: Date.now() - totalStart,
            },
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const latencyMs = Date.now() - start;
          lastError = err instanceof Error ? err : new Error(msg);
          this.recordFailure(route.providerId, msg);
          attempts.push({
            providerId: route.providerId,
            modelId: route.modelId,
            priority: route.priority,
            attemptNumber: attempt,
            latencyMs,
            ok: false,
            error: redactSecrets(msg).slice(0, 140),
          });

          const transient = isTransientGatewayError(msg);
          if (!transient || attempt > maxRetries) {
            break;
          }

          const jitter = Math.round(Math.random() * 40);
          await new Promise((r) => setTimeout(r, baseBackoffMs * attempt + jitter));
        }
      }
    }

    throw new Error(
      lastError
        ? `AdaptiveMultiGateway exhausted ${attempts.length} route attempt(s): ${lastError.message}`
        : 'No healthy gateway routes available.'
    );
  }

  private computeScore(state: CircuitState, successes: number, errors: number, avgLatencyMs: number): number {
    if (state === 'open') return 15;
    const total = successes + errors;
    const reliability = total > 0 ? (successes / total) * 70 : 65;
    const latencyPenalty = avgLatencyMs > 0 ? Math.min(25, Math.round(avgLatencyMs / 250)) : 0;
    const base = (state === 'half_open' ? 15 : 30) + reliability - latencyPenalty;
    return Math.max(5, Math.min(100, Math.round(base)));
  }

  private loadAllHealth(): Partial<Record<ProviderId, GatewayNodeHealth>> {
    const raw = this.storage.getItem(this.storageKey);
    if (!raw) return {};
    try {
      return JSON.parse(raw) as Partial<Record<ProviderId, GatewayNodeHealth>>;
    } catch {
      return {};
    }
  }

  private saveAllHealth(map: Partial<Record<ProviderId, GatewayNodeHealth>>): void {
    this.storage.setItem(this.storageKey, JSON.stringify(map));
  }
}
