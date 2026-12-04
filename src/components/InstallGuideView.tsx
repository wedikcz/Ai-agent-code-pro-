import React from 'react';
import { Download, Terminal } from 'lucide-react';
import type { UiLanguage } from '../../acode-plugin/src/types';

interface InstallGuideViewProps {
  language: UiLanguage;
}

export const InstallGuideView: React.FC<InstallGuideViewProps> = ({ language }) => {
  const isCs = language === 'cs';

  const steps = isCs
    ? [
        {
          title: '01. Sestavení a zabalení pluginu',
          detail:
            'Spusťte `npm run build:plugin` nebo stáhněte připravený archiv tlačítkem níže. Bundler `esbuild` zkompiluje TypeScript moduly do `dist/main.js`, zkopíruje `dist/agent.css` a zabalí manifest `plugin.json`, `icon.svg` a `README.md` do `code-with-ai-agent-pro-1.3.3.zip`.',
          command: 'npm run build:plugin',
        },
        {
          title: '02. Instalace do mobilního editoru Acode',
          detail:
            'Otevřete aplikaci Acode na Androidu -> Nastavení -> Pluginy -> ikona (+) -> „Install from Local“ (Instalovat z místního ZIPu) a vyberte stažený soubor `code-with-ai-agent-pro-1.3.3.zip`.',
          command: 'Acode -> Settings -> Plugins -> (+) -> Install from Local ZIP',
        },
        {
          title: '03. Propojení terminálu (Termux / Acode Terminal) a lokální Ollamy',
          detail:
            'Pro spouštění testů a skriptů přímo agentem nainstalujte plugin Acode Terminal nebo Termux bridge. Pokud chcete běžet plně offline, spusťte v Termuxu `ollama serve` a v nastavení pluginu zvolte Custom OpenAI-compatible s URL `http://127.0.0.1:11434/v1`.',
          command: 'ollama serve && ollama pull qwen2.5-coder:14b',
        },
        {
          title: '04. Ověření bezpečnosti a produkčních funkcí',
          detail:
            'Otevřete libovolnou projektovou složku v Acode, vytvořte v jejím kořeni soubor `AGENTS.md` s pravidly projektu, spusťte v panelu agenta Health & Diagnostics a otestujte Plan mode -> Approve & run -> Hunk diff preview -> Restore to here.',
          command: 'npm test',
        },
      ]
    : [
        {
          title: '01. Build and Package the Plugin',
          detail:
            'Run `npm run build:plugin` or download the compiled archive below. The `esbuild` pipeline bundles all TypeScript modules into `dist/main.js`, extracts `dist/agent.css`, and packages `plugin.json`, `icon.svg`, and `README.md` into `code-with-ai-agent-pro-1.3.3.zip`.',
          command: 'npm run build:plugin',
        },
        {
          title: '02. Sideload into Acode on Android',
          detail:
            'Open Acode -> Settings -> Plugins -> (+) -> "Install from Local" and select `code-with-ai-agent-pro-1.3.3.zip`. Once installed, open any project folder and tap AI Agent Pro in the left sidebar.',
          command: 'Acode -> Settings -> Plugins -> (+) -> Install from Local ZIP',
        },
        {
          title: '03. Connect Termux / Acode Terminal & Local Ollama',
          detail:
            'Enable the Acode Terminal plugin so the agent can execute `npm test`, `node`, or `git status`. For offline mobile inference, start Ollama in Termux and set Custom OpenAI-compatible URL to `http://127.0.0.1:11434/v1`.',
          command: 'ollama serve && ollama pull qwen2.5-coder:14b',
        },
        {
          title: '04. Verify Isolation, Checkpoints & Diagnostics',
          detail:
            'Add an `AGENTS.md` file in your project root, run the Health & Diagnostics panel to confirm latency and permissions, and verify Plan mode -> Approve & run -> Hunk-by-hunk diff -> Restore to here.',
          command: 'npm test',
        },
      ];

  return (
    <div className="max-w-[1100px] mx-auto px-6 py-8 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-5">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-slate-100">
            {isCs ? 'Návod k zabalení a instalaci do Acode' : 'Packaging & Acode Installation Guide'}
          </h1>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {isCs
              ? 'Kompletní postup od lokálního sestavení až po ověření v mobilním editoru Acode.'
              : 'Complete workflow from bundling the plugin ZIP to verifying inside Acode.'}
          </p>
        </div>
        <a
          href="/api/plugin/download"
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg bg-sky-600 text-white hover:bg-sky-500 transition-colors whitespace-nowrap shrink-0"
        >
          <Download className="w-4 h-4" />
          code-with-ai-agent-pro-1.3.3.zip
        </a>
      </div>

      <div className="space-y-4">
        {steps.map((step) => (
          <div
            key={step.title}
            className="p-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 space-y-3"
          >
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">{step.title}</h2>
            <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">{step.detail}</p>
            <div className="flex items-center gap-2 px-3 py-2 rounded-md bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 font-mono text-xs text-slate-800 dark:text-sky-300">
              <Terminal className="w-3.5 h-3.5 shrink-0 text-slate-400" />
              <code>{step.command}</code>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
