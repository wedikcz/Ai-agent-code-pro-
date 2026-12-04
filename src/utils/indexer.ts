import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { FileSystemAdapter } from '../../acode-plugin/src/types';
import {
  ProjectIndexer,
  extractSymbolsFromSource,
  parseJsDocBlocks,
  type IndexedFileEntry,
  type JsDocBlockInfo,
  type MentionSuggestion,
  type ProjectIndexSnapshot,
  type ProjectIndexerOptions,
  type SymbolDefinition,
  type SymbolKind,
} from '../../acode-plugin/src/agent/projectIndexer';
import {
  buildMentionContextBlock,
  parseMentions,
} from '../../acode-plugin/src/agent/contextManager';
import { validateProjectPath } from '../../acode-plugin/src/security/sandboxGuard';

export { extractSymbolsFromSource, parseJsDocBlocks };

export type {
  IndexedFileEntry,
  JsDocBlockInfo,
  MentionSuggestion,
  ProjectIndexSnapshot,
  ProjectIndexerOptions,
  SymbolDefinition,
  SymbolKind,
};

export interface SymbolFrequencyBucket {
  kind: SymbolKind;
  label: string;
  count: number;
  exportedCount: number;
  internalCount: number;
  fileCount: number;
}

export interface FileSymbolDensityEntry {
  path: string;
  language: string;
  totalSymbols: number;
  exportedSymbols: number;
  methods: number;
  jsdoc: number;
}

export interface ProjectIndexMapExport {
  exportedAt: string;
  formatVersion: string;
  projectRoot: string;
  summary: {
    fileCount: number;
    symbolCount: number;
    exportedSymbolCount: number;
    bufferBytes: number;
    lastIndexedAt: number;
  };
  symbolFrequency: SymbolFrequencyBucket[];
  files: Array<{
    path: string;
    language: string;
    lineCount: number;
    sizeBytes: number;
    contentHash: string;
    symbols: SymbolDefinition[];
  }>;
  indexMap: {
    byFile: Record<string, Array<{ name: string; kind: SymbolKind; line: number; exported: boolean; parentSymbol?: string; jsdoc?: string }>>;
    bySymbol: Record<string, Array<{ filePath: string; line: number; kind: SymbolKind; exported: boolean; parentSymbol?: string; signature: string; jsdoc?: string }>>;
    classes: Record<string, { filePath: string; line: number; methods: Array<{ name: string; line: number; signature: string; exported: boolean }> }>;
    jsdoc: Array<{ name: string; filePath: string; line: number; parentSymbol?: string; summary?: string; tags?: string[] }>;
  };
}

const SYMBOL_KIND_LABELS: Record<SymbolKind, string> = {
  function: 'Functions',
  method: 'Class Methods',
  class: 'Classes',
  jsdoc: 'JSDoc Symbols',
  interface: 'Interfaces',
  type: 'Type Aliases',
  const: 'Constants',
  heading: 'Headings',
};

const ALL_SYMBOL_KINDS: SymbolKind[] = [
  'function',
  'method',
  'class',
  'jsdoc',
  'interface',
  'type',
  'const',
  'heading',
];

export function indexSourceSymbols(filePath: string, content: string): SymbolDefinition[] {
  return extractSymbolsFromSource(filePath, content);
}

