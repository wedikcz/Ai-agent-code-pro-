import type { AgentSettings, ProviderId, UiLanguage } from '../types';
import { PROVIDER_CATALOG } from '../providers/providerCatalog';
import { ProviderManager } from '../providers/providerManager';
import { AuthManager } from '../providers/authManager';
import { TokenTracker } from '../providers/tokenTracker';
import { FREE_OPEN_MODELS, applyModelSelection } from '../providers/adaptiveGateway';
import { t } from '../i18n/translations';

export class SettingsModalRenderer {
  private providerManager = new ProviderManager();
  private authManager = new AuthManager();
  private tokenTracker = new TokenTracker();

  render(
    settings: AgentSettings,
    onSave: (updated: AgentSettings) => void,
    onClose: () => void
  ): HTMLElement {
    let draft: AgentSettings = JSON.parse(JSON.stringify(settings)) as AgentSettings;
    const lang: UiLanguage = draft.language;

    const modal = document.createElement('div');
    modal.className = 'ai-settings-modal';

    const header = document.createElement('div');
    header.className = 'ai-settings-header';
    const h3 = document.createElement('h3');
    h3.textContent = t(lang, 'settingsTitle');
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '×';
    closeBtn.className = 'ai-btn-icon';
    closeBtn.onclick = onClose;
    header.append(h3, closeBtn);

    const body = document.createElement('div');
    body.className = 'ai-settings-body';

    const freePresetSelect = document.createElement('select');
    const customOpt = document.createElement('option');
    customOpt.value = '';
    customOpt.textContent = 'Select a Free / Open-Weight Model Preset...';
    freePresetSelect.appendChild(customOpt);
    FREE_OPEN_MODELS.forEach((spec) => {
      const opt = document.createElement('option');
      opt.value = spec.id;
      opt.textContent = spec.label;
      if (
        draft.activeProvider === spec.providerId &&
        draft.providers[draft.activeProvider]?.modelId === spec.modelId
      ) {
        opt.selected = true;
      }
      freePresetSelect.appendChild(opt);
    });

    const providerSelect = document.createElement('select');
    (Object.keys(PROVIDER_CATALOG) as ProviderId[]).forEach((pid) => {
      const opt = document.createElement('option');
      opt.value = pid;
      opt.textContent = PROVIDER_CATALOG[pid].name;
      if (pid === draft.activeProvider) opt.selected = true;
      providerSelect.appendChild(opt);
    });

    const fallbackSelect = document.createElement('select');
    const noneOpt = document.createElement('option');
    noneOpt.value = '';
    noneOpt.textContent = 'None';
    fallbackSelect.appendChild(noneOpt);
    (Object.keys(PROVIDER_CATALOG) as ProviderId[]).forEach((pid) => {
      const opt = document.createElement('option');
      opt.value = pid;
      opt.textContent = PROVIDER_CATALOG[pid].name;
      if (pid === draft.fallbackProvider) opt.selected = true;
      fallbackSelect.appendChild(opt);
    });
    const usageSection = document.createElement('div');
    usageSection.className = 'ai-usage-summary';

    const renderUsageSummary = () => {
      const summary = this.tokenTracker.getSummary(draft);
      usageSection.innerHTML = '';

      const titleRow = document.createElement('div');
      titleRow.className = 'ai-row';
      const title = document.createElement('strong');
      title.textContent = 'Token Usage, Cost & Self-Healing Summary';
      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'ai-btn-tiny';
      clearBtn.textContent = 'Reset Log';
      clearBtn.onclick = () => {
        this.tokenTracker.clearRecords();
        renderUsageSummary();
      };
      titleRow.append(title, clearBtn);

      const metrics = document.createElement('div');
      metrics.className = 'ai-muted';
      metrics.textContent = `Calls: ${summary.totalCalls} (${summary.successfulCalls} ok / ${summary.failedCalls} err / ${summary.fallbackRecoveries} failover) · Tokens: ${summary.totalTokens.toLocaleString()} · Est. Cost: $${summary.totalEstimatedCostUsd.toFixed(4)} · Avg Latency: ${summary.avgLatencyMs}ms`;

      usageSection.append(titleRow, metrics);

      if (summary.byProvider.length > 0) {
        const list = document.createElement('div');
        list.className = 'ai-muted';
        summary.byProvider.forEach((p) => {
          const row = document.createElement('div');
          row.textContent = `${p.providerId}: ${p.calls} calls · ${p.totalTokens.toLocaleString()} tok · $${p.estimatedCostUsd.toFixed(4)}`;
          list.appendChild(row);
        });
        usageSection.appendChild(list);
      }

      if (summary.selfHealingInsights.length > 0) {
        const healBox = document.createElement('div');
        healBox.className = 'ai-muted';
        summary.selfHealingInsights.forEach((ins) => {
          const item = document.createElement('div');
          item.textContent = `[Self-Healing · ${ins.severity}] ${ins.title}: ${ins.detail}`;
          healBox.appendChild(item);
        });
        usageSection.appendChild(healBox);
      }
    };

    fallbackSelect.onchange = () => {
      draft.fallbackProvider = (fallbackSelect.value || undefined) as ProviderId | undefined;
      renderUsageSummary();
    };

    const providerFields = document.createElement('div');
    providerFields.className = 'ai-provider-fields';

    const renderProviderSection = () => {
      const creds = draft.providers[draft.activeProvider];
      const def = PROVIDER_CATALOG[draft.activeProvider];
      providerFields.innerHTML = '';

      const baseUrlInput = document.createElement('input');
      baseUrlInput.type = 'url';
      baseUrlInput.value = creds.baseUrl ?? def.defaultBaseUrl;
      baseUrlInput.placeholder = def.defaultBaseUrl;
      baseUrlInput.onchange = () => {
        creds.baseUrl = baseUrlInput.value.trim();
      };

      const apiKeyInput = document.createElement('input');
      apiKeyInput.type = 'password';
      apiKeyInput.value = creds.apiKey ?? '';
      apiKeyInput.placeholder = 'API Key / Bearer Token (kept locally)';
      apiKeyInput.onchange = () => {
        creds.apiKey = apiKeyInput.value.trim();
      };

      const modelInput = document.createElement('input');
      modelInput.type = 'text';
      modelInput.value = creds.modelId ?? def.defaultModel;
      modelInput.placeholder = def.defaultModel;
      modelInput.onchange = () => {
        creds.modelId = modelInput.value.trim();
      };

      const modelListSelect = document.createElement('select');
      modelListSelect.style.display = 'none';
      modelListSelect.onchange = () => {
        modelInput.value = modelListSelect.value;
        creds.modelId = modelListSelect.value;
      };

      const fetchModelsBtn = document.createElement('button');
      fetchModelsBtn.type = 'button';
      fetchModelsBtn.className = 'ai-btn-small';
      fetchModelsBtn.textContent = t(lang, 'fetchModels');

      const testConnBtn = document.createElement('button');
      testConnBtn.type = 'button';
      testConnBtn.className = 'ai-btn-small';
      testConnBtn.textContent = t(lang, 'testConnection');

      const statusOut = document.createElement('div');
      statusOut.className = 'ai-muted';

      fetchModelsBtn.onclick = async () => {
        statusOut.textContent = 'Fetching models...';
        try {
          const list = await this.providerManager.fetchModelList(creds);
          modelListSelect.innerHTML = '';
          list.forEach((m) => {
            const opt = document.createElement('option');
            opt.value = m;
            opt.textContent = m;
            if (m === modelInput.value) opt.selected = true;
            modelListSelect.appendChild(opt);
          });
          modelListSelect.style.display = 'block';
          statusOut.textContent = `Loaded ${list.length} models.`;
        } catch (err) {
          statusOut.textContent = err instanceof Error ? err.message : String(err);
        }
      };

      testConnBtn.onclick = async () => {
        statusOut.textContent = 'Testing connection...';
        const res = await this.providerManager.testConnection(creds);
        statusOut.textContent = `${res.ok ? 'OK' : 'FAIL'} (${res.latencyMs}ms): ${res.message}`;
      };

      const priceIn = document.createElement('input');
      priceIn.type = 'number';
      priceIn.step = '0.01';
      priceIn.value = String(creds.pricePer1MInput ?? def.defaultPricePer1MInput);
      priceIn.onchange = () => {
        creds.pricePer1MInput = Math.max(0, Number(priceIn.value) || 0);
        renderUsageSummary();
      };

      const priceOut = document.createElement('input');
      priceOut.type = 'number';
      priceOut.step = '0.01';
      priceOut.value = String(creds.pricePer1MOutput ?? def.defaultPricePer1MOutput);
      priceOut.onchange = () => {
        creds.pricePer1MOutput = Math.max(0, Number(priceOut.value) || 0);
        renderUsageSummary();
      };

      const signOutBtn = document.createElement('button');
      signOutBtn.type = 'button';
      signOutBtn.className = 'ai-btn-small';
      signOutBtn.textContent = t(lang, 'signOutAccount');
      signOutBtn.onclick = () => {
        creds.apiKey = '';
        creds.accessToken = '';
        creds.refreshToken = '';
        creds.expiresAt = undefined;
        apiKeyInput.value = '';
        this.authManager.clearCredentials(draft.activeProvider);
        statusOut.textContent = 'Credentials wiped.';
      };

      const actionButtons: HTMLElement[] = [fetchModelsBtn, testConnBtn];

      const authPanel = document.createElement('div');
      authPanel.className = 'ai-muted';

      if (def.supportedAuth.includes('oauth_loopback')) {
        const loopbackBtn = document.createElement('button');
        loopbackBtn.type = 'button';
        loopbackBtn.className = 'ai-btn-small';
        loopbackBtn.textContent = 'Loopback OAuth (127.0.0.1)';
        loopbackBtn.onclick = () => {
          const authEndpoint =
            draft.activeProvider === 'openrouter'
              ? 'https://openrouter.ai/auth'
              : draft.activeProvider === 'gemini'
                ? 'https://accounts.google.com/o/oauth2/v2/auth'
                : 'https://auth.openai.com/authorize';
          const session = this.authManager.createLoopbackSession(authEndpoint, 'acode_agent_pro', 1455);
          statusOut.textContent = `Loopback listener armed at ${session.redirectUri}`;

          authPanel.innerHTML = '';
          const linkInfo = document.createElement('div');
          linkInfo.textContent = `Authorize URL (127.0.0.1:1455): ${session.authUrl}`;
          const callbackInput = document.createElement('input');
          callbackInput.type = 'url';
          callbackInput.placeholder = `${session.redirectUri}?code=...&state=${session.state}`;
          const applyBtn = document.createElement('button');
          applyBtn.type = 'button';
          applyBtn.className = 'ai-btn-tiny';
          applyBtn.textContent = 'Verify Callback URL';
          applyBtn.onclick = () => {
            try {
              const { code } = this.authManager.parseLoopbackCallbackUrl(
                callbackInput.value.trim(),
                session.state
              );
              creds.authMethod = 'oauth_loopback';
              creds.accessToken = code;
              this.authManager.saveCredentials(draft.activeProvider, creds);
              statusOut.textContent = 'Loopback OAuth authorization code captured safely.';
            } catch (err) {
              statusOut.textContent = err instanceof Error ? err.message : String(err);
            }
          };
          authPanel.append(linkInfo, callbackInput, applyBtn);
        };
        actionButtons.push(loopbackBtn);
      }

      if (def.supportedAuth.includes('device_code')) {
        const deviceBtn = document.createElement('button');
        deviceBtn.type = 'button';
        deviceBtn.className = 'ai-btn-small';
        deviceBtn.textContent = 'Device Code Sign-In';
        deviceBtn.onclick = () => {
          const clientId = 'acode_agent_pro_device';
          const deviceEp =
            draft.activeProvider === 'openai'
              ? 'https://auth.openai.com/oauth/device/code'
              : 'https://github.com/login/device/code';
          const tokenEp =
            draft.activeProvider === 'openai'
              ? 'https://auth.openai.com/oauth/token'
              : 'https://github.com/login/oauth/access_token';

          authPanel.innerHTML = '';
          const devEpIn = document.createElement('input');
          devEpIn.type = 'url';
          devEpIn.value = deviceEp;
          const tokEpIn = document.createElement('input');
          tokEpIn.type = 'url';
          tokEpIn.value = tokenEp;
          const startFlowBtn = document.createElement('button');
          startFlowBtn.type = 'button';
          startFlowBtn.className = 'ai-btn-tiny';
          startFlowBtn.textContent = 'Start Device Flow';
          startFlowBtn.onclick = async () => {
            statusOut.textContent = 'Requesting device code...';
            try {
              const init = await this.authManager.startDeviceCodeFlow(devEpIn.value.trim(), clientId);
              statusOut.textContent = `Open ${init.verificationUri} and enter code: ${init.userCode}`;
              const tokenRes = await this.authManager.pollDeviceCodeToken(
                tokEpIn.value.trim(),
                clientId,
                init.deviceCode,
                init.interval
              );
              creds.authMethod = 'device_code';
              creds.accessToken = tokenRes.accessToken;
              creds.refreshToken = tokenRes.refreshToken;
              creds.expiresAt = tokenRes.expiresIn
                ? Date.now() + tokenRes.expiresIn * 1000
                : undefined;
              this.authManager.saveCredentials(draft.activeProvider, creds);
              statusOut.textContent = 'Device Code token saved with auto-refresh support.';
            } catch (err) {
              statusOut.textContent = err instanceof Error ? err.message : String(err);
            }
          };
          authPanel.append(
            this.wrapField('Device Code Endpoint', devEpIn),
            this.wrapField('Token Endpoint', tokEpIn),
            startFlowBtn
          );
        };
        actionButtons.push(deviceBtn);
      }

      actionButtons.push(signOutBtn);

      providerFields.append(
        this.wrapField('Endpoint Base URL', baseUrlInput),
        this.wrapField('API Key / Token', apiKeyInput),
        this.wrapField('Model ID', modelInput),
        modelListSelect,
        this.wrapRow(...actionButtons),
        authPanel,
        statusOut,
        this.wrapRow(
          this.wrapField('Price / 1M Input ($)', priceIn),
          this.wrapField('Price / 1M Output ($)', priceOut)
        )
      );
    };

    freePresetSelect.onchange = () => {
      const spec = FREE_OPEN_MODELS.find((m) => m.id === freePresetSelect.value);
      if (!spec) return;
      draft = applyModelSelection(draft, spec);
      providerSelect.value = draft.activeProvider;
      renderProviderSection();
      renderUsageSummary();
    };

    providerSelect.onchange = () => {
      draft.activeProvider = providerSelect.value as ProviderId;
      renderProviderSection();
      renderUsageSummary();
    };
    renderProviderSection();

    // Advanced parameters: Max steps, Max tokens, Temperature, Language, STT, Custom instructions
    const maxStepsInput = document.createElement('input');
    maxStepsInput.type = 'number';
    maxStepsInput.min = '1';
    maxStepsInput.max = '25';
    maxStepsInput.value = String(draft.maxSteps);
    maxStepsInput.onchange = () => {
      draft.maxSteps = Math.min(25, Math.max(1, Number(maxStepsInput.value) || 12));
    };

    const maxTokensInput = document.createElement('input');
    maxTokensInput.type = 'number';
    maxTokensInput.value = String(draft.maxTokens);
    maxTokensInput.onchange = () => {
      draft.maxTokens = Math.max(256, Number(maxTokensInput.value) || 4096);
    };

    const tempInput = document.createElement('input');
    tempInput.type = 'number';
    tempInput.step = '0.1';
    tempInput.min = '0';
    tempInput.max = '2';
    tempInput.value = String(draft.temperature);
    tempInput.onchange = () => {
      draft.temperature = Number(tempInput.value) || 0.2;
    };

    const langSelect = document.createElement('select');
    (['cs', 'en'] as UiLanguage[]).forEach((l) => {
      const opt = document.createElement('option');
      opt.value = l;
      opt.textContent = l === 'cs' ? 'Čeština' : 'English';
      if (l === draft.language) opt.selected = true;
      langSelect.appendChild(opt);
    });
    langSelect.onchange = () => {
      draft.language = langSelect.value as UiLanguage;
    };

    const sttModeSelect = document.createElement('select');
    (['native', 'whisper_api', 'gemini_audio'] as const).forEach((m) => {
      const opt = document.createElement('option');
      opt.value = m;
      opt.textContent = m;
      if (m === draft.stt.mode) opt.selected = true;
      sttModeSelect.appendChild(opt);
    });
    sttModeSelect.onchange = () => {
      draft.stt.mode = sttModeSelect.value as typeof draft.stt.mode;
    };

    const sttModelInput = document.createElement('input');
    sttModelInput.type = 'text';
    sttModelInput.value = draft.stt.model;
    sttModelInput.onchange = () => {
      draft.stt.model = sttModelInput.value.trim();
    };

    const customInstrArea = document.createElement('textarea');
    customInstrArea.rows = 3;
    customInstrArea.value = draft.customInstructions;
    customInstrArea.onchange = () => {
      draft.customInstructions = customInstrArea.value;
    };

    renderUsageSummary();

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'ai-btn-primary';
    saveBtn.textContent = 'Save Settings';
    saveBtn.onclick = () => {
      this.authManager.saveCredentials(draft.activeProvider, draft.providers[draft.activeProvider]);
      onSave(draft);
      onClose();
    };

    body.append(
      this.wrapField('Free & Open-Weight Model Preset', freePresetSelect),
      this.wrapField('Active Provider', providerSelect),
      this.wrapField(t(lang, 'fallbackProvider'), fallbackSelect),
      providerFields,
      usageSection,
      this.wrapRow(
        this.wrapField('Max Steps (1-25)', maxStepsInput),
        this.wrapField('Max Tokens', maxTokensInput),
        this.wrapField('Temperature', tempInput)
      ),
      this.wrapRow(
        this.wrapField('UI / Voice Language', langSelect),
        this.wrapField('Advanced -> STT Mode', sttModeSelect),
        this.wrapField('STT Model', sttModelInput)
      ),
      this.wrapField('Custom Instructions', customInstrArea),
      saveBtn
    );

    modal.append(header, body);
    return modal;
  }

  private wrapField(label: string, el: HTMLElement): HTMLElement {
    const div = document.createElement('label');
    div.className = 'ai-field';
    const span = document.createElement('span');
    span.textContent = label;
    div.append(span, el);
    return div;
  }

  private wrapRow(...els: HTMLElement[]): HTMLElement {
    const row = document.createElement('div');
    row.className = 'ai-row';
    row.append(...els);
    return row;
  }
}
