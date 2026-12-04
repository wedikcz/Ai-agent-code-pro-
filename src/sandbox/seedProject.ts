import type { FileSystemAdapter } from '../../acode-plugin/src/types';
import { validateProjectPath } from '../../acode-plugin/src/security/sandboxGuard';

export const INITIAL_SANDBOX_FILES: Record<string, string> = {
  'AGENTS.md': `# Project Agent Rules
- Target runtime: Node.js 22 ESM
- Keep all route handlers validated before reading filesystem paths.
- Never log Bearer tokens or API keys.
- Run \`npm test\` after modifying \`src/\` modules.
`,
  '.agents/skills/code-review/SKILL.md': `# Code Review Skill
1. Check for path traversal or unvalidated user input.
2. Verify error paths return structured JSON with HTTP status codes.
3. Ensure pure helper functions are covered by unit tests.
`,
  '.agents/prompts/security-audit.md': `# Security Audit Prompt
Inspect all HTTP handlers, token validation, and path resolution in @src/ for injection or traversal risks.
`,
  'package.json': `{
  "name": "mobile-api-starter",
  "version": "1.2.0",
  "type": "module",
  "scripts": {
    "start": "node src/server.js",
    "test": "node --test tests/utils.test.js"
  }
}
`,
  'src/server.js': `import http from 'node:http';
import { formatGreeting, sanitizeFilename } from './utils.js';
import { verifyBearerToken } from './auth.js';

const PORT = 8080;

export const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (req.url?.startsWith('/greet')) {
    const url = new URL(req.url, 'http://localhost');
    const name = url.searchParams.get('name') || 'Developer';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: formatGreeting(name) }));
    return;
  }

  if (req.url === '/secure') {
    const auth = verifyBearerToken(req.headers.authorization);
    if (!auth.valid) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ user: auth.subject, file: sanitizeFilename('report.txt') }));
    return;
  }

  res.writeHead(404);
  res.end('Not Found');
});
`,
  'src/auth.js': `/**
 * @typedef {Object} AuthVerificationResult
 * @property {boolean} valid
 * @property {string} [subject]
 */

/**
 * Verify HTTP Bearer authorization headers for incoming API requests.
 * @param {string | undefined} headerValue
 * @returns {AuthVerificationResult}
 */
export function verifyBearerToken(headerValue) {
  if (!headerValue || typeof headerValue !== 'string') {
    return { valid: false };
  }
  const parts = headerValue.split(' ');
  if (parts.length !== 2 || parts[0] !== 'Bearer') {
    return { valid: false };
  }
  const token = parts[1].trim();
  if (token.length < 16) {
    return { valid: false };
  }
  return { valid: true, subject: 'demo-user' };
}

/**
 * Manages active Bearer authentication sessions and revocations.
 */
export class AuthSessionManager {
  constructor() {
    this.revokedTokens = new Set();
  }

  /**
   * Validate a header and ensure the token has not been revoked.
   * @param {string | undefined} headerValue
   * @returns {AuthVerificationResult}
   */
  verifyHeader(headerValue) {
    const res = verifyBearerToken(headerValue);
    if (!res.valid || !headerValue) return { valid: false };
    const token = headerValue.split(' ')[1]?.trim() ?? '';
    if (this.revokedTokens.has(token)) {
      return { valid: false };
    }
    return res;
  }

  /**
   * Revoke an active bearer token immediately.
   * @param {string} token
   */
  revokeSession(token) {
    if (token) this.revokedTokens.add(token.trim());
  }
}
`,
  'src/utils.js': `export function formatGreeting(name) {
  const clean = String(name || 'Developer').trim();
  return \`Hello, \${clean}!\`;
}

export function sanitizeFilename(rawName) {
  return String(rawName).replace(/[^a-zA-Z0-9._-]/g, '_');
}
`,
  'tests/utils.test.js': `import test from 'node:test';
import assert from 'node:assert/strict';
import { formatGreeting, sanitizeFilename } from '../src/utils.js';

test('formatGreeting trims input', () => {
  assert.equal(formatGreeting('  Alice  '), 'Hello, Alice!');
});

test('sanitizeFilename strips unsafe characters', () => {
  assert.equal(sanitizeFilename('../secret.txt'), '.._secret.txt');
});
`,
  '.git/config': `[core]
\trepositoryformatversion = 0
\tfilemode = true
`,
  'node_modules/express/index.js': `// Protected dependency directory (isolated from agent unless allowed)
module.exports = function express() {};
`,
};

