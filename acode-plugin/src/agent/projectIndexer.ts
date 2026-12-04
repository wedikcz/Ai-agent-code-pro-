import type { FileSystemAdapter } from '../types';
import type { StorageBackend } from '../storage/chatStore';
import { getDefaultStorageBackend } from '../storage/chatStore.ts';
import { validateProjectPath } from '../security/sandboxGuard.ts';

export type SymbolKind =
  | 'function'
  | 'class'
  | 'interface'
  | 'type'
  | 'const'
  | 'method'
  | 'jsdoc'
  | 'heading';

export interface SymbolDefinition {
  name: string;
  kind: SymbolKind;
  exported: boolean;
  filePath: string;
  line: number;
  signature: string;
  snippet: string;
  parentSymbol?: string;
  jsdoc?: string;
  jsdocTags?: string[];
}

export interface JsDocBlockInfo {
  startLine: number;
  endLine: number;
  summary: string;
  tags: Array<{ tag: string; raw: string }>;
  declaredSymbol?: {
    name: string;
    tag: string;
    parentSymbol?: string;
    exported: boolean;
  };
}

export interface IndexedFileEntry {
  path: string;
  language: string;
  lineCount: number;
  sizeBytes: number;
  contentHash: string;
  indexedAt: number;
  symbols: SymbolDefinition[];
}

export interface ProjectIndexSnapshot {
  projectRoot: string;
  lastIndexedAt: number;
  fileCount: number;
  symbolCount: number;
  exportedSymbolCount: number;
  bufferBytes: number;
  files: IndexedFileEntry[];
}

export interface MentionSuggestion {
  kind: 'file' | 'symbol';
  token: string;
  label: string;
  detail: string;
  exported?: boolean;
}

export interface ProjectIndexerOptions {
  maxBufferBytes?: number;
  maxFiles?: number;
  maxFileSizeBytes?: number;
  storage?: StorageBackend;
}

function fastHash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

function detectLanguage(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, string> = {
    ts: 'typescript',
    tsx: 'typescriptreact',
    js: 'javascript',
    jsx: 'javascriptreact',
    mjs: 'javascript',
    cjs: 'javascript',
    py: 'python',
    kt: 'kotlin',
    java: 'java',
    rs: 'rust',
    go: 'go',
    css: 'css',
    html: 'html',
    json: 'json',
    md: 'markdown',
  };
  return map[ext] ?? 'text';
}

const IGNORED_METHOD_NAMES = new Set([
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'return',
  'throw',
  'else',
  'try',
  'finally',
  'super',
  'new',
]);

function countBraceDeltaOutsideStrings(line: string): number {
  let delta = 0;
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    const prev = i > 0 ? line[i - 1] : '';
    const next = i + 1 < line.length ? line[i + 1] : '';
    if (!inSingle && !inDouble && !inBacktick && ch === '/' && next === '/') {
      break;
    }
    if (ch === "'" && !inDouble && !inBacktick && prev !== '\\') {
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle && !inBacktick && prev !== '\\') {
      inDouble = !inDouble;
      continue;
    }
    if (ch === '`' && !inSingle && !inDouble && prev !== '\\') {
      inBacktick = !inBacktick;
      continue;
    }
    if (!inSingle && !inDouble && !inBacktick) {
      if (ch === '{') delta += 1;
      else if (ch === '}') delta -= 1;
    }
  }
  return delta;
}

