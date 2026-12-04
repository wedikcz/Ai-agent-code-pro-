import type { AgentSkill, FileSystemAdapter } from '../types';
import { validateProjectPath } from '../security/sandboxGuard.ts';
import { loadProjectAgentsRules, loadProjectSkills } from './contextManager.ts';

export interface ProjectDirectoryTreeResult {
  projectRoot: string;
  files: string[];
  directories: string[];
  fileCount: number;
  dirCount: number;
  treeText: string;
  truncated: boolean;
}

export interface AgentsMdScanResult {
  found: boolean;
  path: string | null;
  content: string;
  constraints: string[];
}

export interface ScannedProjectContext {
  projectRoot: string;
  scannedAt: number;
  agentsMd: AgentsMdScanResult;
  directoryTree: ProjectDirectoryTreeResult;
  skills: AgentSkill[];
}

interface TreeNode {
  name: string;
  isDirectory: boolean;
  children: Map<string, TreeNode>;
}

function insertPathIntoTree(root: TreeNode, relPath: string): void {
  const parts = relPath.split('/').filter(Boolean);
  let cursor = root;
  parts.forEach((part, idx) => {
    const isDir = idx < parts.length - 1;
    let child = cursor.children.get(part);
    if (!child) {
      child = { name: part, isDirectory: isDir, children: new Map() };
      cursor.children.set(part, child);
    } else if (isDir) {
      child.isDirectory = true;
    }
    cursor = child;
  });
}

function renderAsciiTree(node: TreeNode, prefix = ''): string[] {
  const sorted = Array.from(node.children.values()).sort(
    (a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name)
  );
  const lines: string[] = [];
  sorted.forEach((child, idx) => {
    const isLast = idx === sorted.length - 1;
    const connector = isLast ? '└── ' : '├── ';
    const label = child.isDirectory ? `${child.name}/` : child.name;
    lines.push(`${prefix}${connector}${label}`);
    if (child.children.size > 0) {
      const nextPrefix = prefix + (isLast ? '    ' : '│   ');
      lines.push(...renderAsciiTree(child, nextPrefix));
    }
  });
  return lines;
}

export function extractAgentsConstraints(content: string): string[] {
  return content
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^(-|\*|\d+\.)\s+/.test(l))
    .map((l) => l.replace(/^(-|\*|\d+\.)\s+/, '').trim())
    .filter(Boolean)
    .slice(0, 40);
}

export async function findAgentsMd(fs: FileSystemAdapter): Promise<AgentsMdScanResult> {
  const root = fs.getProjectRoot();
  const candidates = ['AGENTS.md', '.agents/AGENTS.md', '.agents/rules.md'];

  // First check direct candidate files (always scan root AGENTS.md first)
  for (const candidate of candidates) {
    const check = validateProjectPath(root, candidate, { allowHiddenPaths: true });
    if (!check.ok) continue;
    try {
      if (await fs.exists(candidate)) {
        const raw = await fs.readFile(candidate);
        const content = raw.slice(0, 12000).trim();
        return {
          found: true,
          path: candidate,
          content,
          constraints: extractAgentsConstraints(content),
        };
      }
    } catch {
      // Try next candidate
    }
  }

  // Fallback: check walked project files for nested AGENTS.md
  try {
    const allFiles = await fs.walkFiles(4);
    const nested = allFiles.find(
      (f) => f === 'AGENTS.md' || f.endsWith('/AGENTS.md') || f.toLowerCase() === 'agents.md'
    );
    if (nested) {
      const raw = await fs.readFile(nested);
      const content = raw.slice(0, 12000).trim();
      return {
        found: true,
        path: nested,
        content,
        constraints: extractAgentsConstraints(content),
      };
    }
  } catch {
    // Ignore walk errors
  }

  // Final compatibility check with legacy loader
  const legacy = await loadProjectAgentsRules(fs);
  if (legacy) {
    return {
      found: true,
      path: legacy.path,
      content: legacy.content.trim(),
      constraints: extractAgentsConstraints(legacy.content),
    };
  }

  return {
    found: false,
    path: null,
    content: '',
    constraints: [],
  };
}

