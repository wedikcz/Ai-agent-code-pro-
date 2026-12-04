import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Braces,
  CheckSquare,
  Download,
  FileText,
  Folder,
  GitBranch,
  GitCommitHorizontal,
  ImagePlus,
  ListChecks,
  Lock,
  Mic,
  MicOff,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  Square,
  Trash2,
} from 'lucide-react';
import type {
  AgentExecutionMode,
  AgentPlan,
  AgentSettings,
  ApprovalRequest,
  ChatAttachment,
  ChatMessage,
  ChatSession,
  FileDiffPatch,
  FileSnapshot,
  PermissionMode,
  TaskChecklistItem,
} from '../../acode-plugin/src/types';
import { ToolRunner } from '../../acode-plugin/src/agent/toolRunner';
import { GitManager, type GitCommitProposal, type GitStatusSummary } from '../../acode-plugin/src/agent/gitManager';
import { TokenTracker } from '../../acode-plugin/src/providers/tokenTracker';
import { ProviderManager } from '../../acode-plugin/src/providers/providerManager';
import {
  AdaptiveMultiGateway,
  FREE_OPEN_MODELS,
  applyModelSelection,
  type GatewayRouteCandidate,
} from '../../acode-plugin/src/providers/adaptiveGateway';
import { PROVIDER_CATALOG } from '../../acode-plugin/src/providers/providerCatalog';
import { CheckpointManager } from '../../acode-plugin/src/storage/checkpointManager';
import { ChatStore } from '../../acode-plugin/src/storage/chatStore';
import {
  applySelectedHunks,
  createFileDiffPatch,
  rejectAllHunks,
} from '../../acode-plugin/src/agent/diffEngine';
import {
  BUILTIN_SLASH_COMMANDS,
  QUICK_START_TEMPLATES,
  mergeUsage,
  resolveSlashCommand,
  summarizeConversationIfNeeded,
} from '../../acode-plugin/src/agent/contextManager';
import {
  buildProjectSystemPromptInjection,
  scanProjectContext,
  type ScannedProjectContext,
} from '../../acode-plugin/src/agent/projectContextScanner';
import { t } from '../../acode-plugin/src/i18n/translations';
import { INITIAL_SANDBOX_FILES, SandboxFileSystemAdapter } from '../sandbox/seedProject';
import { useIndexer } from '../utils/indexer';
import { DiffViewer } from './DiffViewer';

interface SandboxViewProps {
  settings: AgentSettings;
  onUpdateSettings: (next: AgentSettings) => void;
}

