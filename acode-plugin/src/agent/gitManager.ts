import type { FileSystemAdapter } from '../types';

export type GitAction = 'status' | 'create_branch' | 'propose_commit' | 'commit' | 'diff';

export interface GitStatusSummary {
  branch: string;
  clean: boolean;
  staged: string[];
  modified: string[];
  untracked: string[];
  rawOutput: string;
}

export interface GitCommitProposal {
  branch: string;
  suggestedType: 'feat' | 'fix' | 'refactor' | 'docs' | 'test' | 'chore';
  subject: string;
  body: string;
  fullMessage: string;
  files: string[];
  readyToCommit: boolean;
}

const VALID_BRANCH_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,99}$/;

export function validateBranchName(branchName: string): { ok: boolean; normalized: string; reason?: string } {
  const trimmed = String(branchName ?? '').trim();
  if (!trimmed) {
    return { ok: false, normalized: '', reason: 'Branch name cannot be empty.' };
  }
  if (trimmed.startsWith('-') || trimmed.includes('..') || trimmed.endsWith('/') || trimmed.endsWith('.lock')) {
    return { ok: false, normalized: '', reason: `Invalid git branch name "${trimmed}".` };
  }
  if (!VALID_BRANCH_REGEX.test(trimmed)) {
    return {
      ok: false,
      normalized: '',
      reason: 'Branch name may only contain letters, digits, ".", "_", "-", and "/".',
    };
  }
  return { ok: true, normalized: trimmed };
}

export function sanitizeCommitMessage(message: string): string {
  return String(message ?? '')
    .replace(/[\0\r]/g, '')
    .trim()
    .slice(0, 1200);
}

export function shellQuotePosix(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function parseGitPorcelainStatus(stdout: string): GitStatusSummary {
  const lines = stdout
    .split('\n')
    .map((l) => l.replace(/\r$/, ''))
    .filter(Boolean);

  let branch = 'HEAD';
  const staged: string[] = [];
  const modified: string[] = [];
  const untracked: string[] = [];

  for (const line of lines) {
    if (line.startsWith('## ')) {
      const rawBranch = line.slice(3).trim();
      branch = rawBranch.split('...')[0].replace(/^No commits yet on\s+/i, '') || 'main';
      continue;
    }
    const xy = line.slice(0, 2);
    const file = line.slice(3).trim();
    if (!file) continue;
    if (xy === '??') {
      untracked.push(file);
    } else {
      if (xy[0] !== ' ' && xy[0] !== '?') staged.push(file);
      if (xy[1] !== ' ' && xy[1] !== '?') modified.push(file);
    }
  }

  return {
    branch,
    clean: staged.length === 0 && modified.length === 0 && untracked.length === 0,
    staged,
    modified,
    untracked,
    rawOutput: stdout,
  };
}

export function generateCommitProposal(
  status: GitStatusSummary,
  diffText: string,
  taskHint?: string
): GitCommitProposal {
  const files = Array.from(new Set([...status.staged, ...status.modified, ...status.untracked]));
  let suggestedType: GitCommitProposal['suggestedType'] = 'chore';

  if (files.every((f) => f.endsWith('.md') || f.includes('docs/'))) {
    suggestedType = 'docs';
  } else if (files.some((f) => f.includes('test') || f.endsWith('.test.ts') || f.endsWith('.test.js'))) {
    suggestedType = 'test';
  } else if (taskHint && /fix|bug|harden|security|error|patch/i.test(taskHint)) {
    suggestedType = 'fix';
  } else if (taskHint && /refactor|clean|extract|rename/i.test(taskHint)) {
    suggestedType = 'refactor';
  } else if (files.length > 0) {
    suggestedType = 'feat';
  }

  const primaryTarget = files[0] ?? 'project';
  const scope = primaryTarget.includes('/') ? primaryTarget.split('/')[0] : 'core';
  const cleanHint = taskHint
    ? taskHint
        .replace(/^\/\w+\s*/, '')
        .replace(/[@`]/g, '')
        .trim()
        .slice(0, 64)
    : `update ${files.length || 1} file(s) in ${scope}`;

  const subject = `${suggestedType}(${scope}): ${cleanHint.charAt(0).toLowerCase()}${cleanHint.slice(1)}`;
  const bodyLines = [
    files.length > 0 ? `Modified files:\n${files.map((f) => `- ${f}`).join('\n')}` : 'No modified files detected.',
    diffText.trim() ? `\nDiff summary (${diffText.split('\n').length} lines inspected)` : '',
  ].filter(Boolean);

  const body = bodyLines.join('\n');
  const fullMessage = `${subject}\n\n${body}`;

  return {
    branch: status.branch,
    suggestedType,
    subject,
    body,
    fullMessage,
    files,
    readyToCommit: files.length > 0,
  };
}

export class GitManager {
  async checkStatus(fs: FileSystemAdapter): Promise<GitStatusSummary> {
    const res = await fs.runTerminalCommand('git status --porcelain=v1 -b', '.');
    if (res.exitCode !== 0 && res.stderr) {
      throw new Error(`git status failed: ${res.stderr}`);
    }
    return parseGitPorcelainStatus(res.stdout);
  }

  async getDiff(fs: FileSystemAdapter): Promise<string> {
    const res = await fs.runTerminalCommand('git diff', '.');
    return res.stdout.slice(0, 12000);
  }

  async createBranch(fs: FileSystemAdapter, branchName: string): Promise<{ branch: string; output: string }> {
    const valid = validateBranchName(branchName);
    if (!valid.ok) {
      throw new Error(valid.reason);
    }
    const res = await fs.runTerminalCommand(`git checkout -b ${shellQuotePosix(valid.normalized)}`, '.');
    if (res.exitCode !== 0) {
      throw new Error(res.stderr || `Failed to create branch ${valid.normalized}`);
    }
    return {
      branch: valid.normalized,
      output: res.stdout || `Switched to a new branch '${valid.normalized}'`,
    };
  }

  async proposeCommit(fs: FileSystemAdapter, taskHint?: string): Promise<GitCommitProposal> {
    const status = await this.checkStatus(fs);
    const diff = await this.getDiff(fs);
    return generateCommitProposal(status, diff, taskHint);
  }

  async commitChanges(
    fs: FileSystemAdapter,
    message: string,
    filesToStage?: string[]
  ): Promise<{ committed: boolean; output: string }> {
    const cleanMsg = sanitizeCommitMessage(message);
    if (!cleanMsg) {
      throw new Error('Commit message cannot be empty.');
    }

    const stageTarget =
      Array.isArray(filesToStage) && filesToStage.length > 0
        ? filesToStage.map((f) => shellQuotePosix(f.replace(/\.\./g, ''))).join(' ')
        : '-A';

    const res = await fs.runTerminalCommand(
      `git add ${stageTarget} && git commit -m ${shellQuotePosix(cleanMsg)}`,
      '.'
    );
    if (res.exitCode !== 0) {
      throw new Error(res.stderr || res.stdout || 'git commit failed');
    }
    return {
      committed: true,
      output: res.stdout,
    };
  }
}
