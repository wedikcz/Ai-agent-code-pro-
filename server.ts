import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, type FunctionDeclaration, Type } from '@google/genai';
import { buildAcodePluginZip } from './acode-plugin/build-plugin.mjs';
import {
  FREE_OPEN_MODELS,
  isTransientGatewayError,
} from './acode-plugin/src/providers/adaptiveGateway.ts';
import {
  extractSymbolsFromSource,
  type SymbolDefinition,
} from './acode-plugin/src/agent/projectIndexer.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const PLUGIN_ROOT = path.resolve(__dirname, 'acode-plugin');
const INDEX_EXCLUDED_DIRS = new Set(['node_modules', 'dist', '.git', '.playwright-cli', 'coverage']);
const INDEX_ALLOWED_EXT = new Set(['.ts', '.tsx', '.js', '.mjs', '.jsx', '.css', '.json', '.md']);

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isSafePublicHttpUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function collectPluginFiles(dirPath: string, baseDir: string): Array<{
  path: string;
  size: number;
  lines: number;
  content: string;
}> {
  const results: Array<{ path: string; size: number; lines: number; content: string }> = [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const full = path.join(dirPath, entry.name);
    const rel = path.relative(baseDir, full).replace(/\\/g, '/');
    if (entry.isDirectory()) {
      results.push(...collectPluginFiles(full, baseDir));
    } else if (!entry.name.endsWith('.zip')) {
      const content = fs.readFileSync(full, 'utf8');
      results.push({
        path: rel,
        size: Buffer.byteLength(content, 'utf8'),
        lines: content.split('\n').length,
        content,
      });
    }
  }
  return results;
}

function collectWorkspaceIndex(
  scope: 'plugin' | 'workbench' | 'all',
  query = ''
): {
  scope: 'plugin' | 'workbench' | 'all';
  scannedAt: number;
  fileCount: number;
  symbolCount: number;
  exportedSymbolCount: number;
  files: Array<{
    path: string;
    language: string;
    lineCount: number;
    sizeBytes: number;
    symbolCount: number;
    exportedSymbolCount: number;
  }>;
  symbols: Array<Pick<SymbolDefinition, 'name' | 'kind' | 'exported' | 'filePath' | 'line' | 'signature'>>;
} {
  const roots: string[] = [];
  if (scope === 'plugin' || scope === 'all') roots.push(path.join(PLUGIN_ROOT, 'src'));
  if (scope === 'workbench' || scope === 'all') roots.push(path.resolve(__dirname, 'src'));

  const files: Array<{
    path: string;
    language: string;
    lineCount: number;
    sizeBytes: number;
    symbolCount: number;
    exportedSymbolCount: number;
  }> = [];
  const allSymbols: Array<
    Pick<SymbolDefinition, 'name' | 'kind' | 'exported' | 'filePath' | 'line' | 'signature'>
  > = [];

  const visit = (dirPath: string) => {
    if (!fs.existsSync(dirPath)) return;
    const entries = fs.readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (INDEX_EXCLUDED_DIRS.has(entry.name) || entry.name.startsWith('.env')) continue;
      const full = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        visit(full);
        continue;
      }
      const ext = path.extname(entry.name).toLowerCase();
      if (!INDEX_ALLOWED_EXT.has(ext)) continue;
      const stat = fs.statSync(full);
      if (stat.size > 128 * 1024) continue;
      const relPath = path.relative(__dirname, full).replace(/\\/g, '/');
      const content = fs.readFileSync(full, 'utf8');
      const symbols = extractSymbolsFromSource(relPath, content);
      const exportedCount = symbols.filter((s) => s.exported).length;
      files.push({
        path: relPath,
        language: ext.replace(/^\./, '') || 'text',
        lineCount: content.split('\n').length,
        sizeBytes: Buffer.byteLength(content, 'utf8'),
        symbolCount: symbols.length,
        exportedSymbolCount: exportedCount,
      });
      for (const sym of symbols) {
        allSymbols.push({
          name: sym.name,
          kind: sym.kind,
          exported: sym.exported,
          filePath: sym.filePath,
          line: sym.line,
          signature: sym.signature,
        });
      }
    }
  };

  for (const r of roots) visit(r);

  const q = query.trim().toLowerCase();
  const filteredFiles = q
    ? files.filter((f) => f.path.toLowerCase().includes(q))
    : files;
  const filteredSymbols = q
    ? allSymbols.filter(
        (s) => s.name.toLowerCase().includes(q) || s.filePath.toLowerCase().includes(q)
      )
    : allSymbols;

  return {
    scope,
    scannedAt: Date.now(),
    fileCount: filteredFiles.length,
    symbolCount: filteredSymbols.length,
    exportedSymbolCount: filteredSymbols.filter((s) => s.exported).length,
    files: filteredFiles.slice(0, 120),
    symbols: filteredSymbols.slice(0, 250),
  };
}

