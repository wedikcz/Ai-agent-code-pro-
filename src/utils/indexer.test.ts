import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ProjectMemoryStore,
  buildIndexMapExport,
  computeFileSymbolDensity,
  computeSymbolFrequency,
  createRecordFileSystemAdapter,
  indexSourceSymbols,
  parseJsDocBlocks,
  scanFilesystemIntoStore,
  serializeIndexMapJson,
} from './indexer';
import { parseMentions } from '../../acode-plugin/src/agent/contextManager';

const SAMPLE_PROJECT: Record<string, string> = {
  'src/auth/sessionService.ts': [
    '/**',
    ' * @typedef {Object} AuthSessionPayload',
    ' * @property {string} userId',
    ' * @property {number} expiresAt',
    ' */',
    '',
    '/** @callback SessionRevokedHook */',
    '',
    'export interface AuthSession {',
    '  userId: string;',
    '  expiresAt: number;',
    '}',
    '',
    '/**',
    ' * Handles token verification and lifecycle management.',
    ' */',
    'export class SessionManager {',
    '  constructor(private readonly secret: string) {}',
    '',
    '  /** Verify an incoming session token. */',
    '  async verifyToken(token: string): Promise<boolean> {',
    '    return token.startsWith("tok_") && this.secret.length > 0;',
    '  }',
    '',
    '  private rotateInternal(id: string): string {',
    '    return `${id}:${this.secret}`;',
    '  }',
    '',
    '  get isConfigured(): boolean {',
    '    return this.secret.length > 0;',
    '  }',
    '',
    '  handleRevoke = async (token: string): Promise<void> => {',
    '    void token;',
    '  };',
    '}',
    '',
    'function internalHelper(id: string): string {',
    '  return id.trim();',
    '}',
  ].join('\n'),
  'src/utils/math.ts': [
    '/** Clamp numeric score between bounds. @param {number} value @returns {number} */',
    'export function clampScore(value: number, min = 0, max = 100): number {',
    '  return Math.min(max, Math.max(min, value));',
    '}',
  ].join('\n'),
  '.env': 'SECRET_KEY=super-secret-value\n',
};

test('scanFilesystemIntoStore scans files, respects hidden-file policy, and extracts exported symbols', async () => {
  const store = await scanFilesystemIntoStore(SAMPLE_PROJECT, {
    projectRoot: '/workspace/demo',
    allowHiddenPaths: false,
  });

  const stats = store.getStats();
  assert.equal(stats.projectRoot, '/workspace/demo');
  assert.equal(stats.fileCount, 2);
  assert.equal(store.getFileEntry('.env'), undefined);

  const exported = store.getExportedSymbols().map((s) => s.name);
  assert.ok(exported.includes('AuthSession'));
  assert.ok(exported.includes('SessionManager'));
  assert.ok(exported.includes('clampScore'));
  assert.ok(exported.includes('AuthSessionPayload'));
  assert.ok(exported.includes('SessionRevokedHook'));
  assert.ok(exported.includes('verifyToken'));
  assert.ok(!exported.includes('internalHelper'));
  assert.ok(!exported.includes('rotateInternal'));
});

test('indexer parses JSDoc blocks and class methods with parentSymbol and deeper navigation', () => {
  const blocks = parseJsDocBlocks(SAMPLE_PROJECT['src/auth/sessionService.ts']);
  assert.ok(blocks.length >= 4);
  assert.equal(blocks[0].declaredSymbol?.name, 'AuthSessionPayload');
  assert.equal(blocks[0].declaredSymbol?.tag, '@typedef');

  const symbols = indexSourceSymbols(
    'src/auth/sessionService.ts',
    SAMPLE_PROJECT['src/auth/sessionService.ts']
  );

  const typedefSym = symbols.find((s) => s.kind === 'jsdoc' && s.name === 'AuthSessionPayload');
  assert.ok(typedefSym);
  assert.equal(typedefSym?.exported, true);

  const methodNames = symbols
    .filter((s) => s.kind === 'method' && s.parentSymbol === 'SessionManager')
    .map((s) => s.name);
  assert.ok(methodNames.includes('constructor'));
  assert.ok(methodNames.includes('verifyToken'));
  assert.ok(methodNames.includes('rotateInternal'));
  assert.ok(methodNames.includes('isConfigured'));
  assert.ok(methodNames.includes('handleRevoke'));

  const verifyMethod = symbols.find((s) => s.kind === 'method' && s.name === 'verifyToken');
  assert.match(verifyMethod?.jsdoc ?? '', /Verify an incoming session token/);
});

