import type {
  AgentSettings,
  ChatAttachment,
  ProviderCredentials,
  ProviderId,
  TokenUsage,
} from '../types';
import { PROVIDER_CATALOG } from './providerCatalog';
import { AuthManager } from './authManager';
import { calculateCostUsd, estimateTokensFromText } from '../agent/contextManager';
import { redactSecrets } from '../security/sandboxGuard';
import { TokenTracker } from './tokenTracker';
import {
  AdaptiveMultiGateway,
  type GatewayExecutionTrace,
} from './adaptiveGateway';

export interface LlmToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface LlmTurnRequest {
  systemPrompt: string;
  messages: Array<{
    role: 'user' | 'assistant' | 'tool';
    content: string;
    attachments?: ChatAttachment[];
    toolCallId?: string;
    toolName?: string;
    toolCalls?: LlmToolCall[];
  }>;
  tools: Array<{
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  }>;
  signal?: AbortSignal;
}

export interface LlmTurnResponse {
  text: string;
  toolCalls: LlmToolCall[];
  usage: TokenUsage;
  providerUsed: ProviderId;
  modelUsed: string;
  usedFallback: boolean;
  gatewayTrace?: GatewayExecutionTrace;
}

export function diagnoseProviderError(
  status: number | undefined,
  rawMessage: string,
  providerId: ProviderId,
  secrets: string[]
): string {
  const safeMsg = redactSecrets(rawMessage, secrets);
  if (status === 401 || status === 403 || /invalid api key|unauthorized|permission/i.test(safeMsg)) {
    return `[Auth Error - ${providerId}] Invalid or expired API key / account token. Open Settings -> Providers, verify your credentials, or click "Test Connection". (${safeMsg})`;
  }
  if (status === 404 || /model.*not found|does not exist/i.test(safeMsg)) {
    return `[Model Not Found - ${providerId}] The configured model ID was rejected (404). Open Settings and click "Fetch Model List" to pick an active model ID. (${safeMsg})`;
  }
  if (status === 429 || /rate limit|quota/i.test(safeMsg)) {
    return `[Rate Limit / Quota - ${providerId}] Provider rate limit or quota exceeded (429). Configure a Fallback Provider in Settings for automatic failover. (${safeMsg})`;
  }
  if (/failed to fetch|econnrefused|network|timeout/i.test(safeMsg)) {
    return `[Network / Endpoint Unreachable - ${providerId}] Could not reach endpoint. If using local Ollama (http://127.0.0.1:11434/v1), verify Termux/Ollama service is running or enable a Fallback Provider. (${safeMsg})`;
  }
  return `[Provider Error - ${providerId}] ${safeMsg}`;
}

export class ProviderManager {
  private authManager: AuthManager;
  private tokenTracker: TokenTracker;
  private gateway: AdaptiveMultiGateway;

  constructor(
    authManager?: AuthManager,
    tokenTracker?: TokenTracker,
    gateway?: AdaptiveMultiGateway
  ) {
    this.authManager = authManager ?? new AuthManager();
    this.tokenTracker = tokenTracker ?? new TokenTracker();
    this.gateway = gateway ?? new AdaptiveMultiGateway();
  }

  getTokenTracker(): TokenTracker {
    return this.tokenTracker;
  }

  getGateway(): AdaptiveMultiGateway {
    return this.gateway;
  }