const GEMINI_FUNCTION_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'list_dir',
    description: 'List files and folders in a relative directory within the project.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: 'Relative path such as "." or "src"' },
      },
      required: ['path'],
    },
  },
  {
    name: 'glob_files',
    description: 'Find files matching a filename or glob pattern inside the project.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        pattern: { type: Type.STRING, description: 'Glob or partial filename pattern' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'search_text',
    description: 'Search text or regex across project files.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: { type: Type.STRING, description: 'Search text or regex' },
        isRegex: { type: Type.BOOLEAN, description: 'Whether query is a regex' },
      },
      required: ['query'],
    },
  },
  {
    name: 'read_file',
    description: 'Read a file inside the project.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: 'Relative file path' },
      },
      required: ['path'],
    },
  },
  {
    name: 'write_file',
    description: 'Create or overwrite a file inside the project.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: 'Relative file path' },
        content: { type: Type.STRING, description: 'Complete file content' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'edit_file',
    description: 'Apply search-and-replace edits to an existing file.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: 'Relative file path' },
        oldText: { type: Type.STRING, description: 'Exact text to replace' },
        newText: { type: Type.STRING, description: 'Replacement text' },
      },
      required: ['path', 'oldText', 'newText'],
    },
  },
  {
    name: 'delete_file',
    description: 'Delete a file in the project (requires explicit user approval).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: 'Relative file path' },
      },
      required: ['path'],
    },
  },
  {
    name: 'run_terminal',
    description: 'Run a shell command in the project terminal (e.g. npm test, node src/index.js).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        command: { type: Type.STRING, description: 'Command string to run' },
      },
      required: ['command'],
    },
  },
  {
    name: 'web_search',
    description: 'Search documentation or error messages on the web.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: { type: Type.STRING, description: 'Search query' },
      },
      required: ['query'],
    },
  },
  {
    name: 'git_manager',
    description:
      'Manage project Git repository: check status, inspect diff, create a task branch, propose a commit message before finalized writing, or commit changes.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: {
          type: Type.STRING,
          description: 'One of: status, diff, create_branch, propose_commit, commit',
        },
        branchName: { type: Type.STRING, description: 'New branch name for create_branch' },
        commitMessage: { type: Type.STRING, description: 'Commit message for commit' },
        taskHint: { type: Type.STRING, description: 'Summary hint for propose_commit' },
      },
      required: ['action'],
    },
  },
];

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '15mb' }));

  // 0. Service Health Check
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'code-with-ai-agent-pro-workbench',
      version: '1.3.3',
      nodeVersion: process.version,
      env: process.env.NODE_ENV || 'development',
      uptimeSeconds: Math.round(process.uptime()),
      serverGeminiReady: Boolean(getGeminiClient()),
      pluginDistReady: fs.existsSync(path.join(PLUGIN_ROOT, 'dist', 'main.js')),
    });
  });

  // 1. Plugin tree & source files
  app.get('/api/plugin/tree', (_req, res) => {
    try {
      const files = collectPluginFiles(PLUGIN_ROOT, PLUGIN_ROOT);
      const pluginJsonRaw = fs.readFileSync(path.join(PLUGIN_ROOT, 'plugin.json'), 'utf8');
      const manifest = JSON.parse(pluginJsonRaw);
      res.json({
        manifest,
        totalFiles: files.length,
        totalLines: files.reduce((acc, f) => acc + f.lines, 0),
        files,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to read plugin tree' });
    }
  });

  // 1b. Read-only Project File & Symbol Index (@file / @symbol live query)
  app.get('/api/project/index', (req, res) => {
    try {
      const rawScope = String(req.query.scope ?? 'all').toLowerCase();
      const scope =
        rawScope === 'plugin' || rawScope === 'workbench' ? rawScope : 'all';
      const query = String(req.query.q ?? '');
      res.json(collectWorkspaceIndex(scope, query));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Project indexing failed' });
    }
  });

  // 2. Build and download Acode plugin .zip
  app.get('/api/plugin/download', async (_req, res) => {
    try {
      const { zipBuffer } = await buildAcodePluginZip();
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="code-with-ai-agent-pro-1.3.3.zip"');
      res.send(zipBuffer);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Plugin ZIP build failed' });
    }
  });

  // 2b. Adaptive Multi-Gateway route & free/open-weight model catalog
  app.get('/api/gateway/routes', (_req, res) => {
    res.json({
      serverGeminiReady: Boolean(getGeminiClient()),
      defaultModel: 'gemini-4-hydrogen',
      fallbackModels: ['gemini-3.1-flash-lite'],
      freeOpenModels: FREE_OPEN_MODELS,
    });
  });

  // 3. Server-side Gemini agent step with adaptive retry & model failover
  app.post('/api/agent/step', async (req, res) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_API_KEY is not configured on the server. Set GEMINI_API_KEY in Settings -> Secrets to run live Gemini agent steps.',
      });
      return;
    }

    try {
      const { systemPrompt, messages, executionMode, attachments, modelId } = req.body as {
        systemPrompt: string;
        messages: Array<{ role: 'user' | 'assistant' | 'tool'; content: string; toolName?: string }>;
        executionMode: 'plan' | 'act';
        attachments?: Array<{ mimeType: string; dataUrl: string }>;
        modelId?: string;
      };

      const contents = (messages ?? []).map((m, idx, arr) => {
        const parts: Array<Record<string, unknown>> = [{ text: m.content || '' }];
        if (idx === arr.length - 1 && m.role === 'user' && Array.isArray(attachments)) {
          for (const att of attachments) {
            if (att.dataUrl && att.mimeType) {
              const base64 = att.dataUrl.includes(',') ? att.dataUrl.split(',')[1] : att.dataUrl;
              parts.push({ inlineData: { mimeType: att.mimeType, data: base64 } });
            }
          }
        }
        return {
          role: m.role === 'assistant' ? 'model' : 'user',
          parts,
        };
      });

      const allowedToolNames =
        executionMode === 'plan'
          ? new Set(['list_dir', 'glob_files', 'search_text', 'read_file', 'web_search', 'git_manager'])
          : null;

      const declarations = allowedToolNames
        ? GEMINI_FUNCTION_DECLARATIONS.filter((d) => allowedToolNames.has(d.name ?? ''))
        : GEMINI_FUNCTION_DECLARATIONS;

      const requestedModel =
        modelId === 'gemini-3.1-flash-lite' || modelId === 'gemini-4-hydrogen'
          ? modelId
          : 'gemini-4-hydrogen';
      const failoverModel =
        requestedModel === 'gemini-4-hydrogen' ? 'gemini-3.1-flash-lite' : 'gemini-4-hydrogen';
      const candidateModels: Array<{ model: string; priority: 'primary' | 'fallback' }> = [
        { model: requestedModel, priority: 'primary' },
        { model: failoverModel, priority: 'fallback' },
      ];

      const totalStart = Date.now();
      const attempts: Array<{
        providerId: 'gemini';
        modelId: string;
        priority: 'primary' | 'fallback';
        attemptNumber: number;
        latencyMs: number;
        ok: boolean;
        error?: string;
      }> = [];

      let response: Awaited<ReturnType<typeof ai.models.generateContent>> | null = null;
      let chosenModel = requestedModel;
      let recoveredViaFailover = false;
      let lastErr: Error | null = null;

      for (const candidate of candidateModels) {
        for (let attempt = 1; attempt <= 2; attempt++) {
          const start = Date.now();
          try {
            response = await ai.models.generateContent({
              model: candidate.model,
              contents,
              config: {
                systemInstruction: systemPrompt || 'You are Code With AI Agent Pro.',
                tools: [{ functionDeclarations: declarations }],
              },
            });
            attempts.push({
              providerId: 'gemini',
              modelId: candidate.model,
              priority: candidate.priority,
              attemptNumber: attempt,
              latencyMs: Date.now() - start,
              ok: true,
            });
            chosenModel = candidate.model;
            recoveredViaFailover = candidate.priority !== 'primary' || attempt > 1;
            break;
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            lastErr = err instanceof Error ? err : new Error(msg);
            attempts.push({
              providerId: 'gemini',
              modelId: candidate.model,
              priority: candidate.priority,
              attemptNumber: attempt,
              latencyMs: Date.now() - start,
              ok: false,
              error: msg.slice(0, 140),
            });
            if (!isTransientGatewayError(msg) || attempt >= 2) {
              break;
            }
            await new Promise((r) => setTimeout(r, 150 + Math.round(Math.random() * 50)));
          }
        }
        if (response) break;
      }

      if (!response) {
        throw lastErr ?? new Error('Gemini gateway exhausted all candidate routes.');
      }

      const functionCalls = response.functionCalls ?? [];
      const toolCalls = functionCalls.map((fc, idx) => ({
        id: `call_${Date.now()}_${idx}`,
        name: fc.name ?? 'unknown',
        args: (fc.args ?? {}) as Record<string, unknown>,
      }));

      const promptTokens = response.usageMetadata?.promptTokenCount ?? 420;
      const completionTokens = response.usageMetadata?.candidatesTokenCount ?? 180;

      res.json({
        text: response.text ?? '',
        toolCalls,
        providerUsed: 'gemini',
        modelUsed: chosenModel,
        gatewayTrace: {
          selectedProvider: 'gemini',
          selectedModel: chosenModel,
          recoveredViaFailover,
          attempts,
          totalLatencyMs: Date.now() - totalStart,
        },
        usage: {
          promptTokens,
          completionTokens,
          totalTokens: promptTokens + completionTokens,
          estimatedCostUsd: Number((((promptTokens / 1e6) * 0.3) + ((completionTokens / 1e6) * 2.5)).toFixed(6)),
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = /401|403|api_key_invalid|permission/i.test(msg)
        ? 401
        : /429|resource_exhausted|quota/i.test(msg)
          ? 429
          : 500;
      res.status(status).json({ error: msg });
    }
  });

  // 4. Server-side audio transcription (Gemini 3.5 Transcribe)
  app.post('/api/stt/transcribe', async (req, res) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'Server-side GEMINI_API_KEY is not configured for audio transcription.',
      });
      return;
    }

    try {
      const { audioBase64, mimeType, language } = req.body as {
        audioBase64: string;
        mimeType?: string;
        language?: string;
      };
      if (!audioBase64) {
        res.status(400).json({ error: 'Missing audioBase64 payload.' });
        return;
      }

      const cleanBase64 = audioBase64.includes(',') ? audioBase64.split(',')[1] : audioBase64;
      const response = await ai.models.generateContent({
        model: 'gemini-3.5-transcribe',
        contents: {
          parts: [
            { inlineData: { mimeType: mimeType || 'audio/webm', data: cleanBase64 } },
            {
              text: `Transcribe the spoken coding instruction accurately into plain text (${language === 'cs' ? 'Czech or English' : 'English'}). Return only the transcription.`,
            },
          ],
        },
      });
      res.json({ text: (response.text ?? '').trim() });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Transcription failed' });
    }
  });

  // 5. Health & Diagnostics Check
  app.post('/api/diagnostics/check', async (req, res) => {
    type DiagItem = {
      id: string;
      name: string;
      status: 'pass' | 'warn' | 'fail';
      latencyMs?: number;
      message: string;
      remediation?: string;
    };

    const bundleCheckPromise = (async (): Promise<DiagItem> => {
      const bundleStart = Date.now();
      try {
        const { bundleBytes, zipBuffer } = await buildAcodePluginZip();
        return {
          id: 'plugin-bundle',
          name: 'Acode Plugin Bundle & ZIP Package',
          status: 'pass',
          latencyMs: Date.now() - bundleStart,
          message: `dist/main.js (${(bundleBytes / 1024).toFixed(1)} KB) and ZIP (${(zipBuffer.length / 1024).toFixed(1)} KB) verified.`,
        };
      } catch (err) {
        return {
          id: 'plugin-bundle',
          name: 'Acode Plugin Bundle & ZIP Package',
          status: 'fail',
          latencyMs: Date.now() - bundleStart,
          message: err instanceof Error ? err.message : 'Bundle build failed',
          remediation: 'Run npm run build:plugin to inspect esbuild output.',
        };
      }
    })();

    const geminiCheckPromise = (async (): Promise<DiagItem> => {
      const geminiStart = Date.now();
      const ai = getGeminiClient();
      if (!ai) {
        return {
          id: 'gemini-server',
          name: 'Server-Side Gemini Engine (gemini-4-hydrogen)',
          status: 'warn',
          latencyMs: Date.now() - geminiStart,
          message: 'GEMINI_API_KEY not detected in environment.',
          remediation: 'Configure GEMINI_API_KEY in AI Studio Secrets for live server-side execution.',
        };
      }
      try {
        const ping = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: 'Reply with OK',
        });
        return {
          id: 'gemini-server',
          name: 'Server-Side Gemini Engine (gemini-4-hydrogen)',
          status: ping.text ? 'pass' : 'warn',
          latencyMs: Date.now() - geminiStart,
          message: `Responsive (${ping.text?.trim().slice(0, 24) || 'empty'})`,
        };
      } catch (err) {
        return {
          id: 'gemini-server',
          name: 'Server-Side Gemini Engine (gemini-4-hydrogen)',
          status: 'fail',
          latencyMs: Date.now() - geminiStart,
          message: err instanceof Error ? err.message : 'Gemini request failed',
          remediation: 'Check GEMINI_API_KEY quota or model permissions.',
        };
      }
    })();

    const { publicEndpointUrl } = (req.body ?? {}) as { publicEndpointUrl?: string };
    const endpointCheckPromise = (async (): Promise<DiagItem | null> => {
      if (!publicEndpointUrl) return null;
      const probeStart = Date.now();
      if (!isSafePublicHttpUrl(publicEndpointUrl)) {
        return {
          id: 'endpoint-probe',
          name: 'Public Endpoint Probe',
          status: 'warn',
          message: 'Local/private IP addresses are probed directly from your device/Acode client, not via server proxy.',
        };
      }
      try {
        const resp = await fetch(publicEndpointUrl, {
          method: 'GET',
          signal: AbortSignal.timeout(4000),
        });
        return {
          id: 'endpoint-probe',
          name: `Public Endpoint (${new URL(publicEndpointUrl).hostname})`,
          status: resp.ok || resp.status === 401 ? 'pass' : 'warn',
          latencyMs: Date.now() - probeStart,
          message: `Reachable (HTTP ${resp.status})`,
        };
      } catch (err) {
        return {
          id: 'endpoint-probe',
          name: 'Public Endpoint Probe',
          status: 'fail',
          latencyMs: Date.now() - probeStart,
          message: err instanceof Error ? err.message : 'Request failed',
        };
      }
    })();

    const [bundleRes, geminiRes, endpointRes] = await Promise.all([
      bundleCheckPromise,
      geminiCheckPromise,
      endpointCheckPromise,
    ]);

    const checks: DiagItem[] = [bundleRes, geminiRes];
    if (endpointRes) checks.push(endpointRes);
    res.json({ checks });
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found' });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    } else {
      app.get('*', (_req, res) => {
        res.status(503).send('Production build missing. Run npm run build first.');
      });
    }
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Code With AI Agent Pro Workbench running on http://0.0.0.0:${PORT}`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

startServer().catch((err) => {
  console.error('Server startup failed:', err);
  process.exit(1);
});
