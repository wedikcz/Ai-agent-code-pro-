import type {
  AgentPlan,
  AgentSettings,
  ApprovalRequest,
  ChatAttachment,
  ChatMessage,
  ChatSession,
  FileDiffPatch,
  FileSnapshot,
  FileSystemAdapter,
  TaskChecklistItem,
  TokenUsage,
  ToolCallRecord,
} from '../types';
import {
  buildMentionContextBlock,
  mergeUsage,
  resolveSlashCommand,
  summarizeConversationIfNeeded,
} from './contextManager';
import {
  buildProjectSystemPromptInjection,
  scanProjectContext,
  type ScannedProjectContext,
} from './projectContextScanner';
import { AGENT_TOOLS, READ_ONLY_TOOL_NAMES, ToolRunner } from './toolRunner';
import { ProviderManager } from '../providers/providerManager';
import { AuthManager } from '../providers/authManager';
import { CheckpointManager } from '../storage/checkpointManager';
import { redactSecrets } from '../security/sandboxGuard';
import { ProjectIndexer } from './projectIndexer';

export interface AgentRunCallbacks {
  onMessageUpdate: (msg: ChatMessage) => void;
  onTaskEvent: (item: TaskChecklistItem) => void;
  requestApproval: (req: Omit<ApprovalRequest, 'id' | 'resolve'>) => Promise<boolean>;
}

export interface AgentRunResult {
  assistantMessage: ChatMessage;
  reachedMaxSteps: boolean;
  stepsExecuted: number;
  summarizedHistory: boolean;
}

export class AgentLoopEngine {
  private toolRunner = new ToolRunner();
  private providerManager: ProviderManager;
  private authManager: AuthManager;
  private projectIndexer: ProjectIndexer;

  constructor(
    providerManager?: ProviderManager,
    authManager?: AuthManager,
    projectIndexer?: ProjectIndexer
  ) {
    this.authManager = authManager ?? new AuthManager();
    this.providerManager = providerManager ?? new ProviderManager(this.authManager);
    this.projectIndexer = projectIndexer ?? new ProjectIndexer();
  }

  getProjectIndexer(): ProjectIndexer {
    return this.projectIndexer;
  }

  async runTurn(
    session: ChatSession,
    userPrompt: string,
    attachments: ChatAttachment[],
    settings: AgentSettings,
    fs: FileSystemAdapter,
    checkpointManager: CheckpointManager,
    callbacks: AgentRunCallbacks,
    signal?: AbortSignal
  ): Promise<AgentRunResult> {
    const secrets = this.authManager.collectKnownSecrets(settings);
    const maxSteps = Math.min(25, Math.max(1, settings.maxSteps || 12));

    // 1. Scan active project directory into lightweight memory buffer & expand @file/@symbol mentions
    await this.projectIndexer.scanProject(fs, { allowHiddenPaths: settings.allowHiddenPaths });
    const { expandedPrompt } = await resolveSlashCommand(userPrompt, fs);
    const mentionContext = await buildMentionContextBlock(
      userPrompt,
      fs,
      settings.allowHiddenPaths,
      this.projectIndexer
    );
    const effectiveUserPrompt = mentionContext
      ? `${expandedPrompt}\n\n[Referenced Project Context]\n${mentionContext}`
      : expandedPrompt;

    const userMsg: ChatMessage = {
      id: `msg-${Date.now()}-u`,
      role: 'user',
      content: userPrompt,
      createdAt: Date.now(),
      attachments,
    };
    session.messages.push(userMsg);

    // 2. Summarize long histories automatically
    const { messages: trimmedHistory, summarized } = summarizeConversationIfNeeded(
      session.messages,
      settings.autoSummarizeThreshold
    );
    if (summarized) {
      session.messages = trimmedHistory;
    }

    // 3. Scan AGENTS.md and directory tree & inject before every AI interaction
    const projectContext = await scanProjectContext(fs, {
      allowHiddenPaths: settings.allowHiddenPaths,
    });
    const systemPrompt = this.buildSystemPrompt(settings, fs.getProjectRoot(), projectContext);

    const turnMessages: Array<{
      role: 'user' | 'assistant' | 'tool';
      content: string;
      attachments?: ChatAttachment[];
      toolCallId?: string;
      toolName?: string;
      toolCalls?: Array<{ id: string; name: string; args: Record<string, unknown> }>;
    }> = session.messages.slice(-14).map((m, idx, arr) => ({
      role: m.role === 'system' ? 'user' : m.role,
      content: idx === arr.length - 1 && m.role === 'user' ? effectiveUserPrompt : m.content,
      attachments: m.attachments,
    }));

    const availableTools =
      settings.executionMode === 'plan'
        ? AGENT_TOOLS.filter((t) => READ_ONLY_TOOL_NAMES.has(t.name))
        : AGENT_TOOLS;

    const snapshots = new Map<string, FileSnapshot>();
    const diffs: FileDiffPatch[] = [];
    const toolRecords: ToolCallRecord[] = [];
    let accumulatedUsage: TokenUsage = {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      estimatedCostUsd: 0,
    };

    const assistantMsg: ChatMessage = {
      id: `msg-${Date.now()}-a`,
      role: 'assistant',
      content: '',
      createdAt: Date.now(),
      toolCalls: toolRecords,
      diffs,
    };
    session.messages.push(assistantMsg);
    callbacks.onMessageUpdate({ ...assistantMsg });

    let stepsExecuted = 0;
    let reachedMaxSteps = false;

    while (stepsExecuted < maxSteps) {
      if (signal?.aborted) {
        assistantMsg.content += '\n\n[Execution stopped by user]';
        break;
      }

      stepsExecuted++;
      const llmResp = await this.providerManager.generateAgentTurn(settings, {
        systemPrompt,
        messages: turnMessages,
        tools: availableTools,
        signal,
      });

      accumulatedUsage = mergeUsage(accumulatedUsage, llmResp.usage);
      assistantMsg.usage = accumulatedUsage;
      assistantMsg.providerUsed = llmResp.providerUsed;
      assistantMsg.modelUsed = llmResp.modelUsed;

      if (llmResp.text) {
        assistantMsg.content = llmResp.text;
      }

      if (llmResp.toolCalls.length === 0) {
        if (settings.executionMode === 'plan') {
          assistantMsg.plan = this.extractOrCreatePlan(llmResp.text, userPrompt);
        }
        callbacks.onMessageUpdate({ ...assistantMsg });
        break;
      }

      turnMessages.push({
        role: 'assistant',
        content: llmResp.text,
        toolCalls: llmResp.toolCalls,
      });

      for (const tc of llmResp.toolCalls) {
        if (signal?.aborted) break;
        const execResult = await this.toolRunner.executeTool(tc.name, tc.args, {
          fs,
          settings,
          secrets,
          snapshots,
          diffs,
          onTaskEvent: callbacks.onTaskEvent,
          requestApproval: callbacks.requestApproval,
        });

        toolRecords.push({
          id: tc.id,
          name: tc.name,
          args: tc.args,
          result: execResult.output.slice(0, 2000),
          ok: execResult.ok,
          durationMs: execResult.durationMs,
        });

        turnMessages.push({
          role: 'tool',
          toolCallId: tc.id,
          toolName: tc.name,
          content: execResult.output,
        });
      }

      callbacks.onMessageUpdate({ ...assistantMsg });

      if (stepsExecuted >= maxSteps) {
        reachedMaxSteps = true;
      }
    }

    // 3. Create checkpoint snapshot & refresh project index buffer if any files were modified
    if (snapshots.size > 0) {
      for (const touchedPath of snapshots.keys()) {
        await this.projectIndexer.updateFile(fs, touchedPath, settings.allowHiddenPaths);
      }
      const cp = await checkpointManager.createCheckpoint(
        fs,
        `turn-${Date.now()}`,
        assistantMsg.id,
        userPrompt.slice(0, 60),
        Array.from(snapshots.keys()),
        snapshots
      );
      assistantMsg.checkpointId = cp.id;
      session.checkpoints = checkpointManager.getCheckpoints();
    }

    assistantMsg.content = redactSecrets(assistantMsg.content, secrets);
    session.totalUsage = mergeUsage(session.totalUsage, accumulatedUsage);
    callbacks.onMessageUpdate({ ...assistantMsg });

    return {
      assistantMessage: assistantMsg,
      reachedMaxSteps,
      stepsExecuted,
      summarizedHistory: summarized,
    };
  }