interface SpeechRecognitionAlt {
  transcript: string;
}
interface SpeechRecognitionRes {
  0: SpeechRecognitionAlt;
}
interface SpeechRecognitionEv {
  results: ArrayLike<SpeechRecognitionRes>;
}
interface WebSpeechRec {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((e: SpeechRecognitionEv) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

export const SandboxView: React.FC<SandboxViewProps> = ({ settings, onUpdateSettings }) => {
  const fsRef = useRef<SandboxFileSystemAdapter | null>(null);
  const chatStoreRef = useRef(new ChatStore());
  const checkpointMgrRef = useRef(new CheckpointManager());
  const toolRunnerRef = useRef(new ToolRunner());
  const tokenTrackerRef = useRef(new TokenTracker());
  const gatewayRef = useRef(new AdaptiveMultiGateway());
  const providerMgrRef = useRef(
    new ProviderManager(undefined, tokenTrackerRef.current, gatewayRef.current)
  );
  const gitManagerRef = useRef(new GitManager());
  const {
    snapshot: indexSnapshot,
    stats: indexStats,
    scanDirectory,
    updateIndexedFile,
    queryTriggers,
    resolvePromptContext,
    getSystemPromptIndexContext,
  } = useIndexer();
  const [gatewayVersion, setGatewayVersion] = useState(0);
  const editorTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const promptTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const speechRecRef = useRef<WebSpeechRec | null>(null);
  const messagesScrollRef = useRef<HTMLDivElement | null>(null);

  const [filesMap, setFilesMap] = useState<Record<string, string>>(INITIAL_SANDBOX_FILES);
  const [selectedFilePath, setSelectedFilePath] = useState<string>('src/utils.js');
  const [leftTab, setLeftTab] = useState<'files' | 'symbols' | 'chats'>('files');
  const [symbolFilter, setSymbolFilter] = useState('');
  const [activeAutocompleteIndex, setActiveAutocompleteIndex] = useState(0);
  const [centerBottomTab, setCenterBottomTab] = useState<'checkpoints' | 'git'>('checkpoints');
  const [scannedContext, setScannedContext] = useState<ScannedProjectContext | null>(null);
  const [showSystemPromptDrawer, setShowSystemPromptDrawer] = useState(false);
  const [gitStatus, setGitStatus] = useState<GitStatusSummary | null>(null);
  const [gitBranchInput, setGitBranchInput] = useState('');
  const [gitCommitDraft, setGitCommitDraft] = useState('');
  const [gitProposal, setGitProposal] = useState<GitCommitProposal | null>(null);
  const [gitDiffPreview, setGitDiffPreview] = useState('');
  const [gitFeedback, setGitFeedback] = useState<string | null>(null);
  const [chatSearch, setChatSearch] = useState('');
  const [sessions, setSessions] = useState<ChatSession[]>(() => {
    const existing = chatStoreRef.current.listSessions();
    if (existing.length > 0) return existing;
    return [chatStoreRef.current.createSession('/sdcard/Projects/mobile-api-starter', 'API Hardening Session')];
  });
  const [activeSessionId, setActiveSessionId] = useState<string>(() => sessions[0]?.id ?? '');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  const [promptInput, setPromptInput] = useState('');
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [maxStepsHit, setMaxStepsHit] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [pendingApproval, setPendingApproval] = useState<ApprovalRequest | null>(null);
  const [autocompleteItems, setAutocompleteItems] = useState<{
    kind: 'mention' | 'slash';
    cursorEnd: number;
    items: Array<{ value: string; label: string; detail?: string }>;
  } | null>(null);

  if (!fsRef.current) {
    fsRef.current = new SandboxFileSystemAdapter(INITIAL_SANDBOX_FILES, () => {
      if (fsRef.current) {
        setFilesMap(fsRef.current.getAllFilesSnapshot());
      }
    });
  }

  const refreshGitStatus = async () => {
    if (!fsRef.current) return;
    try {
      const next = await gitManagerRef.current.checkStatus(fsRef.current);
      setGitStatus(next);
    } catch {
      // Ignore transient status refresh error
    }
  };

  const lang = settings.language;
  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? sessions[0],
    [sessions, activeSessionId]
  );

  const runProjectScan = async (force = false) => {
    if (!fsRef.current) return;
    try {
      await scanDirectory(fsRef.current, {
        allowHiddenPaths: settings.allowHiddenPaths,
        force,
      });
      const nextContext = await scanProjectContext(fsRef.current, {
        allowHiddenPaths: settings.allowHiddenPaths,
      });
      setScannedContext(nextContext);
    } catch {
      // Ignore transient indexing errors
    }
  };

  useEffect(() => {
    void refreshGitStatus();
    if (fsRef.current) {
      void scanProjectContext(fsRef.current, {
        allowHiddenPaths: settings.allowHiddenPaths,
      })
        .then((nextContext) => setScannedContext(nextContext))
        .catch(() => {});
    }
  }, [filesMap, settings.allowHiddenPaths]);

  useEffect(() => {
    void runProjectScan(true);
  }, []);

  useEffect(() => {
    if (activeSession) {
      checkpointMgrRef.current = new CheckpointManager(activeSession.checkpoints);
    }
  }, [activeSessionId]);

  useEffect(() => {
    const el = messagesScrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [activeSession?.messages.length]);

  const updateActiveSession = (updater: (prev: ChatSession) => ChatSession) => {
    setSessions((prevList) => {
      const updatedList = prevList.map((s) => {
        if (s.id !== activeSession.id) return s;
        const next = updater({ ...s });
        chatStoreRef.current.saveSession(next);
        return next;
      });
      return updatedList;
    });
  };

  const fileList = useMemo(() => Object.keys(filesMap).sort(), [filesMap]);
  const filteredSessions = useMemo(() => {
    const q = chatSearch.trim().toLowerCase();
    if (!q) return sessions;
    return sessions.filter(
      (s) => s.title.toLowerCase().includes(q) || s.messages.some((m) => m.content.toLowerCase().includes(q))
    );
  }, [sessions, chatSearch]);

  const handleEditorChange = (nextVal: string) => {
    if (!fsRef.current) return;
    if (selectedFilePath.startsWith('.git/') || selectedFilePath.startsWith('node_modules/')) return;
    void fsRef.current.writeFile(selectedFilePath, nextVal).then(async () => {
      if (fsRef.current) {
        await updateIndexedFile(selectedFilePath, fsRef.current);
      }
    });
  };

  const handleSelectionAction = (action: 'explain' | 'fix' | 'comment') => {
    const el = editorTextareaRef.current;
    const full = filesMap[selectedFilePath] ?? '';
    const start = el?.selectionStart ?? 0;
    const end = el?.selectionEnd ?? 0;
    const snippet = start !== end ? full.slice(start, end) : full.slice(0, 600);
    const cmd = action === 'explain' ? '/explain' : action === 'fix' ? '/fix' : '/docs';
    setPromptInput(`${cmd} @${selectedFilePath}\n\`\`\`js\n${snippet}\n\`\`\``);
  };

  const handlePromptChange = (val: string, cursorPos?: number) => {
    setPromptInput(val);
    const cursor = cursorPos ?? val.length;
    const beforeCursor = val.slice(0, cursor);
    const atMatch = beforeCursor.match(/(?:^|\s)@([a-zA-Z0-9_.:/#-]*)$/);
    if (atMatch) {
      const suggestions = queryTriggers(atMatch[1], 8);
      if (suggestions.length > 0) {
        setActiveAutocompleteIndex(0);
        setAutocompleteItems({
          kind: 'mention',
          cursorEnd: cursor,
          items: suggestions.map((s) => ({
            value: s.token,
            label: s.label,
            detail: `${s.kind} · ${s.detail}`,
          })),
        });
        return;
      }
      const q = atMatch[1].toLowerCase();
      const matches = fileList
        .filter((f) => !f.startsWith('.git/') && !f.startsWith('node_modules/'))
        .filter((f) => f.toLowerCase().includes(q))
        .slice(0, 6)
        .map((f) => ({ value: f, label: `@${f}`, detail: 'file' }));
      setActiveAutocompleteIndex(0);
      setAutocompleteItems(matches.length > 0 ? { kind: 'mention', cursorEnd: cursor, items: matches } : null);
      return;
    }
    if (beforeCursor.startsWith('/') && !beforeCursor.includes(' ')) {
      const q = beforeCursor.toLowerCase();
      const cmds = BUILTIN_SLASH_COMMANDS.filter((c) => c.command.startsWith(q)).map((c) => ({
        value: c.command,
        label: c.command,
        detail: c.description,
      }));
      setActiveAutocompleteIndex(0);
      setAutocompleteItems(cmds.length > 0 ? { kind: 'slash', cursorEnd: cursor, items: cmds } : null);
      return;
    }
    setAutocompleteItems(null);
  };

  const pickAutocomplete = (value: string) => {
    const cursorEnd = autocompleteItems?.cursorEnd ?? promptInput.length;
    const kind = autocompleteItems?.kind ?? 'mention';
    setPromptInput((prev) => {
      const before = prev.slice(0, cursorEnd);
      const after = prev.slice(cursorEnd);
      if (kind === 'mention') {
        const replaced = before.replace(/(^|\s)@([a-zA-Z0-9_.:/#-]*)$/, `$1@${value} `);
        return `${replaced}${after}`;
      }
      return `${value} ${after.trimStart()}`;
    });
    setAutocompleteItems(null);
    setActiveAutocompleteIndex(0);
    requestAnimationFrame(() => promptTextareaRef.current?.focus());
  };

  const requestApprovalModal = (req: Omit<ApprovalRequest, 'id' | 'resolve'>): Promise<boolean> => {
    return new Promise((resolve) => {
      setPendingApproval({
        ...req,
        id: `appr-${Date.now()}`,
        resolve: (approved: boolean) => {
          setPendingApproval(null);
          resolve(approved);
        },
      });
    });
  };

  const pushTaskEvent = (item: TaskChecklistItem) => {
    updateActiveSession((prev) => {
      const existingIdx = prev.tasks.findIndex((tItem) => tItem.id === item.id);
      const nextTasks = [...prev.tasks];
      if (existingIdx === -1) nextTasks.push(item);
      else nextTasks[existingIdx] = item;
      return { ...prev, tasks: nextTasks };
    });
  };

  const executeAgentTurn = async (rawPrompt: string, overrideMode?: AgentExecutionMode) => {
    const fs = fsRef.current;
    if (!fs || !activeSession) return;
    const trimmed = rawPrompt.trim();
    if (!trimmed) return;

    const effectiveMode = overrideMode ?? settings.executionMode;
    setIsRunning(true);
    setMaxStepsHit(false);
    setStatusNotice(null);
    setPromptInput('');
    setAutocompleteItems(null);

    const currentAttachments = [...attachments];
    setAttachments([]);

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      content: trimmed,
      createdAt: Date.now(),
      attachments: currentAttachments,
    };

    if (indexStats.fileCount === 0) {
      await runProjectScan(false);
    }

    const { expandedPrompt } = await resolveSlashCommand(trimmed, fs);
    const mentionBlock = await resolvePromptContext(trimmed, fs);
    const freshProjectContext = await scanProjectContext(fs, {
      allowHiddenPaths: settings.allowHiddenPaths,
    });
    setScannedContext(freshProjectContext);
    const indexSummary = getSystemPromptIndexContext(40);

    const effectivePrompt = mentionBlock
      ? `${expandedPrompt}\n\n[Referenced Project Context]\n${mentionBlock}`
      : expandedPrompt;

    updateActiveSession((prev) => {
      const nextMsgs = [...prev.messages, userMsg];
      const summarized = summarizeConversationIfNeeded(nextMsgs, settings.autoSummarizeThreshold);
      return { ...prev, messages: summarized.messages };
    });

    const baseRolePrompt = [
      `You are "Code With AI Agent Pro", operating inside project root "${fs.getProjectRoot()}".`,
      `Mode: ${effectiveMode.toUpperCase()} (${
        effectiveMode === 'plan'
          ? 'Analyze files using read-only tools and output a numbered plan without editing files.'
          : 'Inspect files, make clean edits, and verify with tests.'
      }).`,
      indexSummary ? `[Indexed Project Structure & Exported Symbols]\n${indexSummary}` : '',
      settings.customInstructions ? `Custom Instructions:\n${settings.customInstructions}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const systemPrompt = buildProjectSystemPromptInjection(freshProjectContext, baseRolePrompt);

    const loopMessages: Array<{ role: 'user' | 'assistant' | 'tool'; content: string; toolName?: string }> = [
      ...activeSession.messages.slice(-8).map((m) => ({
        role: (m.role === 'system' ? 'user' : m.role) as 'user' | 'assistant',
        content: m.content,
      })),
      { role: 'user', content: effectivePrompt },
    ];

    const snapshots = new Map<string, FileSnapshot>();
    const diffs: FileDiffPatch[] = [];
    const maxSteps = Math.min(25, Math.max(1, settings.maxSteps));
    const controller = new AbortController();
    abortRef.current = controller;

    let finalAssistantText = '';
    let providerUsed = settings.activeProvider;
    let modelUsed = settings.providers[settings.activeProvider]?.modelId ?? 'gemini-4-hydrogen';
    let turnUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimatedCostUsd: 0 };

    const callServerGeminiGateway = async (geminiModelId: string) => {
      const resp = await fetch('/api/agent/step', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemPrompt,
          messages: loopMessages,
          executionMode: effectiveMode,
          attachments: currentAttachments,
          modelId: geminiModelId,
        }),
        signal: controller.signal,
      });

      const payload = (await resp.json()) as {
        error?: string;
        text?: string;
        toolCalls?: Array<{ id: string; name: string; args: Record<string, unknown> }>;
        usage?: typeof turnUsage;
        providerUsed?: AgentSettings['activeProvider'];
        modelUsed?: string;
      };

      if (!resp.ok) {
        throw new Error(payload.error || `HTTP ${resp.status}`);
      }

      return {
        text: payload.text ?? '',
        toolCalls: payload.toolCalls ?? [],
        providerUsed: payload.providerUsed ?? ('gemini' as const),
        modelUsed: payload.modelUsed ?? geminiModelId,
        usage: payload.usage ?? {
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          estimatedCostUsd: 0,
        },
      };
    };

    try {
      let step = 0;
      while (step < maxSteps) {
        if (controller.signal.aborted) {
          finalAssistantText += '\n\n[Agent stopped by user]';
          break;
        }
        step++;

        const invokeRoute = async (route: GatewayRouteCandidate) => {
          const stepStart = Date.now();
          const inRate =
            settings.providers[route.providerId]?.pricePer1MInput ??
            PROVIDER_CATALOG[route.providerId]?.defaultPricePer1MInput ??
            0;
          const outRate =
            settings.providers[route.providerId]?.pricePer1MOutput ??
            PROVIDER_CATALOG[route.providerId]?.defaultPricePer1MOutput ??
            0;

          try {
            const stepResult =
              route.providerId === 'gemini'
                ? await callServerGeminiGateway(route.modelId)
                : await (async () => {
                    const creds = settings.providers[route.providerId];
                    const hasClientCredential = Boolean(
                      creds?.apiKey || creds?.accessToken || route.providerId === 'custom'
                    );
                    if (!hasClientCredential) {
                      throw new Error(
                        `Missing credential for ${route.providerId}; triggering gateway failover.`
                      );
                    }
                    const singleSettings: AgentSettings = {
                      ...settings,
                      activeProvider: route.providerId,
                      fallbackProvider: undefined,
                    };
                    return providerMgrRef.current.generateAgentTurn(singleSettings, {
                      systemPrompt,
                      messages: loopMessages,
                      tools: [],
                      signal: controller.signal,
                    });
                  })();

            const stepLatencyMs = Date.now() - stepStart;
            const logOutcome = tokenTrackerRef.current.logApiCall(
              {
                providerId: stepResult.providerUsed,
                modelId: stepResult.modelUsed,
                promptTokens: stepResult.usage.promptTokens,
                completionTokens: stepResult.usage.completionTokens,
                pricePer1MInput: inRate,
                pricePer1MOutput: outRate,
                latencyMs: stepLatencyMs,
                status: route.priority === 'primary' ? 'success' : 'fallback_success',
                selfHealingAction:
                  route.priority === 'primary'
                    ? undefined
                    : `Adaptive Gateway failover -> ${stepResult.providerUsed}/${stepResult.modelUsed}`,
              },
              settings
            );

            if (
              logOutcome.adaptedSettings?.autoSummarizeThreshold &&
              logOutcome.adaptedSettings.autoSummarizeThreshold < settings.autoSummarizeThreshold
            ) {
              onUpdateSettings({
                ...settings,
                autoSummarizeThreshold: logOutcome.adaptedSettings.autoSummarizeThreshold,
              });
            }
            return stepResult;
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : String(err);
            tokenTrackerRef.current.logApiCall(
              {
                providerId: route.providerId,
                modelId: route.modelId,
                promptTokens: 0,
                completionTokens: 0,
                pricePer1MInput: inRate,
                pricePer1MOutput: outRate,
                latencyMs: Date.now() - stepStart,
                status: 'error',
                errorCode: errMsg,
                selfHealingAction: `Adaptive Gateway rerouting away from ${route.providerId}`,
              },
              settings
            );
            throw err;
          }
        };

        const { result: payload, trace } = await gatewayRef.current.executeWithAdaptiveRouting(
          settings,
          invokeRoute,
          {
            signal: controller.signal,
            maxRetriesPerRoute: 1,
            allowRegenerativeBackup: true,
          }
        );
        setGatewayVersion((v) => v + 1);

        if (trace.recoveredViaFailover && trace.selectedProvider !== settings.activeProvider) {
          setStatusNotice(
            `Adaptive Gateway recovered step via ${trace.selectedProvider} (${trace.selectedModel}) in ${trace.totalLatencyMs}ms.`
          );
        }

        if (payload.usage) turnUsage = mergeUsage(turnUsage, payload.usage);
        if (payload.providerUsed) providerUsed = payload.providerUsed;
        if (payload.modelUsed) modelUsed = payload.modelUsed;
        if (payload.text) finalAssistantText = payload.text;

        const calls = payload.toolCalls ?? [];
        if (calls.length === 0) {
          break;
        }

        loopMessages.push({
          role: 'assistant',
          content: payload.text || `Calling ${calls.map((c) => c.name).join(', ')}`,
        });

        for (const tc of calls) {
          const result = await toolRunnerRef.current.executeTool(tc.name, tc.args, {
            fs,
            settings: { ...settings, executionMode: effectiveMode },
            secrets: [],
            snapshots,
            diffs,
            onTaskEvent: pushTaskEvent,
            requestApproval: requestApprovalModal,
          });
          loopMessages.push({
            role: 'tool',
            toolName: tc.name,
            content: `[Tool ${tc.name} result]\n${result.output}`,
          });
        }

        if (step >= maxSteps) {
          setMaxStepsHit(true);
        }
      }

      const assistantMsgId = `a-${Date.now()}`;
      let checkpointId: string | undefined;
      if (snapshots.size > 0) {
        const cp = await checkpointMgrRef.current.createCheckpoint(
          fs,
          `turn-${Date.now()}`,
          assistantMsgId,
          trimmed.slice(0, 48),
          Array.from(snapshots.keys()),
          snapshots
        );
        checkpointId = cp.id;
      }

      const plan: AgentPlan | undefined =
        effectiveMode === 'plan'
          ? {
              id: `plan-${Date.now()}`,
              summary: finalAssistantText.split('\n')[0] || 'Execution Plan',
              steps: finalAssistantText
                .split('\n')
                .filter((l) => /^(\d+\.|-|\*)\s+/.test(l.trim()))
                .map((l, idx) => ({
                  index: idx + 1,
                  title: l.replace(/^(\d+\.|-|\*)\s+/, '').slice(0, 100),
                  description: l,
                  targetFiles: [],
                  requiresTerminal: /test|run|npm/i.test(l),
                })),
              status: 'awaiting_approval',
            }
          : undefined;

      const assistantMsg: ChatMessage = {
        id: assistantMsgId,
        role: 'assistant',
        content: finalAssistantText || 'Completed requested steps.',
        createdAt: Date.now(),
        diffs,
        plan,
        checkpointId,
        usage: turnUsage,
        providerUsed,
        modelUsed,
      };

      updateActiveSession((prev) => ({
        ...prev,
        messages: [...prev.messages, assistantMsg],
        totalUsage: mergeUsage(prev.totalUsage, turnUsage),
        checkpoints: checkpointMgrRef.current.getCheckpoints(),
      }));
      for (const touchedPath of snapshots.keys()) {
        await updateIndexedFile(touchedPath, fs);
      }
      await refreshGitStatus();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const errAssistant: ChatMessage = {
        id: `err-${Date.now()}`,
        role: 'assistant',
        content: `Agent Diagnostic: ${msg}`,
        createdAt: Date.now(),
      };
      updateActiveSession((prev) => ({
        ...prev,
        messages: [...prev.messages, errAssistant],
      }));
      setStatusNotice(msg);
    } finally {
      setIsRunning(false);
      abortRef.current = null;
    }
  };

  /**
   * Deterministic offline sandbox walkthrough so users can also verify Plan -> Approve & Run ->
   * Tool Execution -> Diff Hunks -> Checkpoint Restore without needing external API credentials.
   */
  const runOfflineSandboxWalkthrough = async (phase: 'plan' | 'act') => {
    const fs = fsRef.current;
    if (!fs) return;
    setIsRunning(true);
    setStatusNotice(null);

    if (phase === 'plan') {
      const userMsg: ChatMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        content: '/review Harden sanitizeFilename in @src/utils.js against traversal sequences',
        createdAt: Date.now(),
      };
      await toolRunnerRef.current.executeTool(
        'read_file',
        { path: 'src/utils.js' },
        {
          fs,
          settings: { ...settings, executionMode: 'plan' },
          secrets: [],
          snapshots: new Map(),
          diffs: [],
          onTaskEvent: pushTaskEvent,
          requestApproval: requestApprovalModal,
        }
      );

      const plan: AgentPlan = {
        id: `plan-${Date.now()}`,
        summary: 'Harden sanitizeFilename and expand unit tests',
        status: 'awaiting_approval',
        steps: [
          {
            index: 1,
            title: 'Strip leading dots and path traversal sequences in src/utils.js',
            description: 'Prevent ".." segments from surviving filename sanitization.',
            targetFiles: ['src/utils.js'],
            requiresTerminal: false,
          },
          {
            index: 2,
            title: 'Update tests/utils.test.js and execute npm test',
            description: 'Verify updated behavior with Node test runner.',
            targetFiles: ['tests/utils.test.js'],
            requiresTerminal: true,
          },
        ],
      };

      const assistantMsg: ChatMessage = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        content:
          'Analyzed `src/utils.js` and `AGENTS.md` (Plan mode — no files modified yet).\n1. Strip `..` traversal sequences in `src/utils.js`.\n2. Update `tests/utils.test.js` and run `npm test`.',
        createdAt: Date.now(),
        plan,
      };

      updateActiveSession((prev) => ({
        ...prev,
        messages: [...prev.messages, userMsg, assistantMsg],
      }));
      setIsRunning(false);
      return;
    }

    // Act phase
    const snapshots = new Map<string, FileSnapshot>();
    const diffs: FileDiffPatch[] = [];
    const oldUtils = await fs.readFile('src/utils.js');
    const newUtils = `export function formatGreeting(name) {
  const clean = String(name || 'Developer').trim();
  return \`Hello, \${clean}!\`;
}

export function sanitizeFilename(rawName) {
  const normalized = String(rawName).replace(/\\.\\./g, '');
  return normalized.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\\.+/, '');
}
`;

    await toolRunnerRef.current.executeTool(
      'write_file',
      { path: 'src/utils.js', content: newUtils },
      {
        fs,
        settings: { ...settings, executionMode: 'act' },
        secrets: [],
        snapshots,
        diffs,
        onTaskEvent: pushTaskEvent,
        requestApproval: requestApprovalModal,
      }
    );

    const testOut = await toolRunnerRef.current.executeTool(
      'run_terminal',
      { command: 'npm test' },
      {
        fs,
        settings: { ...settings, executionMode: 'act' },
        secrets: [],
        snapshots,
        diffs,
        onTaskEvent: pushTaskEvent,
        requestApproval: requestApprovalModal,
      }
    );

    const msgId = `a-${Date.now()}`;
    let cpId: string | undefined;
    if (snapshots.size > 0) {
      const cp = await checkpointMgrRef.current.createCheckpoint(
        fs,
        `turn-${Date.now()}`,
        msgId,
        'Harden sanitizeFilename',
        Array.from(snapshots.keys()),
        snapshots
      );
      cpId = cp.id;
    }

    if (diffs.length === 0 && oldUtils !== newUtils) {
      diffs.push(createFileDiffPatch('src/utils.js', oldUtils, newUtils));
    }

    const assistantMsg: ChatMessage = {
      id: msgId,
      role: 'assistant',
      content: `Applied hardening to \`src/utils.js\` and ran \`npm test\`.\n\nTerminal output:\n${testOut.output}`,
      createdAt: Date.now(),
      diffs,
      checkpointId: cpId,
    };

    updateActiveSession((prev) => ({
      ...prev,
      messages: [...prev.messages, assistantMsg],
      checkpoints: checkpointMgrRef.current.getCheckpoints(),
    }));
    await updateIndexedFile('src/utils.js', fs);
    setSelectedFilePath('src/utils.js');
    setIsRunning(false);
  };

  const handleHunkDecision = async (
    msgId: string,
    patchPath: string,
    hunkId: string,
    decision: 'accepted' | 'rejected'
  ) => {
    const fs = fsRef.current;
    if (!fs) return;
    let targetPatch: FileDiffPatch | undefined;
    updateActiveSession((prev) => ({
      ...prev,
      messages: prev.messages.map((m) => {
        if (m.id !== msgId || !m.diffs) return m;
        return {
          ...m,
          diffs: m.diffs.map((d) => {
            if (d.path !== patchPath) return d;
            const nextHunks = d.hunks.map((h) => (h.id === hunkId ? { ...h, status: decision } : h));
            targetPatch = { ...d, hunks: nextHunks };
            return targetPatch;
          }),
        };
      }),
    }));
    if (targetPatch) {
      const updatedContent = applySelectedHunks(targetPatch);
      await fs.writeFile(patchPath, updatedContent);
      await updateIndexedFile(patchPath, fs);
    }
  };

  const handleAcceptAllHunks = async (msgId: string, patchPath: string) => {
    const fs = fsRef.current;
    if (!fs) return;
    let targetPatch: FileDiffPatch | undefined;
    updateActiveSession((prev) => ({
      ...prev,
      messages: prev.messages.map((m) => {
        if (m.id !== msgId || !m.diffs) return m;
        return {
          ...m,
          diffs: m.diffs.map((d) => {
            if (d.path !== patchPath) return d;
            const nextHunks = d.hunks.map((h) => ({ ...h, status: 'accepted' as const }));
            targetPatch = { ...d, hunks: nextHunks };
            return targetPatch;
          }),
        };
      }),
    }));
    if (targetPatch) {
      await fs.writeFile(patchPath, applySelectedHunks(targetPatch));
      await updateIndexedFile(patchPath, fs);
    }
  };

  const handleRejectAllHunks = async (msgId: string, patchPath: string) => {
    const fs = fsRef.current;
    if (!fs) return;
    let targetPatch: FileDiffPatch | undefined;
    updateActiveSession((prev) => ({
      ...prev,
      messages: prev.messages.map((m) => {
        if (m.id !== msgId || !m.diffs) return m;
        return {
          ...m,
          diffs: m.diffs.map((d) => {
            if (d.path !== patchPath) return d;
            targetPatch = rejectAllHunks(d);
            return targetPatch;
          }),
        };
      }),
    }));
    if (targetPatch) {
      await fs.writeFile(patchPath, applySelectedHunks(targetPatch));
      await updateIndexedFile(patchPath, fs);
    }
  };

  const handleRestoreToCheckpoint = async (checkpointId: string) => {
    const fs = fsRef.current;
    if (!fs) return;
    const res = await checkpointMgrRef.current.restoreToCheckpoint(fs, checkpointId);
    updateActiveSession((prev) => ({
      ...prev,
      checkpoints: checkpointMgrRef.current.getCheckpoints(),
    }));
    void runProjectScan(true);
    setStatusNotice(
      lang === 'cs'
        ? `Obnoveno ${res.restoredFiles.length} souborů ze snapshotu.`
        : `Restored ${res.restoredFiles.length} file(s) from checkpoint.`
    );
  };

  const handleUndoLast = async () => {
    const fs = fsRef.current;
    if (!fs) return;
    const res = await checkpointMgrRef.current.undoLastTurn(fs);
    updateActiveSession((prev) => ({
      ...prev,
      checkpoints: checkpointMgrRef.current.getCheckpoints(),
    }));
    if (res.restoredFiles.length > 0) {
      void runProjectScan(true);
    }
    setStatusNotice(
      res.restoredFiles.length > 0
        ? `Undo restored: ${res.restoredFiles.join(', ')}`
        : 'No checkpoints available to undo.'
    );
  };

  const handleExportMarkdown = async () => {
    if (!activeSession || !fsRef.current) return;
    const md = chatStoreRef.current.exportSessionToMarkdown(activeSession);
    const savedPath = await chatStoreRef.current.saveExportToProject(fsRef.current, activeSession);
    await navigator.clipboard?.writeText(md).catch(() => {});
    setStatusNotice(`Exported Markdown to ${savedPath} (copied to clipboard)`);
  };

  const handleImageAttach = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setAttachments((prev) => [
        ...prev,
        {
          id: `img-${Date.now()}`,
          type: 'image',
          name: file.name,
          mimeType: file.type,
          dataUrl: String(reader.result),
        },
      ]);
    };
    reader.readAsDataURL(file);
  };

  const toggleVoiceInput = async () => {
    if (isRecording) {
      speechRecRef.current?.stop();
      mediaRecorderRef.current?.stop();
      setIsRecording(false);
      return;
    }

    if (settings.stt.mode === 'native') {
      const Ctor =
        (window as unknown as { SpeechRecognition?: new () => WebSpeechRec }).SpeechRecognition ||
        (window as unknown as { webkitSpeechRecognition?: new () => WebSpeechRec }).webkitSpeechRecognition;
      if (Ctor) {
        const rec = new Ctor();
        rec.lang = lang === 'cs' ? 'cs-CZ' : 'en-US';
        rec.interimResults = false;
        rec.maxAlternatives = 1;
        rec.onresult = (ev) => {
          const text = ev.results[0]?.[0]?.transcript ?? '';
          setPromptInput((prev) => `${prev} ${text}`.trim());
        };
        rec.onerror = () => setIsRecording(false);
        rec.onend = () => setIsRecording(false);
        speechRecRef.current = rec;
        setIsRecording(true);
        rec.start();
        return;
      }
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const chunks: BlobPart[] = [];
      const rec = new MediaRecorder(stream);
      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };
      rec.onstop = async () => {
        stream.getTracks().forEach((tr) => tr.stop());
        const blob = new Blob(chunks, { type: 'audio/webm' });
        const reader = new FileReader();
        reader.onload = async () => {
          const resp = await fetch('/api/stt/transcribe', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ audioBase64: String(reader.result), mimeType: 'audio/webm', language: lang }),
          });
          const data = (await resp.json()) as { text?: string; error?: string };
          if (data.text) setPromptInput((prev) => `${prev} ${data.text}`.trim());
          if (data.error) setStatusNotice(data.error);
        };
        reader.readAsDataURL(blob);
      };
      mediaRecorderRef.current = rec;
      setIsRecording(true);
      rec.start();
      setTimeout(() => {
        if (rec.state === 'recording') {
          rec.stop();
          setIsRecording(false);
        }
      }, 60_000);
    } catch {
      setStatusNotice('Microphone access unavailable in this browser session.');
    }
  };

  return (
    <div className="max-w-[1440px] mx-auto px-4 lg:px-6 py-4 space-y-3">
      {/* Workspace Toolbar (Mode, Permission, Max Steps, Undo, Export) */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/70">
        <div className="flex flex-wrap items-center gap-3">
          {/* Segmented Plan vs Act */}
          <div className="inline-flex items-center p-0.5 rounded-md bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => onUpdateSettings({ ...settings, executionMode: 'plan' })}
              className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                settings.executionMode === 'plan'
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {t(lang, 'planMode')}
            </button>
            <button
              type="button"
              onClick={() => onUpdateSettings({ ...settings, executionMode: 'act' })}
              className={`px-3 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                settings.executionMode === 'act'
                  ? 'bg-sky-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {t(lang, 'actMode')}
            </button>
          </div>

          <select
            aria-label="Permission Mode"
            value={settings.permissionMode}
            onChange={(e) => onUpdateSettings({ ...settings, permissionMode: e.target.value as PermissionMode })}
            className="px-2.5 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200"
          >
            <option value="ask">{t(lang, 'permissionAsk')}</option>
            <option value="auto-edit">{t(lang, 'permissionAutoEdit')}</option>
            <option value="full-auto">{t(lang, 'permissionFullAuto')}</option>
          </select>

          <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
            <span>{t(lang, 'maxStepsLabel')}</span>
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
              className="w-14 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 font-mono text-xs tabular-nums text-slate-900 dark:text-slate-100"
            />
          </label>

          {/* Free & Open-Weight Smart Model & Adaptive Gateway Picker */}
          <select
            aria-label="Free & Open-Weight AI Model Selector"
            value={
              FREE_OPEN_MODELS.find(
                (m) =>
                  m.providerId === settings.activeProvider &&
                  m.modelId === settings.providers[settings.activeProvider]?.modelId
              )?.id ?? 'gemini-4-hydrogen'
            }
            onChange={(e) => {
              const spec = FREE_OPEN_MODELS.find((m) => m.id === e.target.value);
              if (!spec) return;
              const nextSettings = applyModelSelection(settings, spec);
              onUpdateSettings(nextSettings);
              setStatusNotice(
                spec.tier === 'server_ready'
                  ? `Model switched to ${spec.modelId} (Live Server Gemini Gateway ready).`
                  : `Model switched to ${spec.modelId} (${spec.providerId}). Adaptive Multi-Gateway will auto-failover to Server Gemini if the external/local endpoint is unreachable.`
              );
            }}
            className="max-w-[260px] px-2.5 py-1.5 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200 truncate"
          >
            <optgroup label="Live Server Gateway (Ready Now)">
              {FREE_OPEN_MODELS.filter((m) => m.tier === 'server_ready').map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </optgroup>
            <optgroup label="Free & Open-Weight Cloud (Qwen3, Kimi K3 Code, DeepSeek)">
              {FREE_OPEN_MODELS.filter((m) => m.tier === 'free_cloud').map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </optgroup>
            <optgroup label="Local Open-Weight (Ollama / Termux 127.0.0.1)">
              {FREE_OPEN_MODELS.filter((m) => m.tier === 'local_open_weight').map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </optgroup>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(() => {
            void gatewayVersion;
            const node = gatewayRef.current.getNodeHealth(settings.activeProvider);
            return (
              <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums mr-1">
                Gateway: {node.state} · {node.score}/100
              </span>
            );
          })()}
          <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums mr-2">
            {activeSession.totalUsage.totalTokens} tok · ${activeSession.totalUsage.estimatedCostUsd.toFixed(4)}
          </span>
          <button
            type="button"
            onClick={handleUndoLast}
            disabled={activeSession.checkpoints.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            {t(lang, 'undoLastTurn')}
          </button>
          <button
            type="button"
            onClick={handleExportMarkdown}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            {t(lang, 'exportMarkdown')}
          </button>
        </div>
      </div>

      {statusNotice && (
        <div className="px-4 py-2 rounded-lg border border-sky-500/30 bg-sky-500/10 text-xs text-sky-700 dark:text-sky-300 flex items-center justify-between gap-3">
          <span>{statusNotice}</span>
          <button type="button" onClick={() => setStatusNotice(null)} className="text-xs underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Main 3-Column IDE Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 min-h-[680px]">
        {/* Left Sidebar: Project Explorer & Chats */}
        <aside className="lg:col-span-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 flex flex-col overflow-hidden">
          <div className="flex border-b border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setLeftTab('files')}
              className={`flex-1 py-2.5 text-xs font-semibold border-b-2 transition-colors ${
                leftTab === 'files'
                  ? 'border-sky-500 text-sky-600 dark:text-sky-400'
                  : 'border-transparent text-slate-500 dark:text-slate-400'
              }`}
            >
              Files
            </button>
            <button
              type="button"
              onClick={() => setLeftTab('symbols')}
              className={`flex-1 py-2.5 text-xs font-semibold border-b-2 transition-colors ${
                leftTab === 'symbols'
                  ? 'border-sky-500 text-sky-600 dark:text-sky-400'
                  : 'border-transparent text-slate-500 dark:text-slate-400'
              }`}
            >
              Symbols ({indexStats.exportedSymbolCount})
            </button>
            <button
              type="button"
              onClick={() => setLeftTab('chats')}
              className={`flex-1 py-2.5 text-xs font-semibold border-b-2 transition-colors ${
                leftTab === 'chats'
                  ? 'border-sky-500 text-sky-600 dark:text-sky-400'
                  : 'border-transparent text-slate-500 dark:text-slate-400'
              }`}
            >
              Chats ({sessions.length})
            </button>
          </div>

          {leftTab === 'files' ? (
            <div className="flex-1 flex flex-col overflow-hidden">
              <div
                data-testid="project-index-bar"
                className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 flex items-center justify-between gap-2 text-[11px]"
              >
                <span className="text-slate-600 dark:text-slate-300 tabular-nums truncate">
                  Index: {indexStats.fileCount} files · {indexStats.exportedSymbolCount} exported
                </span>
                <button
                  type="button"
                  onClick={() => void runProjectScan(true)}
                  className="px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-sky-500 transition-colors whitespace-nowrap shrink-0"
                >
                  Re-index
                </button>
              </div>
              <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70">
              {fileList.map((filePath) => {
                const isProtected = filePath.startsWith('.git/') || filePath.startsWith('node_modules/');
                const isSelected = selectedFilePath === filePath;
                return (
                  <button
                    key={filePath}
                    type="button"
                    onClick={() => setSelectedFilePath(filePath)}
                    className={`w-full text-left px-3 py-2 flex items-center justify-between gap-2 text-xs transition-colors ${
                      isSelected
                        ? 'bg-sky-500/10 text-sky-700 dark:text-sky-300 font-medium'
                        : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      {isProtected ? (
                        <Lock className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                      ) : filePath.includes('/') ? (
                        <Folder className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      ) : (
                        <FileText className="w-3.5 h-3.5 text-sky-500 shrink-0" />
                      )}
                      <span className="font-mono truncate">{filePath}</span>
                    </span>
                    {isProtected && (
                      <span className="text-[10px] text-amber-600 dark:text-amber-400 shrink-0">isolated</span>
                    )}
                  </button>
                );
              })}
              </div>
            </div>
          ) : leftTab === 'symbols' ? (
            <div data-testid="symbols-memory-store" className="flex-1 flex flex-col overflow-hidden">
              <div className="p-2.5 border-b border-slate-200 dark:border-slate-800 space-y-2">
                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                  <span className="tabular-nums">
                    Buffer: {Math.max(1, Math.round(indexStats.bufferBytes / 1024))} KB · {indexStats.exportedSymbolCount}/{indexStats.symbolCount} exported
                  </span>
                  <button
                    type="button"
                    onClick={() => void runProjectScan(true)}
                    className="px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-sky-500"
                  >
                    Re-index
                  </button>
                </div>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                  <input
                    type="text"
                    aria-label="Filter indexed symbols"
                    value={symbolFilter}
                    onChange={(e) => setSymbolFilter(e.target.value)}
                    placeholder="Filter exported functions/classes..."
                    className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                  />
                </div>
              </div>
              <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70">
                {indexSnapshot.files
                  .flatMap((entry) => entry.symbols)
                  .filter((sym) => {
                    const q = symbolFilter.trim().toLowerCase();
                    if (!q) return true;
                    const qualified = sym.parentSymbol ? `${sym.parentSymbol}.${sym.name}` : sym.name;
                    return (
                      sym.name.toLowerCase().includes(q) ||
                      qualified.toLowerCase().includes(q) ||
                      sym.filePath.toLowerCase().includes(q) ||
                      sym.kind.toLowerCase().includes(q) ||
                      (sym.jsdoc?.toLowerCase().includes(q) ?? false)
                    );
                  })
                  .map((sym) => {
                    const displayName =
                      sym.parentSymbol && sym.kind === 'method'
                        ? `${sym.parentSymbol}.${sym.name}`
                        : sym.name;
                    return (
                    <div
                      key={`${sym.filePath}:${sym.line}:${sym.kind}:${sym.name}`}
                      className="px-3 py-2 flex items-center justify-between gap-2 text-xs hover:bg-slate-50 dark:hover:bg-slate-800/40"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedFilePath(sym.filePath);
                          const targetLine = sym.line;
                          const content = filesMap[sym.filePath] ?? '';
                          requestAnimationFrame(() => {
                            const editorEl = editorTextareaRef.current;
                            if (!editorEl) return;
                            const fileLines = content.split('\n');
                            let offset = 0;
                            for (let li = 0; li < Math.min(targetLine - 1, fileLines.length); li++) {
                              offset += fileLines[li].length + 1;
                            }
                            const lineLen = fileLines[targetLine - 1]?.length ?? 0;
                            editorEl.focus();
                            editorEl.setSelectionRange(offset, offset + lineLen);
                            const approxScroll = Math.max(0, (targetLine - 4) * 18);
                            editorEl.scrollTop = approxScroll;
                          });
                        }}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <Braces className="w-3.5 h-3.5 text-sky-500 shrink-0" />
                          <span className="font-mono font-semibold text-slate-900 dark:text-slate-100 truncate">
                            {displayName}
                          </span>
                          {sym.exported && (
                            <span className="text-[10px] font-medium text-emerald-600 dark:text-emerald-400 shrink-0">
                              export
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[10px] text-slate-500 dark:text-slate-400 truncate pl-5">
                          {sym.kind} · {sym.filePath}:{sym.line}
                        </div>
                        {sym.jsdoc && (
                          <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate pl-5">
                            {sym.jsdoc}
                          </div>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPromptInput((prev) => `${prev ? `${prev} ` : ''}@${displayName} `);
                          requestAnimationFrame(() => promptTextareaRef.current?.focus());
                        }}
                        className="px-2 py-0.5 text-[10px] font-mono rounded border border-slate-300 dark:border-slate-700 text-sky-600 dark:text-sky-400 hover:border-sky-500 shrink-0"
                      >
                        + @sym
                      </button>
                    </div>
                  );
                  })}
              </div>
            </div>
          ) : (
            <div className="flex-1 flex flex-col overflow-hidden">
              <div className="p-2.5 border-b border-slate-200 dark:border-slate-800 space-y-2">
                <button
                  type="button"
                  onClick={() => {
                    const created = chatStoreRef.current.createSession(
                      '/sdcard/Projects/mobile-api-starter',
                      `Session ${sessions.length + 1}`
                    );
                    setSessions((prev) => [created, ...prev]);
                    setActiveSessionId(created.id);
                  }}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-sky-600 text-white hover:bg-sky-500"
                >
                  <Plus className="w-3.5 h-3.5" />
                  {t(lang, 'newChat')}
                </button>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                  <input
                    type="text"
                    value={chatSearch}
                    onChange={(e) => setChatSearch(e.target.value)}
                    placeholder={t(lang, 'searchChats')}
                    className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                  />
                </div>
              </div>
              <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                {filteredSessions.map((sess) => (
                  <div
                    key={sess.id}
                    className={`p-2.5 flex items-center justify-between gap-2 text-xs ${
                      sess.id === activeSession.id ? 'bg-sky-500/10' : ''
                    }`}
                  >
                    {renamingId === sess.id ? (
                      <input
                        type="text"
                        value={renameDraft}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onBlur={() => {
                          if (renameDraft.trim()) {
                            chatStoreRef.current.renameSession(sess.id, renameDraft);
                            setSessions((prev) =>
                              prev.map((x) => (x.id === sess.id ? { ...x, title: renameDraft.trim() } : x))
                            );
                          }
                          setRenamingId(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                        }}
                        autoFocus
                        className="flex-1 px-2 py-1 rounded border border-sky-500 bg-white dark:bg-slate-950 text-xs"
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => setActiveSessionId(sess.id)}
                        className="flex-1 text-left truncate font-medium text-slate-800 dark:text-slate-200"
                      >
                        {sess.title}
                      </button>
                    )}
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        aria-label={`Rename ${sess.title}`}
                        onClick={() => {
                          setRenamingId(sess.id);
                          setRenameDraft(sess.title);
                        }}
                        className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                      >
                        <Pencil className="w-3 h-3" />
                      </button>
                      {sessions.length > 1 && (
                        <button
                          type="button"
                          aria-label={`Delete ${sess.title}`}
                          onClick={() => {
                            chatStoreRef.current.deleteSession(sess.id);
                            setSessions((prev) => {
                              const next = prev.filter((x) => x.id !== sess.id);
                              if (activeSession.id === sess.id && next[0]) setActiveSessionId(next[0].id);
                              return next;
                            });
                          }}
                          className="p-1 text-slate-400 hover:text-rose-500"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </aside>

        {/* Center Column: Acode File Editor & Checkpoints */}
        <section className="lg:col-span-4 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 flex flex-col overflow-hidden">
          <div className="px-3.5 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 bg-slate-50 dark:bg-slate-900">
            <div className="min-w-0">
              <div className="font-mono text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                {selectedFilePath}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                {t(lang, 'agentsMdLoaded')}
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => handleSelectionAction('explain')}
                className="px-2 py-1 text-[11px] font-medium rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                {t(lang, 'explainCode')}
              </button>
              <button
                type="button"
                onClick={() => handleSelectionAction('fix')}
                className="px-2 py-1 text-[11px] font-medium rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                {t(lang, 'fixCode')}
              </button>
              <button
                type="button"
                onClick={() => handleSelectionAction('comment')}
                className="px-2 py-1 text-[11px] font-medium rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                {t(lang, 'commentCode')}
              </button>
            </div>
          </div>

          <textarea
            ref={editorTextareaRef}
            aria-label={`Code editor for ${selectedFilePath}`}
            value={filesMap[selectedFilePath] ?? ''}
            onChange={(e) => handleEditorChange(e.target.value)}
            readOnly={selectedFilePath.startsWith('.git/') || selectedFilePath.startsWith('node_modules/')}
            spellCheck={false}
            className="flex-1 w-full p-3.5 font-mono text-xs leading-relaxed bg-slate-50 dark:bg-[#080C14] text-slate-800 dark:text-slate-200 focus:outline-none resize-none min-h-[250px]"
          />

          {/* Lower Center Tab Bar: Checkpoints vs Git Manager */}
          <div className="border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/90 flex flex-col">
            <div className="flex items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 px-3">
              <div className="flex items-center gap-3 shrink-0">
                <button
                  type="button"
                  onClick={() => setCenterBottomTab('checkpoints')}
                  className={`py-2 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                    centerBottomTab === 'checkpoints'
                      ? 'border-sky-500 text-sky-600 dark:text-sky-400'
                      : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  Checkpoints ({activeSession.checkpoints.length})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCenterBottomTab('git');
                    void refreshGitStatus();
                  }}
                  className={`py-2 text-xs font-semibold border-b-2 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
                    centerBottomTab === 'git'
                      ? 'border-sky-500 text-sky-600 dark:text-sky-400'
                      : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  <GitBranch className="w-3.5 h-3.5 shrink-0" />
                  <span>Git Manager</span>
                </button>
              </div>
              <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums truncate min-w-0 text-right">
                {gitStatus?.branch ?? fsRef.current.getCurrentBranch()} ·{' '}
                {gitStatus?.clean
                  ? 'clean'
                  : `${(gitStatus?.modified.length ?? 0) + (gitStatus?.untracked.length ?? 0) + (gitStatus?.staged.length ?? 0)} changed`}
              </span>
            </div>

            {centerBottomTab === 'checkpoints' ? (
              <div className="p-3 space-y-2 max-h-[210px] overflow-y-auto">
                {activeSession.checkpoints.length === 0 ? (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    No file edits recorded yet. Snapshots appear automatically after each agent edit turn.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {activeSession.checkpoints.map((cp) => (
                      <div
                        key={cp.id}
                        className="flex items-center justify-between gap-2 text-xs px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950"
                      >
                        <span className="truncate text-slate-700 dark:text-slate-300">
                          {cp.label} · {cp.files.length} file(s)
                        </span>
                        <button
                          type="button"
                          onClick={() => handleRestoreToCheckpoint(cp.id)}
                          className="px-2 py-0.5 text-[11px] font-medium rounded border border-sky-500/40 text-sky-600 dark:text-sky-400 hover:bg-sky-500/10 whitespace-nowrap shrink-0"
                        >
                          {t(lang, 'restoreToHere')}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="p-3 space-y-2.5 max-h-[340px] overflow-y-auto">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={async () => {
                      if (!fsRef.current) return;
                      const st = await gitManagerRef.current.checkStatus(fsRef.current);
                      setGitStatus(st);
                      const diff = await gitManagerRef.current.getDiff(fsRef.current);
                      setGitDiffPreview(diff);
                      setGitFeedback(
                        st.clean
                          ? `Branch "${st.branch}" working tree clean.`
                          : `Branch "${st.branch}": ${st.modified.length} modified, ${st.untracked.length} untracked.`
                      );
                    }}
                    className="px-2.5 py-1 text-[11px] font-medium rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 hover:border-sky-500"
                  >
                    Check Status
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!fsRef.current) return;
                      try {
                        const prop = await gitManagerRef.current.proposeCommit(
                          fsRef.current,
                          promptInput || activeSession.title
                        );
                        setGitProposal(prop);
                        setGitCommitDraft(prop.fullMessage);
                        setGitFeedback(
                          prop.readyToCommit
                            ? `Proposed commit message for ${prop.files.length} changed file(s). Review before committing.`
                            : 'Working tree is clean — edit a file before proposing a commit.'
                        );
                      } catch (err) {
                        setGitFeedback(err instanceof Error ? err.message : 'Failed to propose commit');
                      }
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded border border-sky-500/40 text-sky-700 dark:text-sky-300 bg-white dark:bg-slate-950 hover:bg-sky-500/10"
                  >
                    <GitCommitHorizontal className="w-3 h-3" />
                    Propose Commit
                  </button>
                </div>

                {/* Create Task Branch */}
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    aria-label="New git branch name"
                    value={gitBranchInput}
                    onChange={(e) => setGitBranchInput(e.target.value)}
                    placeholder="feat/task-branch"
                    className="flex-1 px-2.5 py-1 text-xs font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      if (!fsRef.current) return;
                      try {
                        const res = await gitManagerRef.current.createBranch(fsRef.current, gitBranchInput);
                        setGitBranchInput('');
                        await refreshGitStatus();
                        setGitFeedback(res.output);
                      } catch (err) {
                        setGitFeedback(err instanceof Error ? err.message : 'Branch creation failed');
                      }
                    }}
                    className="px-2.5 py-1 text-[11px] font-semibold rounded bg-slate-800 dark:bg-slate-700 text-white hover:bg-slate-700 dark:hover:bg-slate-600 whitespace-nowrap"
                  >
                    Create Branch
                  </button>
                </div>

                {gitFeedback && (
                  <div className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-[11px] text-slate-700 dark:text-slate-300">
                    {gitFeedback}
                  </div>
                )}

                {gitStatus && !gitStatus.clean && (
                  <div className="text-[11px] font-mono text-slate-600 dark:text-slate-400 space-y-0.5">
                    {gitStatus.modified.map((f) => (
                      <div key={`m-${f}`}>M {f}</div>
                    ))}
                    {gitStatus.untracked.map((f) => (
                      <div key={`u-${f}`}>? {f}</div>
                    ))}
                  </div>
                )}

                {gitDiffPreview && (
                  <pre className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950 text-[10px] font-mono text-slate-600 dark:text-slate-400 overflow-x-auto max-h-20">
                    {gitDiffPreview}
                  </pre>
                )}

                {/* Proposed Commit Review & Finalize */}
                {gitProposal && gitProposal.readyToCommit && (
                  <div className="space-y-1.5 pt-1 border-t border-slate-200 dark:border-slate-800">
                    <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                      Review Proposed Commit Message ({gitProposal.files.length} file(s))
                    </div>
                    <textarea
                      aria-label="Proposed commit message"
                      value={gitCommitDraft}
                      onChange={(e) => setGitCommitDraft(e.target.value)}
                      rows={3}
                      className="w-full px-2.5 py-1.5 text-[11px] font-mono rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 resize-none"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] text-slate-500">
                        Branch: {fsRef.current.getCurrentBranch()}
                      </span>
                      <button
                        type="button"
                        disabled={!gitCommitDraft.trim()}
                        onClick={async () => {
                          if (!fsRef.current) return;
                          try {
                            const out = await gitManagerRef.current.commitChanges(fsRef.current, gitCommitDraft);
                            setGitCommitDraft('');
                            setGitProposal(null);
                            setGitDiffPreview('');
                            await refreshGitStatus();
                            setGitFeedback(`Committed: ${out.output}`);
                          } catch (err) {
                            setGitFeedback(err instanceof Error ? err.message : 'Commit failed');
                          }
                        }}
                        className="px-3 py-1 text-[11px] font-semibold rounded bg-emerald-600 text-white hover:bg-emerald-500 disabled:opacity-40"
                      >
                        Finalize Commit
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>

        {/* Right Column: Autonomous Agent Panel */}
        <section className="lg:col-span-5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 flex flex-col overflow-hidden">
          {/* Injected System Prompt Context Bar (AGENTS.md + Directory Tree) */}
          <div className="px-3.5 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 flex items-center justify-between gap-2">
            <div className="min-w-0 flex items-center gap-2 text-[11px]">
              <span
                data-testid="agents-context-status"
                className="font-mono font-medium text-slate-700 dark:text-slate-200 truncate"
              >
                {scannedContext?.agentsMd.found
                  ? `${scannedContext.agentsMd.path} (${scannedContext.agentsMd.constraints.length} constraints)`
                  : 'No AGENTS.md'}
              </span>
              <span className="text-slate-400">·</span>
              <span className="text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap">
                {scannedContext?.directoryTree.fileCount ?? fileList.length} files /{' '}
                {scannedContext?.directoryTree.dirCount ?? 0} dirs
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShowSystemPromptDrawer((v) => !v)}
              className="px-2 py-0.5 text-[11px] font-medium rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-200 hover:border-sky-500 whitespace-nowrap shrink-0"
            >
              {showSystemPromptDrawer ? 'Hide System Prompt' : 'Inspect System Prompt'}
            </button>
          </div>

          {showSystemPromptDrawer && scannedContext && (
            <div
              data-testid="system-prompt-inspector"
              className="shrink-0 px-3.5 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-950/90 max-h-[220px] overflow-y-auto space-y-2"
            >
              <div className="text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                Active System Prompt Injection (sent before every AI interaction)
              </div>
              <pre className="p-2 rounded border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 font-mono text-[10.5px] leading-relaxed text-slate-700 dark:text-slate-300 whitespace-pre-wrap">
                {buildProjectSystemPromptInjection(scannedContext)}
              </pre>
            </div>
          )}

          {/* Live Task Checklist */}
          {activeSession.tasks.length > 0 && (
            <div className="shrink-0 px-3.5 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 max-h-[120px] overflow-y-auto space-y-1">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                <ListChecks className="w-3.5 h-3.5 text-sky-500" />
                <span>{t(lang, 'taskListTitle')}</span>
              </div>
              {activeSession.tasks.slice(-6).map((task) => (
                <div key={task.id} className="flex items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300">
                  <span className="truncate font-mono">
                    [{task.kind}] {task.label}
                  </span>
                  <span className="shrink-0 font-medium capitalize">{task.status}</span>
                </div>
              ))}
            </div>
          )}

          {/* Chat Messages */}
          <div ref={messagesScrollRef} className="flex-1 min-h-0 overflow-y-auto p-3.5 space-y-3 max-h-[480px]">
            {activeSession.messages.length === 0 ? (
              <div className="py-10 px-4 text-center space-y-4">
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
                  {t(lang, 'emptyChatHint')}
                </p>
                <div className="flex flex-wrap justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => runOfflineSandboxWalkthrough('plan')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md bg-sky-600 text-white hover:bg-sky-500 transition-colors"
                  >
                    <Play className="w-3.5 h-3.5" />
                    {lang === 'cs' ? 'Ukázkový Plan -> Act průchod' : 'Run Guided Plan -> Act Walkthrough'}
                  </button>
                </div>
              </div>
            ) : (
              activeSession.messages.map((msg) => (
                <div
                  key={msg.id}
                  className={`p-3 rounded-lg border text-xs leading-relaxed ${
                    msg.role === 'user'
                      ? 'border-sky-500/30 bg-sky-500/5 text-slate-900 dark:text-slate-100'
                      : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                    <span className="font-semibold uppercase">{msg.role}</span>
                    {msg.modelUsed && (
                      <span className="font-mono">
                        {msg.providerUsed} / {msg.modelUsed}
                      </span>
                    )}
                  </div>

                  <div className="whitespace-pre-wrap">{msg.content}</div>

                  {msg.attachments && msg.attachments.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {msg.attachments.map((att) =>
                        att.dataUrl ? (
                          <img
                            key={att.id}
                            src={att.dataUrl}
                            alt={att.name}
                            referrerPolicy="no-referrer"
                            className="h-16 w-16 object-cover rounded border border-slate-300 dark:border-slate-700"
                          />
                        ) : null
                      )}
                    </div>
                  )}

                  {msg.plan && msg.plan.status === 'awaiting_approval' && (
                    <div className="mt-3 p-3 rounded-md border border-sky-500/30 bg-white dark:bg-slate-900 space-y-2.5">
                      <div className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                        <CheckSquare className="w-3.5 h-3.5 text-sky-500" />
                        <span>{msg.plan.summary}</span>
                      </div>
                      <ol className="list-decimal list-inside space-y-1 text-slate-600 dark:text-slate-300">
                        {msg.plan.steps.map((s) => (
                          <li key={s.index}>{s.title}</li>
                        ))}
                      </ol>
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            updateActiveSession((prev) => ({
                              ...prev,
                              messages: prev.messages.map((m) =>
                                m.id === msg.id && m.plan ? { ...m, plan: { ...m.plan, status: 'approved' } } : m
                              ),
                            }));
                            onUpdateSettings({ ...settings, executionMode: 'act' });
                            if (msg.id.startsWith('a-') && msg.content.includes('Plan mode — no files modified yet')) {
                              void runOfflineSandboxWalkthrough('act');
                            } else {
                              void executeAgentTurn(
                                `Execute the approved plan:\n${msg.plan!.steps.map((s) => `${s.index}. ${s.title}`).join('\n')}`,
                                'act'
                              );
                            }
                          }}
                          className="px-3 py-1.5 text-xs font-semibold rounded bg-sky-600 text-white hover:bg-sky-500"
                        >
                          {t(lang, 'approveAndRun')}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            updateActiveSession((prev) => ({
                              ...prev,
                              messages: prev.messages.map((m) =>
                                m.id === msg.id && m.plan ? { ...m, plan: { ...m.plan, status: 'cancelled' } } : m
                              ),
                            }))
                          }
                          className="px-3 py-1.5 text-xs font-medium rounded border border-slate-300 dark:border-slate-700"
                        >
                          {t(lang, 'cancelPlan')}
                        </button>
                      </div>
                    </div>
                  )}

                  {msg.diffs &&
                    msg.diffs.map((patch) => (
                      <DiffViewer
                        key={patch.path}
                        patch={patch}
                        language={lang}
                        onHunkDecision={(p, hunkId, decision) => handleHunkDecision(msg.id, p, hunkId, decision)}
                        onAcceptAll={(p) => handleAcceptAllHunks(msg.id, p)}
                        onRejectAll={(p) => handleRejectAllHunks(msg.id, p)}
                      />
                    ))}

                  {msg.checkpointId && (
                    <div className="mt-2 pt-2 border-t border-slate-200 dark:border-slate-800 flex justify-end">
                      <button
                        type="button"
                        onClick={() => handleRestoreToCheckpoint(msg.checkpointId!)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <RotateCcw className="w-3 h-3" />
                        {t(lang, 'restoreToHere')}
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}

            {maxStepsHit && (
              <div className="p-3 rounded-lg border border-amber-500/40 bg-amber-500/10 text-xs flex items-center justify-between gap-2">
                <span>{t(lang, 'maxStepsReached')}</span>
                <button
                  type="button"
                  onClick={() => {
                    onUpdateSettings({ ...settings, maxSteps: Math.min(25, settings.maxSteps + 10) });
                    void executeAgentTurn('Continue from the previous step and finish verification.');
                  }}
                  className="px-2.5 py-1 rounded bg-amber-600 text-white font-medium whitespace-nowrap shrink-0"
                >
                  {t(lang, 'continueSteps')}
                </button>
              </div>
            )}
          </div>

          {/* Prompt Composer */}
          <div className="p-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/70 space-y-2 relative">
            {/* Quick-start templates */}
            <div className="flex flex-wrap gap-1.5">
              {QUICK_START_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => setPromptInput(tpl.prompt)}
                  className="px-2 py-1 text-[11px] rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 hover:border-sky-500 transition-colors"
                >
                  {lang === 'cs' ? tpl.titleCs : tpl.title}
                </button>
              ))}
            </div>

            {autocompleteItems && (
              <div
                data-testid="prompt-autocomplete"
                className="absolute bottom-full left-3 right-3 mb-1 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 shadow-lg divide-y divide-slate-100 dark:divide-slate-800 z-20 max-h-56 overflow-y-auto"
              >
                {autocompleteItems.items.map((item, idx) => (
                  <button
                    key={`${item.value}-${item.detail ?? ''}`}
                    type="button"
                    onClick={() => pickAutocomplete(item.value)}
                    className={`w-full text-left px-3 py-1.5 text-xs font-mono text-slate-800 dark:text-slate-200 flex items-center justify-between gap-2 ${
                      idx === activeAutocompleteIndex ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300' : 'hover:bg-sky-500/10'
                    }`}
                  >
                    <span className="truncate font-semibold">{item.label}</span>
                    {item.detail && (
                      <span className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                        {item.detail}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}

            <textarea
              ref={promptTextareaRef}
              aria-label="Agent Prompt Input"
              value={promptInput}
              onChange={(e) => handlePromptChange(e.target.value, e.target.selectionStart)}
              onKeyDown={(e) => {
                if (autocompleteItems && autocompleteItems.items.length > 0) {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setActiveAutocompleteIndex((prev) => (prev + 1) % autocompleteItems.items.length);
                    return;
                  }
                  if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setActiveAutocompleteIndex(
                      (prev) => (prev - 1 + autocompleteItems.items.length) % autocompleteItems.items.length
                    );
                    return;
                  }
                  if (e.key === 'Tab' || (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.shiftKey)) {
                    e.preventDefault();
                    const picked = autocompleteItems.items[activeAutocompleteIndex];
                    if (picked) pickAutocomplete(picked.value);
                    return;
                  }
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    setAutocompleteItems(null);
                    return;
                  }
                }
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  void executeAgentTurn(promptInput);
                }
              }}
              placeholder={t(lang, 'placeholderInput')}
              rows={3}
              className="w-full px-3 py-2 text-xs rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-sky-500 resize-none"
            />

            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={handleImageAttach}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  aria-label={t(lang, 'attachImage')}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <ImagePlus className="w-3.5 h-3.5" />
                  <span>{attachments.length > 0 ? `(${attachments.length})` : 'Image'}</span>
                </button>
                <button
                  type="button"
                  onClick={toggleVoiceInput}
                  aria-label={t(lang, 'voiceInput')}
                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded border transition-colors ${
                    isRecording
                      ? 'border-rose-500 bg-rose-500/10 text-rose-500'
                      : 'border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {isRecording ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                  <span>{isRecording ? 'Stop' : 'Voice'}</span>
                </button>
              </div>

              {isRunning ? (
                <button
                  type="button"
                  onClick={() => abortRef.current?.abort()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-md bg-rose-600 text-white hover:bg-rose-500"
                >
                  <Square className="w-3 h-3" />
                  {t(lang, 'stopAgent')}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => executeAgentTurn(promptInput)}
                  disabled={!promptInput.trim()}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold rounded-md bg-sky-600 text-white hover:bg-sky-500 disabled:opacity-40"
                >
                  <Send className="w-3.5 h-3.5" />
                  {t(lang, 'sendPrompt')}
                </button>
              )}
            </div>
          </div>
        </section>
      </div>

      {/* Approval Confirmation Modal */}
      {pendingApproval && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
        >
          <div className="max-w-lg w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-5 space-y-4">
            <div className="flex items-start gap-3">
              <ShieldAlert
                className={`w-5 h-5 shrink-0 mt-0.5 ${
                  pendingApproval.isDestructive ? 'text-rose-500' : 'text-amber-500'
                }`}
              />
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  {pendingApproval.title}
                </h3>
                <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">{pendingApproval.description}</p>
              </div>
            </div>

            <div className="px-3 py-2 rounded bg-slate-100 dark:bg-slate-950 font-mono text-xs text-slate-800 dark:text-slate-200 break-all">
              {pendingApproval.commandOrPath}
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => pendingApproval.resolve(false)}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-700"
              >
                {t(lang, 'rejectAction')}
              </button>
              <button
                type="button"
                onClick={() => pendingApproval.resolve(true)}
                className={`px-4 py-2 text-xs font-semibold rounded-lg text-white ${
                  pendingApproval.isDestructive ? 'bg-rose-600 hover:bg-rose-500' : 'bg-sky-600 hover:bg-sky-500'
                }`}
              >
                {t(lang, 'approveAction')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
