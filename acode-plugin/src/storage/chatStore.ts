import type { ChatSession, FileSystemAdapter } from '../types';
import { redactSecrets } from '../security/sandboxGuard.ts';

export interface StorageBackend {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const MEMORY_FALLBACK = new Map<string, string>();

export function getDefaultStorageBackend(): StorageBackend {
  if (typeof window !== 'undefined' && window.localStorage) {
    return {
      getItem: (k) => window.localStorage.getItem(k),
      setItem: (k, v) => window.localStorage.setItem(k, v),
      removeItem: (k) => window.localStorage.removeItem(k),
    };
  }
  return {
    getItem: (k) => MEMORY_FALLBACK.get(k) ?? null,
    setItem: (k, v) => MEMORY_FALLBACK.set(k, v),
    removeItem: (k) => MEMORY_FALLBACK.delete(k),
  };
}

export class ChatStore {
  private readonly storageKey = 'acode_ai_agent_pro_chats_v1';
  private storage: StorageBackend;

  constructor(storage?: StorageBackend) {
    this.storage = storage ?? getDefaultStorageBackend();
  }

  listSessions(): ChatSession[] {
    const raw = this.storage.getItem(this.storageKey);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as ChatSession[];
      return Array.isArray(parsed) ? parsed.sort((a, b) => b.updatedAt - a.updatedAt) : [];
    } catch {
      return [];
    }
  }

  searchSessions(query: string): ChatSession[] {
    const q = query.trim().toLowerCase();
    const all = this.listSessions();
    if (!q) return all;
    return all.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.messages.some((m) => m.content.toLowerCase().includes(q))
    );
  }

  createSession(projectRoot: string, title = 'New Agent Session'): ChatSession {
    const session: ChatSession = {
      id: `chat-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      title,
      projectRoot,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: [],
      totalUsage: {
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
      },
      checkpoints: [],
      tasks: [],
    };
    const all = this.listSessions();
    all.unshift(session);
    this.saveAll(all);
    return session;
  }

  saveSession(session: ChatSession): void {
    const all = this.listSessions();
    const idx = all.findIndex((s) => s.id === session.id);
    const updated = { ...session, updatedAt: Date.now() };
    if (idx === -1) {
      all.unshift(updated);
    } else {
      all[idx] = updated;
    }
    this.saveAll(all);
  }

  renameSession(sessionId: string, newTitle: string): ChatSession | null {
    const clean = newTitle.trim();
    if (!clean) return null;
    const all = this.listSessions();
    const target = all.find((s) => s.id === sessionId);
    if (!target) return null;
    target.title = clean;
    target.updatedAt = Date.now();
    this.saveAll(all);
    return target;
  }

  deleteSession(sessionId: string): void {
    const filtered = this.listSessions().filter((s) => s.id !== sessionId);
    this.saveAll(filtered);
  }

  exportSessionToMarkdown(session: ChatSession, knownSecrets: string[] = []): string {
    const lines: string[] = [
      `# ${session.title}`,
      ``,
      `- **Project**: \`${session.projectRoot}\``,
      `- **Created**: ${new Date(session.createdAt).toISOString()}`,
      `- **Tokens**: ${session.totalUsage.totalTokens} (Est. $${session.totalUsage.estimatedCostUsd.toFixed(4)})`,
      ``,
      `---`,
      ``,
    ];

    for (const msg of session.messages) {
      const heading =
        msg.role === 'user' ? '## User' : msg.role === 'assistant' ? '## Assistant' : '## System Context';
      lines.push(heading);
      if (msg.modelUsed) {
        lines.push(`*Model: ${msg.providerUsed ?? ''} / ${msg.modelUsed}*`);
      }
      lines.push('');
      lines.push(redactSecrets(msg.content, knownSecrets));
      lines.push('');

      if (msg.toolCalls && msg.toolCalls.length > 0) {
        lines.push('### Tool Executions');
        for (const tc of msg.toolCalls) {
          lines.push(`- \`${tc.name}\` (${tc.ok ? 'ok' : 'error'}, ${tc.durationMs}ms)`);
        }
        lines.push('');
      }

      if (msg.diffs && msg.diffs.length > 0) {
        lines.push('### File Changes');
        for (const d of msg.diffs) {
          lines.push(`- \`${d.path}\` (${d.hunks.length} hunk(s))`);
        }
        lines.push('');
      }
    }

    return redactSecrets(lines.join('\n'), knownSecrets);
  }

  async saveExportToProject(
    fs: FileSystemAdapter,
    session: ChatSession,
    knownSecrets: string[] = []
  ): Promise<string> {
    const safeSlug = session.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'chat-export';
    const relPath = `.agents/exports/${safeSlug}-${Date.now()}.md`;
    const md = this.exportSessionToMarkdown(session, knownSecrets);
    await fs.writeFile(relPath, md);
    return relPath;
  }

  private saveAll(sessions: ChatSession[]): void {
    this.storage.setItem(this.storageKey, JSON.stringify(sessions.slice(0, 50)));
  }
}