  private buildSystemPrompt(
    settings: AgentSettings,
    projectRoot: string,
    projectContext: ScannedProjectContext
  ): string {
    const baseParts: string[] = [
      `You are "Code With AI Agent Pro", an autonomous coding agent operating strictly inside the Acode project root: "${projectRoot}".`,
      `Security rules: NEVER access paths outside the project root, NEVER inspect .git or node_modules unless explicitly permitted, and NEVER leak secrets or credentials.`,
      `Execution Mode: ${settings.executionMode.toUpperCase()} (${
        settings.executionMode === 'plan'
          ? 'Analyze files using read-only tools and output a clear step-by-step plan without modifying files.'
          : 'Inspect files, make clean targeted edits, and verify with tests or terminal commands.'
      }).`,
      `Permission Mode: ${settings.permissionMode}.`,
    ];

    if (settings.customInstructions.trim()) {
      baseParts.push(`\n[User Custom Instructions]\n${settings.customInstructions.trim()}`);
    }

    const indexSummary = this.projectIndexer.formatPromptContext(40);
    if (indexSummary) {
      baseParts.push(`\n[Indexed Project Structure & Exported Symbols]\n${indexSummary}`);
    }

    return buildProjectSystemPromptInjection(projectContext, baseParts.join('\n'));
  }

  private extractOrCreatePlan(responseText: string, userPrompt: string): AgentPlan {
    const lines = responseText
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => /^(\d+\.|-|\*)\s+/.test(l));

    const steps = (lines.length > 0 ? lines : [`Inspect target files for: ${userPrompt.slice(0, 80)}`, 'Apply verified edits and run tests']).map(
      (line, idx) => ({
        index: idx + 1,
        title: line.replace(/^(\d+\.|-|\*)\s+/, '').slice(0, 90),
        description: line.replace(/^(\d+\.|-|\*)\s+/, ''),
        targetFiles: [],
        requiresTerminal: /test|build|run|npm|node|python|git/i.test(line),
      })
    );

    return {
      id: `plan-${Date.now()}`,
      summary: responseText.split('\n')[0]?.slice(0, 180) || 'Proposed Execution Plan',
      steps,
      status: 'awaiting_approval',
    };
  }
}
