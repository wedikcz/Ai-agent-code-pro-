import type { AgentSettings, ChatSession, DiagnosticCheckResult } from '../types';
import type { TokenUsageSummary } from '../providers/tokenTracker';
import type { GatewayNodeHealth } from '../providers/adaptiveGateway';
import { redactSecrets } from '../security/sandboxGuard';

export interface DiagnosticSessionExport {
  exportedAt: string;
  pluginVersion: string;
  activeProvider: string;
  activeModel: string;
  fallbackProvider: string | null;
  diagnosticChecks: DiagnosticCheckResult[];
  gatewayHealth: GatewayNodeHealth[];
  tokenSummary: TokenUsageSummary;
  sessions: Array<{
    id: string;
    title: string;
    projectRoot: string;
    messageCount: number;
    checkpointCount: number;
    totalUsage: ChatSession['totalUsage'];
    tasks: ChatSession['tasks'];
    messages: Array<{
      id: string;
      role: string;
      createdAt: string;
      providerUsed?: string;
      modelUsed?: string;
      content: string;
      toolCalls?: ChatSession['messages'][number]['toolCalls'];
    }>;
  }>;
}

export function buildDiagnosticExportPayload(input: {
  settings: AgentSettings;
  sessions: ChatSession[];
  usageSummary: TokenUsageSummary;
  gatewayHealth: GatewayNodeHealth[];
  checks: DiagnosticCheckResult[];
  secrets?: string[];
}): DiagnosticSessionExport {
  const secrets = input.secrets ?? [];
  const activeCreds = input.settings.providers[input.settings.activeProvider];

  return {
    exportedAt: new Date().toISOString(),
    pluginVersion: '1.3.3',
    activeProvider: input.settings.activeProvider,
    activeModel: activeCreds?.modelId ?? 'default',
    fallbackProvider: input.settings.fallbackProvider ?? null,
    diagnosticChecks: input.checks.map((c) => ({
      ...c,
      message: redactSecrets(c.message, secrets),
      remediation: c.remediation ? redactSecrets(c.remediation, secrets) : undefined,
    })),
    gatewayHealth: input.gatewayHealth.map((g) => ({
      ...g,
      lastError: g.lastError ? redactSecrets(g.lastError, secrets) : undefined,
    })),
    tokenSummary: {
      ...input.usageSummary,
      recentCalls: input.usageSummary.recentCalls.map((call) => ({
        ...call,
        errorCode: call.errorCode ? redactSecrets(call.errorCode, secrets) : undefined,
      })),
    },
    sessions: input.sessions.map((s) => ({
      id: s.id,
      title: s.title,
      projectRoot: s.projectRoot,
      messageCount: s.messages.length,
      checkpointCount: s.checkpoints.length,
      totalUsage: s.totalUsage,
      tasks: s.tasks,
      messages: s.messages.map((m) => ({
        id: m.id,
        role: m.role,
        createdAt: new Date(m.createdAt).toISOString(),
        providerUsed: m.providerUsed,
        modelUsed: m.modelUsed,
        content: redactSecrets(m.content, secrets),
        toolCalls: m.toolCalls?.map((tc) => ({
          ...tc,
          result: tc.result ? redactSecrets(tc.result, secrets) : undefined,
        })),
      })),
    })),
  };
}

export function formatDiagnosticExportJson(payload: DiagnosticSessionExport, secrets: string[] = []): string {
  return redactSecrets(JSON.stringify(payload, null, 2), secrets);
}

export function formatDiagnosticExportText(payload: DiagnosticSessionExport, secrets: string[] = []): string {
  const lines: string[] = [
    '============================================================',
    `CODE WITH AI AGENT PRO v${payload.pluginVersion} — DIAGNOSTICS & LOGS`,
    `Exported: ${payload.exportedAt}`,
    `Active Route: ${payload.activeProvider} / ${payload.activeModel} (Fallback: ${payload.fallbackProvider ?? 'none'})`,
    '============================================================',
    '',
    '--- TOKEN USAGE & SELF-HEALING SUMMARY ---',
    `Total API Calls: ${payload.tokenSummary.totalCalls} (${payload.tokenSummary.successfulCalls} ok, ${payload.tokenSummary.failedCalls} err, ${payload.tokenSummary.fallbackRecoveries} failover)`,
    `Total Tokens: ${payload.tokenSummary.totalTokens} (in: ${payload.tokenSummary.totalPromptTokens}, out: ${payload.tokenSummary.totalCompletionTokens})`,
    `Estimated Cost: $${payload.tokenSummary.totalEstimatedCostUsd.toFixed(6)} | Avg Latency: ${payload.tokenSummary.avgLatencyMs}ms`,
  ];

  if (payload.tokenSummary.selfHealingInsights.length > 0) {
    lines.push('', 'Self-Healing Telemetry:');
    payload.tokenSummary.selfHealingInsights.forEach((ins) => {
      lines.push(`- [${ins.severity.toUpperCase()}] ${ins.title}: ${ins.detail}`);
    });
  }

  lines.push('', '--- ADAPTIVE MULTI-GATEWAY HEALTH ---');
  payload.gatewayHealth.forEach((g) => {
    lines.push(
      `- ${g.providerId}: state=${g.state}, score=${g.score}/100, ok=${g.successCount}, err=${g.errorCount}, avgLatency=${g.avgLatencyMs}ms${
        g.lastError ? ` (lastErr: ${g.lastError})` : ''
      }`
    );
  });

  if (payload.diagnosticChecks.length > 0) {
    lines.push('', '--- DIAGNOSTIC CHECKS ---');
    payload.diagnosticChecks.forEach((c) => {
      lines.push(
        `- [${c.status.toUpperCase()}] ${c.name}${c.latencyMs !== undefined ? ` (${c.latencyMs}ms)` : ''}: ${c.message}`
      );
    });
  }

  lines.push('', `--- AGENT SESSIONS (${payload.sessions.length}) ---`);
  payload.sessions.forEach((s) => {
    lines.push(
      `\nSession "${s.title}" (${s.id}) | Messages: ${s.messageCount} | Checkpoints: ${s.checkpointCount} | Tasks: ${s.tasks.length}`
    );
    s.tasks.forEach((task) => {
      lines.push(`  [TASK:${task.status}] (${task.kind}) ${task.label}`);
    });
    s.messages.forEach((m) => {
      lines.push(`  [${m.role.toUpperCase()} @ ${m.createdAt}] ${m.content.slice(0, 600)}`);
    });
  });

  return redactSecrets(lines.join('\n'), secrets);
}