export function computeSymbolFrequency(snapshot: ProjectIndexSnapshot): SymbolFrequencyBucket[] {
  const counts = new Map<
    SymbolKind,
    { count: number; exportedCount: number; files: Set<string> }
  >();

  for (const kind of ALL_SYMBOL_KINDS) {
    counts.set(kind, { count: 0, exportedCount: 0, files: new Set() });
  }

  for (const file of snapshot.files) {
    for (const sym of file.symbols) {
      const bucket = counts.get(sym.kind) ?? {
        count: 0,
        exportedCount: 0,
        files: new Set<string>(),
      };
      bucket.count += 1;
      if (sym.exported) bucket.exportedCount += 1;
      bucket.files.add(file.path);
      counts.set(sym.kind, bucket);
    }
  }

  return ALL_SYMBOL_KINDS.map((kind) => {
    const b = counts.get(kind)!;
    return {
      kind,
      label: SYMBOL_KIND_LABELS[kind],
      count: b.count,
      exportedCount: b.exportedCount,
      internalCount: Math.max(0, b.count - b.exportedCount),
      fileCount: b.files.size,
    };
  }).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

export function computeFileSymbolDensity(
  snapshot: ProjectIndexSnapshot,
  limit = 8
): FileSymbolDensityEntry[] {
  return [...snapshot.files]
    .map((f) => ({
      path: f.path,
      language: f.language,
      totalSymbols: f.symbols.length,
      exportedSymbols: f.symbols.filter((s) => s.exported).length,
      methods: f.symbols.filter((s) => s.kind === 'method').length,
      jsdoc: f.symbols.filter((s) => s.kind === 'jsdoc' || Boolean(s.jsdoc)).length,
    }))
    .sort((a, b) => b.totalSymbols - a.totalSymbols || a.path.localeCompare(b.path))
    .slice(0, limit);
}

export function buildIndexMapExport(snapshot: ProjectIndexSnapshot): ProjectIndexMapExport {
  const byFile: ProjectIndexMapExport['indexMap']['byFile'] = {};
  const bySymbol: ProjectIndexMapExport['indexMap']['bySymbol'] = {};
  const classes: ProjectIndexMapExport['indexMap']['classes'] = {};
  const jsdoc: ProjectIndexMapExport['indexMap']['jsdoc'] = [];

  for (const file of [...snapshot.files].sort((a, b) => a.path.localeCompare(b.path))) {
    byFile[file.path] = file.symbols.map((s) => ({
      name: s.name,
      kind: s.kind,
      line: s.line,
      exported: s.exported,
      ...(s.parentSymbol ? { parentSymbol: s.parentSymbol } : {}),
      ...(s.jsdoc ? { jsdoc: s.jsdoc } : {}),
    }));

    for (const sym of file.symbols) {
      const symKey = sym.parentSymbol && sym.kind === 'method' ? `${sym.parentSymbol}.${sym.name}` : sym.name;
      const list = bySymbol[symKey] ?? [];
      list.push({
        filePath: sym.filePath,
        line: sym.line,
        kind: sym.kind,
        exported: sym.exported,
        ...(sym.parentSymbol ? { parentSymbol: sym.parentSymbol } : {}),
        signature: sym.signature,
        ...(sym.jsdoc ? { jsdoc: sym.jsdoc } : {}),
      });
      bySymbol[symKey] = list;

      if (sym.kind === 'class') {
        classes[sym.name] = classes[sym.name] ?? {
          filePath: sym.filePath,
          line: sym.line,
          methods: [],
        };
      } else if (sym.kind === 'method' && sym.parentSymbol) {
        const clsEntry = classes[sym.parentSymbol] ?? {
          filePath: sym.filePath,
          line: sym.line,
          methods: [],
        };
        clsEntry.methods.push({
          name: sym.name,
          line: sym.line,
          signature: sym.signature,
          exported: sym.exported,
        });
        classes[sym.parentSymbol] = clsEntry;
      }

      if (sym.kind === 'jsdoc' || sym.jsdoc) {
        jsdoc.push({
          name: sym.name,
          filePath: sym.filePath,
          line: sym.line,
          ...(sym.parentSymbol ? { parentSymbol: sym.parentSymbol } : {}),
          ...(sym.jsdoc ? { summary: sym.jsdoc } : {}),
          ...(sym.jsdocTags ? { tags: sym.jsdocTags } : {}),
        });
      }
    }
  }

  return {
    exportedAt: new Date().toISOString(),
    formatVersion: '1.3.3',
    projectRoot: snapshot.projectRoot,
    summary: {
      fileCount: snapshot.fileCount,
      symbolCount: snapshot.symbolCount,
      exportedSymbolCount: snapshot.exportedSymbolCount,
      bufferBytes: snapshot.bufferBytes,
      lastIndexedAt: snapshot.lastIndexedAt,
    },
    symbolFrequency: computeSymbolFrequency(snapshot),
    files: snapshot.files.map((f) => ({
      path: f.path,
      language: f.language,
      lineCount: f.lineCount,
      sizeBytes: f.sizeBytes,
      contentHash: f.contentHash,
      symbols: f.symbols,
    })),
    indexMap: {
      byFile,
      bySymbol,
      classes,
      jsdoc,
    },
  };
}

export function serializeIndexMapJson(snapshot: ProjectIndexSnapshot): string {
  return JSON.stringify(buildIndexMapExport(snapshot), null, 2);
}

export interface IndexerStats {
  projectRoot: string;
  fileCount: number;
  symbolCount: number;
  exportedSymbolCount: number;
  bufferBytes: number;
  lastIndexedAt: number;
}

export interface ScanOptions {
  allowHiddenPaths?: boolean;
  force?: boolean;
}

export function createRecordFileSystemAdapter(
  files: Record<string, string>,
  projectRoot = '/workspace'
): FileSystemAdapter {
  const entries = new Map<string, string>(Object.entries(files));
  return {
    getProjectRoot: () => projectRoot,
    listDir: async (
      relPath: string
    ): Promise<Array<{ name: string; path: string; isDirectory: boolean; size?: number }>> => {
      const prefix = relPath === '.' || !relPath ? '' : `${relPath.replace(/\/+$/, '')}/`;
      const seen = new Set<string>();
      const out: Array<{ name: string; path: string; isDirectory: boolean; size?: number }> = [];
      for (const key of entries.keys()) {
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
        });
      }
      return out.sort((a, b) => a.path.localeCompare(b.path));
    },
    readFile: async (relPath: string): Promise<string> => {
      const val = entries.get(relPath);
      if (val === undefined) throw new Error(`File not found: ${relPath}`);
      return val;
    },
    writeFile: async (relPath: string, content: string): Promise<void> => {
      entries.set(relPath, content);
    },
    deleteFile: async (relPath: string): Promise<void> => {
      entries.delete(relPath);
    },
    renameOrMove: async (oldRel: string, newRel: string): Promise<void> => {
      const content = entries.get(oldRel);
      if (content === undefined) throw new Error(`File not found: ${oldRel}`);
      entries.set(newRel, content);
      entries.delete(oldRel);
    },
    exists: async (relPath: string): Promise<boolean> => {
      if (entries.has(relPath)) return true;
      const prefix = `${relPath.replace(/\/+$/, '')}/`;
      for (const k of entries.keys()) {
        if (k.startsWith(prefix)) return true;
      }
      return false;
    },
    walkFiles: async (): Promise<string[]> => Array.from(entries.keys()).sort(),
    runTerminalCommand: async () => ({ exitCode: 1, stdout: '', stderr: 'Read-only map adapter' }),
    isTerminalAvailable: async () => false,
  };
}

