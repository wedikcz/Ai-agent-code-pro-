import type { AgentSettings, DiagnosticCheckResult, FileSystemAdapter } from '../types';
import { ProviderManager } from '../providers/providerManager';
import { t } from '../i18n/translations';

export class DiagnosticsRunner {
  private providerManager: ProviderManager;

  constructor(providerManager?: ProviderManager) {
    this.providerManager = providerManager ?? new ProviderManager();
  }

  async runAll(settings: AgentSettings, fs: FileSystemAdapter): Promise<DiagnosticCheckResult[]> {
    const results: DiagnosticCheckResult[] = [];

    // 1. Primary provider API & key check
    const activeCreds = settings.providers[settings.activeProvider];
    const primaryRes = await this.providerManager.testConnection(activeCreds);
    results.push({
      id: 'primary-provider',
      name: `Primary Provider (${settings.activeProvider})`,
      status: primaryRes.ok ? 'pass' : 'fail',
      latencyMs: primaryRes.latencyMs,
      message: primaryRes.message,
      remediation: primaryRes.ok
        ? undefined
        : 'Verify API key/token in Settings, click Fetch Model List, or enable a Fallback Provider.',
    });

    // 2. Fallback provider check
    if (settings.fallbackProvider) {
      const fbCreds = settings.providers[settings.fallbackProvider];
      const fbRes = await this.providerManager.testConnection(fbCreds);
      results.push({
        id: 'fallback-provider',
        name: `Fallback Provider (${settings.fallbackProvider})`,
        status: fbRes.ok ? 'pass' : 'warn',
        latencyMs: fbRes.latencyMs,
        message: fbRes.message,
        remediation: fbRes.ok ? undefined : 'Fallback endpoint unreachable; primary failures will not fail over.',
      });
    }

    // 3. Terminal / Termux availability check
    const termStart = Date.now();
    const termOk = await fs.isTerminalAvailable();
    results.push({
      id: 'terminal-bridge',
      name: 'Acode Terminal / Termux Bridge',
      status: termOk ? 'pass' : 'warn',
      latencyMs: Date.now() - termStart,
      message: termOk ? 'Terminal command execution ready.' : 'Terminal plugin not detected.',
      remediation: termOk ? undefined : 'Install Acode Terminal plugin or configure Termux bridge in Acode settings.',
    });

    // 4. Local Ollama endpoint probe
    const ollamaStart = Date.now();
    try {
      const resp = await fetch('http://127.0.0.1:11434/api/tags');
      results.push({
        id: 'local-ollama',
        name: 'Local Ollama Endpoint (127.0.0.1:11434)',
        status: resp.ok ? 'pass' : 'warn',
        latencyMs: Date.now() - ollamaStart,
        message: resp.ok ? 'Ollama daemon reachable.' : `Ollama returned HTTP ${resp.status}`,
      });
    } catch {
      results.push({
        id: 'local-ollama',
        name: 'Local Ollama Endpoint (127.0.0.1:11434)',
        status: 'warn',
        latencyMs: Date.now() - ollamaStart,
        message: 'Not running locally (optional).',
        remediation: 'Start "ollama serve" in Termux to run local models offline.',
      });
    }

    // 5. Project AGENTS.md check
    const hasAgentsMd = await fs.exists('AGENTS.md');
    results.push({
      id: 'agents-md',
      name: 'Project Rules (AGENTS.md)',
      status: hasAgentsMd ? 'pass' : 'warn',
      message: hasAgentsMd ? 'AGENTS.md found and loaded.' : 'No AGENTS.md found in project root.',
      remediation: hasAgentsMd ? undefined : 'Create AGENTS.md in project root to enforce coding conventions.',
    });

    return results;
  }

  static renderPanel(settings: AgentSettings, fs: FileSystemAdapter): HTMLElement {
    const wrap = document.createElement('div');
    wrap.className = 'ai-diagnostics-panel';

    const header = document.createElement('div');
    header.className = 'ai-diag-header';

    const title = document.createElement('h4');
    title.textContent = t(settings.language, 'diagnosticsTitle');

    const runBtn = document.createElement('button');
    runBtn.type = 'button';
    runBtn.className = 'ai-btn-primary';
    runBtn.textContent = t(settings.language, 'runDiagnostics');

    const list = document.createElement('div');
    list.className = 'ai-diag-list';

    const runner = new DiagnosticsRunner();
    runBtn.onclick = async () => {
      runBtn.disabled = true;
      list.innerHTML = '<div class="ai-muted">Running diagnostics...</div>';
      const checks = await runner.runAll(settings, fs);
      list.textContent = '';
      checks.forEach((c) => {
        const row = document.createElement('div');
        row.className = `ai-diag-row status-${c.status}`;

        const titleEl = document.createElement('div');
        titleEl.className = 'ai-diag-title';
        const strongEl = document.createElement('strong');
        strongEl.textContent = c.name;
        const badgeEl = document.createElement('span');
        badgeEl.textContent = ` [${c.status.toUpperCase()}${c.latencyMs !== undefined ? ` · ${c.latencyMs}ms` : ''}]`;
        titleEl.append(strongEl, badgeEl);

        const msgEl = document.createElement('div');
        msgEl.className = 'ai-diag-msg';
        msgEl.textContent = c.message;
        row.append(titleEl, msgEl);

        if (c.remediation) {
          const fixEl = document.createElement('div');
          fixEl.className = 'ai-diag-fix';
          fixEl.textContent = c.remediation;
          row.appendChild(fixEl);
        }

        list.appendChild(row);
      });
      runBtn.disabled = false;
    };

    header.append(title, runBtn);
    wrap.append(header, list);
    return wrap;
  }
}
