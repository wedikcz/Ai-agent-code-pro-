import type {
  AgentSkill,
  ChatMessage,
  CustomPromptTemplate,
  FileSystemAdapter,
  TokenUsage,
} from '../types';
import { validateProjectPath } from '../security/sandboxGuard';
import { ProjectIndexer } from './projectIndexer';

export interface BuiltinSlashCommand {
  command: string;
  label: string;
  description: string;
  promptPrefix: string;
}

export const BUILTIN_SLASH_COMMANDS: BuiltinSlashCommand[] = [
  {
    command: '/explain',
    label: 'Explain',
    description: 'Explain architecture, data flow, and edge cases of selected or referenced code.',
    promptPrefix: 'Explain the following code or files clearly, highlighting architecture, control flow, and subtle edge cases:\n',
  },
  {
    command: '/fix',
    label: 'Fix',
    description: 'Diagnose root cause and implement a minimal, verified fix.',
    promptPrefix: 'Investigate the root cause of the issue, read related files, and implement a safe verified fix:\n',
  },
  {
    command: '/test',
    label: 'Test',
    description: 'Generate and run comprehensive unit/integration tests.',
    promptPrefix: 'Inspect the target module and write comprehensive tests covering happy paths and edge cases, then run the test command:\n',
  },
  {
    command: '/docs',
    label: 'Docs',
    description: 'Generate accurate JSDoc/TSDoc and README documentation.',
    promptPrefix: 'Generate clear, accurate inline documentation and README updates matching the actual implementation:\n',
  },
  {
    command: '/refactor',
    label: 'Refactor',
    description: 'Refactor for modularity, readability, and zero behavior regressions.',
    promptPrefix: 'Refactor the target code for clean modularity, strong typing, and maintainability while preserving behavior:\n',
  },
  {
    command: '/review',
    label: 'Review',
    description: 'Perform a senior security, performance, and bug review.',
    promptPrefix: 'Perform a strict code & security review. List concrete bugs, race conditions, security risks, and missing validations with file paths:\n',
  },
  {
    command: '/commit',
    label: 'Commit',
    description: 'Inspect git diff/status and draft a conventional commit message.',
    promptPrefix: 'Check repository status and recent changes, then propose a concise Conventional Commit message and summary:\n',
  },
];

export const QUICK_START_TEMPLATES = [
  {
    id: 'bug-rca',
    title: 'Bug Root-Cause Analysis',
    titleCs: 'Analýza příčiny chyby',
    prompt: '/fix Analyze recent errors, trace the call chain across files, and fix the root cause with verification.',
  },
  {
    id: 'refactor-clean',
    title: 'Modular Refactoring',
    titleCs: 'Modulární refaktoring',
    prompt: '/refactor Extract pure business logic into testable modules and tighten TypeScript types.',
  },
  {
    id: 'unit-tests',
    title: 'Unit Test Suite',
    titleCs: 'Jednotkové testy',
    prompt: '/test Create deterministic unit tests for edge cases and run the test suite in terminal.',
  },
  {
    id: 'security-audit',
    title: 'Security & Isolation Audit',
    titleCs: 'Bezpečnostní audit',
    prompt: '/review Audit path handling, input validation, credential boundaries, and shell execution safety.',
  },
];