function isFileSystemAdapter(
  source: FileSystemAdapter | Record<string, string>
): source is FileSystemAdapter {
  return typeof (source as FileSystemAdapter).walkFiles === 'function';
}

export class ProjectMemoryStore {
  private readonly indexer: ProjectIndexer;
  private activeFs: FileSystemAdapter | null = null;

  constructor(options: ProjectIndexerOptions = {}) {
    this.indexer = new ProjectIndexer(options);
  }

  async scanDirectory(
    source: FileSystemAdapter | Record<string, string>,
    options: ScanOptions & { projectRoot?: string } = {}
  ): Promise<ProjectIndexSnapshot> {
    const fsAdapter = isFileSystemAdapter(source)
      ? source
      : createRecordFileSystemAdapter(source, options.projectRoot ?? '/workspace');
    this.activeFs = fsAdapter;
    return this.indexer.scanProject(fsAdapter, {
      allowHiddenPaths: options.allowHiddenPaths,
      force: options.force,
    });
  }

  async updateFile(
    relPath: string,
    fsOverride?: FileSystemAdapter,
    allowHiddenPaths = false
  ): Promise<void> {
    const fs = fsOverride ?? this.activeFs;
    if (!fs) return;
    await this.indexer.updateFile(fs, relPath, allowHiddenPaths);
  }

  invalidateFile(relPath: string): void {
    this.indexer.invalidateFile(relPath);
  }

  clear(): void {
    this.indexer.clear();
  }

  hasScanned(projectRoot?: string): boolean {
    return this.indexer.hasScanned(projectRoot);
  }

  getStats(): IndexerStats {
    return this.indexer.getStats();
  }

  getSnapshot(): ProjectIndexSnapshot {
    return this.indexer.getSnapshot();
  }

  getFileEntry(relPath: string): IndexedFileEntry | undefined {
    return this.indexer.getFileEntry(relPath);
  }

  getExportedSymbols(): SymbolDefinition[] {
    return this.indexer.getExportedSymbols();
  }

  findSymbol(symbolName: string): SymbolDefinition[] {
    return this.indexer.findSymbol(symbolName);
  }