export function parseJsDocBlocks(content: string): JsDocBlockInfo[] {
  const lines = content.split('\n');
  const blocks: JsDocBlockInfo[] = [];

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const openIdx = line.indexOf('/**');
    if (openIdx === -1) {
      i += 1;
      continue;
    }

    const startLine = i;
    let endLine = i;
    const rawLines: string[] = [];

    if (line.indexOf('*/', openIdx + 3) !== -1) {
      const closeIdx = line.indexOf('*/', openIdx + 3);
      rawLines.push(line.slice(openIdx + 3, closeIdx));
    } else {
      rawLines.push(line.slice(openIdx + 3));
      let j = i + 1;
      while (j < lines.length) {
        const cur = lines[j];
        const closeIdx = cur.indexOf('*/');
        if (closeIdx !== -1) {
          rawLines.push(cur.slice(0, closeIdx));
          endLine = j;
          break;
        }
        rawLines.push(cur);
        endLine = j;
        j += 1;
      }
    }

    const cleanedLines = rawLines
      .map((l) => l.replace(/^\s*\*\s?/, '').trim())
      .filter((l) => l.length > 0);

    const summaryParts: string[] = [];
    const tags: Array<{ tag: string; raw: string }> = [];
    for (const l of cleanedLines) {
      const tagMatch = l.match(/^@([a-zA-Z0-9_-]+)(?:\s+(.*))?$/);
      if (tagMatch) {
        const tag = `@${tagMatch[1].toLowerCase()}`;
        const raw = (tagMatch[2] ?? '').trim();
        tags.push({ tag, raw });
        if ((tag === '@description' || tag === '@summary') && raw && summaryParts.length === 0) {
          summaryParts.push(raw);
        }
      } else if (tags.length === 0) {
        summaryParts.push(l);
      }
    }

    const hasPrivate = tags.some((t) => t.tag === '@private' || t.tag === '@internal');
    const hasExplicitPublic = tags.some((t) => t.tag === '@public' || t.tag === '@export');
    const memberOfTag = tags.find((t) => t.tag === '@memberof');
    const memberOf = memberOfTag?.raw.split(/\s+/)[0]?.replace(/^module:/, '');

    let declaredSymbol: JsDocBlockInfo['declaredSymbol'];
    for (const t of tags) {
      if (
        t.tag === '@typedef' ||
        t.tag === '@callback' ||
        t.tag === '@namespace' ||
        t.tag === '@module' ||
        t.tag === '@name' ||
        t.tag === '@interface' ||
        t.tag === '@class' ||
        t.tag === '@function' ||
        t.tag === '@method'
      ) {
        const withoutType = t.raw.replace(/^\{[^}]*\}\s*/, '').trim();
        const token = withoutType.split(/\s+/)[0]?.replace(/^\[|\]$/g, '').split('=')[0] ?? '';
        if (!token) continue;
        const hashIdx = token.indexOf('#');
        const dotIdx = token.indexOf('.');
        const sepIdx = hashIdx !== -1 ? hashIdx : dotIdx;
        const symName = sepIdx !== -1 ? token.slice(sepIdx + 1) : token;
        const parent = sepIdx !== -1 ? token.slice(0, sepIdx) : memberOf;
        if (/^[a-zA-Z_$][a-zA-Z0-9_$.-]*$/.test(symName)) {
          const defaultPublic =
            t.tag === '@typedef' ||
            t.tag === '@callback' ||
            t.tag === '@namespace' ||
            t.tag === '@module' ||
            t.tag === '@interface';
          declaredSymbol = {
            name: symName,
            tag: t.tag,
            parentSymbol: parent || undefined,
            exported: !hasPrivate && (hasExplicitPublic || defaultPublic),
          };
          break;
        }
      }
    }

    blocks.push({
      startLine,
      endLine,
      summary: summaryParts.join(' ').slice(0, 180),
      tags,
      declaredSymbol,
    });

    i = endLine + 1;
  }

  return blocks;
}

