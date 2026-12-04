import React, { useEffect, useState } from 'react';
import { Check, Copy, Download, FileCode2, FolderTree } from 'lucide-react';
import type { UiLanguage } from '../../acode-plugin/src/types';

interface PluginFileEntry {
  path: string;
  size: number;
  lines: number;
  content: string;
}

interface PluginTreeResponse {
  manifest: {
    id: string;
    name: string;
    version: string;
    minVersionCode: number;
    license: string;
  };
  totalFiles: number;
  totalLines: number;
  files: PluginFileEntry[];
}

interface PluginSourceViewProps {
  language: UiLanguage;
}

export const PluginSourceView: React.FC<PluginSourceViewProps> = ({ language }) => {
  const [data, setData] = useState<PluginTreeResponse | null>(null);
  const [selectedPath, setSelectedPath] = useState<string>('plugin.json');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const loadTree = async () => {
    setLoading(true);
    setError(null);
    try {
      const resp = await fetch('/api/plugin/tree');
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const json = (await resp.json()) as PluginTreeResponse;
      setData(json);
      if (json.files.length > 0 && !json.files.some((f) => f.path === selectedPath)) {
        setSelectedPath(json.files[0].path);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load plugin source tree');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadTree();
  }, []);

  const selectedFile = data?.files.find((f) => f.path === selectedPath) ?? data?.files[0];

  const handleCopy = async () => {
    if (!selectedFile) return;
    await navigator.clipboard.writeText(selectedFile.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const modulesOverview = [
    {
      title: language === 'cs' ? '01. Jádro agenta a plánování' : '01. Agent Loop & Planner',
      desc:
        language === 'cs'
          ? 'Vícekroková smyčka až 25 kroků, oddělení Plan (read-only) a Act režimu, automatická sumarizace dlouhé historie.'
          : 'Multi-step loop up to 25 steps, read-only Plan vs Act mode separation, automatic context summarization.',
      files: 'src/agent/agentLoop.ts · src/agent/contextManager.ts',
    },
    {
      title: language === 'cs' ? '02. Nástroje a bezpečnostní sandbox' : '02. Tool Runner & Sandbox Guard',
      desc:
        language === 'cs'
          ? '11 nástrojů s přísnou izolací na kořen projektu, blokováním .git/node_modules a detekcí nebezpečných příkazů.'
          : '11 tools strictly confined to project root, blocking .git/node_modules and flagging destructive shell commands.',
      files: 'src/agent/toolRunner.ts · src/security/sandboxGuard.ts',
    },
    {
      title: language === 'cs' ? '03. Diff hunky a Checkpoints' : '03. Diff Engine & Checkpoints',
      desc:
        language === 'cs'
          ? 'Výpočet sjednoceného diffu, selektivní Accept/Reject po blocích a snapshoty pro Undo i Restore to here.'
          : 'Unified diff generation, selective hunk Accept/Reject, and per-turn file snapshots for Undo & Restore.',
      files: 'src/agent/diffEngine.ts · src/storage/checkpointManager.ts',
    },
    {
      title: language === 'cs' ? '04. Poskytovatelé a OAuth / Device Code' : '04. Providers & OAuth Auth',
      desc:
        language === 'cs'
          ? '10 poskytovatelů včetně Ollama, automatický fallback, Device Code polling a loopback 127.0.0.1 zachycení.'
          : '10 providers including Ollama, automatic fallback failover, Device Code polling, and 127.0.0.1 loopback capture.',
      files: 'src/providers/providerManager.ts · src/providers/authManager.ts',
    },
  ];

  return (
    <div className="max-w-[1400px] mx-auto px-6 py-6 space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-5">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {language === 'cs' ? 'Architektura a zdrojový kód Acode pluginu' : 'Acode Plugin Architecture & Source'}
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            <span>{data?.manifest.id ?? 'acode.plugin.ai.agent.pro'}</span>
            <span aria-hidden="true">·</span>
            <span>v{data?.manifest.version ?? '1.3.3'}</span>
            <span aria-hidden="true">·</span>
            <span>{data?.totalFiles ?? 0} {language === 'cs' ? 'souborů' : 'files'}</span>
            <span aria-hidden="true">·</span>
            <span>{data?.totalLines ?? 0} {language === 'cs' ? 'řádků kódu' : 'lines'}</span>
          </div>
        </div>
        <a
          href="/api/plugin/download"
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-sky-600 text-white hover:bg-sky-500 transition-colors whitespace-nowrap shrink-0"
        >
          <Download className="w-4 h-4" />
          {language === 'cs' ? 'Stáhnout sestavený plugin (.zip)' : 'Download Built Plugin (.zip)'}
        </a>
      </div>

      {/* Architectural Blueprint Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {modulesOverview.map((mod) => (
          <div
            key={mod.title}
            className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60"
          >
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{mod.title}</h2>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-400">{mod.desc}</p>
            <p className="mt-3 font-mono text-[11px] text-sky-600 dark:text-sky-400 truncate">{mod.files}</p>
          </div>
        ))}
      </div>

      {loading && (
        <div className="h-[520px] rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/50 animate-pulse" />
      )}

      {error && (
        <div className="p-4 rounded-lg border border-rose-500/40 bg-rose-500/10 text-sm text-rose-600 dark:text-rose-300 flex items-center justify-between">
          <span>{error}</span>
          <button
            type="button"
            onClick={loadTree}
            className="px-3 py-1.5 text-xs font-medium rounded-md bg-rose-600 text-white"
          >
            Retry
          </button>
        </div>
      )}

      {!loading && !error && data && (
        <div className="grid grid-cols-1 lg:grid-cols-12 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 overflow-hidden min-h-[580px]">
          {/* Left File Tree */}
          <aside className="lg:col-span-4 xl:col-span-3 border-b lg:border-b-0 lg:border-r border-slate-200 dark:border-slate-800 overflow-y-auto max-h-[640px]">
            <div className="flex items-center gap-2 px-4 py-3 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold text-slate-700 dark:text-slate-300">
              <FolderTree className="w-4 h-4 text-sky-500" />
              <span>acode-plugin/</span>
            </div>
            <div className="divide-y divide-slate-100 dark:divide-slate-800/70">
              {data.files.map((file) => {
                const isActive = selectedFile?.path === file.path;
                return (
                  <button
                    key={file.path}
                    type="button"
                    onClick={() => setSelectedPath(file.path)}
                    className={`w-full text-left px-4 py-2.5 flex items-center justify-between gap-2 text-xs transition-colors ${
                      isActive
                        ? 'bg-sky-500/10 text-sky-700 dark:text-sky-300 font-medium'
                        : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <FileCode2 className="w-3.5 h-3.5 shrink-0 opacity-70" />
                      <span className="font-mono truncate">{file.path}</span>
                    </span>
                    <span className="text-[11px] text-slate-400 tabular-nums shrink-0">{file.lines}L</span>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Right Code Viewer */}
          <div className="lg:col-span-8 xl:col-span-9 flex flex-col min-w-0">
            {selectedFile && (
              <>
                <div className="flex items-center justify-between gap-4 px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900">
                  <div className="flex items-center gap-2 min-w-0 text-xs">
                    <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 truncate">
                      acode-plugin/{selectedFile.path}
                    </span>
                    <span className="text-slate-400 tabular-nums whitespace-nowrap">
                      · {selectedFile.lines} lines · {(selectedFile.size / 1024).toFixed(1)} KB
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
                  >
                    {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                    {copied ? 'Copied' : 'Copy File'}
                  </button>
                </div>

                <div className="flex-1 overflow-auto max-h-[580px] bg-slate-50 dark:bg-[#080C14] p-4">
                  <pre className="font-mono text-xs leading-relaxed text-slate-800 dark:text-slate-200">
                    {selectedFile.content.split('\n').map((line, i) => (
                      <div key={i} className="table-row">
                        <span className="table-cell pr-4 text-right select-none text-slate-400 dark:text-slate-600 tabular-nums w-10">
                          {i + 1}
                        </span>
                        <span className="table-cell whitespace-pre">{line || ' '}</span>
                      </div>
                    ))}
                  </pre>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