export class SandboxFileSystemAdapter implements FileSystemAdapter {
  private files: Map<string, string>;
  private committedFiles: Map<string, string>;
  private currentBranch = 'main';
  private branches = new Set<string>(['main']);
  private commits: Array<{ hash: string; branch: string; message: string; timestamp: number }> = [];
  private projectRoot = '/sdcard/Projects/mobile-api-starter';
  private onMutate?: () => void;

  constructor(initialFiles: Record<string, string> = INITIAL_SANDBOX_FILES, onMutate?: () => void) {
    this.files = new Map(Object.entries(initialFiles));
    this.committedFiles = new Map(Object.entries(initialFiles));
    this.onMutate = onMutate;
  }

  getCurrentBranch(): string {
    return this.currentBranch;
  }

  getBranches(): string[] {
    return Array.from(this.branches);
  }

  getCommits() {
    return [...this.commits];
  }

  getProjectRoot(): string {
    return this.projectRoot;
  }

  getAllFilesSnapshot(): Record<string, string> {
    const out: Record<string, string> = {};
    Array.from(this.files.keys())
      .sort()
      .forEach((k) => {
        out[k] = this.files.get(k) ?? '';
      });
    return out;
  }

  private resolveSafe(relPath: string): string {
    const check = validateProjectPath(this.projectRoot, relPath, { allowHiddenPaths: false });
    if (!check.ok) {
      throw new Error(check.reason ?? 'Blocked path');
    }
    return check.normalizedPath;
  }