  queryAtFile(query = '', limit = 10): MentionSuggestion[] {
    const clean = query.replace(/^@?file:?/i, '').trim().toLowerCase();
    const hits: MentionSuggestion[] = [];
    for (const entry of this.indexer.getSnapshot().files) {
      if (!clean || entry.path.toLowerCase().includes(clean)) {
        const exportedCount = entry.symbols.filter((s) => s.exported).length;
        hits.push({
          kind: 'file',
          token: entry.path,
          label: `@${entry.path}`,
          detail: `${entry.language} · ${exportedCount} exported / ${entry.symbols.length} symbols`,
        });
      }
    }
    hits.sort((a, b) => a.token.localeCompare(b.token));
    return hits.slice(0, limit);
  }

  queryAtSymbol(query = '', limit = 10): MentionSuggestion[] {
    const raw = query.replace(/^@?symbol:?/i, '').trim();
    if (raw.includes('#')) {
      return this.indexer.getSuggestions(raw, limit).filter((s) => s.kind === 'symbol');
    }
    const clean = raw.toLowerCase();
    const seen = new Set<string>();
    const hits: MentionSuggestion[] = [];

    for (const entry of this.indexer.getSnapshot().files) {
      for (const sym of entry.symbols) {
        const qualified = sym.parentSymbol ? `${sym.parentSymbol}.${sym.name}` : sym.name;
        if (
          !clean ||
          sym.name.toLowerCase().includes(clean) ||
          qualified.toLowerCase().includes(clean) ||
          sym.filePath.toLowerCase().includes(clean) ||
          (sym.jsdoc?.toLowerCase().includes(clean) ?? false)
        ) {
          const dedupe = `${sym.kind}:${sym.parentSymbol ?? ''}:${sym.name}:${sym.filePath}:${sym.line}`;
          if (seen.has(dedupe)) continue;
          seen.add(dedupe);
          const token = sym.parentSymbol && sym.kind === 'method' ? `${sym.parentSymbol}.${sym.name}` : sym.name;
          const kindLabel = sym.parentSymbol ? `${sym.parentSymbol}.${sym.kind}` : sym.kind;
          hits.push({
            kind: 'symbol',
            token,
            label: `@${token}`,
            detail: `${sym.exported ? 'exported ' : ''}${kindLabel} · ${sym.filePath}:${sym.line}${sym.jsdoc ? ` — ${sym.jsdoc.slice(0, 48)}` : ''}`,
            exported: sym.exported,
          });
        }
      }
    }

    hits.sort(
      (a, b) =>
        Number(Boolean(b.exported)) - Number(Boolean(a.exported)) ||
        a.token.localeCompare(b.token)
    );
    return hits.slice(0, limit);
  }

  getSymbolFrequency(): SymbolFrequencyBucket[] {
    return computeSymbolFrequency(this.indexer.getSnapshot());
  }

  getFileSymbolDensity(limit = 8): FileSymbolDensityEntry[] {
    return computeFileSymbolDensity(this.indexer.getSnapshot(), limit);
  }

  exportIndexMap(): ProjectIndexMapExport {
    return buildIndexMapExport(this.indexer.getSnapshot());
  }

  exportIndexMapJson(): string {
    return serializeIndexMapJson(this.indexer.getSnapshot());
  }

  queryTrigger(rawTriggerQuery: string, limit = 10): MentionSuggestion[] {
    const trimmed = rawTriggerQuery.trim();
    if (/^@?file(?::|\s|$)/i.test(trimmed)) {
      return this.queryAtFile(trimmed.replace(/^@?file(?::|\s+)?/i, ''), limit);
    }
    if (/^@?symbol(?::|\s|$)/i.test(trimmed)) {
      return this.queryAtSymbol(trimmed.replace(/^@?symbol(?::|\s+)?/i, ''), limit);
    }
    return this.indexer.getSuggestions(trimmed.replace(/^@/, ''), limit);
  }

  getPromptContextSummary(maxFiles = 40): string {
    return this.indexer.formatPromptContext(maxFiles);
  }

