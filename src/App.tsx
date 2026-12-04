import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Command, Download, Moon, Save, Search, Sun } from 'lucide-react';
import { createDefaultSettings } from '../acode-plugin/src/providers/providerCatalog';
import { FREE_OPEN_MODELS, applyModelSelection } from '../acode-plugin/src/providers/adaptiveGateway';
import type { AgentSettings } from '../acode-plugin/src/types';
import { SandboxView } from './components/SandboxView';
import { PluginSourceView } from './components/PluginSourceView';
import { DiagnosticsView } from './components/DiagnosticsView';
import { InstallGuideView } from './components/InstallGuideView';
import { INITIAL_SANDBOX_FILES } from './sandbox/seedProject';
import { IndexerProvider, useIndexer } from './utils/indexer';

type ActiveTab = 'sandbox' | 'source' | 'diagnostics' | 'install';

const SETTINGS_STORAGE_KEY = 'acode_ai_agent_pro_settings_v1';

function loadInitialSettings(): AgentSettings {
  const defaults = createDefaultSettings();
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<AgentSettings>;
    return {
      ...defaults,
      ...parsed,
      stt: { ...defaults.stt, ...(parsed.stt ?? {}) },
      providers: { ...defaults.providers, ...(parsed.providers ?? {}) },
    };
  } catch {
    return defaults;
  }
}

interface CommandItem {
  id: string;
  label: string;
  category: string;
  keywords?: string;
  shortcut?: string;
  run: () => void;
}

export default function App() {
  const [settings, setSettings] = useState<AgentSettings>(() => loadInitialSettings());

  return (
    <IndexerProvider
      allowHiddenPaths={settings.allowHiddenPaths}
      initialFiles={INITIAL_SANDBOX_FILES}
    >
      <AppShell settings={settings} setSettings={setSettings} />
    </IndexerProvider>
  );
}

