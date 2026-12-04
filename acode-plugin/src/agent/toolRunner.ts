import type {
  AgentSettings,
  ApprovalRequest,
  FileDiffPatch,
  FileSnapshot,
  FileSystemAdapter,
  TaskChecklistItem,
  TaskItemKind,
} from '../types';
import {
  inspectTerminalCommand,
  redactSecrets,
  validateExternalUrl,
  validateProjectPath,
} from '../security/sandboxGuard';
import { createFileDiffPatch } from './diffEngine';
import { GitManager, type GitAction } from './gitManager';

export interface ToolDeclaration {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export const AGENT_TOOLS: ToolDeclaration[] = [
  {
    name: 'list_dir',
    description: 'List files and subdirectories inside a directory within the open project.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative directory path (use "." for project root).' },
      },
      required: ['path'],
    },
  },
  {
    name: 'glob_files',
    description: 'Find files in the project matching a glob or filename pattern (e.g. "**/*.ts", "*.json").',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Filename or glob pattern.' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'search_text',
    description: 'Full-text or regex search across project files.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search string or regular expression pattern.' },
        isRegex: { type: 'boolean', description: 'Treat query as regex if true.' },
        subDir: { type: 'string', description: 'Optional relative directory to limit search.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'read_file',
    description: 'Read the contents of a file inside the project.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path.' },
        startLine: { type: 'number', description: 'Optional 1-indexed start line.' },
        endLine: { type: 'number', description: 'Optional 1-indexed end line.' },
      },
      required: ['path'],
    },
  },
  {
    name: 'write_file',
    description: 'Create or overwrite a file inside the project.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path.' },
        content: { type: 'string', description: 'Full new file content.' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'edit_file',
    description: 'Apply targeted search-and-replace edits to an existing file.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path.' },
        edits: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              oldText: { type: 'string', description: 'Exact text segment to replace.' },
              newText: { type: 'string', description: 'Replacement text segment.' },
            },
            required: ['oldText', 'newText'],
          },
        },
      },
      required: ['path', 'edits'],
    },
  },
  {
    name: 'rename_move',
    description: 'Rename or move a file within the project.',
    parameters: {
      type: 'object',
      properties: {
        oldPath: { type: 'string' },
        newPath: { type: 'string' },
      },
      required: ['oldPath', 'newPath'],
    },
  },
  {
    name: 'delete_file',
    description: 'Delete a file inside the project (always requires explicit confirmation).',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
      },
      required: ['path'],
    },
  },
  {
    name: 'run_terminal',
    description: 'Execute a shell command in the Acode/Termux terminal inside the project root.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command to execute (e.g. npm test, node script.js).' },
      },
      required: ['command'],
    },
  },
  {
    name: 'web_fetch',
    description: 'Fetch and extract readable text/documentation from an HTTP/HTTPS URL.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Target documentation URL.' },
      },
      required: ['url'],
    },
  },
  {
    name: 'web_search',
    description: 'Search the web for documentation, error messages, or API references.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query.' },
      },
      required: ['query'],
    },
  },
  {
    name: 'git_manager',
    description:
      'Manage the project Git repository: check status, create a new branch for tasks, inspect diffs, propose a commit message before finalized writing, or commit approved changes.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'diff', 'create_branch', 'propose_commit', 'commit'],
          description: 'Git operation to execute.',
        },
        branchName: {
          type: 'string',
          description: 'Branch name when action is create_branch (e.g. feat/fix-auth).',
        },
        commitMessage: {
          type: 'string',
          description: 'Commit message when action is commit.',
        },
        taskHint: {
          type: 'string',
          description: 'Task summary used to craft Conventional Commit proposal.',
        },
        files: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of file paths to stage on commit.',
        },
      },
      required: ['action'],
    },
  },
];

export const READ_ONLY_TOOL_NAMES = new Set([
  'list_dir',
  'glob_files',
  'search_text',
  'read_file',
  'web_fetch',
  'web_search',
]);