  async fetchModelList(creds: ProviderCredentials): Promise<string[]> {
    const def = PROVIDER_CATALOG[creds.providerId];
    const baseUrl = (creds.baseUrl || def.defaultBaseUrl).replace(/\/+$/, '');
    const token = creds.accessToken || creds.apiKey || '';

    if (creds.providerId === 'gemini') {
      const url = `${baseUrl}/models${token ? `?key=${encodeURIComponent(token)}` : ''}`;
      const resp = await fetch(url);
      if (!resp.ok) {
        throw new Error(diagnoseProviderError(resp.status, await resp.text(), 'gemini', [token]));
      }
      const data = (await resp.json()) as { models?: Array<{ name: string }> };
      return (data.models ?? []).map((m) => m.name.replace(/^models\//, ''));
    }

    if (creds.providerId === 'anthropic') {
      const resp = await fetch(`${baseUrl}/models`, {
        headers: {
          'x-api-key': token,
          'anthropic-version': '2023-06-01',
        },
      });
      if (!resp.ok) {
        throw new Error(diagnoseProviderError(resp.status, await resp.text(), 'anthropic', [token]));
      }
      const data = (await resp.json()) as { data?: Array<{ id: string }> };
      return (data.data ?? []).map((m) => m.id);
    }

    // OpenAI-compatible (/models)
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (creds.providerId === 'openrouter') {
      headers['HTTP-Referer'] = 'https://acode.app';
      headers['X-Title'] = 'Code With AI Agent Pro';
    }

    const resp = await fetch(`${baseUrl}${def.modelsEndpoint}`, { headers });
    if (!resp.ok) {
      throw new Error(diagnoseProviderError(resp.status, await resp.text(), creds.providerId, [token]));
    }
    const data = (await resp.json()) as { data?: Array<{ id: string }>; models?: Array<{ name: string }> };
    if (Array.isArray(data.data)) {
      return data.data.map((m) => m.id);
    }
    if (Array.isArray(data.models)) {
      return data.models.map((m) => m.name);
    }
    return [def.defaultModel];
  }

  async testConnection(creds: ProviderCredentials): Promise<{ ok: boolean; latencyMs: number; message: string }> {
    const start = Date.now();
    try {
      const models = await this.fetchModelList(creds);
      return {
        ok: true,
        latencyMs: Date.now() - start,
        message: `Connected (${models.length} models discovered)`,
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async generateAgentTurn(settings: AgentSettings, request: LlmTurnRequest): Promise<LlmTurnResponse> {
    const secrets = this.authManager.collectKnownSecrets(settings);

    const { result, trace } = await this.gateway.executeWithAdaptiveRouting(
      settings,
      async (route) => {
        const creds: ProviderCredentials = {
          ...(settings.providers[route.providerId] ?? {
            providerId: route.providerId,
            authMethod: route.providerId === 'custom' ? 'none' : 'api_key',
          }),
          providerId: route.providerId,
          baseUrl: settings.providers[route.providerId]?.baseUrl || route.baseUrl,
          modelId: settings.providers[route.providerId]?.modelId || route.modelId,
        };
        const attemptStart = Date.now();
        try {
          const resp = await this.callSingleProvider(
            settings,
            creds,
            request,
            route.priority !== 'primary',
            secrets
          );
          const { adaptedSettings } = this.tokenTracker.logApiCall(
            {
              providerId: resp.providerUsed,
              modelId: resp.modelUsed,
              promptTokens: resp.usage.promptTokens,
              completionTokens: resp.usage.completionTokens,
              pricePer1MInput: creds.pricePer1MInput ?? 0,
              pricePer1MOutput: creds.pricePer1MOutput ?? 0,
              latencyMs: Date.now() - attemptStart,
              status: route.priority === 'primary' ? 'success' : 'fallback_success',
              selfHealingAction:
                route.priority === 'primary'
                  ? undefined
                  : `Gateway ${route.priority} recovery -> ${route.providerId}`,
            },
            settings
          );
          if (adaptedSettings?.autoSummarizeThreshold) {
            settings.autoSummarizeThreshold = adaptedSettings.autoSummarizeThreshold;
          }
          return resp;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.tokenTracker.logApiCall(
            {
              providerId: route.providerId,
              modelId: creds.modelId || PROVIDER_CATALOG[route.providerId].defaultModel,
              promptTokens: estimateTokensFromText(request.systemPrompt),
              completionTokens: 0,
              pricePer1MInput: creds.pricePer1MInput ?? 0,
              pricePer1MOutput: creds.pricePer1MOutput ?? 0,
              latencyMs: Date.now() - attemptStart,
              status: 'error',
              errorCode: msg,
              selfHealingAction: `Gateway rerouting from ${route.providerId}`,
            },
            settings
          );
          throw err;
        }
      },
      {
        signal: request.signal,
        maxRetriesPerRoute: 1,
        allowRegenerativeBackup: true,
      }
    );

    result.gatewayTrace = trace;
    return result;
  }

  private async callSingleProvider(
    settings: AgentSettings,
    creds: ProviderCredentials,
    request: LlmTurnRequest,
    usedFallback: boolean,
    secrets: string[]
  ): Promise<LlmTurnResponse> {
    const validCreds = await this.authManager.ensureValidToken(creds);
    const def = PROVIDER_CATALOG[validCreds.providerId];
    const baseUrl = (validCreds.baseUrl || def.defaultBaseUrl).replace(/\/+$/, '');
    const modelId = validCreds.modelId || def.defaultModel;
    const token = validCreds.accessToken || validCreds.apiKey || '';

    if (validCreds.providerId === 'anthropic') {
      return this.callAnthropic(settings, validCreds, baseUrl, modelId, token, request, usedFallback, secrets);
    }
    if (validCreds.providerId === 'gemini') {
      return this.callGemini(settings, validCreds, baseUrl, modelId, token, request, usedFallback, secrets);
    }
    return this.callOpenAiCompatible(settings, validCreds, baseUrl, modelId, token, request, usedFallback, secrets);
  }

  private async callOpenAiCompatible(
    settings: AgentSettings,
    creds: ProviderCredentials,
    baseUrl: string,
    modelId: string,
    token: string,
    request: LlmTurnRequest,
    usedFallback: boolean,
    secrets: string[]
  ): Promise<LlmTurnResponse> {
    const messagesPayload: Array<Record<string, unknown>> = [
      { role: 'system', content: request.systemPrompt },
    ];

    for (const m of request.messages) {
      if (m.role === 'tool') {
        messagesPayload.push({
          role: 'tool',
          tool_call_id: m.toolCallId ?? 'call_0',
          content: m.content,
        });
      } else if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
        messagesPayload.push({
          role: 'assistant',
          content: m.content || null,
          tool_calls: m.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: { name: tc.name, arguments: JSON.stringify(tc.args) },
          })),
        });
      } else if (m.attachments && m.attachments.some((a) => a.type === 'image' && a.dataUrl)) {
        const parts: Array<Record<string, unknown>> = [{ type: 'text', text: m.content }];
        m.attachments.forEach((a) => {
          if (a.type === 'image' && a.dataUrl) {
            parts.push({ type: 'image_url', image_url: { url: a.dataUrl } });
          }
        });
        messagesPayload.push({ role: m.role, content: parts });
      } else {
        messagesPayload.push({ role: m.role, content: m.content });
      }
    }

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (creds.providerId === 'openrouter') {
      headers['HTTP-Referer'] = 'https://acode.app';
      headers['X-Title'] = 'Code With AI Agent Pro';
    }

    const body: Record<string, unknown> = {
      model: modelId,
      messages: messagesPayload,
      temperature: settings.temperature,
      max_tokens: settings.maxTokens,
    };

    if (request.tools.length > 0 && creds.providerId !== 'perplexity') {
      body.tools = request.tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      }));
    }

    const resp = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: request.signal,
    });

    if (!resp.ok) {
      throw new Error(diagnoseProviderError(resp.status, await resp.text(), creds.providerId, secrets));
    }

    const data = (await resp.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
        };
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };

    const msg = data.choices?.[0]?.message;
    const text = msg?.content ?? '';
    const toolCalls: LlmToolCall[] = (msg?.tool_calls ?? []).map((tc) => {
      let parsedArgs: Record<string, unknown> = {};
      try {
        parsedArgs = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>;
      } catch {
        parsedArgs = {};
      }
      return { id: tc.id, name: tc.function.name, args: parsedArgs };
    });

    const promptTokens = data.usage?.prompt_tokens ?? estimateTokensFromText(request.systemPrompt);
    const completionTokens = data.usage?.completion_tokens ?? estimateTokensFromText(text);
    const estimatedCostUsd = calculateCostUsd(
      promptTokens,
      completionTokens,
      creds.pricePer1MInput ?? 0,
      creds.pricePer1MOutput ?? 0
    );

    return {
      text,
      toolCalls,
      usage: {
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
        estimatedCostUsd,
      },
      providerUsed: creds.providerId,
      modelUsed: modelId,
      usedFallback,
    };
  }

  private async callAnthropic(
    settings: AgentSettings,
    creds: ProviderCredentials,
    baseUrl: string,
    modelId: string,
    token: string,
    request: LlmTurnRequest,
    usedFallback: boolean,
    secrets: string[]
  ): Promise<LlmTurnResponse> {
    const messagesPayload: Array<Record<string, unknown>> = request.messages.map((m) => {
      if (m.role === 'tool') {
        return {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: m.toolCallId ?? 'tool_0', content: m.content }],
        };
      }
      if (m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0) {
        const blocks: Array<Record<string, unknown>> = [];
        if (m.content) blocks.push({ type: 'text', text: m.content });
        m.toolCalls.forEach((tc) => {
          blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.args });
        });
        return { role: 'assistant', content: blocks };
      }
      return { role: m.role, content: m.content };
    });

    const resp = await fetch(`${baseUrl}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': token,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: modelId,
        max_tokens: settings.maxTokens,
        temperature: settings.temperature,
        system: request.systemPrompt,
        messages: messagesPayload,
        tools: request.tools.map((t) => ({
          name: t.name,
          description: t.description,
          input_schema: t.parameters,
        })),
      }),
      signal: request.signal,
    });

    if (!resp.ok) {
      throw new Error(diagnoseProviderError(resp.status, await resp.text(), 'anthropic', secrets));
    }

    const data = (await resp.json()) as {
      content?: Array<{ type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };

    const textParts: string[] = [];
    const toolCalls: LlmToolCall[] = [];
    for (const block of data.content ?? []) {
      if (block.type === 'text' && block.text) textParts.push(block.text);
      if (block.type === 'tool_use' && block.name) {
        toolCalls.push({
          id: block.id ?? `ant_${Date.now()}`,
          name: block.name,
          args: block.input ?? {},
        });
      }
    }

    const text = textParts.join('\n');
    const promptTokens = data.usage?.input_tokens ?? estimateTokensFromText(request.systemPrompt);
    const completionTokens = data.usage?.output_tokens ?? estimateTokensFromText(text);

    return {
      text,
      toolCalls,
      usage: {
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
        estimatedCostUsd: calculateCostUsd(
          promptTokens,
          completionTokens,
          creds.pricePer1MInput ?? 3.0,
          creds.pricePer1MOutput ?? 15.0
        ),
      },
      providerUsed: 'anthropic',
      modelUsed: modelId,
      usedFallback,
    };
  }

  private async callGemini(
    settings: AgentSettings,
    creds: ProviderCredentials,
    baseUrl: string,
    modelId: string,
    token: string,
    request: LlmTurnRequest,
    usedFallback: boolean,
    secrets: string[]
  ): Promise<LlmTurnResponse> {
    const contents = request.messages.map((m) => {
      const parts: Array<Record<string, unknown>> = [];
      if (m.role === 'tool') {
        parts.push({
          functionResponse: {
            name: m.toolName ?? 'tool',
            response: { result: m.content },
          },
        });
        return { role: 'user', parts };
      }
      if (m.content) parts.push({ text: m.content });
      if (m.attachments) {
        m.attachments.forEach((a) => {
          if (a.type === 'image' && a.dataUrl) {
            const base64 = a.dataUrl.split(',')[1] ?? '';
            parts.push({ inlineData: { mimeType: a.mimeType, data: base64 } });
          }
        });
      }
      if (m.toolCalls) {
        m.toolCalls.forEach((tc) => {
          parts.push({ functionCall: { name: tc.name, args: tc.args } });
        });
      }
      return { role: m.role === 'assistant' ? 'model' : 'user', parts };
    });

    const url = `${baseUrl}/models/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(token)}`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: request.systemPrompt }] },
        contents,
        tools:
          request.tools.length > 0
            ? [{ functionDeclarations: request.tools }]
            : undefined,
        generationConfig: {
          maxOutputTokens: settings.maxTokens,
        },
      }),
      signal: request.signal,
    });

    if (!resp.ok) {
      throw new Error(diagnoseProviderError(resp.status, await resp.text(), 'gemini', secrets));
    }

    const data = (await resp.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{
            text?: string;
            functionCall?: { name: string; args?: Record<string, unknown> };
          }>;
        };
      }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    };

    const parts = data.candidates?.[0]?.content?.parts ?? [];
    const textParts: string[] = [];
    const toolCalls: LlmToolCall[] = [];
    parts.forEach((p, idx) => {
      if (p.text) textParts.push(p.text);
      if (p.functionCall) {
        toolCalls.push({
          id: `gem_${Date.now()}_${idx}`,
          name: p.functionCall.name,
          args: p.functionCall.args ?? {},
        });
      }
    });

    const text = textParts.join('\n');
    const promptTokens = data.usageMetadata?.promptTokenCount ?? estimateTokensFromText(request.systemPrompt);
    const completionTokens = data.usageMetadata?.candidatesTokenCount ?? estimateTokensFromText(text);

    return {
      text,
      toolCalls,
      usage: {
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
        estimatedCostUsd: calculateCostUsd(
          promptTokens,
          completionTokens,
          creds.pricePer1MInput ?? 0.3,
          creds.pricePer1MOutput ?? 2.5
        ),
      },
      providerUsed: 'gemini',
      modelUsed: modelId,
      usedFallback,
    };
  }

  async transcribeAudioBlob(settings: AgentSettings, audioBlob: Blob): Promise<string> {
    const form = new FormData();
    form.append('file', audioBlob, 'voice-note.webm');
    form.append('model', settings.stt.model || 'whisper-1');
    if (settings.stt.language) {
      form.append('language', settings.stt.language);
    }

    const openaiKey = settings.providers.openai.apiKey || settings.providers.groq.apiKey || '';
    const resp = await fetch(settings.stt.endpointUrl, {
      method: 'POST',
      headers: openaiKey ? { Authorization: `Bearer ${openaiKey}` } : {},
      body: form,
    });

    if (!resp.ok) {
      throw new Error(`Speech-to-text failed (HTTP ${resp.status}). Check Advanced -> Speech-to-text settings.`);
    }
    const data = (await resp.json()) as { text?: string };
    return data.text?.trim() ?? '';
  }
}