test('ProjectMemoryStore answers @file, @symbol, Class.method, and JSDoc queries accurately', async () => {
  const store = await scanFilesystemIntoStore(SAMPLE_PROJECT);

  const fileHits = store.queryTrigger('@file:session');
  assert.equal(fileHits.length, 1);
  assert.equal(fileHits[0].kind, 'file');
  assert.equal(fileHits[0].token, 'src/auth/sessionService.ts');

  const symbolHits = store.queryTrigger('@symbol:SessionManager.verifyToken');
  assert.ok(symbolHits.some((h) => h.token === 'SessionManager.verifyToken'));

  const jsdocHits = store.queryAtSymbol('AuthSessionPayload');
  assert.equal(jsdocHits.length, 1);
  assert.equal(jsdocHits[0].token, 'AuthSessionPayload');

  const dotLookup = store.findSymbol('SessionManager.verifyToken');
  assert.equal(dotLookup.length, 1);
  assert.equal(dotLookup[0].parentSymbol, 'SessionManager');

  const scopedHits = store.queryAtSymbol('sessionService#verify');
  assert.ok(scopedHits.some((h) => h.token.includes('verifyToken')));

  const genericHits = store.queryTrigger('@clamp');
  assert.ok(genericHits.some((h) => h.kind === 'symbol' && h.token === 'clampScore'));
});

test('computeSymbolFrequency, computeFileSymbolDensity, and serializeIndexMapJson build complete telemetry & JSON map', async () => {
  const store = await scanFilesystemIntoStore(SAMPLE_PROJECT, {
    projectRoot: '/workspace/demo',
  });
  const snapshot = store.getSnapshot();

  const freq = computeSymbolFrequency(snapshot);
  const methodBucket = freq.find((b) => b.kind === 'method');
  const jsdocBucket = freq.find((b) => b.kind === 'jsdoc');
  assert.ok(methodBucket && methodBucket.count >= 5);
  assert.ok(jsdocBucket && jsdocBucket.count >= 2);

  const density = computeFileSymbolDensity(snapshot, 5);
  assert.equal(density[0].path, 'src/auth/sessionService.ts');
  assert.ok(density[0].methods >= 5);

  const exportObj = buildIndexMapExport(snapshot);
  assert.equal(exportObj.summary.fileCount, 2);
  assert.ok(exportObj.indexMap.classes.SessionManager);
  assert.ok(exportObj.indexMap.classes.SessionManager.methods.some((m) => m.name === 'verifyToken'));
  assert.ok(exportObj.indexMap.jsdoc.some((j) => j.name === 'AuthSessionPayload'));

  const jsonStr = serializeIndexMapJson(snapshot);
  const parsed = JSON.parse(jsonStr) as typeof exportObj;
  assert.equal(parsed.projectRoot, '/workspace/demo');
  assert.ok(parsed.indexMap.bySymbol['SessionManager.verifyToken']);
});

test('resolvePromptTriggers expands @file and @symbol references both with adapter and in-memory fallback', async () => {
  const fs = createRecordFileSystemAdapter(SAMPLE_PROJECT, '/workspace/demo');
  const storeWithFs = await scanFilesystemIntoStore(fs);

  const resolvedWithFs = await storeWithFs.resolvePromptTriggers(
    'Refactor @file:src/utils/math.ts and check @symbol:SessionManager'
  );
  assert.match(resolvedWithFs, /clampScore/);
  assert.match(resolvedWithFs, /SessionManager/);

  const memoryOnlyStore = new ProjectMemoryStore();
  await memoryOnlyStore.scanDirectory(SAMPLE_PROJECT);
  const summary = memoryOnlyStore.getPromptContextSummary(20);
  assert.match(summary, /src\/auth\/sessionService\.ts/);
  assert.match(summary, /export class SessionManager@L17/);
});

test('parseMentions parses @file:, @symbol:, and @file#symbol triggers cleanly', () => {
  const parsed = parseMentions(
    'Inspect @file:src/auth/sessionService.ts @symbol:clampScore and @src/utils/math.ts#clampScore'
  );
  assert.deepEqual(parsed.files, ['src/auth/sessionService.ts']);
  assert.ok(parsed.symbols.includes('clampScore'));
  assert.ok(parsed.symbols.includes('src/utils/math.ts#clampScore'));
});

test('updateFile refreshes memory store incrementally on live file writes', async () => {
  const fs = createRecordFileSystemAdapter(SAMPLE_PROJECT, '/workspace/demo');
  const store = await scanFilesystemIntoStore(fs);

  await fs.writeFile(
    'src/utils/math.ts',
    'export function clampScore(v: number): number { return v; }\nexport function normalizeRatio(v: number): number { return v / 100; }\n'
  );
  await store.updateFile('src/utils/math.ts');

  const hits = store.queryAtSymbol('normalizeRatio');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].token, 'normalizeRatio');
});