function globToRegex(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '___DOUBLESTAR___')
    .replace(/\*/g, '[^/]*')
    .replace(/___DOUBLESTAR___/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i');
}

export interface ToolRunContext {
  fs: FileSystemAdapter;
  settings: AgentSettings;
  secrets: string[];
  snapshots: Map<string, FileSnapshot>;
  diffs: FileDiffPatch[];
  onTaskEvent: (item: TaskChecklistItem) => void;
  requestApproval: (req: Omit<ApprovalRequest, 'id' | 'resolve'>) => Promise<boolean>;
}

export class ToolRunner {
  async executeTool(
    name: string,
    args: Record<string, unknown>,
    ctx: ToolRunContext
  ): Promise<{ ok: boolean; output: string; durationMs: number }> {
    const start = Date.now();
    const taskId = `task-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const kind = this.mapToolToTaskKind(name);
    const target = String(args.path ?? args.command ?? args.query ?? args.url ?? args.pattern ?? '');

    ctx.onTaskEvent({
      id: taskId,
      kind,
      label: `${name}${target ? `: ${target}` : ''}`,
      target,
      status: 'running',
      timestamp: Date.now(),
    });

    try {
      const isReadOnlyGit =
        name === 'git_manager' &&
        ['status', 'diff', 'propose_commit'].includes(String(args.action ?? 'status'));

      if (ctx.settings.executionMode === 'plan' && !READ_ONLY_TOOL_NAMES.has(name) && !isReadOnlyGit) {
        const msg = `Blocked "${name}" because Agent is in Plan mode (read-only analysis). Switch to Act mode or approve the plan first.`;
        ctx.onTaskEvent({ id: taskId, kind, label: name, target, status: 'failed', detail: msg, timestamp: Date.now() });
        return { ok: false, output: msg, durationMs: Date.now() - start };
      }

      const output = await this.dispatchTool(name, args, ctx, taskId);
      const safeOutput = redactSecrets(output, ctx.secrets);
      ctx.onTaskEvent({
        id: taskId,
        kind,
        label: `${name}${target ? `: ${target}` : ''}`,
        target,
        status: 'completed',
        timestamp: Date.now(),
      });
      return { ok: true, output: safeOutput, durationMs: Date.now() - start };
    } catch (err) {
      const msg = redactSecrets(err instanceof Error ? err.message : String(err), ctx.secrets);
      ctx.onTaskEvent({
        id: taskId,
        kind,
        label: `${name} failed`,
        target,
        status: 'failed',
        detail: msg,
        timestamp: Date.now(),
      });
      return { ok: false, output: msg, durationMs: Date.now() - start };
    }
  }

  private mapToolToTaskKind(name: string): TaskItemKind {
    if (name === 'list_dir' || name === 'glob_files' || name === 'search_text') return 'searched';
    if (name === 'read_file') return 'read';
    if (name === 'write_file' || name === 'edit_file' || name === 'rename_move' || name === 'delete_file') {
      return 'edited';
    }
    if (name === 'run_terminal' || name === 'git_manager') return 'executed';
    return 'web';
  }

  private async dispatchTool(
    name: string,
    args: Record<string, unknown>,
    ctx: ToolRunContext,
    taskId: string
  ): Promise<string> {
    const root = ctx.fs.getProjectRoot();
    const allowHidden = ctx.settings.allowHiddenPaths;

    switch (name) {
      case 'list_dir': {
        const rel = String(args.path ?? '.');
        const check = validateProjectPath(root, rel, { allowHiddenPaths: allowHidden });
        if (!check.ok) throw new Error(check.reason);
        const items = await ctx.fs.listDir(check.normalizedPath);
        if (items.length === 0) return '(empty directory)';
        return items
          .filter((item) => allowHidden || !item.name.startsWith('.git'))
          .map((item) => `${item.isDirectory ? '[DIR] ' : '[FILE]'} ${item.path}`)
          .join('\n');
      }

      case 'glob_files': {
        const pattern = String(args.pattern ?? '*');
        const allFiles = await ctx.fs.walkFiles(8);
        const regex = globToRegex(pattern.includes('/') ? pattern : `**/${pattern}`);
        const matches = allFiles.filter((f) => {
          const check = validateProjectPath(root, f, { allowHiddenPaths: allowHidden });
          if (!check.ok) return false;
          return regex.test(f) || f.toLowerCase().includes(pattern.toLowerCase());
        });
        return matches.length > 0 ? matches.slice(0, 200).join('\n') : 'No matching files found.';
      }

      case 'search_text': {
        const query = String(args.query ?? '');
        if (!query) throw new Error('Search query cannot be empty.');
        const isRegex = Boolean(args.isRegex);
        const subDir = args.subDir ? String(args.subDir) : '';
        const matcher = isRegex ? new RegExp(query, 'i') : null;
        const files = await ctx.fs.walkFiles(8);
        const hits: string[] = [];

        for (const file of files) {
          if (subDir && !file.startsWith(subDir.replace(/^\.\//, ''))) continue;
          const check = validateProjectPath(root, file, { allowHiddenPaths: allowHidden });
          if (!check.ok) continue;
          try {
            const content = await ctx.fs.readFile(file);
            const lines = content.split('\n');
            lines.forEach((line, idx) => {
              const matched = matcher ? matcher.test(line) : line.toLowerCase().includes(query.toLowerCase());
              if (matched && hits.length < 120) {
                hits.push(`${file}:${idx + 1}: ${line.trim().slice(0, 180)}`);
              }
            });
          } catch {
            // Skip unreadable binary files
          }
        }
        return hits.length > 0 ? hits.join('\n') : `No matches found for "${query}".`;
      }

      case 'read_file': {
        const rel = String(args.path ?? '');
        const check = validateProjectPath(root, rel, { allowHiddenPaths: allowHidden });
        if (!check.ok) throw new Error(check.reason);
        const content = await ctx.fs.readFile(check.normalizedPath);
        const lines = content.split('\n');
        const startLine = Math.max(1, Number(args.startLine ?? 1));
        const endLine = Math.min(lines.length, Number(args.endLine ?? lines.length));
        return lines
          .slice(startLine - 1, endLine)
          .map((l, idx) => `${startLine + idx}: ${l}`)
          .join('\n');
      }

      case 'write_file': {
        const rel = String(args.path ?? '');
        const newContent = String(args.content ?? '');
        const check = validateProjectPath(root, rel, { allowHiddenPaths: allowHidden });
        if (!check.ok) throw new Error(check.reason);

        const existed = await ctx.fs.exists(check.normalizedPath);
        const beforeContent = existed ? await ctx.fs.readFile(check.normalizedPath) : '';

        if (!ctx.snapshots.has(check.normalizedPath)) {
          ctx.snapshots.set(check.normalizedPath, {
            path: check.normalizedPath,
            existed,
            content: beforeContent,
          });
        }

        const patch = createFileDiffPatch(check.normalizedPath, beforeContent, newContent, {
          isNewFile: !existed,
        });

        if (ctx.settings.permissionMode === 'ask') {
          ctx.onTaskEvent({
            id: taskId,
            kind: 'edited',
            label: `Awaiting approval: ${check.normalizedPath}`,
            target: check.normalizedPath,
            status: 'awaiting_approval',
            timestamp: Date.now(),
          });
          const approved = await ctx.requestApproval({
            kind: 'file_write',
            title: `${existed ? 'Modify' : 'Create'} ${check.normalizedPath}`,
            description: 'Review the proposed file changes before writing to disk.',
            commandOrPath: check.normalizedPath,
            isDestructive: false,
            diff: patch,
          });
          if (!approved) return `User declined write to ${check.normalizedPath}.`;
        }

        await ctx.fs.writeFile(check.normalizedPath, newContent);
        ctx.diffs.push(patch);
        return `Wrote ${check.normalizedPath} (${newContent.split('\n').length} lines).`;
      }

      case 'edit_file': {
        const rel = String(args.path ?? '');
        const edits = Array.isArray(args.edits)
          ? (args.edits as Array<{ oldText: string; newText: string }>)
          : [];
        const check = validateProjectPath(root, rel, { allowHiddenPaths: allowHidden });
        if (!check.ok) throw new Error(check.reason);
        if (!(await ctx.fs.exists(check.normalizedPath))) {
          throw new Error(`File "${check.normalizedPath}" does not exist.`);
        }

        const beforeContent = await ctx.fs.readFile(check.normalizedPath);
        if (!ctx.snapshots.has(check.normalizedPath)) {
          ctx.snapshots.set(check.normalizedPath, {
            path: check.normalizedPath,
            existed: true,
            content: beforeContent,
          });
        }

        let nextContent = beforeContent;
        for (const edit of edits) {
          if (!edit.oldText || !nextContent.includes(edit.oldText)) {
            throw new Error(`Target snippet not found in ${check.normalizedPath}: ${String(edit.oldText).slice(0, 80)}`);
          }
          nextContent = nextContent.replace(edit.oldText, edit.newText ?? '');
        }

        const patch = createFileDiffPatch(check.normalizedPath, beforeContent, nextContent);

        if (ctx.settings.permissionMode === 'ask') {
          const approved = await ctx.requestApproval({
            kind: 'file_write',
            title: `Edit ${check.normalizedPath}`,
            description: `Apply ${edits.length} targeted edit(s) to ${check.normalizedPath}.`,
            commandOrPath: check.normalizedPath,
            isDestructive: false,
            diff: patch,
          });
          if (!approved) return `User declined edit to ${check.normalizedPath}.`;
        }

        await ctx.fs.writeFile(check.normalizedPath, nextContent);
        ctx.diffs.push(patch);
        return `Updated ${check.normalizedPath} (${patch.hunks.length} diff hunk(s)).`;
      }

      case 'rename_move': {
        const oldRel = String(args.oldPath ?? '');
        const newRel = String(args.newPath ?? '');
        const checkOld = validateProjectPath(root, oldRel, { allowHiddenPaths: allowHidden });
        const checkNew = validateProjectPath(root, newRel, { allowHiddenPaths: allowHidden });
        if (!checkOld.ok) throw new Error(checkOld.reason);
        if (!checkNew.ok) throw new Error(checkNew.reason);

        const content = await ctx.fs.readFile(checkOld.normalizedPath);
        if (!ctx.snapshots.has(checkOld.normalizedPath)) {
          ctx.snapshots.set(checkOld.normalizedPath, { path: checkOld.normalizedPath, existed: true, content });
        }
        if (!ctx.snapshots.has(checkNew.normalizedPath)) {
          const destExisted = await ctx.fs.exists(checkNew.normalizedPath);
          ctx.snapshots.set(checkNew.normalizedPath, {
            path: checkNew.normalizedPath,
            existed: destExisted,
            content: destExisted ? await ctx.fs.readFile(checkNew.normalizedPath) : '',
          });
        }

        if (ctx.settings.permissionMode === 'ask') {
          const approved = await ctx.requestApproval({
            kind: 'file_write',
            title: `Move ${checkOld.normalizedPath} -> ${checkNew.normalizedPath}`,
            description: 'Rename or move file inside project.',
            commandOrPath: `${checkOld.normalizedPath} -> ${checkNew.normalizedPath}`,
            isDestructive: false,
          });
          if (!approved) return 'User declined rename/move operation.';
        }

        await ctx.fs.renameOrMove(checkOld.normalizedPath, checkNew.normalizedPath);
        return `Moved ${checkOld.normalizedPath} -> ${checkNew.normalizedPath}.`;
      }

      case 'delete_file': {
        const rel = String(args.path ?? '');
        const check = validateProjectPath(root, rel, { allowHiddenPaths: allowHidden });
        if (!check.ok) throw new Error(check.reason);
        const existed = await ctx.fs.exists(check.normalizedPath);
        if (!existed) return `File ${check.normalizedPath} does not exist.`;

        const beforeContent = await ctx.fs.readFile(check.normalizedPath);
        if (!ctx.snapshots.has(check.normalizedPath)) {
          ctx.snapshots.set(check.normalizedPath, {
            path: check.normalizedPath,
            existed: true,
            content: beforeContent,
          });
        }

        // File deletion ALWAYS asks for explicit confirmation even in auto-edit / full-auto
        const approved = await ctx.requestApproval({
          kind: 'file_delete',
          title: `Delete ${check.normalizedPath}`,
          description: 'Deleting files requires explicit user confirmation.',
          commandOrPath: check.normalizedPath,
          isDestructive: true,
          diff: createFileDiffPatch(check.normalizedPath, beforeContent, '', { isDeleted: true }),
        });
        if (!approved) return `User cancelled deletion of ${check.normalizedPath}.`;

        await ctx.fs.deleteFile(check.normalizedPath);
        return `Deleted ${check.normalizedPath}.`;
      }

      case 'run_terminal': {
        const command = String(args.command ?? '').trim();
        const safety = inspectTerminalCommand(command);
        const available = await ctx.fs.isTerminalAvailable();
        if (!available) {
          throw new Error(
            'Terminal / Termux bridge is unavailable in this Acode session. Install/enable Acode Terminal plugin or Termux intent bridge.'
          );
        }

        const mustConfirm =
          safety.isDangerous ||
          ctx.settings.permissionMode === 'ask' ||
          ctx.settings.permissionMode === 'auto-edit';

        if (mustConfirm) {
          const approved = await ctx.requestApproval({
            kind: safety.isDangerous ? 'dangerous_command' : 'terminal_command',
            title: safety.isDangerous ? 'Dangerous Terminal Command Blocked for Review' : 'Run Terminal Command',
            description: safety.isDangerous
              ? `Safety check flagged: ${safety.reasons.join('; ')}`
              : 'Execute command in project terminal.',
            commandOrPath: command,
            isDestructive: safety.isDangerous,
          });
          if (!approved) return `User declined terminal command: ${command}`;
        }

        const res = await ctx.fs.runTerminalCommand(command, '.');
        return `Exit code: ${res.exitCode}\nSTDOUT:\n${res.stdout.slice(0, 8000)}\nSTDERR:\n${res.stderr.slice(0, 4000)}`;
      }

      case 'web_fetch': {
        const url = String(args.url ?? '');
        const urlCheck = validateExternalUrl(url);
        if (!urlCheck.ok) throw new Error(urlCheck.reason);
        const resp = await fetch(url);
        if (!resp.ok) throw new Error(`HTTP ${resp.status} fetching ${url}`);
        const html = await resp.text();
        const plain = html
          .replace(/<script[\s\S]*?<\/script>/gi, ' ')
          .replace(/<style[\s\S]*?<\/style>/gi, ' ')
          .replace(/<[^>]+>/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        return plain.slice(0, 12000);
      }

      case 'web_search': {
        const query = String(args.query ?? '').trim();
        if (!query) throw new Error('Search query cannot be empty.');
        return this.performWebSearch(query, ctx.settings);
      }

      case 'git_manager': {
        const action = String(args.action ?? 'status') as GitAction;
        const gitMgr = new GitManager();
        if (!(await ctx.fs.isTerminalAvailable())) {
          throw new Error('Git requires Acode Terminal / Termux bridge.');
        }

        if (action === 'status') {
          const status = await gitMgr.checkStatus(ctx.fs);
          return JSON.stringify(status, null, 2);
        }

        if (action === 'diff') {
          const diff = await gitMgr.getDiff(ctx.fs);
          return diff || '(working tree diff is clean)';
        }

        if (action === 'create_branch') {
          const branchName = String(args.branchName ?? '').trim();
          if (ctx.settings.permissionMode === 'ask') {
            const approved = await ctx.requestApproval({
              kind: 'terminal_command',
              title: `Create Git Branch "${branchName}"`,
              description: 'Create and checkout a new task branch in the repository.',
              commandOrPath: `git checkout -b ${branchName}`,
              isDestructive: false,
            });
            if (!approved) return `User declined creating branch "${branchName}".`;
          }
          const created = await gitMgr.createBranch(ctx.fs, branchName);
          return created.output;
        }

        if (action === 'propose_commit') {
          const proposal = await gitMgr.proposeCommit(
            ctx.fs,
            args.taskHint ? String(args.taskHint) : undefined
          );
          return JSON.stringify(proposal, null, 2);
        }

        if (action === 'commit') {
          const proposal = await gitMgr.proposeCommit(
            ctx.fs,
            args.taskHint ? String(args.taskHint) : undefined
          );
          const commitMsg = String(args.commitMessage ?? proposal.fullMessage).trim();
          const files = Array.isArray(args.files) ? (args.files as string[]) : undefined;

          // Committing always asks for confirmation so user reviews the proposed commit message before finalized writing
          const approved = await ctx.requestApproval({
            kind: 'terminal_command',
            title: 'Finalize Git Commit',
            description: `Review proposed commit message before committing (${proposal.files.length} file(s)):`,
            commandOrPath: commitMsg,
            isDestructive: false,
          });
          if (!approved) return 'User declined commit; changes remain unstaged in working tree.';

          const res = await gitMgr.commitChanges(ctx.fs, commitMsg, files);
          return res.output || 'Changes committed cleanly.';
        }

        throw new Error(`Unsupported git_manager action "${action}".`);
      }

      default:
        throw new Error(`Unknown tool "${name}".`);
    }
  }

  private async performWebSearch(query: string, settings: AgentSettings): Promise<string> {
    if (settings.webSearchProvider === 'tavily' && settings.webSearchApiKey) {
      try {
        const resp = await fetch('https://api.tavily.com/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ api_key: settings.webSearchApiKey, query, max_results: 5 }),
        });
        if (resp.ok) {
          const data = (await resp.json()) as {
            results?: Array<{ title: string; url: string; content: string }>;
          };
          return (data.results ?? [])
            .map((r) => `- ${r.title} (${r.url})\n  ${r.content.slice(0, 280)}`)
            .join('\n');
        }
      } catch {
        // Fall through to fallback search
      }
    }

    if (settings.webSearchProvider === 'brave' && settings.webSearchApiKey) {
      try {
        const resp = await fetch(
          `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=5`,
          { headers: { 'X-Subscription-Token': settings.webSearchApiKey } }
        );
        if (resp.ok) {
          const data = (await resp.json()) as {
            web?: { results?: Array<{ title: string; url: string; description: string }> };
          };
          return (data.web?.results ?? [])
            .map((r) => `- ${r.title} (${r.url})\n  ${r.description}`)
            .join('\n');
        }
      } catch {
        // Fall through to DuckDuckGo
      }
    }

    // DuckDuckGo Instant Answer fallback (zero-key)
    const ddg = await fetch(
      `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`
    );
    if (!ddg.ok) {
      throw new Error(`Web search failed (HTTP ${ddg.status}).`);
    }
    const ddgData = (await ddg.json()) as {
      AbstractText?: string;
      AbstractURL?: string;
      RelatedTopics?: Array<{ Text?: string; FirstURL?: string }>;
    };
    const lines: string[] = [];
    if (ddgData.AbstractText) {
      lines.push(`Summary: ${ddgData.AbstractText} (${ddgData.AbstractURL ?? ''})`);
    }
    for (const topic of (ddgData.RelatedTopics ?? []).slice(0, 5)) {
      if (topic.Text) lines.push(`- ${topic.Text} (${topic.FirstURL ?? ''})`);
    }
    return lines.length > 0 ? lines.join('\n') : `No instant web results found for "${query}".`;
  }
}
