import pluginMeta from '../plugin.json';
import { createDefaultSettings } from './providers/providerCatalog';
import { AcodeFileSystemAdapter } from './storage/acodeFsAdapter';
import { AgentPanelController } from './ui/AgentPanel';
import type { AgentSettings } from './types';
import './styles/agent.css';

interface AcodeGlobal {
  setPluginInit(
    id: string,
    init: ($page: HTMLElement, cacheFile: unknown, cacheFileUrl: string) => void,
    settings?: { list: unknown[]; cb: (key: string, value: unknown) => void }
  ): void;
  setPluginUnmount(id: string, unmount: () => void): void;
  require(name: string): unknown;
}

declare const acode: AcodeGlobal;

const SETTINGS_KEY = 'acode_ai_agent_pro_settings_v1';

class CodeWithAiAgentProPlugin {
  private controller: AgentPanelController | null = null;
  private styleLink: HTMLLinkElement | null = null;
  public baseUrl = '';

  init($page: HTMLElement): void {
    this.loadStylesheet();

    const sidebarApps = acode.require('sidebarApps') as {
      add: (icon: string, id: string, title: string, init: (container: HTMLElement) => void) => void;
    };

    const settings = this.loadSettings();
    const projectRoot = this.resolveActiveProjectRoot();
    const fs = new AcodeFileSystemAdapter(projectRoot);

    sidebarApps.add('chat', 'ai-agent-pro-sidebar', 'AI Agent Pro', (container: HTMLElement) => {
      this.controller = new AgentPanelController(container, fs, settings, (updated) => {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify(updated));
      });
    });

    this.registerSelectionActions();

    if ($page) {
      $page.setAttribute('data-plugin', pluginMeta.id);
    }
  }

  private registerSelectionActions(): void {
    try {
      const selectionMenu = acode.require('selectionMenu') as {
        add: (cb: () => void, text: string, icon: string) => void;
      };
      const editorManager = acode.require('editorManager') as {
        activeFile?: { filename?: string; uri?: string };
        editor?: { getSelectedText?: () => string };
      };

      const sendSelection = (action: 'explain' | 'fix' | 'comment') => {
        const selected = editorManager.editor?.getSelectedText?.() ?? '';
        if (!selected.trim()) return;
        this.controller?.injectPromptFromSelection(action, selected, editorManager.activeFile?.filename);
      };

      selectionMenu.add(() => sendSelection('explain'), 'AI Explain', 'help');
      selectionMenu.add(() => sendSelection('fix'), 'AI Fix', 'build');
      selectionMenu.add(() => sendSelection('comment'), 'AI Comment', 'edit');
    } catch {
      // selectionMenu may not exist in older Acode builds
    }
  }

  private resolveActiveProjectRoot(): string {
    try {
      const addedFolder = (window as unknown as { addedFolder?: Array<{ url: string }> }).addedFolder;
      if (addedFolder && addedFolder.length > 0 && addedFolder[0].url) {
        return addedFolder[0].url;
      }
    } catch {
      // Fallback
    }
    return '/sdcard/Projects/current';
  }

  private loadSettings(): AgentSettings {
    const defaults = createDefaultSettings();
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (!raw) return defaults;
      const parsed = JSON.parse(raw) as Partial<AgentSettings>;
      return {
        ...defaults,
        ...parsed,
        providers: { ...defaults.providers, ...(parsed.providers ?? {}) },
        stt: { ...defaults.stt, ...(parsed.stt ?? {}) },
      };
    } catch {
      return defaults;
    }
  }

  private loadStylesheet(): void {
    if (!this.baseUrl) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = `${this.baseUrl.replace(/\/+$/, '')}/dist/agent.css`;
    document.head.appendChild(link);
    this.styleLink = link;
  }

  destroy(): void {
    this.styleLink?.remove();
    this.controller = null;
  }
}

if (typeof window !== 'undefined' && typeof acode !== 'undefined') {
  const plugin = new CodeWithAiAgentProPlugin();
  acode.setPluginInit(pluginMeta.id, ($page, _cacheFile, cacheFileUrl) => {
    const baseUrl = cacheFileUrl.endsWith('/') ? cacheFileUrl : `${cacheFileUrl}/`;
    plugin.baseUrl = baseUrl;
    plugin.init($page);
  });
  acode.setPluginUnmount(pluginMeta.id, () => {
    plugin.destroy();
  });
}

export { CodeWithAiAgentProPlugin };