export async function scanProjectDirectoryTree(
  fs: FileSystemAdapter,
  options: { allowHiddenPaths?: boolean; maxEntries?: number } = {}
): Promise<ProjectDirectoryTreeResult> {
  const projectRoot = fs.getProjectRoot();
  const allowHiddenPaths = Boolean(options.allowHiddenPaths);
  const maxEntries = options.maxEntries ?? 250;

  let rawPaths: string[] = [];
  try {
    rawPaths = await fs.walkFiles(6);
  } catch {
    rawPaths = [];
  }

  const safeFiles: string[] = [];
  const dirSet = new Set<string>();

  for (const p of rawPaths.sort()) {
    const normalized = p.replace(/\\/g, '/').replace(/^\.\//, '');
    if (!normalized) continue;
    const isAgentsConfig =
      normalized === 'AGENTS.md' ||
      normalized.startsWith('.agents/');
    const check = validateProjectPath(projectRoot, normalized, {
      allowHiddenPaths: allowHiddenPaths || isAgentsConfig,
    });
    if (!check.ok) continue;

    safeFiles.push(check.normalizedPath);
    const parts = check.normalizedPath.split('/');
    for (let i = 1; i < parts.length; i++) {
      dirSet.add(parts.slice(0, i).join('/'));
    }
  }

  const truncated = safeFiles.length > maxEntries;
  const visibleFiles = safeFiles.slice(0, maxEntries);

  const rootNode: TreeNode = { name: '.', isDirectory: true, children: new Map() };
  for (const f of visibleFiles) {
    insertPathIntoTree(rootNode, f);
  }

  const renderedLines = renderAsciiTree(rootNode);
  const rootLabel = projectRoot.split('/').filter(Boolean).pop() || projectRoot || '.';
  const treeText = [
    `${rootLabel}/`,
    ...(renderedLines.length > 0 ? renderedLines : ['└── (empty project directory)']),
    ...(truncated ? [`... (${safeFiles.length - maxEntries} more files omitted)`] : []),
  ].join('\n');

  return {
    projectRoot,
    files: safeFiles,
    directories: Array.from(dirSet).sort(),
    fileCount: safeFiles.length,
    dirCount: dirSet.size,
    treeText,
    truncated,
  };
}

export async function scanProjectContext(
  fs: FileSystemAdapter,
  options: { allowHiddenPaths?: boolean; maxTreeEntries?: number } = {}
): Promise<ScannedProjectContext> {
  const [agentsMd, directoryTree, skills] = await Promise.all([
    findAgentsMd(fs),
    scanProjectDirectoryTree(fs, {
      allowHiddenPaths: options.allowHiddenPaths,
      maxEntries: options.maxTreeEntries,
    }),
    loadProjectSkills(fs),
  ]);

  return {
    projectRoot: fs.getProjectRoot(),
    scannedAt: Date.now(),
    agentsMd,
    directoryTree,
    skills,
  };
}

export function buildProjectSystemPromptInjection(
  context: ScannedProjectContext,
  baseSystemPrompt = ''
): string {
  const blocks: string[] = [];

  if (baseSystemPrompt.trim()) {
    blocks.push(baseSystemPrompt.trim());
  }

  blocks.push(
    `[Project Directory Tree (${context.directoryTree.fileCount} files, ${context.directoryTree.dirCount} dirs)]\n${context.directoryTree.treeText}`
  );

  if (context.agentsMd.found) {
    blocks.push(
      `[Project Constraints (${context.agentsMd.path}) — MANDATORY COMPLIANCE]\n` +
        `You MUST adhere strictly to every constraint and rule specified in ${context.agentsMd.path} before planning, editing files, or running commands:\n` +
        context.agentsMd.content
    );
  }

  if (context.skills.length > 0) {
    blocks.push(
      `[Available Project Skills (.agents/skills)]\n` +
        context.skills
          .map((s) => `- ${s.name}: ${s.description}\n${s.instructions.slice(0, 1200)}`)
          .join('\n\n')
    );
  }

  return blocks.join('\n\n');
}

export async function injectProjectContextSystemPrompt(
  baseSystemPrompt: string,
  fs: FileSystemAdapter,
  options: { allowHiddenPaths?: boolean; maxTreeEntries?: number } = {}
): Promise<{ systemPrompt: string; context: ScannedProjectContext }> {
  const context = await scanProjectContext(fs, options);
  const systemPrompt = buildProjectSystemPromptInjection(context, baseSystemPrompt);
  return { systemPrompt, context };
}
