import type { AgentSettings, ProviderId } from '../types';
import type { StorageBackend } from '../storage/chatStore';
import { getDefaultStorageBackend } from '../storage/chatStore';
import { calculateCostUsd } from '../agent/contextManager';
import { redactSecrets } from '../security/sandboxGuard';

export interface ApiCallUsageRecord {
  id: string;
  timestamp: number;
  providerId: ProviderId;
  modelId: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  pricePer1MInput: number;
  pricePer1MOutput: number;
  estimatedCostUsd: number;
  latencyMs: number;
  status: 'success' | 'error' | 'fallback_success';
  errorCode?: string;
  selfHealingAction?: string;
}

export interface SelfHealingInsight {
  id: string;
  severity: 'info' | 'warning' | 'action_taken';
  category: 'rate_limit' | 'model_mismatch' | 'context_bloat' | 'cost_optimization' | 'reliability';
  title: string;
  detail: string;
  appliedAdaptation?: string;
  timestamp: number;
}

export interface ProviderUsageAggregate {
  providerId: ProviderId;
  calls: number;
  errorCount: number;
  fallbackCount: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  avgLatencyMs: number;
}

export interface TokenUsageSummary {
  totalCalls: number;
  successfulCalls: number;
  failedCalls: number;
  fallbackRecoveries: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalTokens: number;
  totalEstimatedCostUsd: number;
  avgLatencyMs: number;
  byProvider: ProviderUsageAggregate[];
  recentCalls: ApiCallUsageRecord[];
  selfHealingInsights: SelfHealingInsight[];
}

export class TokenTracker {
  private readonly storageKey = 'acode_ai_agent_pro_usage_log_v1';
  private readonly maxRecords = 250;
  private storage: StorageBackend;

  constructor(storage?: StorageBackend) {
    this.storage = storage ?? getDefaultStorageBackend();
  }