export function parseMentions(input: string): {
  files: string[];
  folders: string[];
  symbols: string[];
} {
  const files: string[] = [];
  const folders: string[] = [];
  const symbols: string[] = [];
  const regex = /(?:^|\s)@([a-zA-Z0-9_.:$#/-]+)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(input)) !== null) {
    const rawToken = match[1];
    if (rawToken.toLowerCase().startsWith('file:')) {
      const target = rawToken.slice(5);
      if (target.endsWith('/')) folders.push(target.slice(0, -1));
      else if (target) files.push(target);
      continue;
    }
    if (rawToken.toLowerCase().startsWith('symbol:')) {
      const target = rawToken.slice(7);
      if (target) symbols.push(target);
      continue;
    }
    const token = rawToken;
    if (token.endsWith('/')) {
      folders.push(token.slice(0, -1));
    } else if (token.includes('#')) {
      symbols.push(token);
    } else if (token.includes('/') || token.includes('.')) {
      files.push(token);
    } else {
      symbols.push(token);
    }
  }
  return {
    files: Array.from(new Set(files)),
    folders: Array.from(new Set(folders)),
    symbols: Array.from(new Set(symbols)),
  };
}

export async function loadProjectAgentsRules(fs: FileSystemAdapter): Promise<{ path: string; content: string } | null> {
  const candidates = ['AGENTS.md', '.agents/AGENTS.md', '.agents/rules.md'];
  for (const candidate of candidates) {
    if (await fs.exists(candidate)) {
      const content = await fs.readFile(candidate);
      return { path: candidate, content: content.slice(0, 12000) };
    }
  }
  return null;
}

export async function loadProjectSkills(fs: FileSystemAdapter): Promise<AgentSkill[]> {
  const skills: AgentSkill[] = [];
  if (!(await fs.exists('.agents/skills'))) return skills;

  try {
    const dirs = await fs.listDir('.agents/skills');
    for (const entry of dirs) {
      if (!entry.isDirectory) continue;
      const skillPath = `.agents/skills/${entry.name}/SKILL.md`;
      if (await fs.exists(skillPath)) {
        const raw = await fs.readFile(skillPath);
        const firstLine = raw.split('\n').find((l) => l.trim().length > 0 && !l.startsWith('---')) ?? entry.name;
        skills.push({
          name: entry.name,
          description: firstLine.replace(/^#+\s*/, '').slice(0, 140),
          filePath: skillPath,
          instructions: raw.slice(0, 8000),
        });
      }
    }
  } catch {
    return skills;
  }
  return skills;
}

export async function loadCustomPrompts(fs: FileSystemAdapter): Promise<CustomPromptTemplate[]> {
  const prompts: CustomPromptTemplate[] = [];
  if (!(await fs.exists('.agents/prompts'))) return prompts;

  try {
    const files = await fs.listDir('.agents/prompts');
    for (const entry of files) {
      if (entry.isDirectory || !entry.name.endsWith('.md')) continue;
      const slug = entry.name.replace(/\.md$/i, '');
      const filePath = `.agents/prompts/${entry.name}`;
      const raw = await fs.readFile(filePath);
      const firstLine = raw.split('\n').find((l) => l.trim().length > 0) ?? slug;
      prompts.push({
        command: `/${slug}`,
        name: slug,
        description: firstLine.replace(/^#+\s*/, '').slice(0, 120),
        filePath,
        template: raw.slice(0, 8000),
      });
    }
  } catch {
    return prompts;
  }
  return prompts;
}

export async function resolveSlashCommand(
  input: string,
  fs: FileSystemAdapter
): Promise<{ expandedPrompt: string; matchedCommand?: string }> {
  const trimmed = input.trim();
  if (!trimmed.startsWith('/')) {
    return { expandedPrompt: input };
  }

  const spaceIdx = trimmed.indexOf(' ');
  const cmd = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase();
  const rest = spaceIdx === -1 ? '' : trimmed.slice(spaceIdx + 1).trim();

  const customPrompts = await loadCustomPrompts(fs);
  const customMatch = customPrompts.find((p) => p.command.toLowerCase() === cmd);
  if (customMatch) {
    return {
      matchedCommand: customMatch.command,
      expandedPrompt: `${customMatch.template}\n\n${rest ? `User target/context:\n${rest}` : ''}`.trim(),
    };
  }

  const builtin = BUILTIN_SLASH_COMMANDS.find((c) => c.command === cmd);
  if (builtin) {
    return {
      matchedCommand: builtin.command,
      expandedPrompt: `${builtin.promptPrefix}${rest}`.trim(),
    };
  }

  return { expandedPrompt: input };
}

export async function buildMentionContextBlock(
  input: string,
  fs: FileSystemAdapter,
  allowHiddenPaths = false,
  indexer?: ProjectIndexer
): Promise<string> {
  const { files, folders, symbols } = parseMentions(input);
  if (files.length === 0 && folders.length === 0 && symbols.length === 0) return '';

  const root = fs.getProjectRoot();
  const blocks: string[] = [];

  for (const f of files) {
    const check = validateProjectPath(root, f, { allowHiddenPaths });
    if (!check.ok) {
      blocks.push(`[Blocked @${f}: ${check.reason}]`);
      continue;
    }
    if (await fs.exists(check.normalizedPath)) {
      const content = await fs.readFile(check.normalizedPath);
      const indexed = indexer?.getFileEntry(check.normalizedPath);
      const symHeader =
        indexed && indexed.symbols.length > 0
          ? `[Symbols: ${indexed.symbols.map((s) => `${s.exported ? 'export ' : ''}${s.kind} ${s.name}@L${s.line}`).join(', ')}]\n`
          : '';
      blocks.push(`--- File @${check.normalizedPath} ---\n${symHeader}${content.slice(0, 15000)}`);
    }
  }

  for (const folder of folders) {
    const check = validateProjectPath(root, folder, { allowHiddenPaths });
    if (!check.ok) continue;
    try {
      const entries = await fs.listDir(check.normalizedPath);
      const listing = entries.map((e) => `${e.isDirectory ? '[dir]' : '[file]'} ${e.path}`).join('\n');
      blocks.push(`--- Folder @${check.normalizedPath}/ ---\n${listing}`);
    } catch {
      // Ignore missing folder
    }
  }

  if (symbols.length > 0) {
    const activeIndexer = indexer ?? new ProjectIndexer();
    if (!activeIndexer.hasScanned(root)) {
      await activeIndexer.scanProject(fs, { allowHiddenPaths });
    }
    for (const symToken of symbols) {
      const defs = activeIndexer.findSymbol(symToken);
      if (defs.length > 0) {
        const rendered = defs
          .slice(0, 4)
          .map(
            (d) =>
              `--- Symbol @${symToken} (${d.exported ? 'exported ' : ''}${d.kind} in ${d.filePath}:${d.line}) ---\nSignature: ${d.signature}\n${d.snippet}`
          )
          .join('\n\n');
        blocks.push(rendered);
      } else {
        // Extensionless file fallback (e.g. @Makefile, @Dockerfile)
        const check = validateProjectPath(root, symToken, { allowHiddenPaths });
        if (check.ok && (await fs.exists(check.normalizedPath))) {
          const content = await fs.readFile(check.normalizedPath);
          blocks.push(`--- File @${check.normalizedPath} ---\n${content.slice(0, 15000)}`);
        }
      }
    }
  }

  return blocks.join('\n\n');
}

export function estimateTokensFromText(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

export function calculateCostUsd(
  promptTokens: number,
  completionTokens: number,
  pricePer1MInput = 0,
  pricePer1MOutput = 0
): number {
  const inputCost = (promptTokens / 1_000_000) * pricePer1MInput;
  const outputCost = (completionTokens / 1_000_000) * pricePer1MOutput;
  return Number((inputCost + outputCost).toFixed(6));
}

export function mergeUsage(base: TokenUsage, delta: Partial<TokenUsage>): TokenUsage {
  const promptTokens = base.promptTokens + (delta.promptTokens ?? 0);
  const completionTokens = base.completionTokens + (delta.completionTokens ?? 0);
  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    estimatedCostUsd: Number((base.estimatedCostUsd + (delta.estimatedCostUsd ?? 0)).toFixed(6)),
  };
}

export function summarizeConversationIfNeeded(
  messages: ChatMessage[],
  thresholdTokens = 18000
): { messages: ChatMessage[]; summarized: boolean } {
  const estimated = messages.reduce((acc, m) => acc + estimateTokensFromText(m.content), 0);
  if (estimated <= thresholdTokens || messages.length <= 8) {
    return { messages, summarized: false };
  }

  const headCount = Math.max(1, messages.length - 6);
  const older = messages.slice(0, headCount);
  const recent = messages.slice(headCount);

  const bulletPoints = older
    .filter((m) => m.role !== 'system')
    .map((m) => {
      const prefix = m.role === 'user' ? 'User' : 'Assistant';
      const snippet = m.content.replace(/\s+/g, ' ').trim().slice(0, 180);
      const edited = m.diffs?.map((d) => d.path).join(', ');
      return `- ${prefix}: ${snippet}${edited ? ` [Modified: ${edited}]` : ''}`;
    })
    .slice(-14);

  const summaryMessage: ChatMessage = {
    id: `summary-${Date.now()}`,
    role: 'system',
    createdAt: Date.now(),
    isSummary: true,
    content: `[Compressed conversation history (${older.length} earlier turns)]\n${bulletPoints.join('\n')}`,
  };

  return {
    messages: [summaryMessage, ...recent],
    summarized: true,
  };
}