  async listDir(relPath: string): Promise<Array<{ name: string; path: string; isDirectory: boolean; size?: number }>> {
    const norm = relPath === '.' ? '.' : this.resolveSafe(relPath);
    const prefix = norm === '.' ? '' : `${norm}/`;
    const seen = new Set<string>();
    const out: Array<{ name: string; path: string; isDirectory: boolean; size?: number }> = [];

    for (const key of this.files.keys()) {
      if (!key.startsWith(prefix)) continue;
      const rest = key.slice(prefix.length);
      const slash = rest.indexOf('/');
      const name = slash === -1 ? rest : rest.slice(0, slash);
      if (!name || seen.has(name)) continue;
      seen.add(name);
      out.push({
        name,
        path: `${prefix}${name}`,
        isDirectory: slash !== -1,
        size: slash === -1 ? (this.files.get(key)?.length ?? 0) : undefined,
      });
    }
    return out.sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name));
  }

  async readFile(relPath: string): Promise<string> {
    const norm = this.resolveSafe(relPath);
    const val = this.files.get(norm);
    if (val === undefined) throw new Error(`File not found: ${norm}`);
    return val;
  }

  async writeFile(relPath: string, content: string): Promise<void> {
    const norm = this.resolveSafe(relPath);
    this.files.set(norm, content);
    this.onMutate?.();
  }

  async deleteFile(relPath: string): Promise<void> {
    const norm = this.resolveSafe(relPath);
    this.files.delete(norm);
    this.onMutate?.();
  }

  async renameOrMove(oldRelPath: string, newRelPath: string): Promise<void> {
    const oldNorm = this.resolveSafe(oldRelPath);
    const newNorm = this.resolveSafe(newRelPath);
    const content = this.files.get(oldNorm);
    if (content === undefined) throw new Error(`File not found: ${oldNorm}`);
    this.files.set(newNorm, content);
    this.files.delete(oldNorm);
    this.onMutate?.();
  }

  async exists(relPath: string): Promise<boolean> {
    try {
      const norm = this.resolveSafe(relPath);
      if (this.files.has(norm)) return true;
      const prefix = `${norm}/`;
      for (const key of this.files.keys()) {
        if (key.startsWith(prefix)) return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  async walkFiles(): Promise<string[]> {
    return Array.from(this.files.keys())
      .filter((k) => !k.startsWith('.git/') && !k.startsWith('node_modules/'))
      .sort();
  }

  async isTerminalAvailable(): Promise<boolean> {
    return true;
  }

  async runTerminalCommand(command: string): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    const trimmed = command.trim();
    if (trimmed.includes('npm test') || trimmed.includes('node --test')) {
      return {
        exitCode: 0,
        stdout: [
          'TAP version 13',
          '# Subtest: formatGreeting trims input -> ok',
          '# Subtest: sanitizeFilename strips unsafe characters -> ok',
          '1..2 | pass 2 | fail 0',
        ].join('\n'),
        stderr: '',
      };
    }

    if (trimmed.startsWith('git status')) {
      const lines: string[] = [`## ${this.currentBranch}`];
      const allKeys = new Set([...this.files.keys(), ...this.committedFiles.keys()]);
      for (const k of Array.from(allKeys).sort()) {
        if (k.startsWith('.git/') || k.startsWith('node_modules/')) continue;
        const curr = this.files.get(k);
        const committed = this.committedFiles.get(k);
        if (curr !== undefined && committed === undefined) {
          lines.push(`?? ${k}`);
        } else if (curr === undefined && committed !== undefined) {
          lines.push(` D ${k}`);
        } else if (curr !== committed) {
          lines.push(` M ${k}`);
        }
      }
      return {
        exitCode: 0,
        stdout: lines.join('\n'),
        stderr: '',
      };
    }

    if (trimmed.startsWith('git diff')) {
      const diffs: string[] = [];
      for (const [k, curr] of this.files.entries()) {
        if (k.startsWith('.git/') || k.startsWith('node_modules/')) continue;
        const prev = this.committedFiles.get(k);
        if (prev !== curr) {
          diffs.push(`diff --git a/${k} b/${k}\n--- a/${k}\n+++ b/${k}`);
        }
      }
      return {
        exitCode: 0,
        stdout: diffs.join('\n'),
        stderr: '',
      };
    }

    if (trimmed.startsWith('git checkout -b ')) {
      const rawArg = trimmed.replace(/^git checkout -b\s+/, '').replace(/^'|'$/g, '').trim();
      if (!rawArg || !/^[a-zA-Z0-9._/-]+$/.test(rawArg)) {
        return { exitCode: 1, stdout: '', stderr: `fatal: '${rawArg}' is not a valid branch name.` };
      }
      if (this.branches.has(rawArg)) {
        return { exitCode: 1, stdout: '', stderr: `fatal: a branch named '${rawArg}' already exists` };
      }
      this.branches.add(rawArg);
      this.currentBranch = rawArg;
      this.onMutate?.();
      return {
        exitCode: 0,
        stdout: `Switched to a new branch '${rawArg}'`,
        stderr: '',
      };
    }

    if (trimmed.includes('git commit -m ')) {
      const match = trimmed.match(/git commit -m\s+'([\s\S]*)'$/);
      const message = (match?.[1] ?? 'chore: update files').replace(/'\\''/g, "'");
      this.committedFiles = new Map(this.files);
      const hash = Math.random().toString(16).slice(2, 9);
      this.commits.unshift({ hash, branch: this.currentBranch, message, timestamp: Date.now() });
      this.onMutate?.();
      return {
        exitCode: 0,
        stdout: `[${this.currentBranch} ${hash}] ${message.split('\n')[0]}`,
        stderr: '',
      };
    }

    return {
      exitCode: 0,
      stdout: `Executed "${trimmed}" in ${this.projectRoot}`,
      stderr: '',
    };
  }
}