  logApiCall(
    entry: Omit<
      ApiCallUsageRecord,
      'id' | 'timestamp' | 'totalTokens' | 'estimatedCostUsd'
    >,
    settings?: AgentSettings
  ): { record: ApiCallUsageRecord; insights: SelfHealingInsight[]; adaptedSettings?: Partial<AgentSettings> } {
    const totalTokens = entry.promptTokens + entry.completionTokens;
    const estimatedCostUsd = calculateCostUsd(
      entry.promptTokens,
      entry.completionTokens,
      entry.pricePer1MInput,
      entry.pricePer1MOutput
    );

    const safeErrorCode = entry.errorCode ? redactSecrets(entry.errorCode).slice(0, 120) : undefined;

    const record: ApiCallUsageRecord = {
      ...entry,
      id: `call-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: Date.now(),
      totalTokens,
      estimatedCostUsd,
      errorCode: safeErrorCode,
    };

    const history = this.loadRecords();
    history.unshift(record);
    this.saveRecords(history.slice(0, this.maxRecords));

    const { insights, adaptedSettings } = this.evaluateSelfHealing(history.slice(0, this.maxRecords), settings);
    if (insights.length > 0 && !record.selfHealingAction) {
      record.selfHealingAction = insights[0].appliedAdaptation ?? insights[0].title;
      this.saveRecords(history.slice(0, this.maxRecords));
    }

    return { record, insights, adaptedSettings };
  }

  loadRecords(): ApiCallUsageRecord[] {
    const raw = this.storage.getItem(this.storageKey);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as ApiCallUsageRecord[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  clearRecords(): void {
    this.storage.removeItem(this.storageKey);
  }

  recalculateWithRates(
    providerRates: Partial<Record<ProviderId, { pricePer1MInput?: number; pricePer1MOutput?: number }>>
  ): TokenUsageSummary {
    const records = this.loadRecords().map((r) => {
      const rate = providerRates[r.providerId];
      if (!rate) return r;
      const inRate = rate.pricePer1MInput ?? r.pricePer1MInput;
      const outRate = rate.pricePer1MOutput ?? r.pricePer1MOutput;
      return {
        ...r,
        pricePer1MInput: inRate,
        pricePer1MOutput: outRate,
        estimatedCostUsd: calculateCostUsd(r.promptTokens, r.completionTokens, inRate, outRate),
      };
    });
    return this.buildSummary(records);
  }

  getSummary(settings?: AgentSettings): TokenUsageSummary {
    if (settings) {
      return this.recalculateWithRates(settings.providers);
    }
    return this.buildSummary(this.loadRecords());
  }

  private buildSummary(records: ApiCallUsageRecord[]): TokenUsageSummary {
    const map = new Map<ProviderId, ProviderUsageAggregate>();
    let totalPromptTokens = 0;
    let totalCompletionTokens = 0;
    let totalEstimatedCostUsd = 0;
    let totalLatency = 0;
    let successfulCalls = 0;
    let failedCalls = 0;
    let fallbackRecoveries = 0;

    for (const r of records) {
      totalPromptTokens += r.promptTokens;
      totalCompletionTokens += r.completionTokens;
      totalEstimatedCostUsd += r.estimatedCostUsd;
      totalLatency += r.latencyMs;

      if (r.status === 'error') failedCalls++;
      else successfulCalls++;
      if (r.status === 'fallback_success') fallbackRecoveries++;

      const existing = map.get(r.providerId) ?? {
        providerId: r.providerId,
        calls: 0,
        errorCount: 0,
        fallbackCount: 0,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
        avgLatencyMs: 0,
      };

      const prevLatencyTotal = existing.avgLatencyMs * existing.calls;
      existing.calls++;
      if (r.status === 'error') existing.errorCount++;
      if (r.status === 'fallback_success') existing.fallbackCount++;
      existing.promptTokens += r.promptTokens;
      existing.completionTokens += r.completionTokens;
      existing.totalTokens += r.totalTokens;
      existing.estimatedCostUsd = Number((existing.estimatedCostUsd + r.estimatedCostUsd).toFixed(6));
      existing.avgLatencyMs = Math.round((prevLatencyTotal + r.latencyMs) / existing.calls);
      map.set(r.providerId, existing);
    }

    const { insights } = this.evaluateSelfHealing(records);

    return {
      totalCalls: records.length,
      successfulCalls,
      failedCalls,
      fallbackRecoveries,
      totalPromptTokens,
      totalCompletionTokens,
      totalTokens: totalPromptTokens + totalCompletionTokens,
      totalEstimatedCostUsd: Number(totalEstimatedCostUsd.toFixed(6)),
      avgLatencyMs: records.length > 0 ? Math.round(totalLatency / records.length) : 0,
      byProvider: Array.from(map.values()).sort((a, b) => b.totalTokens - a.totalTokens),
      recentCalls: records.slice(0, 25),
      selfHealingInsights: insights,
    };
  }

  /**
   * Self-healing & continuous improvement loop:
   * Analyzes recent telemetry for rate-limit spikes, context bloat, 404 model drift,
   * high latency, and recommends/applies adaptive thresholds automatically.
   */
  evaluateSelfHealing(
    records: ApiCallUsageRecord[],
    settings?: AgentSettings
  ): { insights: SelfHealingInsight[]; adaptedSettings?: Partial<AgentSettings> } {
    const insights: SelfHealingInsight[] = [];
    const adaptedSettings: Partial<AgentSettings> = {};
    const recent = records.slice(0, 12);

    if (recent.length === 0) {
      return { insights };
    }

    // 1. Detect rate limit / 429 or 503 spikes -> recommend/validate fallback
    const rateLimitHits = recent.filter((r) => r.errorCode && /(429|503|rate|quota|unavailable)/i.test(r.errorCode));
    if (rateLimitHits.length >= 2) {
      const hasFallback = Boolean(settings?.fallbackProvider);
      insights.push({
        id: 'heal-rate-limit',
        severity: hasFallback ? 'info' : 'warning',
        category: 'rate_limit',
        title: `Transient API throttling detected (${rateLimitHits.length} recent hits)`,
        detail: hasFallback
          ? `Fallback provider (${settings?.fallbackProvider}) is armed for automatic failover.`
          : 'Enable a Fallback Provider (e.g. local Ollama or OpenRouter) to eliminate single-provider stalls.',
        appliedAdaptation: hasFallback ? 'Failover armed + exponential backoff' : undefined,
        timestamp: Date.now(),
      });
    }

    // 2. Detect context bloat (average prompt tokens > 14,000) -> auto-tighten summarization threshold
    const avgPrompt = recent.reduce((acc, r) => acc + r.promptTokens, 0) / recent.length;
    if (avgPrompt > 14000) {
      const nextThreshold = Math.max(10000, Math.round((settings?.autoSummarizeThreshold ?? 18000) * 0.75));
      adaptedSettings.autoSummarizeThreshold = nextThreshold;
      insights.push({
        id: 'heal-context-bloat',
        severity: 'action_taken',
        category: 'context_bloat',
        title: 'High prompt token footprint detected',
        detail: `Recent calls average ${Math.round(avgPrompt).toLocaleString()} input tokens. Tightening auto-summarization lowers cost and latency.`,
        appliedAdaptation: `Lowered autoSummarizeThreshold to ${nextThreshold} tokens`,
        timestamp: Date.now(),
      });
    }

    // 3. Detect 404 model drift
    const modelNotFoundHits = recent.filter((r) => r.errorCode && /(404|not found|unsupported model)/i.test(r.errorCode));
    if (modelNotFoundHits.length > 0) {
      insights.push({
        id: 'heal-model-drift',
        severity: 'warning',
        category: 'model_mismatch',
        title: `Model ID rejected on ${modelNotFoundHits[0].providerId}`,
        detail: `Model "${modelNotFoundHits[0].modelId}" returned 404. Use "Fetch Model List" in Settings to refresh active IDs.`,
        timestamp: Date.now(),
      });
    }

    // 4. High latency or fallback recovery confirmation
    const fallbackUsed = recent.filter((r) => r.status === 'fallback_success').length;
    if (fallbackUsed > 0) {
      insights.push({
        id: 'heal-fallback-ok',
        severity: 'action_taken',
        category: 'reliability',
        title: `Self-healing failover recovered ${fallbackUsed} request(s)`,
        detail: 'Primary provider errors were transparently recovered via the configured fallback endpoint.',
        appliedAdaptation: 'Automatic provider failover executed',
        timestamp: Date.now(),
      });
    }

    return {
      insights,
      adaptedSettings: Object.keys(adaptedSettings).length > 0 ? adaptedSettings : undefined,
    };
  }

  private saveRecords(records: ApiCallUsageRecord[]): void {
    this.storage.setItem(this.storageKey, JSON.stringify(records));
  }
}