  async resolvePromptTriggers(
    prompt: string,
    fsOverride?: FileSystemAdapter,
    allowHiddenPaths = false
  ): Promise<string> {
    const fs = fsOverride ?? this.activeFs;
    if (fs) {
      return buildMentionContextBlock(prompt, fs, allowHiddenPaths, this.indexer);
    }

    // Pure in-memory fallback when no FileSystemAdapter is attached
    const { files, symbols } = parseMentions(prompt);
    const blocks: string[] = [];
    const root = this.getStats().projectRoot || '/workspace';

    for (const f of files) {
      const check = validateProjectPath(root, f, { allowHiddenPaths });
      if (!check.ok) continue;
      const entry = this.getFileEntry(check.normalizedPath);
      if (!entry) continue;
      const symList = entry.symbols
        .map((s) => `${s.exported ? 'export ' : ''}${s.kind} ${s.name}@L${s.line}: ${s.signature}`)
        .join('\n');
      blocks.push(
        `--- File @${entry.path} (${entry.language}, ${entry.lineCount}L) ---\n${symList || '(no extracted symbols)'}`
      );
    }

    for (const sym of symbols) {
      const defs = this.findSymbol(sym);
      if (defs.length === 0) continue;
      blocks.push(
        defs
          .slice(0, 4)
          .map(
            (d) =>
              `--- Symbol @${sym} (${d.exported ? 'exported ' : ''}${d.kind} in ${d.filePath}:${d.line}) ---\nSignature: ${d.signature}\n${d.snippet}`
          )
          .join('\n\n')
      );
    }

    return blocks.join('\n\n');
  }

  getUnderlyingIndexer(): ProjectIndexer {
    return this.indexer;
  }
}

export async function scanFilesystemIntoStore(
  source: FileSystemAdapter | Record<string, string>,
  options: ProjectIndexerOptions & ScanOptions & { projectRoot?: string } = {}
): Promise<ProjectMemoryStore> {
  const store = new ProjectMemoryStore(options);
  await store.scanDirectory(source, options);
  return store;
}

export interface IndexerContextValue {
  store: ProjectMemoryStore;
  snapshot: ProjectIndexSnapshot;
  stats: IndexerStats;
  symbolFrequency: SymbolFrequencyBucket[];
  fileSymbolDensity: FileSymbolDensityEntry[];
  isScanning: boolean;
  scanDirectory: (
    source?: FileSystemAdapter | Record<string, string>,
    options?: ScanOptions
  ) => Promise<ProjectIndexSnapshot>;
  updateIndexedFile: (relPath: string, fsOverride?: FileSystemAdapter) => Promise<void>;
  removeIndexedFile: (relPath: string) => void;
  findSymbol: (symbolName: string) => SymbolDefinition[];
  queryAtFile: (query?: string, limit?: number) => MentionSuggestion[];
  queryAtSymbol: (query?: string, limit?: number) => MentionSuggestion[];
  queryTriggers: (rawQuery: string, limit?: number) => MentionSuggestion[];
  resolvePromptContext: (
    prompt: string,
    fsOverride?: FileSystemAdapter
  ) => Promise<string>;
  getSystemPromptIndexContext: (maxFiles?: number) => string;
  exportIndexMapJson: () => string;
}

export const IndexerContext = createContext<IndexerContextValue | null>(null);

export interface IndexerProviderProps {
  fs?: FileSystemAdapter | null;
  initialFiles?: Record<string, string>;
  allowHiddenPaths?: boolean;
  maxBufferBytes?: number;
  children?: React.ReactNode;
}

