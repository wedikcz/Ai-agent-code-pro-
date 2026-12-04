import React, { useMemo, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Coins,
  Download,
  KeyRound,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Terminal,
  Trash2,
  Wrench,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { AgentSettings, DiagnosticCheckResult, ProviderId } from '../../acode-plugin/src/types';
import { PROVIDER_CATALOG } from '../../acode-plugin/src/providers/providerCatalog';
import { AuthManager } from '../../acode-plugin/src/providers/authManager';
import { TokenTracker } from '../../acode-plugin/src/providers/tokenTracker';
import { AdaptiveMultiGateway } from '../../acode-plugin/src/providers/adaptiveGateway';
import { ChatStore } from '../../acode-plugin/src/storage/chatStore';
import {
  buildDiagnosticExportPayload,
  formatDiagnosticExportJson,
  formatDiagnosticExportText,
} from '../../acode-plugin/src/storage/diagnosticsExporter';
import { t } from '../../acode-plugin/src/i18n/translations';
import { useIndexer } from '../utils/indexer';
import { SymbolFrequencyChart } from './SymbolFrequencyChart';

interface DiagnosticsViewProps {
  settings: AgentSettings;
  onUpdateSettings: (next: AgentSettings) => void;
}

export const DiagnosticsView: React.FC<DiagnosticsViewProps> = ({ settings, onUpdateSettings }) => {
  const [tracker] = useState(() => new TokenTracker());
  const [gateway] = useState(() => new AdaptiveMultiGateway());
  const [authManager] = useState(() => new AuthManager());
  const [chatStore] = useState(() => new ChatStore());
  const [usageVersion, setUsageVersion] = useState(0);
  const [gatewayVersion, setGatewayVersion] = useState(0);
  const [checks, setChecks] = useState<DiagnosticCheckResult[]>([]);
  const [runningDiag, setRunningDiag] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [modelStatus, setModelStatus] = useState<string>('');
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [deviceCodePreview, setDeviceCodePreview] = useState<{
    userCode: string;
    uri: string;
    provider: ProviderId;
  } | null>(null);
  const [loopbackStatus, setLoopbackStatus] = useState<string>('');
  const { exportIndexMapJson, stats: indexStats } = useIndexer();

  const lang = settings.language;
  const activeDef = PROVIDER_CATALOG[settings.activeProvider];
  const activeCreds = settings.providers[settings.activeProvider];

  const runDiagnostics = async () => {
    setRunningDiag(true);
    try {
      const resp = await fetch('/api/diagnostics/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          publicEndpointUrl:
            activeCreds.baseUrl && activeCreds.baseUrl.startsWith('https://')
              ? `${activeCreds.baseUrl.replace(/\/+$/, '')}${activeDef.modelsEndpoint}`
              : undefined,
        }),
      });
      const data = (await resp.json()) as { checks?: DiagnosticCheckResult[] };
      const allChecks: DiagnosticCheckResult[] = [...(data.checks ?? [])];

      // Browser-local check for SpeechRecognition & Local Ollama (127.0.0.1:11434)
      const hasSpeech =
        'SpeechRecognition' in window || 'webkitSpeechRecognition' in window;
      allChecks.push({
        id: 'browser-stt',
        name: 'Browser / Android Speech-to-Text Engine',
        status: hasSpeech ? 'pass' : 'warn',
        message: hasSpeech
          ? 'Native SpeechRecognition API available.'
          : 'Native SpeechRecognition unavailable in headless browser; Whisper / Gemini STT fallback active.',
      });

      const ollamaStart = Date.now();
      try {
        const ollamaResp = await fetch('http://127.0.0.1:11434/api/tags');
        allChecks.push({
          id: 'local-ollama-client',
          name: 'Client-Local Ollama (127.0.0.1:11434)',
          status: ollamaResp.ok ? 'pass' : 'warn',
          latencyMs: Date.now() - ollamaStart,
          message: ollamaResp.ok ? 'Ollama running on local device.' : `HTTP ${ollamaResp.status}`,
        });
      } catch {
        allChecks.push({
          id: 'local-ollama-client',
          name: 'Client-Local Ollama (127.0.0.1:11434)',
          status: 'warn',
          latencyMs: Date.now() - ollamaStart,
          message: 'Not detected on this host (start "ollama serve" on Android/Termux for local offline models).',
        });
      }

      setChecks(allChecks);
    } catch (err) {
      setChecks([
        {
          id: 'diag-error',
          name: 'Diagnostics Runner',
          status: 'fail',
          message: err instanceof Error ? err.message : 'Diagnostics failed',
        },
      ]);
    } finally {
      setRunningDiag(false);
    }
  };

  const handleFetchModels = async () => {
    setModelStatus('Fetching models...');
    try {
      const baseUrl = (activeCreds.baseUrl || activeDef.defaultBaseUrl).replace(/\/+$/, '');
      if (settings.activeProvider === 'gemini') {
        setFetchedModels(['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-3.1-flash-lite', 'gemini-2.5-flash']);
        setModelStatus('Loaded server-supported Gemini models.');
        return;
      }
      const resp = await fetch(`${baseUrl}${activeDef.modelsEndpoint}`, {
        headers: activeCreds.apiKey ? { Authorization: `Bearer ${activeCreds.apiKey}` } : {},
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status} from ${baseUrl}`);
      const data = (await resp.json()) as { data?: Array<{ id: string }>; models?: Array<{ name: string }> };
      const list = Array.isArray(data.data)
        ? data.data.map((m) => m.id)
        : Array.isArray(data.models)
          ? data.models.map((m) => m.name)
          : [activeDef.defaultModel];
      setFetchedModels(list);
      setModelStatus(`Discovered ${list.length} models.`);
    } catch (err) {
      setModelStatus(
        err instanceof Error
          ? `${err.message} (Tip: verify endpoint URL or enable Fallback Provider)`
          : 'Failed to fetch models'
      );
    }
  };

  const simulateLoopbackSession = () => {
    const auth = new AuthManager();
    const sess = auth.createLoopbackSession('https://auth.openai.com/authorize', 'acode_agent_pro', 1455);
    setLoopbackStatus(`Listening on ${sess.redirectUri} (state=${sess.state.slice(0, 12)}...)`);
  };

  const simulateDeviceCode = () => {
    setDeviceCodePreview({
      provider: settings.activeProvider,
      userCode: 'ACDE-7492',
      uri: 'https://github.com/login/device',
    });
  };

  const updateActiveCreds = (patch: Partial<typeof activeCreds>) => {
    onUpdateSettings({
      ...settings,
      providers: {
        ...settings.providers,
        [settings.activeProvider]: {
          ...activeCreds,
          ...patch,
        },
      },
    });
  };

  void usageVersion;
  void gatewayVersion;
  const records = tracker.loadRecords();
  const usageSummary = tracker.getSummary(settings);
  const selfHealCheck = tracker.evaluateSelfHealing(records, settings);
  const gatewayNodes = gateway.getAllHealth();

  const providerChartData = useMemo(() => {
    const latencyBuckets = new Map<string, { sum: number; count: number }>();
    for (const r of records) {
      const prev = latencyBuckets.get(r.providerId) ?? { sum: 0, count: 0 };
      latencyBuckets.set(r.providerId, { sum: prev.sum + r.latencyMs, count: prev.count + 1 });
    }
    return usageSummary.byProvider.map((p) => {
      const bucket = latencyBuckets.get(p.providerId);
      const avgLatencyMs = bucket && bucket.count > 0 ? Math.round(bucket.sum / bucket.count) : 0;
      return {
        provider: PROVIDER_CATALOG[p.providerId]?.name.split(' ')[0] ?? p.providerId,
        providerId: p.providerId,
        promptTokens: p.promptTokens,
        completionTokens: p.completionTokens,
        avgLatencyMs,
        calls: p.calls,
      };
    });
  }, [records, usageSummary.byProvider]);

  const triggerDownloadFile = (filename: string, mimeType: string, content: string) => {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleExportDiagnostics = (format: 'json' | 'txt') => {
    const secrets = authManager.collectKnownSecrets(settings);
    const payload = buildDiagnosticExportPayload({
      settings,
      sessions: chatStore.listSessions(),
      usageSummary,
      gatewayHealth: gatewayNodes,
      checks,
      secrets,
    });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    if (format === 'json') {
      const jsonText = formatDiagnosticExportJson(payload, secrets);
      triggerDownloadFile(`code-with-ai-diagnostics-${stamp}.json`, 'application/json', jsonText);
      setExportStatus(`Exported secret-redacted JSON report (${payload.sessions.length} session(s), ${checks.length} check(s)).`);
    } else {
      const txtText = formatDiagnosticExportText(payload, secrets);
      triggerDownloadFile(`code-with-ai-diagnostics-${stamp}.txt`, 'text/plain;charset=utf-8', txtText);
      setExportStatus(`Exported secret-redacted TXT report (${payload.sessions.length} session(s), ${checks.length} check(s)).`);
    }
  };

  const handleExportIndexMap = () => {
    const jsonText = exportIndexMapJson();
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    triggerDownloadFile(`code-with-ai-index-map-${stamp}.json`, 'application/json', jsonText);
    setExportStatus(
      `Exported project index map JSON (${indexStats.fileCount} file(s), ${indexStats.symbolCount} symbol(s)).`
    );
  };

  const handleLogSampleUsage = () => {
    tracker.logApiCall(
      {
        providerId: settings.activeProvider,
        modelId: activeCreds.modelId ?? activeDef.defaultModel,
        promptTokens: 3200,
        completionTokens: 950,
        pricePer1MInput: activeCreds.pricePer1MInput ?? activeDef.defaultPricePer1MInput,
        pricePer1MOutput: activeCreds.pricePer1MOutput ?? activeDef.defaultPricePer1MOutput,
        latencyMs: 640,
        status: 'success',
      },
      settings
    );
    gateway.recordSuccess(settings.activeProvider, 640);
    setUsageVersion((v) => v + 1);
    setGatewayVersion((v) => v + 1);
  };

  const handleSimulateSelfHeal = () => {
    const res = tracker.logApiCall(
      {
        providerId: settings.activeProvider,
        modelId: activeCreds.modelId ?? activeDef.defaultModel,
        promptTokens: 28500,
        completionTokens: 1120,
        pricePer1MInput: activeCreds.pricePer1MInput ?? activeDef.defaultPricePer1MInput,
        pricePer1MOutput: activeCreds.pricePer1MOutput ?? activeDef.defaultPricePer1MOutput,
        latencyMs: 1420,
        status: settings.fallbackProvider ? 'fallback_success' : 'error',
        errorCode: settings.fallbackProvider ? undefined : 'HTTP 503 rate unavailable',
      },
      settings
    );
    if (res.adaptedSettings?.autoSummarizeThreshold && res.adaptedSettings.autoSummarizeThreshold < settings.autoSummarizeThreshold) {
      onUpdateSettings({
        ...settings,
        autoSummarizeThreshold: res.adaptedSettings.autoSummarizeThreshold,
      });
    }
    setUsageVersion((v) => v + 1);
  };

  const handleResetUsageLog = () => {
    tracker.clearRecords();
    setUsageVersion((v) => v + 1);
  };

  return (
    <div className="max-w-[1400px] mx-auto px-6 py-6 space-y-8">
      {/* Section 1: Health & Diagnostics */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Activity className="w-5 h-5 text-sky-500" />
              {t(lang, 'diagnosticsTitle')}
            </h1>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {lang === 'cs'
                ? 'Ověření API latence, integrity pluginového balíčku, dostupnosti STT a export protokolů relace.'
                : 'Verify API latency, plugin bundle integrity, Speech-to-Text engine, and export diagnostic reports.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => handleExportDiagnostics('json')}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Export JSON
            </button>
            <button
              type="button"
              onClick={() => handleExportDiagnostics('txt')}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Export Text
            </button>
            <button
              type="button"
              onClick={handleExportIndexMap}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-sky-500/40 text-sky-700 dark:text-sky-300 hover:bg-sky-500/10 transition-colors whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5" />
              Export Index
            </button>
            <button
              type="button"
              onClick={runDiagnostics}
              disabled={runningDiag}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-sky-600 text-white hover:bg-sky-500 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${runningDiag ? 'animate-spin' : ''}`} />
              {t(lang, 'runDiagnostics')}
            </button>
          </div>
        </div>

        {exportStatus && (
          <div className="mt-3 px-3 py-2 rounded border border-emerald-500/30 bg-emerald-500/10 text-xs text-emerald-700 dark:text-emerald-300 flex items-center justify-between gap-2">
            <span>{exportStatus}</span>
            <button type="button" onClick={() => setExportStatus(null)} className="underline">
              Dismiss
            </button>
          </div>
        )}

        {checks.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
            {lang === 'cs'
              ? 'Klikněte na „Spustit diagnostiku“ pro živou kontrolu spojení a balíčku.'
              : 'Click "Run Diagnostics" to run live connection, latency, and bundle integrity checks.'}
          </div>
        ) : (
          <div className="mt-4 divide-y divide-slate-200 dark:divide-slate-800">
            {checks.map((c) => (
              <div key={c.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2 text-sm font-medium text-slate-900 dark:text-slate-100">
                    {c.status === 'pass' ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                    ) : c.status === 'warn' ? (
                      <Terminal className="w-4 h-4 text-amber-500 shrink-0" />
                    ) : (
                      <ShieldAlert className="w-4 h-4 text-rose-500 shrink-0" />
                    )}
                    <span>{c.name}</span>
                  </div>
                  <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">{c.message}</p>
                  {c.remediation && (
                    <p className="mt-0.5 text-xs text-amber-600 dark:text-amber-400">{c.remediation}</p>
                  )}
                </div>
                <div className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap shrink-0">
                  {c.status.toUpperCase()}
                  {c.latencyMs !== undefined ? ` · ${c.latencyMs}ms` : ''}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Section 2: 10 Providers, Fallback, OAuth/Device Code & Advanced STT */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Provider Selector Matrix */}
        <div className="lg:col-span-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-5">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-3">
            {lang === 'cs' ? 'Podporovaní poskytovatelé (10)' : 'Supported Providers (10)'}
          </h2>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {(Object.keys(PROVIDER_CATALOG) as ProviderId[]).map((pid) => {
              const def = PROVIDER_CATALOG[pid];
              const isActive = settings.activeProvider === pid;
              return (
                <button
                  key={pid}
                  type="button"
                  onClick={() => onUpdateSettings({ ...settings, activeProvider: pid })}
                  className={`w-full text-left py-2.5 px-3 rounded-md flex items-center justify-between gap-2 text-xs transition-colors ${
                    isActive
                      ? 'bg-sky-500/10 text-sky-700 dark:text-sky-300 font-semibold'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/50'
                  }`}
                >
                  <span className="truncate">{def.name}</span>
                  <span className="font-mono text-[11px] text-slate-400 tabular-nums shrink-0">
                    ${def.defaultPricePer1MInput}/1M
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Active Provider & Advanced Settings */}
        <div className="lg:col-span-7 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-5 space-y-5">
          <div className="flex items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                {activeDef.name}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Auth: {activeDef.supportedAuth.join(' · ')}
                {activeDef.supportsVision ? ' · Vision' : ''}
                {activeDef.supportsAudioInput ? ' · Audio' : ''}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="block text-xs space-y-1">
              <span className="text-slate-600 dark:text-slate-400">Endpoint Base URL</span>
              <input
                type="url"
                value={activeCreds.baseUrl ?? activeDef.defaultBaseUrl}
                onChange={(e) => updateActiveCreds({ baseUrl: e.target.value })}
                className="w-full px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono text-xs"
              />
            </label>

            <label className="block text-xs space-y-1">
              <span className="text-slate-600 dark:text-slate-400">Model ID</span>
              <input
                type="text"
                value={activeCreds.modelId ?? activeDef.defaultModel}
                onChange={(e) => updateActiveCreds({ modelId: e.target.value })}
                className="w-full px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono text-xs"
              />
            </label>
          </div>

          {settings.activeProvider === 'gemini' ? (
            <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs text-slate-600 dark:text-slate-300">
              {lang === 'cs'
                ? 'Gemini v tomto webovém prostředí běží automaticky přes zabezpečený serverový endpoint (/api/agent/step) bez zadávání klíče do prohlížeče. V ostrém Acode pluginu na mobilu je k dispozici standardní pole pro klíč nebo OAuth účet.'
                : 'Gemini runs automatically via the server-side endpoint (/api/agent/step) in this workbench. Inside the packaged Acode mobile plugin, users can configure their own key or Google OAuth sign-in.'}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block text-xs space-y-1">
                <span className="text-slate-600 dark:text-slate-400">
                  {lang === 'cs' ? 'Lokální / vlastní endpoint token (volitelné)' : 'Endpoint Bearer Token (optional for Ollama)'}
                </span>
                <input
                  type="password"
                  value={activeCreds.apiKey ?? ''}
                  onChange={(e) => updateActiveCreds({ apiKey: e.target.value })}
                  placeholder={settings.activeProvider === 'custom' ? 'Not required for local Ollama' : 'Configured in Acode plugin on device'}
                  className="w-full px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono text-xs"
                />
              </label>

              <label className="block text-xs space-y-1">
                <span className="text-slate-600 dark:text-slate-400">{t(lang, 'fallbackProvider')}</span>
                <select
                  value={settings.fallbackProvider ?? ''}
                  onChange={(e) =>
                    onUpdateSettings({
                      ...settings,
                      fallbackProvider: (e.target.value || undefined) as ProviderId | undefined,
                    })
                  }
                  className="w-full px-3 py-2 rounded-md border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                >
                  <option value="">None</option>
                  {(Object.keys(PROVIDER_CATALOG) as ProviderId[]).map((pid) => (
                    <option key={pid} value={pid}>
                      {PROVIDER_CATALOG[pid].name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}

          {/* Fetch Models & OAuth / Device Code actions */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleFetchModels}
              className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              {t(lang, 'fetchModels')}
            </button>
            {activeDef.supportedAuth.includes('oauth_loopback') && (
              <button
                type="button"
                onClick={simulateLoopbackSession}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <KeyRound className="w-3.5 h-3.5" />
                Loopback OAuth (127.0.0.1)
              </button>
            )}
            {activeDef.supportedAuth.includes('device_code') && (
              <button
                type="button"
                onClick={simulateDeviceCode}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <Wrench className="w-3.5 h-3.5" />
                Device Code Sign-In
              </button>
            )}
          </div>

          {modelStatus && <p className="text-xs text-slate-600 dark:text-slate-400">{modelStatus}</p>}
          {fetchedModels.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {fetchedModels.slice(0, 8).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => updateActiveCreds({ modelId: m })}
                  className="px-2 py-1 text-[11px] font-mono rounded border border-slate-300 dark:border-slate-700 hover:border-sky-500"
                >
                  {m}
                </button>
              ))}
            </div>
          )}

          {loopbackStatus && (
            <div className="p-2.5 rounded border border-sky-500/30 bg-sky-500/10 text-xs font-mono text-sky-700 dark:text-sky-300">
              {loopbackStatus}
            </div>
          )}

          {deviceCodePreview && (
            <div className="p-3 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs space-y-1">
              <p className="font-medium">{t(lang, 'deviceCodePrompt')}</p>
              <p className="font-mono text-sky-600 dark:text-sky-400">
                {deviceCodePreview.uri} · Code: <strong>{deviceCodePreview.userCode}</strong>
              </p>
            </div>
          )}

          {/* Cost / Max Tokens / STT Advanced Section */}
          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <label className="block text-xs space-y-1">
              <span className="text-slate-600 dark:text-slate-400">Price / 1M Input ($)</span>
              <input
                type="number"
                step="0.01"
                min={0}
                value={activeCreds.pricePer1MInput ?? activeDef.defaultPricePer1MInput}
                onChange={(e) => updateActiveCreds({ pricePer1MInput: Math.max(0, Number(e.target.value) || 0) })}
                className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono text-xs tabular-nums"
              />
            </label>
            <label className="block text-xs space-y-1">
              <span className="text-slate-600 dark:text-slate-400">Price / 1M Output ($)</span>
              <input
                type="number"
                step="0.01"
                min={0}
                value={activeCreds.pricePer1MOutput ?? activeDef.defaultPricePer1MOutput}
                onChange={(e) => updateActiveCreds({ pricePer1MOutput: Math.max(0, Number(e.target.value) || 0) })}
                className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono text-xs tabular-nums"
              />
            </label>
            <label className="block text-xs space-y-1">
              <span className="text-slate-600 dark:text-slate-400">Max Steps (1–25)</span>
              <input
                type="number"
                min={1}
                max={25}
                value={settings.maxSteps}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    maxSteps: Math.min(25, Math.max(1, Number(e.target.value) || 12)),
                  })
                }
                className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono text-xs tabular-nums"
              />
            </label>
            <label className="block text-xs space-y-1">
              <span className="text-slate-600 dark:text-slate-400">Advanced -&gt; STT Model</span>
              <select
                value={settings.stt.mode}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    stt: { ...settings.stt, mode: e.target.value as AgentSettings['stt']['mode'] },
                  })
                }
                className="w-full px-2.5 py-1.5 rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
              >
                <option value="native">Android / Web Speech (Native)</option>
                <option value="whisper_api">Whisper API (whisper-1)</option>
                <option value="gemini_audio">Gemini 3.5 Transcribe</option>
              </select>
            </label>
          </div>
        </div>
      </section>

      {/* Section 3: Token Tracking, Cost & Self-Healing Summary Dashboard */}
      <section className="rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-6 space-y-6">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Coins className="w-5 h-5 text-sky-500" />
              {lang === 'cs'
                ? 'Sledování tokenů, nákladů a samoopravná optimalizace'
                : 'Token Usage, Cost & Self-Healing Summary'}
            </h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {lang === 'cs'
                ? 'Každé volání API je zaznamenáno, přepočteno dle vaší ceny za 1M tokenů a analyzováno pro automatické snížení latence a nákladů.'
                : 'Every API call is logged, dynamically costed using your per-1M token rates, and analyzed for adaptive self-healing.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleLogSampleUsage}
              className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              Log Sample API Call
            </button>
            <button
              type="button"
              onClick={handleSimulateSelfHeal}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-sky-500/40 text-sky-700 dark:text-sky-300 hover:bg-sky-500/10 transition-colors"
            >
              <Sparkles className="w-3.5 h-3.5" />
              Trigger Self-Heal Check
            </button>
            <button
              type="button"
              onClick={handleResetUsageLog}
              disabled={usageSummary.totalCalls === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-rose-600 dark:hover:text-rose-400 disabled:opacity-40 transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Reset Log
            </button>
          </div>
        </div>

        {/* Top KPI Metrics */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60">
            <div className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Total API Calls
            </div>
            <div className="mt-1 text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
              {usageSummary.totalCalls}
            </div>
            <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
              {usageSummary.successfulCalls} ok · {usageSummary.failedCalls} err · {usageSummary.fallbackRecoveries} failover
            </div>
          </div>

          <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60">
            <div className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Total Tokens
            </div>
            <div className="mt-1 text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
              {usageSummary.totalTokens.toLocaleString()}
            </div>
            <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
              {usageSummary.totalPromptTokens.toLocaleString()} in · {usageSummary.totalCompletionTokens.toLocaleString()} out
            </div>
          </div>

          <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60">
            <div className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Estimated Cost (USD)
            </div>
            <div
              data-testid="tracker-estimated-cost"
              className="mt-1 text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400"
            >
              ${usageSummary.totalEstimatedCostUsd.toFixed(4)}
            </div>
            <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              Live rate: ${(activeCreds.pricePer1MInput ?? activeDef.defaultPricePer1MInput).toFixed(2)} / $
              {(activeCreds.pricePer1MOutput ?? activeDef.defaultPricePer1MOutput).toFixed(2)} per 1M
            </div>
          </div>

          <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60">
            <div className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Avg Latency &amp; Context Cap
            </div>
            <div className="mt-1 text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
              {usageSummary.avgLatencyMs} ms
            </div>
            <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
              Auto-summarize at {settings.autoSummarizeThreshold.toLocaleString()} tok
            </div>
          </div>
        </div>

        {/* Recharts Dashboard Widget: Token Usage & Latency Metrics per Provider */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6" data-testid="recharts-provider-widget">
          <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                Token Usage per Provider (Recharts)
              </h3>
              <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                Prompt vs Completion
              </span>
            </div>
            {providerChartData.length === 0 ? (
              <div className="h-56 flex items-center justify-center text-xs text-slate-500 dark:text-slate-400">
                No provider token metrics yet. Click &quot;Log Sample API Call&quot; or run an agent turn.
              </div>
            ) : (
              <div className="h-56 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={providerChartData} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.2)" />
                    <XAxis dataKey="provider" tick={{ fontSize: 11, fill: '#94a3b8' }} />
                    <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0f172a',
                        borderColor: '#334155',
                        borderRadius: '8px',
                        fontSize: '12px',
                        color: '#f1f5f9',
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: '11px' }} />
                    <Bar dataKey="promptTokens" name="Prompt Tokens" fill="#0ea5e9" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="completionTokens" name="Completion Tokens" fill="#10b981" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>

          <div className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/50 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                Average Latency (ms) per Provider
              </h3>
              <span className="text-[11px] font-mono text-slate-500 tabular-nums">
                Adaptive SLA Monitor
              </span>
            </div>
            {providerChartData.length === 0 ? (
              <div className="h-56 flex items-center justify-center text-xs text-slate-500 dark:text-slate-400">
                Latency chart populates automatically after API or gateway calls.
              </div>
            ) : (
              <div className="h-56 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={providerChartData} margin={{ top: 8, right: 12, left: 0, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.2)" />
                    <XAxis dataKey="provider" tick={{ fontSize: 11, fill: '#94a3b8' }} />
                    <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} unit="ms" />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#0f172a',
                        borderColor: '#334155',
                        borderRadius: '8px',
                        fontSize: '12px',
                        color: '#f1f5f9',
                      }}
                    />
                    <Legend wrapperStyle={{ fontSize: '11px' }} />
                    <Bar dataKey="avgLatencyMs" name="Avg Latency (ms)" fill="#f59e0b" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>
        </div>

        {/* Indexed Symbol Frequency Bar Chart Visualization */}
        <SymbolFrequencyChart language={lang} />

        {/* Adaptive Multi-Gateway Circuit & Health Matrix */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
              Adaptive Multi-Gateway &amp; Circuit Breakers
            </h3>
            <button
              type="button"
              onClick={() => {
                gateway.resetAllCircuits();
                setGatewayVersion((v) => v + 1);
              }}
              className="px-2.5 py-1 text-[11px] font-medium rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Reset Circuits
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            {gatewayNodes.slice(0, 5).map((node) => (
              <div
                key={node.providerId}
                className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-xs space-y-1"
              >
                <div className="flex items-center justify-between gap-2 font-semibold text-slate-900 dark:text-slate-100">
                  <span className="truncate">{node.providerId}</span>
                  <span
                    className={`font-mono text-[11px] ${
                      node.state === 'open'
                        ? 'text-rose-500'
                        : node.state === 'half_open'
                          ? 'text-amber-500'
                          : 'text-emerald-600 dark:text-emerald-400'
                    }`}
                  >
                    {node.state}
                  </span>
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                  Score {node.score}/100 · {node.avgLatencyMs}ms avg
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                  {node.successCount} ok · {node.errorCount} err
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Self-Healing & Continuous Improvement Insights */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
              Self-Healing &amp; Adaptive Telemetry
            </h3>
            {selfHealCheck.adaptedSettings?.autoSummarizeThreshold &&
              selfHealCheck.adaptedSettings.autoSummarizeThreshold < settings.autoSummarizeThreshold && (
                <button
                  type="button"
                  onClick={() =>
                    onUpdateSettings({
                      ...settings,
                      autoSummarizeThreshold: selfHealCheck.adaptedSettings!.autoSummarizeThreshold!,
                    })
                  }
                  className="px-2.5 py-1 text-[11px] font-medium rounded border border-sky-500/40 text-sky-700 dark:text-sky-300 hover:bg-sky-500/10"
                >
                  Apply Threshold ({selfHealCheck.adaptedSettings.autoSummarizeThreshold} tok)
                </button>
              )}
          </div>

          {usageSummary.selfHealingInsights.length === 0 ? (
            <div className="p-3 rounded-md border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/40 text-xs text-slate-500 dark:text-slate-400">
              {usageSummary.totalCalls === 0
                ? 'No API calls logged yet. Run an agent prompt or click "Log Sample API Call" to inspect live cost & self-healing telemetry.'
                : 'No throttling, model drift, or context bloat anomalies detected. Adaptive thresholds nominal.'}
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-md border border-slate-200 dark:border-slate-800">
              {usageSummary.selfHealingInsights.map((ins) => (
                <div key={ins.id} className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                  <div className="space-y-0.5">
                    <div className="font-semibold text-slate-900 dark:text-slate-100">
                      <span
                        className={`mr-2 font-mono text-[11px] uppercase ${
                          ins.severity === 'action_taken'
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : ins.severity === 'warning'
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-sky-600 dark:text-sky-400'
                        }`}
                      >
                        [{ins.severity.replace('_', ' ')}]
                      </span>
                      {ins.title}
                    </div>
                    <p className="text-slate-600 dark:text-slate-400">{ins.detail}</p>
                  </div>
                  {ins.appliedAdaptation && (
                    <span className="font-mono text-[11px] text-emerald-700 dark:text-emerald-300 whitespace-nowrap shrink-0">
                      {ins.appliedAdaptation}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Provider Cost Breakdown & Recent Calls */}
        {usageSummary.byProvider.length > 0 && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                Breakdown by Provider
              </h3>
              <div className="overflow-x-auto rounded-md border border-slate-200 dark:border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-950 text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="py-2 px-3 font-medium">Provider</th>
                      <th className="py-2 px-3 font-medium">Calls</th>
                      <th className="py-2 px-3 font-medium">Tokens (in/out)</th>
                      <th className="py-2 px-3 font-medium text-right">Est. Cost</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {usageSummary.byProvider.map((p) => (
                      <tr key={p.providerId}>
                        <td className="py-2 px-3 font-medium text-slate-900 dark:text-slate-100">
                          {PROVIDER_CATALOG[p.providerId]?.name ?? p.providerId}
                        </td>
                        <td className="py-2 px-3 tabular-nums text-slate-600 dark:text-slate-300">
                          {p.calls}
                          {p.errorCount > 0 ? ` (${p.errorCount} err)` : ''}
                        </td>
                        <td className="py-2 px-3 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                          {p.promptTokens.toLocaleString()} / {p.completionTokens.toLocaleString()}
                        </td>
                        <td className="py-2 px-3 font-mono tabular-nums text-right text-slate-900 dark:text-slate-100">
                          ${p.estimatedCostUsd.toFixed(4)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                Recent API Call Log
              </h3>
              <div className="overflow-x-auto rounded-md border border-slate-200 dark:border-slate-800">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-950 text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="py-2 px-3 font-medium">Model</th>
                      <th className="py-2 px-3 font-medium">Tokens</th>
                      <th className="py-2 px-3 font-medium">Latency</th>
                      <th className="py-2 px-3 font-medium text-right">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {usageSummary.recentCalls.slice(0, 6).map((call) => (
                      <tr key={call.id}>
                        <td className="py-2 px-3 font-mono text-[11px] text-slate-800 dark:text-slate-200 truncate max-w-[170px]">
                          {call.providerId} · {call.modelId}
                        </td>
                        <td className="py-2 px-3 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                          {call.totalTokens.toLocaleString()}
                        </td>
                        <td className="py-2 px-3 font-mono tabular-nums text-slate-600 dark:text-slate-300">
                          {call.latencyMs}ms
                        </td>
                        <td
                          className={`py-2 px-3 font-mono text-[11px] text-right ${
                            call.status === 'error'
                              ? 'text-rose-500'
                              : call.status === 'fallback_success'
                                ? 'text-amber-500'
                                : 'text-emerald-600 dark:text-emerald-400'
                          }`}
                        >
                          {call.status}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