export function extractSymbolsFromSource(filePath: string, content: string): SymbolDefinition[] {
  const lang = detectLanguage(filePath);
  const lines = content.split('\n');
  const symbols: SymbolDefinition[] = [];
  const seen = new Set<string>();
  const explicitlyExportedNames = new Set<string>();

  const jsDocBlocks =
    lang === 'markdown' ? [] : parseJsDocBlocks(content);
  const jsDocByFollowingLine = new Map<number, JsDocBlockInfo>();

  for (const block of jsDocBlocks) {
    let targetIdx = block.endLine + 1;
    while (targetIdx < lines.length) {
      const nextTrim = lines[targetIdx].trim();
      if (!nextTrim || nextTrim.startsWith('@') || nextTrim.startsWith('//')) {
        targetIdx += 1;
        continue;
      }
      break;
    }
    if (targetIdx < lines.length) {
      jsDocByFollowingLine.set(targetIdx, block);
    }
  }

  const pushSym = (
    name: string,
    kind: SymbolKind,
    lineIdx: number,
    signature: string,
    exported: boolean,
    extra: { parentSymbol?: string; jsdoc?: string; jsdocTags?: string[] } = {}
  ) => {
    if (!name || IGNORED_METHOD_NAMES.has(name)) return;
    const lineNum = lineIdx + 1;
    const dedupeKey = `${kind}:${extra.parentSymbol ?? ''}:${name}:${lineNum}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    const snippet = lines
      .slice(lineIdx, Math.min(lines.length, lineIdx + 6))
      .join('\n')
      .slice(0, 420);
    const attachedDoc = extra.jsdoc === undefined ? jsDocByFollowingLine.get(lineIdx) : undefined;
    const jsdocSummary = extra.jsdoc ?? (attachedDoc?.summary || undefined);
    const jsdocTags =
      extra.jsdocTags ??
      (attachedDoc && attachedDoc.tags.length > 0
        ? attachedDoc.tags.map((t) => (t.raw ? `${t.tag} ${t.raw.split(/\s+/)[0]}` : t.tag)).slice(0, 8)
        : undefined);

    symbols.push({
      name,
      kind,
      exported,
      filePath,
      line: lineNum,
      signature: signature.trim().slice(0, 140),
      snippet,
      ...(extra.parentSymbol ? { parentSymbol: extra.parentSymbol } : {}),
      ...(jsdocSummary ? { jsdoc: jsdocSummary } : {}),
      ...(jsdocTags && jsdocTags.length > 0 ? { jsdocTags } : {}),
    });
  };

  if (lang === 'markdown') {
    lines.forEach((line, idx) => {
      const m = line.match(/^(#{1,3})\s+(.+)$/);
      if (m) {
        const cleanTitle = m[2].trim().replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '');
        if (cleanTitle) {
          pushSym(cleanTitle, 'heading', idx, m[0], true);
        }
      }
    });
    return symbols;
  }

  if (lang === 'python') {
    let activePyClass: { name: string; indent: number; exported: boolean } | null = null;
    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return;
      const indent = line.length - line.trimStart().length;
      if (activePyClass && indent <= activePyClass.indent && !trimmed.startsWith('@')) {
        activePyClass = null;
      }
      const clsMatch = line.match(/^(\s*)class\s+([a-zA-Z_][a-zA-Z0-9_]*)/);
      if (clsMatch) {
        const name = clsMatch[2];
        const exported = !name.startsWith('_');
        activePyClass = { name, indent: clsMatch[1].length, exported };
        pushSym(name, 'class', idx, trimmed, exported);
        return;
      }
      const fnMatch = line.match(/^(\s*)(?:async\s+)?def\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/);
      if (fnMatch) {
        const name = fnMatch[2];
        if (activePyClass && fnMatch[1].length > activePyClass.indent) {
          pushSym(name, 'method', idx, `${activePyClass.name}.${trimmed}`, activePyClass.exported && !name.startsWith('_'), {
            parentSymbol: activePyClass.name,
          });
        } else {
          pushSym(name, 'function', idx, trimmed, !name.startsWith('_'));
        }
      }
    });
    return symbols;
  }

  if (lang === 'rust' || lang === 'go' || lang === 'kotlin' || lang === 'java') {
    const typeStack: Array<{ name: string; bodyDepth: number; exported: boolean }> = [];
    let braceDepth = 0;

    lines.forEach((line, idx) => {
      const delta = countBraceDeltaOutsideStrings(line);
      const clsMatch = line.match(/^\s*(pub\s+|public\s+|private\s+|internal\s+)?(?:data\s+|abstract\s+|open\s+)?(?:class|struct|interface|enum|trait|impl)\s+([a-zA-Z_][a-zA-Z0-9_]*)/);
      if (clsMatch) {
        const name = clsMatch[2];
        const vis = (clsMatch[1] ?? '').trim();
        const isExported =
          lang === 'go'
            ? /^[A-Z]/.test(name)
            : lang === 'rust'
              ? vis === 'pub' || line.includes('impl ')
              : vis !== 'private';
        if (!line.includes('impl ')) {
          pushSym(name, 'class', idx, line, isExported);
        }
        if (delta > 0) {
          typeStack.push({ name, bodyDepth: braceDepth + delta, exported: isExported });
        }
      } else {
        const fnMatch = line.match(/^\s*(pub\s+|public\s+|private\s+|protected\s+)?(?:override\s+|suspend\s+|static\s+|async\s+)*(?:fn|func|fun)\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/);
        if (fnMatch) {
          const name = fnMatch[2];
          const vis = (fnMatch[1] ?? '').trim();
          const activeParent = typeStack[typeStack.length - 1];
          const isExported =
            lang === 'go'
              ? /^[A-Z]/.test(name)
              : lang === 'rust'
                ? vis === 'pub'
                : vis !== 'private';
          if (activeParent && braceDepth >= activeParent.bodyDepth) {
            pushSym(name, 'method', idx, `${activeParent.name}.${name}()`, activeParent.exported && isExported, {
              parentSymbol: activeParent.name,
            });
          } else {
            pushSym(name, 'function', idx, line, isExported);
          }
        }
      }

      braceDepth = Math.max(0, braceDepth + delta);
      while (typeStack.length > 0 && braceDepth < typeStack[typeStack.length - 1].bodyDepth) {
        typeStack.pop();
      }
    });
    return symbols;
  }

  // Index standalone JSDoc symbol tags (@typedef, @callback, @namespace, @module, @name, @method)
  for (const block of jsDocBlocks) {
    if (!block.declaredSymbol) continue;
    const { name, tag, parentSymbol, exported } = block.declaredSymbol;
    const tagList = block.tags.map((t) => (t.raw ? `${t.tag} ${t.raw.split(/\s+/)[0]}` : t.tag)).slice(0, 8);
    const matchingTag = block.tags.find((t) => t.tag === tag);
    const sig = matchingTag ? `${matchingTag.tag} ${matchingTag.raw}`.trim() : `${tag} ${name}`;
    pushSym(name, 'jsdoc', block.startLine, sig, exported, {
      parentSymbol,
      jsdoc: block.summary || sig,
      jsdocTags: tagList,
    });
  }

  // Pre-scan JS/TS named re-exports (`export { a, b }`) & CommonJS (`module.exports = { a, b }`)
  const exportListMatches = content.matchAll(
    /(?:export\s*\{([^}]+)\}|module\.exports\s*=\s*\{([^}]+)\})/g
  );
  for (const m of exportListMatches) {
    const inner = m[1] || m[2] || '';
    inner.split(',').forEach((part) => {
      const clean = part.trim().split(/\s+as\s+/)[0]?.split(':')[0]?.trim();
      if (clean && /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(clean)) {
        explicitlyExportedNames.add(clean);
      }
    });
  }

  // JS / TS / JSX / TSX with balanced class-scope tracking
  const classStack: Array<{ name: string; exported: boolean; bodyDepth: number }> = [];
  let braceDepth = 0;

  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    const delta = countBraceDeltaOutsideStrings(line);
    const activeClass = classStack[classStack.length - 1];
    const inClassBody = Boolean(activeClass && braceDepth === activeClass.bodyDepth);

    if (
      trimmed &&
      !trimmed.startsWith('//') &&
      !trimmed.startsWith('/*') &&
      !trimmed.startsWith('*') &&
      !trimmed.startsWith('*/')
    ) {
      const clsDecl = trimmed.match(/^(export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([a-zA-Z_$][a-zA-Z0-9_$]*)/);
      if (clsDecl) {
        const name = clsDecl[2];
        const isExported = Boolean(clsDecl[1]) || explicitlyExportedNames.has(name);
        pushSym(name, 'class', idx, trimmed, isExported);
        if (delta > 0) {
          classStack.push({ name, exported: isExported, bodyDepth: braceDepth + delta });
        } else if (lines[idx + 1]?.includes('{')) {
          classStack.push({ name, exported: isExported, bodyDepth: braceDepth + 1 });
        }
        braceDepth = Math.max(0, braceDepth + delta);
        return;
      }

      if (inClassBody && activeClass) {
        // Class method declaration (single-line or multi-line params)
        let headerText = trimmed;
        if (headerText.includes('(') && !headerText.includes('{') && idx + 1 < lines.length) {
          headerText = lines
            .slice(idx, Math.min(lines.length, idx + 4))
            .map((l) => l.trim())
            .join(' ');
        }

        const methodDecl = headerText.match(
          /^(?:(public|private|protected)\s+)?(?:(?:static|async|readonly|override|abstract)\s+)*(?:(get|set)\s+)?(\*\s*)?([a-zA-Z_$][a-zA-Z0-9_$]*)\s*\(([^)]*)\)\s*(?::\s*[^{]+)?\{/
        );
        const arrowFieldDecl = trimmed.match(
          /^(?:(public|private|protected)\s+)?(?:(?:static|readonly|override)\s+)*([a-zA-Z_$][a-zA-Z0-9_$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[a-zA-Z_$][a-zA-Z0-9_$]*)(?:\s*:\s*[^={]+)?\s*=>/
        );

        if (methodDecl) {
          const visibility = methodDecl[1] ?? 'public';
          const accessor = methodDecl[2] ? `${methodDecl[2]} ` : '';
          const methodName = methodDecl[4];
          const params = methodDecl[5].trim();
          const methodExported = activeClass.exported && visibility !== 'private';
          pushSym(
            methodName,
            'method',
            idx,
            `${activeClass.name}.${accessor}${methodName}(${params})`,
            methodExported,
            { parentSymbol: activeClass.name }
          );
          braceDepth = Math.max(0, braceDepth + delta);
          while (classStack.length > 0 && braceDepth < classStack[classStack.length - 1].bodyDepth) {
            classStack.pop();
          }
          return;
        }

        if (arrowFieldDecl) {
          const visibility = arrowFieldDecl[1] ?? 'public';
          const methodName = arrowFieldDecl[2];
          pushSym(
            methodName,
            'method',
            idx,
            `${activeClass.name}.${trimmed}`,
            activeClass.exported && visibility !== 'private',
            { parentSymbol: activeClass.name }
          );
          braceDepth = Math.max(0, braceDepth + delta);
          while (classStack.length > 0 && braceDepth < classStack[classStack.length - 1].bodyDepth) {
            classStack.pop();
          }
          return;
        }
      }

      const fnDecl = trimmed.match(/^(export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*([a-zA-Z_$][a-zA-Z0-9_$]*)\s*[<(]/);
      if (fnDecl) {
        const name = fnDecl[2];
        pushSym(name, 'function', idx, trimmed, Boolean(fnDecl[1]) || explicitlyExportedNames.has(name));
      } else {
        const ifaceDecl = trimmed.match(/^(export\s+)?interface\s+([a-zA-Z_$][a-zA-Z0-9_$]*)/);
        if (ifaceDecl) {
          const name = ifaceDecl[2];
          pushSym(name, 'interface', idx, trimmed, Boolean(ifaceDecl[1]) || explicitlyExportedNames.has(name));
        } else {
          const typeDecl = trimmed.match(/^(export\s+)?type\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*[=<]/);
          if (typeDecl) {
            const name = typeDecl[2];
            pushSym(name, 'type', idx, trimmed, Boolean(typeDecl[1]) || explicitlyExportedNames.has(name));
          } else {
            const cjsAssign = trimmed.match(/^(?:module\.)?exports\.([a-zA-Z_$][a-zA-Z0-9_$]*)\s*=\s*(?:async\s*)?(?:function|\(|[a-zA-Z_$])/);
            if (cjsAssign) {
              pushSym(cjsAssign[1], 'function', idx, trimmed, true);
            } else {
              const arrowOrConst = trimmed.match(
                /^(export\s+)?(?:const|let)\s+([a-zA-Z_$][a-zA-Z0-9_$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[a-zA-Z_$][a-zA-Z0-9_$]*)(?:\s*:\s*[^={]+)?\s*=>|^(export\s+)?const\s+([A-Z][A-Z0-9_]{2,})\s*=/
              );
              if (arrowOrConst) {
                const symName = arrowOrConst[2] || arrowOrConst[4];
                const isExported = Boolean(arrowOrConst[1] || arrowOrConst[3]) || explicitlyExportedNames.has(symName);
                pushSym(symName, arrowOrConst[2] ? 'function' : 'const', idx, trimmed, isExported);
              }
            }
          }
        }
      }
    }

    braceDepth = Math.max(0, braceDepth + delta);
    while (classStack.length > 0 && braceDepth < classStack[classStack.length - 1].bodyDepth) {
      classStack.pop();
    }
  });

  return symbols;
}

export class ProjectIndexer {
  private readonly storageKey = 'acode_ai_agent_pro_project_index_v1';
  private readonly maxBufferBytes: number;
  private readonly maxFiles: number;
  private readonly maxFileSizeBytes: number;
  private storage: StorageBackend;

  private projectRoot = '';
  private lastIndexedAt = 0;
  private fileEntries = new Map<string, IndexedFileEntry>();
  private symbolLookup = new Map<string, SymbolDefinition[]>();
  private currentBufferBytes = 0;

  constructor(options: ProjectIndexerOptions = {}) {
    this.maxBufferBytes = options.maxBufferBytes ?? 512 * 1024;
    this.maxFiles = options.maxFiles ?? 400;
    this.maxFileSizeBytes = options.maxFileSizeBytes ?? 120 * 1024;
    this.storage = options.storage ?? getDefaultStorageBackend();
    this.hydrateFromStorage();
  }

  async scanProject(
    fs: FileSystemAdapter,
    options: { allowHiddenPaths?: boolean; force?: boolean } = {}
  ): Promise<ProjectIndexSnapshot> {
    const root = fs.getProjectRoot();
    if (this.projectRoot && this.projectRoot !== root) {
      this.clear();
    }
    this.projectRoot = root;

    const walked = await fs.walkFiles(6);
    const allowHidden = Boolean(options.allowHiddenPaths);
    const validPaths: string[] = [];

    for (const relPath of walked) {
      if (validPaths.length >= this.maxFiles) break;
      const check = validateProjectPath(root, relPath, { allowHiddenPaths: allowHidden });
      if (!check.ok) continue;
      validPaths.push(check.normalizedPath);
    }

    const validSet = new Set(validPaths);
    for (const existingPath of Array.from(this.fileEntries.keys())) {
      if (!validSet.has(existingPath)) {
        this.removeEntry(existingPath);
      }
    }

    for (const relPath of validPaths) {
      await this.indexSingleFile(fs, relPath, Boolean(options.force));
    }

    this.lastIndexedAt = Date.now();
    this.persistToStorage();
    return this.getSnapshot();
  }

  async updateFile(fs: FileSystemAdapter, relPath: string, allowHiddenPaths = false): Promise<void> {
    const root = fs.getProjectRoot();
    if (!this.projectRoot) this.projectRoot = root;
    const check = validateProjectPath(root, relPath, { allowHiddenPaths });
    if (!check.ok) return;

    if (!(await fs.exists(check.normalizedPath))) {
      this.invalidateFile(check.normalizedPath);
      return;
    }

    await this.indexSingleFile(fs, check.normalizedPath, true);
    this.lastIndexedAt = Date.now();
    this.persistToStorage();
  }

  invalidateFile(relPath: string): void {
    const normalized = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
    if (this.fileEntries.has(normalized)) {
      this.removeEntry(normalized);
      this.lastIndexedAt = Date.now();
      this.persistToStorage();
    }
  }

  clear(): void {
    this.fileEntries.clear();
    this.symbolLookup.clear();
    this.currentBufferBytes = 0;
    this.lastIndexedAt = 0;
    this.storage.removeItem(this.storageKey);
  }

  hasScanned(projectRoot?: string): boolean {
    if (this.fileEntries.size === 0) return false;
    if (projectRoot && this.projectRoot && this.projectRoot !== projectRoot) return false;
    return true;
  }

  getStats(): {
    projectRoot: string;
    fileCount: number;
    symbolCount: number;
    exportedSymbolCount: number;
    bufferBytes: number;
    lastIndexedAt: number;
  } {
    let symbolCount = 0;
    let exportedSymbolCount = 0;
    for (const defs of this.symbolLookup.values()) {
      symbolCount += defs.length;
      for (const d of defs) {
        if (d.exported) exportedSymbolCount++;
      }
    }
    return {
      projectRoot: this.projectRoot,
      fileCount: this.fileEntries.size,
      symbolCount,
      exportedSymbolCount,
      bufferBytes: this.currentBufferBytes,
      lastIndexedAt: this.lastIndexedAt,
    };
  }

  getSnapshot(): ProjectIndexSnapshot {
    const stats = this.getStats();
    return {
      ...stats,
      files: Array.from(this.fileEntries.values()).sort((a, b) => a.path.localeCompare(b.path)),
    };
  }

  getExportedSymbols(): SymbolDefinition[] {
    const out: SymbolDefinition[] = [];
    for (const entry of this.fileEntries.values()) {
      for (const sym of entry.symbols) {
        if (sym.exported) out.push(sym);
      }
    }
    return out.sort((a, b) => a.filePath.localeCompare(b.filePath) || a.line - b.line);
  }

  findSymbol(symbolName: string): SymbolDefinition[] {
    const clean = symbolName.trim();
    if (!clean) return [];

    // Support exact @symbolName, @file#symbolName, and @ClassName.methodName
    const hashIdx = clean.indexOf('#');
    if (hashIdx !== -1) {
      const targetFile = clean.slice(0, hashIdx);
      const targetSym = clean.slice(hashIdx + 1);
      const entry = this.fileEntries.get(targetFile);
      if (entry) {
        return entry.symbols.filter((s) => s.name === targetSym);
      }
      // Also match ClassName#methodName
      const memberHits: SymbolDefinition[] = [];
      for (const def of this.symbolLookup.get(targetSym) ?? []) {
        if (def.parentSymbol === targetFile) memberHits.push(def);
      }
      return memberHits;
    }

    const dotIdx = clean.indexOf('.');
    if (dotIdx !== -1) {
      const parentName = clean.slice(0, dotIdx);
      const memberName = clean.slice(dotIdx + 1);
      const defs = this.symbolLookup.get(memberName) ?? [];
      const memberHits = defs.filter(
        (d) => d.parentSymbol?.toLowerCase() === parentName.toLowerCase()
      );
      if (memberHits.length > 0) return memberHits;
    }

    const exact = this.symbolLookup.get(clean);
    if (exact && exact.length > 0) return exact;

    const lower = clean.toLowerCase();
    const caseInsensitive: SymbolDefinition[] = [];
    for (const [name, defs] of this.symbolLookup.entries()) {
      if (name.toLowerCase() === lower) {
        caseInsensitive.push(...defs);
      }
    }
    return caseInsensitive;
  }

  getFileEntry(relPath: string): IndexedFileEntry | undefined {
    return this.fileEntries.get(relPath.replace(/\\/g, '/').replace(/^\.\//, ''));
  }

  getSuggestions(partialQuery: string, limit = 10): MentionSuggestion[] {
    const raw = partialQuery.trim();
    const q = raw.toLowerCase();

    // Support `@file#symbol` scoped completions (exact or partial file match)
    const hashIdx = raw.indexOf('#');
    if (hashIdx !== -1) {
      const targetFile = raw.slice(0, hashIdx);
      const symQuery = raw.slice(hashIdx + 1).toLowerCase();
      const exactEntry = this.getFileEntry(targetFile);
      const matchedEntries = exactEntry
        ? [exactEntry]
        : Array.from(this.fileEntries.values()).filter((e) =>
            !targetFile || e.path.toLowerCase().includes(targetFile.toLowerCase())
          );
      if (matchedEntries.length === 0) return [];
      const scoped: MentionSuggestion[] = [];
      for (const entry of matchedEntries) {
        for (const s of entry.symbols) {
          if (!symQuery || s.name.toLowerCase().includes(symQuery)) {
            scoped.push({
              kind: 'symbol',
              token: `${entry.path}#${s.name}`,
              label: `@${entry.path}#${s.name}`,
              detail: `${s.exported ? 'exported ' : ''}${s.kind} · L${s.line}`,
              exported: s.exported,
            });
          }
        }
      }
      return scoped
        .sort((a, b) => Number(Boolean(b.exported)) - Number(Boolean(a.exported)) || a.token.localeCompare(b.token))
        .slice(0, limit);
    }

    const fileHits: MentionSuggestion[] = [];
    const symbolHits: MentionSuggestion[] = [];

    for (const entry of this.fileEntries.values()) {
      if (!q || entry.path.toLowerCase().includes(q)) {
        const exportedCount = entry.symbols.filter((s) => s.exported).length;
        fileHits.push({
          kind: 'file',
          token: entry.path,
          label: `@${entry.path}`,
          detail: `${entry.language} · ${exportedCount} exported / ${entry.symbols.length} total`,
        });
      }
    }

    for (const [name, defs] of this.symbolLookup.entries()) {
      const primary = defs.find((d) => d.exported) ?? defs[0];
      if (!primary) continue;
      const qualified = primary.parentSymbol ? `${primary.parentSymbol}.${name}` : name;
      if (
        !q ||
        name.toLowerCase().includes(q) ||
        qualified.toLowerCase().includes(q) ||
        primary.filePath.toLowerCase().includes(q) ||
        (primary.jsdoc?.toLowerCase().includes(q) ?? false)
      ) {
        const displayKind = primary.parentSymbol ? `${primary.parentSymbol}.${primary.kind}` : primary.kind;
        symbolHits.push({
          kind: 'symbol',
          token: primary.parentSymbol && primary.kind === 'method' ? `${primary.parentSymbol}.${name}` : name,
          label: `@${primary.parentSymbol && primary.kind === 'method' ? `${primary.parentSymbol}.${name}` : name}`,
          detail: `${primary.exported ? 'exported ' : ''}${displayKind} · ${primary.filePath}:${primary.line}${primary.jsdoc ? ` — ${primary.jsdoc.slice(0, 48)}` : ''}`,
          exported: primary.exported,
        });
      }
    }

    symbolHits.sort(
      (a, b) =>
        Number(Boolean(b.exported)) - Number(Boolean(a.exported)) ||
        a.token.localeCompare(b.token)
    );
    fileHits.sort((a, b) => a.token.localeCompare(b.token));

    if (q.includes('/') || q.startsWith('.')) {
      return [...fileHits, ...symbolHits].slice(0, limit);
    }

    const symBudget = Math.min(symbolHits.length, Math.max(4, Math.ceil(limit / 2)));
    const fileBudget = Math.max(2, limit - symBudget);
    const combined = [...symbolHits.slice(0, symBudget), ...fileHits.slice(0, fileBudget)];
    if (combined.length < limit) {
      const seen = new Set(combined.map((c) => `${c.kind}:${c.token}`));
      for (const extra of [...symbolHits.slice(symBudget), ...fileHits.slice(fileBudget)]) {
        if (combined.length >= limit) break;
        const key = `${extra.kind}:${extra.token}`;
        if (!seen.has(key)) {
          seen.add(key);
          combined.push(extra);
        }
      }
    }
    return combined.slice(0, limit);
  }

  formatPromptContext(maxFiles = 40): string {
    if (this.fileEntries.size === 0) return '';
    const stats = this.getStats();
    const entries = Array.from(this.fileEntries.values())
      .sort((a, b) => a.path.localeCompare(b.path))
      .slice(0, maxFiles);

    const lines = entries.map((e) => {
      const ordered = [...e.symbols].sort(
        (a, b) => Number(b.exported) - Number(a.exported) || a.line - b.line
      );
      const syms = ordered
        .slice(0, 8)
        .map((s) => `${s.exported ? 'export ' : ''}${s.kind} ${s.name}@L${s.line}`);
      return `- ${e.path} (${e.lineCount}L)${syms.length > 0 ? `: ${syms.join(', ')}` : ''}`;
    });

    return [
      `Memory Store: ${stats.fileCount} indexed files, ${stats.exportedSymbolCount} exported definitions (${stats.symbolCount} total symbols).`,
      'Use @file or @symbol references to inspect full contents or definitions.',
      ...lines,
    ].join('\n');
  }

  formatStructureSummary(maxFiles = 40): string {
    return this.formatPromptContext(maxFiles);
  }

  private async indexSingleFile(fs: FileSystemAdapter, relPath: string, force: boolean): Promise<void> {
    try {
      const content = await fs.readFile(relPath);
      if (content.length > this.maxFileSizeBytes) return;

      const hash = fastHash(content);
      const existing = this.fileEntries.get(relPath);
      if (!force && existing && existing.contentHash === hash) {
        return;
      }

      if (existing) {
        this.removeEntry(relPath);
      }

      const symbols = extractSymbolsFromSource(relPath, content);
      const entry: IndexedFileEntry = {
        path: relPath,
        language: detectLanguage(relPath),
        lineCount: content === '' ? 0 : content.split('\n').length,
        sizeBytes: content.length,
        contentHash: hash,
        indexedAt: Date.now(),
        symbols,
      };

      const entryCostBytes = this.estimateEntryMemoryBytes(entry);
      while (this.currentBufferBytes + entryCostBytes > this.maxBufferBytes && this.fileEntries.size > 0) {
        const oldestKey = this.fileEntries.keys().next().value as string | undefined;
        if (!oldestKey) break;
        this.removeEntry(oldestKey);
      }

      this.fileEntries.set(relPath, entry);
      this.currentBufferBytes += entryCostBytes;

      for (const sym of symbols) {
        const list = this.symbolLookup.get(sym.name) ?? [];
        list.push(sym);
        this.symbolLookup.set(sym.name, list);
      }
    } catch {
      // Skip unreadable or binary files safely
    }
  }

  private removeEntry(relPath: string): void {
    const existing = this.fileEntries.get(relPath);
    if (!existing) return;

    this.currentBufferBytes = Math.max(
      0,
      this.currentBufferBytes - this.estimateEntryMemoryBytes(existing)
    );
    this.fileEntries.delete(relPath);

    for (const sym of existing.symbols) {
      const list = this.symbolLookup.get(sym.name);
      if (!list) continue;
      const filtered = list.filter((s) => s.filePath !== relPath);
      if (filtered.length === 0) {
        this.symbolLookup.delete(sym.name);
      } else {
        this.symbolLookup.set(sym.name, filtered);
      }
    }
  }

  private estimateEntryMemoryBytes(entry: IndexedFileEntry): number {
    return (
      entry.path.length * 2 +
      entry.symbols.reduce((sum, s) => sum + s.name.length * 2 + s.signature.length * 2 + s.snippet.length * 2 + 64, 96)
    );
  }

  private persistToStorage(): void {
    try {
      const compact = {
        projectRoot: this.projectRoot,
        lastIndexedAt: this.lastIndexedAt,
        files: Array.from(this.fileEntries.values()),
      };
      this.storage.setItem(this.storageKey, JSON.stringify(compact));
    } catch {
      // Ignore storage quota limitations in constrained webviews
    }
  }

  private hydrateFromStorage(): void {
    const raw = this.storage.getItem(this.storageKey);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as {
        projectRoot?: string;
        lastIndexedAt?: number;
        files?: IndexedFileEntry[];
      };
      this.projectRoot = parsed.projectRoot ?? '';
      this.lastIndexedAt = parsed.lastIndexedAt ?? 0;
      for (const entry of parsed.files ?? []) {
        const normalizedSymbols = (entry.symbols ?? []).map((sym) => ({
          ...sym,
          exported: Boolean(sym.exported),
        }));
        const normalizedEntry: IndexedFileEntry = {
          ...entry,
          symbols: normalizedSymbols,
        };
        this.fileEntries.set(normalizedEntry.path, normalizedEntry);
        this.currentBufferBytes += this.estimateEntryMemoryBytes(normalizedEntry);
        for (const sym of normalizedSymbols) {
          const list = this.symbolLookup.get(sym.name) ?? [];
          list.push(sym);
          this.symbolLookup.set(sym.name, list);
        }
      }
    } catch {
      // Start fresh on corrupt index payload
    }
  }
}
