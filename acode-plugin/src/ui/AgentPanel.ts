import type {
  AgentExecutionMode,
  AgentSettings,
  ApprovalRequest,
  ChatAttachment,
  ChatSession,
  FileSystemAdapter,
  PermissionMode,
  TaskChecklistItem,
} from '../types';
import { AgentLoopEngine } from '../agent/agentLoop';
import { GitManager } from '../agent/gitManager';
import { CheckpointManager } from '../storage/checkpointManager';
import { ChatStore } from '../storage/chatStore';
import { AuthManager } from '../providers/authManager';
import { ProviderManager } from '../providers/providerManager';
import { BUILTIN_SLASH_COMMANDS, QUICK_START_TEMPLATES } from '../agent/contextManager';
import { ProjectIndexer } from '../agent/projectIndexer';
import { scanProjectContext, type ScannedProjectContext } from '../agent/projectContextScanner';
import { DiffViewer } from './DiffViewer';
import { SettingsModalRenderer } from './SettingsModal';
import { DiagnosticsRunner } from './DiagnosticsPanel';
import { t } from '../i18n/translations';

interface SpeechRecognitionAlternative {
  transcript: string;
}
interface SpeechRecognitionResult {
  0: SpeechRecognitionAlternative;
}
interface SpeechRecognitionEvent {
  results: ArrayLike<SpeechRecognitionResult>;
}
interface BrowserSpeechRecognition {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((ev: SpeechRecognitionEvent) => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

export class AgentPanelController {
  private container: HTMLElement;
  private fs: FileSystemAdapter;
  private settings: AgentSettings;
  private onSaveSettings: (s: AgentSettings) => void;

  private chatStore = new ChatStore();
  private authManager = new AuthManager();
  private providerManager = new ProviderManager(this.authManager);
  private projectIndexer = new ProjectIndexer();
  private agentEngine = new AgentLoopEngine(
    this.providerManager,
    this.authManager,
    this.projectIndexer
  );
  private gitManager = new GitManager();
  private checkpointManager = new CheckpointManager();

  private activeSession: ChatSession;
  private scannedContext: ScannedProjectContext | null = null;
  private pendingAttachments: ChatAttachment[] = [];
  private abortController: AbortController | null = null;
  private isRunning = false;
  private reachedMaxSteps = false;
  private isGitDrawerOpen = false;
  private isRecording = false;
  private mediaRecorder: MediaRecorder | null = null;
  private speechRecognition: BrowserSpeechRecognition | null = null;

  constructor(
    container: HTMLElement,
    fs: FileSystemAdapter,
    settings: AgentSettings,
    onSaveSettings: (s: AgentSettings) => void
  ) {
    this.container = container;
    this.fs = fs;
    this.settings = settings;
    this.onSaveSettings = onSaveSettings;

    const existing = this.chatStore.listSessions();
    this.activeSession = existing[0] ?? this.chatStore.createSession(fs.getProjectRoot());
    this.checkpointManager = new CheckpointManager(this.activeSession.checkpoints);
    this.render();
    void this.refreshProjectIndex();
  }

  injectPromptFromSelection(action: 'explain' | 'fix' | 'comment', codeSnippet: string, filePath?: string): void {
    const prefix =
      action === 'explain'
        ? '/explain'
        : action === 'fix'
          ? '/fix'
          : 'Add concise inline documentation comments to this snippet:';
    const prompt = `${prefix}${filePath ? ` (${filePath})` : ''}\n\`\`\`\n${codeSnippet}\n\`\`\``;
    const textarea = this.container.querySelector<HTMLTextAreaElement>('.ai-prompt-input');
    if (textarea) {
      textarea.value = prompt;
      textarea.focus();
    }
  }

  private render(): void {
    const lang = this.settings.language;
    this.container.innerHTML = '';
    const root = document.createElement('div');
    root.className = 'ai-agent-root';

    // 1. Top bar
    const topBar = document.createElement('div');
    topBar.className = 'ai-topbar';

    const title = document.createElement('strong');
    title.textContent = t(lang, 'appTitle');

    const topActions = document.createElement('div');
    topActions.className = 'ai-row';

    const undoBtn = document.createElement('button');
    undoBtn.type = 'button';
    undoBtn.className = 'ai-btn-small';
    undoBtn.textContent = t(lang, 'undoLastTurn');
    undoBtn.onclick = async () => {
      const res = await this.checkpointManager.undoLastTurn(this.fs);
      this.activeSession.checkpoints = this.checkpointManager.getCheckpoints();
      this.chatStore.saveSession(this.activeSession);
      if (res.restoredFiles.length > 0) {
        void this.refreshProjectIndex(true);
        this.renderMessages();
      }
    };

    const exportBtn = document.createElement('button');
    exportBtn.type = 'button';
    exportBtn.className = 'ai-btn-small';
    exportBtn.textContent = t(lang, 'exportMarkdown');
    exportBtn.onclick = async () => {
      const savedPath = await this.chatStore.saveExportToProject(
        this.fs,
        this.activeSession,
        this.authManager.collectKnownSecrets(this.settings)
      );
      this.notify(`Exported chat to ${savedPath}`);
    };

    const diagBtn = document.createElement('button');
    diagBtn.type = 'button';
    diagBtn.className = 'ai-btn-small';
    diagBtn.textContent = 'Health';
    diagBtn.onclick = () => {
      const diagModal = document.createElement('div');
      diagModal.className = 'ai-settings-modal';
      const closeRow = document.createElement('div');
      closeRow.className = 'ai-settings-header';
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'ai-btn-icon';
      closeBtn.textContent = '×';
      closeBtn.onclick = () => diagModal.remove();
      closeRow.append(document.createElement('span'), closeBtn);
      diagModal.append(closeRow, DiagnosticsRunner.renderPanel(this.settings, this.fs));
      document.body.appendChild(diagModal);
    };

    const settingsBtn = document.createElement('button');
    settingsBtn.type = 'button';
    settingsBtn.className = 'ai-btn-small';
    settingsBtn.textContent = 'Settings';
    settingsBtn.onclick = () => {
      const renderer = new SettingsModalRenderer();
      const modal = renderer.render(
        this.settings,
        (updated) => {
          this.settings = updated;
          this.onSaveSettings(updated);
          this.render();
        },
        () => modal.remove()
      );
      document.body.appendChild(modal);
    };

    topActions.append(undoBtn, exportBtn, diagBtn, settingsBtn);
    topBar.append(title, topActions);

    // 2. Mode & session controls bar
    const controls = document.createElement('div');
    controls.className = 'ai-controls-bar';

    const modeSelect = document.createElement('select');
    (['plan', 'act'] as AgentExecutionMode[]).forEach((m) => {
      const opt = document.createElement('option');
      opt.value = m;
      opt.textContent = m === 'plan' ? t(lang, 'planMode') : t(lang, 'actMode');
      if (m === this.settings.executionMode) opt.selected = true;
      modeSelect.appendChild(opt);
    });
    modeSelect.onchange = () => {
      this.settings.executionMode = modeSelect.value as AgentExecutionMode;
      this.onSaveSettings(this.settings);
    };

    const permSelect = document.createElement('select');
    (
      [
        ['ask', t(lang, 'permissionAsk')],
        ['auto-edit', t(lang, 'permissionAutoEdit')],
        ['full-auto', t(lang, 'permissionFullAuto')],
      ] as Array<[PermissionMode, string]>
    ).forEach(([val, label]) => {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = label;
      if (val === this.settings.permissionMode) opt.selected = true;
      permSelect.appendChild(opt);
    });
    permSelect.onchange = () => {
      this.settings.permissionMode = permSelect.value as PermissionMode;
      this.onSaveSettings(this.settings);
    };

    const newChatBtn = document.createElement('button');
    newChatBtn.type = 'button';
    newChatBtn.className = 'ai-btn-tiny';
    newChatBtn.textContent = t(lang, 'newChat');
    newChatBtn.onclick = () => {
      this.activeSession = this.chatStore.createSession(this.fs.getProjectRoot());
      this.checkpointManager = new CheckpointManager();
      this.reachedMaxSteps = false;
      this.render();
    };

    const sessionSelect = document.createElement('select');
    sessionSelect.setAttribute('aria-label', 'Chat sessions');
    this.chatStore.listSessions().forEach((s) => {
      const opt = document.createElement('option');
      opt.value = s.id;
      opt.textContent = s.title;
      if (s.id === this.activeSession.id) opt.selected = true;
      sessionSelect.appendChild(opt);
    });
    sessionSelect.onchange = () => {
      const found = this.chatStore.listSessions().find((x) => x.id === sessionSelect.value);
      if (found) {
        this.activeSession = found;
        this.checkpointManager = new CheckpointManager(found.checkpoints);
        this.reachedMaxSteps = false;
        this.render();
      }
    };

    const gitToggleBtn = document.createElement('button');
    gitToggleBtn.type = 'button';
    gitToggleBtn.className = 'ai-btn-tiny';
    gitToggleBtn.textContent = 'Git';
    gitToggleBtn.onclick = () => {
      this.isGitDrawerOpen = !this.isGitDrawerOpen;
      this.render();
    };

    const usageSpan = document.createElement('span');
    usageSpan.className = 'ai-muted';
    usageSpan.textContent = `${this.activeSession.totalUsage.totalTokens} tok · $${this.activeSession.totalUsage.estimatedCostUsd.toFixed(4)}`;

    controls.append(modeSelect, permSelect, sessionSelect, newChatBtn, gitToggleBtn, usageSpan);

    // 2a. Lightweight Project Index status bar
    const indexBar = document.createElement('div');
    indexBar.className = 'ai-index-bar';
    const indexStats = this.projectIndexer.getStats();
    const indexSummary = document.createElement('span');
    indexSummary.className = 'ai-index-summary ai-muted';
    indexSummary.textContent = `Index: ${indexStats.fileCount} files · ${indexStats.exportedSymbolCount} exported (${indexStats.symbolCount} total · ${Math.max(1, Math.round(indexStats.bufferBytes / 1024))} KB)`;
    const reindexBtn = document.createElement('button');
    reindexBtn.type = 'button';
    reindexBtn.className = 'ai-btn-tiny';
    reindexBtn.textContent = 'Re-index';
    reindexBtn.onclick = () => void this.refreshProjectIndex(true);
    indexBar.append(indexSummary, reindexBtn);

    // 2b. Optional Git Manager Drawer
    const gitDrawer = document.createElement('div');
    gitDrawer.className = 'ai-git-panel';
    gitDrawer.style.display = this.isGitDrawerOpen ? 'flex' : 'none';
    if (this.isGitDrawerOpen) {
      this.populateGitDrawer(gitDrawer);
    }

    // 3. Messages viewport
    const messagesEl = document.createElement('div');
    messagesEl.className = 'ai-messages';

    // 4. Task checklist
    const taskListEl = document.createElement('div');
    taskListEl.className = 'ai-task-checklist';

    // 5. Composer
    const composer = document.createElement('div');
    composer.className = 'ai-composer';

    const quickRow = document.createElement('div');
    quickRow.className = 'ai-row';
    QUICK_START_TEMPLATES.slice(0, 3).forEach((tpl) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ai-btn-tiny';
      b.textContent = lang === 'cs' ? tpl.titleCs : tpl.title;
      b.onclick = () => {
        textarea.value = tpl.prompt;
        textarea.focus();
      };
      quickRow.appendChild(b);
    });

    const textarea = document.createElement('textarea');
    textarea.className = 'ai-prompt-input';
    textarea.placeholder = t(lang, 'placeholderInput');

    const autocompleteBox = document.createElement('div');
    autocompleteBox.className = 'ai-autocomplete';
    autocompleteBox.style.display = 'none';

    let acItems: Array<{ value: string; display: string }> = [];
    let acIndex = 0;
    let acKind: 'mention' | 'slash' | null = null;
    let acCursorEnd = 0;

    const applySelection = (selectedValue: string) => {
      const fullVal = textarea.value;
      const beforeCursor = fullVal.slice(0, acCursorEnd);
      const afterCursor = fullVal.slice(acCursorEnd);
      if (acKind === 'mention') {
        const replaced = beforeCursor.replace(/(^|\s)@([a-zA-Z0-9_./#-]*)$/, `$1@${selectedValue} `);
        textarea.value = `${replaced}${afterCursor}`;
        const nextPos = replaced.length;
        textarea.setSelectionRange(nextPos, nextPos);
      } else {
        textarea.value = `${selectedValue} ${afterCursor.trimStart()}`;
        const nextPos = selectedValue.length + 1;
        textarea.setSelectionRange(nextPos, nextPos);
      }
      autocompleteBox.style.display = 'none';
      acItems = [];
      acKind = null;
      textarea.focus();
    };

    textarea.addEventListener('input', async () => {
      const val = textarea.value;
      const cursor = textarea.selectionStart ?? val.length;
      const beforeCursor = val.slice(0, cursor);
      const atMatch = beforeCursor.match(/(?:^|\s)@([a-zA-Z0-9_./#-]*)$/);
      if (atMatch) {
        if (!this.projectIndexer.hasScanned(this.fs.getProjectRoot())) {
          await this.refreshProjectIndex();
        }
        const suggestions = this.projectIndexer.getSuggestions(atMatch[1], 8);
        if (suggestions.length > 0) {
          acKind = 'mention';
          acCursorEnd = cursor;
          acIndex = 0;
          acItems = suggestions.map((s) => ({
            value: s.token,
            display: `[${s.kind}] ${s.label} — ${s.detail}`,
          }));
          this.renderAutocomplete(autocompleteBox, acItems, applySelection, acIndex);
          return;
        }
        const files = await this.fs.walkFiles(5);
        const query = atMatch[1].toLowerCase();
        const filtered = files.filter((f) => f.toLowerCase().includes(query)).slice(0, 8);
        acKind = 'mention';
        acCursorEnd = cursor;
        acIndex = 0;
        acItems = filtered.map((f) => ({ value: f, display: `[file] @${f}` }));
        this.renderAutocomplete(autocompleteBox, acItems, applySelection, acIndex);
        return;
      }
      if (beforeCursor.startsWith('/') && !beforeCursor.includes(' ')) {
        const cmds = BUILTIN_SLASH_COMMANDS.map((c) => c.command).filter((c) =>
          c.startsWith(beforeCursor.toLowerCase())
        );
        acKind = 'slash';
        acCursorEnd = cursor;
        acIndex = 0;
        acItems = cmds.map((c) => ({ value: c, display: c }));
        this.renderAutocomplete(autocompleteBox, acItems, applySelection, acIndex);
        return;
      }
      acItems = [];
      acKind = null;
      autocompleteBox.style.display = 'none';
    });

    textarea.addEventListener('keydown', (ev) => {
      if (autocompleteBox.style.display === 'none' || acItems.length === 0) return;
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        acIndex = (acIndex + 1) % acItems.length;
        this.renderAutocomplete(autocompleteBox, acItems, applySelection, acIndex);
      } else if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        acIndex = (acIndex - 1 + acItems.length) % acItems.length;
        this.renderAutocomplete(autocompleteBox, acItems, applySelection, acIndex);
      } else if (ev.key === 'Tab' || (ev.key === 'Enter' && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey)) {
        ev.preventDefault();
        const target = acItems[acIndex];
        if (target) applySelection(target.value);
      } else if (ev.key === 'Escape') {
        ev.preventDefault();
        acItems = [];
        acKind = null;
        autocompleteBox.style.display = 'none';
      }
    });

    const bottomBar = document.createElement('div');
    bottomBar.className = 'ai-row';

    const imgInput = document.createElement('input');
    imgInput.type = 'file';
    imgInput.accept = 'image/png,image/jpeg,image/webp';
    imgInput.style.display = 'none';
    imgInput.onchange = () => {
      const file = imgInput.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        this.pendingAttachments.push({
          id: `img-${Date.now()}`,
          type: 'image',
          name: file.name,
          mimeType: file.type,
          dataUrl: String(reader.result),
        });
        this.notify(`Attached image: ${file.name}`);
      };
      reader.readAsDataURL(file);
    };

    const imgBtn = document.createElement('button');
    imgBtn.type = 'button';
    imgBtn.className = 'ai-btn-small';
    imgBtn.textContent = t(lang, 'attachImage');
    imgBtn.onclick = () => imgInput.click();

    const voiceBtn = document.createElement('button');
    voiceBtn.type = 'button';
    voiceBtn.className = 'ai-btn-small';
    voiceBtn.textContent = t(lang, 'voiceInput');
    voiceBtn.onclick = () => this.toggleVoiceInput(textarea, voiceBtn);

    const actionBtn = document.createElement('button');
    actionBtn.type = 'button';
    if (this.isRunning) {
      actionBtn.className = 'ai-btn-small ai-stop-btn';
      actionBtn.textContent = t(lang, 'stopAgent');
      actionBtn.onclick = () => {
        this.abortController?.abort();
      };
    } else {
      actionBtn.className = 'ai-btn-primary';
      actionBtn.textContent = t(lang, 'sendPrompt');
      actionBtn.onclick = () => this.handleSend(textarea.value, textarea);
    }

    bottomBar.append(imgInput, imgBtn, voiceBtn, actionBtn);
    composer.append(quickRow, autocompleteBox, textarea, bottomBar);

    root.append(topBar, controls, indexBar, gitDrawer, messagesEl, taskListEl, composer);
    this.container.appendChild(root);
    this.renderMessages();
    this.renderTaskChecklist();
  }

  private renderAutocomplete(
    box: HTMLElement,
    items: Array<string | { value: string; display: string }>,
    onSelect: (val: string) => void,
    activeIndex = 0
  ): void {
    box.innerHTML = '';
    if (items.length === 0) {
      box.style.display = 'none';
      return;
    }
    box.style.display = 'flex';
    box.style.flexDirection = 'column';
    items.forEach((item, idx) => {
      const value = typeof item === 'string' ? item : item.value;
      const display = typeof item === 'string' ? item : item.display;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = idx === activeIndex ? 'ai-btn-tiny accept' : 'ai-btn-tiny';
      btn.textContent = display;
      btn.onclick = () => onSelect(value);
      box.appendChild(btn);
    });
  }

  private async refreshProjectIndex(force = false): Promise<void> {
    try {
      await this.projectIndexer.scanProject(this.fs, {
        allowHiddenPaths: this.settings.allowHiddenPaths,
        force,
      });
      this.scannedContext = await scanProjectContext(this.fs, {
        allowHiddenPaths: this.settings.allowHiddenPaths,
      });
      this.updateIndexSummaryDom();
    } catch {
      // Ignore transient indexing errors on restricted directories
    }
  }

  private updateIndexSummaryDom(): void {
    const el = this.container.querySelector('.ai-index-summary');
    if (!el) return;
    const stats = this.projectIndexer.getStats();
    const agentsTag = this.scannedContext?.agentsMd.found
      ? `${this.scannedContext.agentsMd.path} (${this.scannedContext.agentsMd.constraints.length} rules)`
      : 'no AGENTS.md';
    el.textContent = `Index: ${stats.fileCount} files · ${stats.exportedSymbolCount} exported · ${agentsTag}`;
  }

  private renderMessages(): void {
    const messagesEl = this.container.querySelector('.ai-messages');
    if (!messagesEl) return;
    messagesEl.innerHTML = '';

    if (this.activeSession.messages.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'ai-muted';
      empty.textContent = t(this.settings.language, 'emptyChatHint');
      messagesEl.appendChild(empty);
      return;
    }

    this.activeSession.messages.forEach((msg) => {
      const card = document.createElement('div');
      card.className = `ai-msg ${msg.role}`;

      const body = document.createElement('div');
      body.textContent = msg.content;
      card.appendChild(body);

      if (msg.plan && msg.plan.status === 'awaiting_approval') {
        const planBox = document.createElement('div');
        planBox.className = 'ai-row';
        const approveBtn = document.createElement('button');
        approveBtn.type = 'button';
        approveBtn.className = 'ai-btn-primary';
        approveBtn.textContent = t(this.settings.language, 'approveAndRun');
        approveBtn.onclick = () => {
          msg.plan!.status = 'approved';
          this.settings.executionMode = 'act';
          this.onSaveSettings(this.settings);
          const textarea = this.container.querySelector<HTMLTextAreaElement>('.ai-prompt-input');
          this.handleSend(`Execute the approved plan:\n${msg.plan!.steps.map((s) => `${s.index}. ${s.title}`).join('\n')}`, textarea ?? undefined);
        };

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'ai-btn-small';
        cancelBtn.textContent = t(this.settings.language, 'cancelPlan');
        cancelBtn.onclick = () => {
          msg.plan!.status = 'cancelled';
          this.chatStore.saveSession(this.activeSession);
          this.renderMessages();
        };
        planBox.append(approveBtn, cancelBtn);
        card.appendChild(planBox);
      }

      if (msg.diffs && msg.diffs.length > 0) {
        msg.diffs.forEach((patch) => {
          card.appendChild(
            DiffViewer.render({
              patch,
              language: this.settings.language,
              fs: this.fs,
              onApplied: () => {
                void this.refreshProjectIndex(true);
              },
            })
          );
        });
      }

      if (msg.checkpointId) {
        const restoreBtn = document.createElement('button');
        restoreBtn.type = 'button';
        restoreBtn.className = 'ai-btn-tiny';
        restoreBtn.textContent = t(this.settings.language, 'restoreToHere');
        restoreBtn.onclick = async () => {
          await this.checkpointManager.restoreToCheckpoint(this.fs, msg.checkpointId!);
          this.activeSession.checkpoints = this.checkpointManager.getCheckpoints();
          this.chatStore.saveSession(this.activeSession);
          void this.refreshProjectIndex(true);
          this.renderMessages();
        };
        card.appendChild(restoreBtn);
      }

      messagesEl.appendChild(card);
    });

    if (this.reachedMaxSteps) {
      const banner = document.createElement('div');
      banner.className = 'ai-row ai-msg';
      const info = document.createElement('span');
      info.className = 'ai-muted';
      info.textContent = t(this.settings.language, 'maxStepsReached');
      const contBtn = document.createElement('button');
      contBtn.type = 'button';
      contBtn.className = 'ai-btn-primary';
      contBtn.textContent = t(this.settings.language, 'continueSteps');
      contBtn.onclick = () => {
        this.settings.maxSteps = Math.min(25, this.settings.maxSteps + 10);
        this.onSaveSettings(this.settings);
        this.reachedMaxSteps = false;
        void this.handleSend('Continue from the previous step and verify remaining changes.');
      };
      banner.append(info, contBtn);
      messagesEl.appendChild(banner);
    }

    messagesEl.scrollTop = messagesEl.scrollHeight;
  }

  private populateGitDrawer(drawer: HTMLElement): void {
    drawer.textContent = '';

    const actionsRow = document.createElement('div');
    actionsRow.className = 'ai-row';

    const statusBtn = document.createElement('button');
    statusBtn.type = 'button';
    statusBtn.className = 'ai-btn-tiny';
    statusBtn.textContent = 'Check Status';

    const proposeBtn = document.createElement('button');
    proposeBtn.type = 'button';
    proposeBtn.className = 'ai-btn-tiny';
    proposeBtn.textContent = 'Propose Commit';

    const branchInput = document.createElement('input');
    branchInput.type = 'text';
    branchInput.placeholder = 'feat/branch-name';
    branchInput.className = 'ai-git-input';

    const branchBtn = document.createElement('button');
    branchBtn.type = 'button';
    branchBtn.className = 'ai-btn-tiny';
    branchBtn.textContent = 'Create Branch';

    const outEl = document.createElement('div');
    outEl.className = 'ai-muted';
    outEl.textContent = 'Tap Check Status or Propose Commit to review repository state.';

    const commitArea = document.createElement('textarea');
    commitArea.rows = 3;
    commitArea.style.display = 'none';

    const commitBtn = document.createElement('button');
    commitBtn.type = 'button';
    commitBtn.className = 'ai-btn-primary';
    commitBtn.textContent = 'Finalize Commit';
    commitBtn.style.display = 'none';

    statusBtn.onclick = async () => {
      try {
        const st = await this.gitManager.checkStatus(this.fs);
        outEl.textContent = st.clean
          ? `Branch ${st.branch} · clean`
          : `Branch ${st.branch} · ${st.modified.length} modified, ${st.untracked.length} untracked`;
      } catch (err) {
        outEl.textContent = err instanceof Error ? err.message : String(err);
      }
    };

    branchBtn.onclick = async () => {
      try {
        const res = await this.gitManager.createBranch(this.fs, branchInput.value);
        branchInput.value = '';
        outEl.textContent = res.output;
      } catch (err) {
        outEl.textContent = err instanceof Error ? err.message : String(err);
      }
    };

    proposeBtn.onclick = async () => {
      try {
        const prop = await this.gitManager.proposeCommit(this.fs, this.activeSession.title);
        if (!prop.readyToCommit) {
          outEl.textContent = 'Working tree clean — nothing to commit.';
          commitArea.style.display = 'none';
          commitBtn.style.display = 'none';
          return;
        }
        commitArea.value = prop.fullMessage;
        commitArea.style.display = 'block';
        commitBtn.style.display = 'inline-block';
        outEl.textContent = `Proposed commit for ${prop.files.length} file(s). Review before finalizing.`;
      } catch (err) {
        outEl.textContent = err instanceof Error ? err.message : String(err);
      }
    };

    commitBtn.onclick = async () => {
      try {
        const res = await this.gitManager.commitChanges(this.fs, commitArea.value);
        commitArea.style.display = 'none';
        commitBtn.style.display = 'none';
        outEl.textContent = `Committed: ${res.output}`;
      } catch (err) {
        outEl.textContent = err instanceof Error ? err.message : String(err);
      }
    };

    actionsRow.append(statusBtn, proposeBtn);
    const branchRow = document.createElement('div');
    branchRow.className = 'ai-row';
    branchRow.append(branchInput, branchBtn);
    drawer.append(actionsRow, branchRow, outEl, commitArea, commitBtn);
  }

  private renderTaskChecklist(): void {
    const el = this.container.querySelector('.ai-task-checklist');
    if (!el) return;
    el.innerHTML = '';
    const recent = this.activeSession.tasks.slice(-10);
    if (recent.length === 0) return;

    const title = document.createElement('strong');
    title.textContent = t(this.settings.language, 'taskListTitle');
    el.appendChild(title);

    recent.forEach((task) => {
      const row = document.createElement('div');
      row.textContent = `[${task.status}] (${task.kind}) ${task.label}`;
      el.appendChild(row);
    });
  }

  private async handleSend(rawPrompt: string, textarea?: HTMLTextAreaElement): Promise<void> {
    const trimmed = rawPrompt.trim();
    if (!trimmed) return;
    if (textarea) textarea.value = '';

    const attachments = [...this.pendingAttachments];
    this.pendingAttachments = [];
    this.abortController = new AbortController();
    this.isRunning = true;
    this.reachedMaxSteps = false;
    this.render();

    try {
      const result = await this.agentEngine.runTurn(
        this.activeSession,
        trimmed,
        attachments,
        this.settings,
        this.fs,
        this.checkpointManager,
        {
          onMessageUpdate: () => {
            this.renderMessages();
          },
          onTaskEvent: (item: TaskChecklistItem) => {
            const idx = this.activeSession.tasks.findIndex((x) => x.id === item.id);
            if (idx === -1) this.activeSession.tasks.push(item);
            else this.activeSession.tasks[idx] = item;
            this.renderTaskChecklist();
          },
          requestApproval: (req: Omit<ApprovalRequest, 'id' | 'resolve'>) => {
            return new Promise<boolean>((resolve) => {
              const ok = window.confirm(`${req.title}\n\n${req.description}\n\nTarget: ${req.commandOrPath}`);
              resolve(ok);
            });
          },
        },
        this.abortController.signal
      );

      this.reachedMaxSteps = result.reachedMaxSteps;
      this.chatStore.saveSession(this.activeSession);
      if (result.reachedMaxSteps) {
        this.notify(t(this.settings.language, 'maxStepsReached'));
      }
    } catch (err) {
      this.notify(err instanceof Error ? err.message : String(err));
    } finally {
      this.isRunning = false;
      this.abortController = null;
      this.render();
    }
  }

  private async toggleVoiceInput(textarea: HTMLTextAreaElement, voiceBtn: HTMLButtonElement): Promise<void> {
    if (this.isRecording) {
      this.speechRecognition?.stop();
      this.mediaRecorder?.stop();
      this.isRecording = false;
      voiceBtn.textContent = t(this.settings.language, 'voiceInput');
      return;
    }

    if (this.settings.stt.mode === 'native') {
      const SpeechCtor =
        (window as unknown as { SpeechRecognition?: new () => BrowserSpeechRecognition }).SpeechRecognition ||
        (window as unknown as { webkitSpeechRecognition?: new () => BrowserSpeechRecognition }).webkitSpeechRecognition;

      if (SpeechCtor) {
        const rec = new SpeechCtor();
        rec.lang = this.settings.stt.language || 'cs-CZ';
        rec.interimResults = false;
        rec.maxAlternatives = 1;
        rec.onresult = (ev) => {
          const transcript = ev.results[0]?.[0]?.transcript ?? '';
          textarea.value = `${textarea.value} ${transcript}`.trim();
        };
        rec.onerror = () => {
          this.isRecording = false;
          voiceBtn.textContent = t(this.settings.language, 'voiceInput');
        };
        rec.onend = () => {
          this.isRecording = false;
          voiceBtn.textContent = t(this.settings.language, 'voiceInput');
        };
        this.speechRecognition = rec;
        this.isRecording = true;
        voiceBtn.textContent = t(this.settings.language, 'listeningVoice');
        rec.start();
        return;
      }
    }

    // Fallback to MediaRecorder -> Whisper-compatible STT endpoint (max 60s)
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const chunks: BlobPart[] = [];
    const recorder = new MediaRecorder(stream);
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    recorder.onstop = async () => {
      stream.getTracks().forEach((track) => track.stop());
      const blob = new Blob(chunks, { type: 'audio/webm' });
      try {
        const transcript = await this.providerManager.transcribeAudioBlob(this.settings, blob);
        textarea.value = `${textarea.value} ${transcript}`.trim();
      } catch (err) {
        this.notify(err instanceof Error ? err.message : String(err));
      }
    };
    this.mediaRecorder = recorder;
    this.isRecording = true;
    voiceBtn.textContent = t(this.settings.language, 'listeningVoice');
    recorder.start();
    setTimeout(() => {
      if (this.isRecording && recorder.state === 'recording') {
        recorder.stop();
        this.isRecording = false;
        voiceBtn.textContent = t(this.settings.language, 'voiceInput');
      }
    }, Math.min(60, this.settings.stt.maxSeconds || 60) * 1000);
  }

  private notify(msg: string): void {
    const win = window as unknown as { acode?: { require: (n: string) => (m: string) => void } };
    if (win.acode) {
      try {
        const toast = win.acode.require('toast');
        toast(msg);
        return;
      } catch {
        // Ignore if toast unavailable
      }
    }
    console.info('[AI Agent Pro]', msg);
  }
}