function AppShell({
  settings,
  setSettings,
}: {
  settings: AgentSettings;
  setSettings: React.Dispatch<React.SetStateAction<AgentSettings>>;
}) {
  const [activeTab, setActiveTab] = useState<ActiveTab>('sandbox');
  const [isDark, setIsDark] = useState(true);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState('');
  const [paletteIndex, setPaletteIndex] = useState(0);
  const [saveToast, setSaveToast] = useState<string | null>(null);
  const { snapshot: indexSnapshot } = useIndexer();

  useEffect(() => {
    const root = document.documentElement;
    if (isDark) root.classList.add('dark');
    else root.classList.remove('dark');
  }, [isDark]);

  const handleUpdateSettings = useCallback((next: AgentSettings) => {
    setSettings(next);
    try {
      window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota issues in restricted browsing modes
    }
  }, []);

  const saveSettingsNow = useCallback(
    (override?: AgentSettings) => {
      const target = override ?? settings;
      try {
        window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(target));
        setSaveToast(
          target.language === 'cs'
            ? 'Nastavení uloženo (Ctrl+S)'
            : 'Settings saved (Ctrl+S)'
        );
      } catch {
        setSaveToast('Unable to write settings to localStorage.');
      }
    },
    [settings]
  );

  useEffect(() => {
    if (!saveToast) return;
    const timer = window.setTimeout(() => setSaveToast(null), 2600);
    return () => window.clearTimeout(timer);
  }, [saveToast]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && key === 'k') {
        e.preventDefault();
        setPaletteOpen((prev) => {
          const next = !prev;
          if (next) {
            setPaletteQuery('');
            setPaletteIndex(0);
          }
          return next;
        });
        return;
      }

      if ((e.ctrlKey || e.metaKey) && key === 's') {
        e.preventDefault();
        saveSettingsNow();
        return;
      }

      if (e.altKey && ['1', '2', '3', '4'].includes(key)) {
        e.preventDefault();
        const tabMap: Record<string, ActiveTab> = {
          '1': 'sandbox',
          '2': 'source',
          '3': 'diagnostics',
          '4': 'install',
        };
        setActiveTab(tabMap[key]);
        setPaletteOpen(false);
        return;
      }

      if (e.key === 'Escape' && paletteOpen) {
        e.preventDefault();
        setPaletteOpen(false);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [paletteOpen, saveSettingsNow]);

  const commandItems: CommandItem[] = useMemo(() => {
    const navCmds: CommandItem[] = [
      {
        id: 'nav-sandbox',
        label: 'Go to Agent Sandbox',
        category: 'Navigation',
        shortcut: 'Alt+1',
        run: () => setActiveTab('sandbox'),
      },
      {
        id: 'nav-source',
        label: 'Go to Plugin Source Browser',
        category: 'Navigation',
        shortcut: 'Alt+2',
        run: () => setActiveTab('source'),
      },
      {
        id: 'nav-diagnostics',
        label: 'Go to Diagnostics & Recharts Telemetry',
        category: 'Navigation',
        shortcut: 'Alt+3',
        run: () => setActiveTab('diagnostics'),
      },
      {
        id: 'nav-install',
        label: 'Go to Acode Install Guide',
        category: 'Navigation',
        shortcut: 'Alt+4',
        run: () => setActiveTab('install'),
      },
    ];

    const actionCmds: CommandItem[] = [
      {
        id: 'act-save',
        label: 'Save All Settings',
        category: 'Settings',
        shortcut: 'Ctrl+S',
        run: () => saveSettingsNow(),
      },
      {
        id: 'act-mode-plan',
        label: 'Switch Agent to Plan Mode (Read-Only Analysis)',
        category: 'Workflow',
        run: () => handleUpdateSettings({ ...settings, executionMode: 'plan' }),
      },
      {
        id: 'act-mode-act',
        label: 'Switch Agent to Act / Auto Mode',
        category: 'Workflow',
        run: () => handleUpdateSettings({ ...settings, executionMode: 'act' }),
      },
      {
        id: 'act-theme',
        label: isDark ? 'Switch to Light Theme' : 'Switch to Dark Theme',
        category: 'Appearance',
        run: () => setIsDark((d) => !d),
      },
      {
        id: 'act-lang',
        label: settings.language === 'cs' ? 'Switch UI Language to English' : 'Přepnout jazyk na Češtinu',
        category: 'Appearance',
        run: () =>
          handleUpdateSettings({
            ...settings,
            language: settings.language === 'cs' ? 'en' : 'cs',
          }),
      },
    ];

    const modelCmds: CommandItem[] = FREE_OPEN_MODELS.map((spec) => ({
      id: `model-${spec.id}`,
      label: `Use Model: ${spec.label}`,
      category: spec.tier === 'server_ready' ? 'Live Server Model' : 'Free & Open-Weight Models',
      keywords: `${spec.id} ${spec.modelId} ${spec.family} ${spec.providerId}`,
      run: () => {
        const next = applyModelSelection(settings, spec);
        handleUpdateSettings(next);
        saveSettingsNow(next);
        setActiveTab('sandbox');
      },
    }));

    const indexCmds: CommandItem[] = [
      ...indexSnapshot.files.slice(0, 12).map((entry) => ({
        id: `idx-file-${entry.path}`,
        label: `@file ${entry.path}`,
        category: 'Indexed Files',
        keywords: `${entry.path} ${entry.language}`,
        run: () => setActiveTab('sandbox'),
      })),
      ...indexSnapshot.files
        .flatMap((entry) => entry.symbols)
        .filter((s) => s.exported)
        .slice(0, 20)
        .map((sym) => {
          const displayName =
            sym.parentSymbol && sym.kind === 'method'
              ? `${sym.parentSymbol}.${sym.name}`
              : sym.name;
          return {
            id: `idx-sym-${sym.filePath}-${sym.line}-${sym.kind}-${sym.name}`,
            label: `@symbol ${displayName} (${sym.filePath}:${sym.line})`,
            category: 'Exported Symbols',
            keywords: `${sym.name} ${sym.parentSymbol ?? ''} ${sym.kind} ${sym.filePath} ${sym.jsdoc ?? ''}`,
            run: () => setActiveTab('sandbox'),
          };
        }),
    ];

    return [...navCmds, ...actionCmds, ...modelCmds, ...indexCmds];
  }, [handleUpdateSettings, indexSnapshot, isDark, saveSettingsNow, settings]);

  const filteredCommands = useMemo(() => {
    const q = paletteQuery.trim().toLowerCase();
    if (!q) return commandItems;
    return commandItems.filter(
      (c) =>
        c.label.toLowerCase().includes(q) ||
        c.category.toLowerCase().includes(q) ||
        (c.keywords?.toLowerCase().includes(q) ?? false)
    );
  }, [commandItems, paletteQuery]);

  const activeModelId =
    settings.providers[settings.activeProvider]?.modelId || 'default';

  const navItems: Array<{ id: ActiveTab; label: string }> = [
    { id: 'sandbox', label: 'Agent Sandbox' },
    { id: 'source', label: settings.language === 'cs' ? 'Zdrojový kód' : 'Plugin Source' },
    { id: 'diagnostics', label: settings.language === 'cs' ? 'Diagnostika' : 'Diagnostics' },
    { id: 'install', label: settings.language === 'cs' ? 'Instalace' : 'Install Guide' },
  ];

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900 dark:bg-[#0B0F17] dark:text-slate-100">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#0B0F17]/95 backdrop-blur sticky top-0 z-30">
        <div className="max-w-[1440px] mx-auto px-6 h-14 flex items-center justify-between gap-8">
          {/* Zone 1: Single text element wordmark */}
          <a
            href="#sandbox"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('sandbox');
            }}
            className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0"
          >
            Code With AI Agent Pro
          </a>

          {/* Zone 2: 4 clean single-line text nav links */}
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === item.id
                    ? 'border-sky-500 text-slate-900 dark:text-white'
                    : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          {/* Zone 3: 1 primary CTA */}
          <div className="flex items-center shrink-0">
            <a
              href="/api/plugin/download"
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-sky-600 text-white hover:bg-sky-500 transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              Download .zip
            </a>
          </div>
        </div>
      </header>

      {/* Secondary Mobile Nav + Workspace Appearance/Shortcut/Language Strip */}
      <div className="border-b border-slate-200 dark:border-slate-800/80 bg-white dark:bg-slate-900/40">
        <div className="max-w-[1440px] mx-auto px-6 py-2 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex md:hidden items-center gap-3 overflow-x-auto">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`px-2 py-1 rounded whitespace-nowrap ${
                  activeTab === item.id
                    ? 'bg-sky-500/10 text-sky-600 dark:text-sky-400 font-semibold'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          <div className="hidden md:flex items-center gap-2 text-slate-500 dark:text-slate-400">
            <span>Acode Plugin v1.3.3</span>
            <span aria-hidden="true">·</span>
            <span>Provider: {settings.activeProvider}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono">{activeModelId}</span>
            <span aria-hidden="true">·</span>
            <span>Fallback: {settings.fallbackProvider ?? 'none'}</span>
          </div>

          <div className="flex items-center gap-2.5">
            {saveToast && (
              <span
                role="status"
                className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium whitespace-nowrap"
              >
                <Check className="w-3.5 h-3.5" />
                {saveToast}
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                setPaletteQuery('');
                setPaletteIndex(0);
                setPaletteOpen(true);
              }}
              aria-label="Open Command Palette (Ctrl+K)"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <Command className="w-3.5 h-3.5" />
              <span>Palette · Ctrl+K</span>
            </button>
            <button
              type="button"
              onClick={() => saveSettingsNow()}
              aria-label="Save Settings (Ctrl+S)"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <Save className="w-3.5 h-3.5" />
              <span>Save · Ctrl+S</span>
            </button>
            <button
              type="button"
              onClick={() =>
                handleUpdateSettings({
                  ...settings,
                  language: settings.language === 'cs' ? 'en' : 'cs',
                })
              }
              className="px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              {settings.language === 'cs' ? 'Jazyk: Čeština' : 'Language: English'}
            </button>
            <button
              type="button"
              onClick={() => setIsDark((d) => !d)}
              aria-label="Toggle Theme"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
              <span>{isDark ? 'Light' : 'Dark'}</span>
            </button>
          </div>
        </div>
      </div>

      <main className="flex-1">
        {activeTab === 'sandbox' && (
          <SandboxView settings={settings} onUpdateSettings={handleUpdateSettings} />
        )}
        {activeTab === 'source' && <PluginSourceView language={settings.language} />}
        {activeTab === 'diagnostics' && (
          <DiagnosticsView settings={settings} onUpdateSettings={handleUpdateSettings} />
        )}
        {activeTab === 'install' && <InstallGuideView language={settings.language} />}
      </main>

      {/* Global Command Palette (Ctrl+K) */}
      {paletteOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Command Palette"
          onClick={() => setPaletteOpen(false)}
          className="fixed inset-0 z-50 bg-black/60 flex items-start justify-center pt-20 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xl rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden"
          >
            <div className="flex items-center gap-2.5 px-4 py-3 border-b border-slate-200 dark:border-slate-800">
              <Search className="w-4 h-4 text-slate-400 shrink-0" />
              <input
                type="text"
                autoFocus
                aria-label="Search commands or models"
                value={paletteQuery}
                onChange={(e) => {
                  setPaletteQuery(e.target.value);
                  setPaletteIndex(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setPaletteIndex((idx) =>
                      filteredCommands.length === 0 ? 0 : (idx + 1) % filteredCommands.length
                    );
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setPaletteIndex((idx) =>
                      filteredCommands.length === 0
                        ? 0
                        : (idx - 1 + filteredCommands.length) % filteredCommands.length
                    );
                  } else if (e.key === 'Enter' && filteredCommands[paletteIndex]) {
                    e.preventDefault();
                    filteredCommands[paletteIndex].run();
                    setPaletteOpen(false);
                  }
                }}
                placeholder="Type a command, route, or model (qwen3, kimi-k3-code, gemini, diagnostics)..."
                className="flex-1 bg-transparent text-sm text-slate-900 dark:text-slate-100 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setPaletteOpen(false)}
                className="text-xs px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 text-slate-500"
              >
                ESC
              </button>
            </div>

            <div className="max-h-80 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
              {filteredCommands.length === 0 ? (
                <div className="px-4 py-6 text-center text-xs text-slate-500">
                  No matching commands or models.
                </div>
              ) : (
                filteredCommands.map((cmd, idx) => (
                  <button
                    key={cmd.id}
                    type="button"
                    onClick={() => {
                      cmd.run();
                      setPaletteOpen(false);
                    }}
                    className={`w-full text-left px-4 py-2.5 flex items-center justify-between gap-3 text-xs transition-colors ${
                      idx === paletteIndex
                        ? 'bg-sky-500/10 text-sky-700 dark:text-sky-300'
                        : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/60'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-medium truncate">{cmd.label}</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        {cmd.category}
                      </div>
                    </div>
                    {cmd.shortcut && (
                      <span className="font-mono text-[11px] px-1.5 py-0.5 rounded border border-slate-300 dark:border-slate-700 text-slate-500 shrink-0">
                        {cmd.shortcut}
                      </span>
                    )}
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