export function IndexerProvider({
  fs = null,
  initialFiles,
  allowHiddenPaths = false,
  maxBufferBytes,
  children,
}: IndexerProviderProps): React.ReactElement {
  const storeRef = useRef<ProjectMemoryStore | null>(null);
  if (!storeRef.current) {
    storeRef.current = new ProjectMemoryStore({ maxBufferBytes });
  }
  const activeSourceRef = useRef<FileSystemAdapter | Record<string, string> | null>(
    fs ?? initialFiles ?? null
  );
  if (fs) {
    activeSourceRef.current = fs;
  }

  const [snapshot, setSnapshot] = useState<ProjectIndexSnapshot>(() =>
    storeRef.current!.getSnapshot()
  );
  const [stats, setStats] = useState<IndexerStats>(() => storeRef.current!.getStats());
  const [isScanning, setIsScanning] = useState(false);

  const syncState = useCallback(() => {
    if (!storeRef.current) return;
    setSnapshot(storeRef.current.getSnapshot());
    setStats(storeRef.current.getStats());
  }, []);

  const scanDirectory = useCallback(
    async (
      source?: FileSystemAdapter | Record<string, string>,
      options: ScanOptions = {}
    ): Promise<ProjectIndexSnapshot> => {
      const store = storeRef.current!;
      const target = source ?? activeSourceRef.current;
      if (!target) {
        return store.getSnapshot();
      }
      if (source) {
        activeSourceRef.current = source;
      }
      setIsScanning(true);
      try {
        const snap = await store.scanDirectory(target, {
          allowHiddenPaths: options.allowHiddenPaths ?? allowHiddenPaths,
          force: options.force,
        });
        syncState();
        return snap;
      } finally {
        setIsScanning(false);
      }
    },
    [allowHiddenPaths, syncState]
  );

  useEffect(() => {
    if (fs || initialFiles) {
      void scanDirectory(fs ?? initialFiles, { allowHiddenPaths });
    }
  }, [fs, initialFiles, allowHiddenPaths, scanDirectory]);

  const updateIndexedFile = useCallback(
    async (relPath: string, fsOverride?: FileSystemAdapter): Promise<void> => {
      const targetFs =
        fsOverride ??
        (activeSourceRef.current && isFileSystemAdapter(activeSourceRef.current)
          ? activeSourceRef.current
          : undefined);
      await storeRef.current!.updateFile(relPath, targetFs, allowHiddenPaths);
      syncState();
    },
    [allowHiddenPaths, syncState]
  );

  const removeIndexedFile = useCallback(
    (relPath: string): void => {
      storeRef.current!.invalidateFile(relPath);
      syncState();
    },
    [syncState]
  );

  const queryAtFile = useCallback(
    (query = '', limit = 10) => storeRef.current!.queryAtFile(query, limit),
    []
  );

  const queryAtSymbol = useCallback(
    (query = '', limit = 10) => storeRef.current!.queryAtSymbol(query, limit),
    []
  );

  const queryTriggers = useCallback(
    (rawQuery: string, limit = 10) => storeRef.current!.queryTrigger(rawQuery, limit),
    []
  );

  const resolvePromptContext = useCallback(
    async (prompt: string, fsOverride?: FileSystemAdapter) => {
      const targetFs =
        fsOverride ??
        (activeSourceRef.current && isFileSystemAdapter(activeSourceRef.current)
          ? activeSourceRef.current
          : undefined);
      return storeRef.current!.resolvePromptTriggers(prompt, targetFs, allowHiddenPaths);
    },
    [allowHiddenPaths]
  );

  const symbolFrequency = useMemo(
    () => computeSymbolFrequency(snapshot),
    [snapshot]
  );

  const fileSymbolDensity = useMemo(
    () => computeFileSymbolDensity(snapshot, 8),
    [snapshot]
  );

  const findSymbol = useCallback(
    (symbolName: string) => storeRef.current!.findSymbol(symbolName),
    []
  );

  const exportIndexMapJson = useCallback(
    () => storeRef.current!.exportIndexMapJson(),
    []
  );

  const getSystemPromptIndexContext = useCallback(
    (maxFiles = 40) => storeRef.current!.getPromptContextSummary(maxFiles),
    []
  );

  const value = useMemo<IndexerContextValue>(
    () => ({
      store: storeRef.current!,
      snapshot,
      stats,
      symbolFrequency,
      fileSymbolDensity,
      isScanning,
      scanDirectory,
      updateIndexedFile,
      removeIndexedFile,
      findSymbol,
      queryAtFile,
      queryAtSymbol,
      queryTriggers,
      resolvePromptContext,
      getSystemPromptIndexContext,
      exportIndexMapJson,
    }),
    [
      snapshot,
      stats,
      symbolFrequency,
      fileSymbolDensity,
      isScanning,
      scanDirectory,
      updateIndexedFile,
      removeIndexedFile,
      findSymbol,
      queryAtFile,
      queryAtSymbol,
      queryTriggers,
      resolvePromptContext,
      getSystemPromptIndexContext,
      exportIndexMapJson,
    ]
  );

  return React.createElement(IndexerContext.Provider, { value }, children);
}

export function useIndexer(): IndexerContextValue {
  const ctx = useContext(IndexerContext);
  if (!ctx) {
    throw new Error('useIndexer must be used inside an <IndexerProvider>.');
  }
  return ctx;
}
