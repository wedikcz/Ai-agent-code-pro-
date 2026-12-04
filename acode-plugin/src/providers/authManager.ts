import type { AgentSettings, ProviderCredentials, ProviderId } from '../types';
import type { StorageBackend } from '../storage/chatStore';
import { getDefaultStorageBackend } from '../storage/chatStore';

export interface DeviceCodeInitResult {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export interface LoopbackCallbackSession {
  state: string;
  redirectUri: string;
  authUrl: string;
  port: number;
}

export class AuthManager {
  private readonly storageKey = 'acode_ai_agent_pro_auth_v1';
  private storage: StorageBackend;

  constructor(storage?: StorageBackend) {
    this.storage = storage ?? getDefaultStorageBackend();
  }

  saveCredentials(providerId: ProviderId, creds: ProviderCredentials): void {
    const map = this.loadAll();
    map[providerId] = { ...creds, providerId };
    this.storage.setItem(this.storageKey, JSON.stringify(map));
  }

  getCredentials(providerId: ProviderId): ProviderCredentials | null {
    const map = this.loadAll();
    return map[providerId] ?? null;
  }

  loadAll(): Partial<Record<ProviderId, ProviderCredentials>> {
    const raw = this.storage.getItem(this.storageKey);
    if (!raw) return {};
    try {
      return JSON.parse(raw) as Partial<Record<ProviderId, ProviderCredentials>>;
    } catch {
      return {};
    }
  }

  clearCredentials(providerId: ProviderId): void {
    const map = this.loadAll();
    delete map[providerId];
    this.storage.setItem(this.storageKey, JSON.stringify(map));
  }

  collectKnownSecrets(settings?: AgentSettings): string[] {
    const secrets: string[] = [];
    const stored = this.loadAll();
    Object.values(stored).forEach((c) => {
      if (c?.apiKey) secrets.push(c.apiKey);
      if (c?.accessToken) secrets.push(c.accessToken);
      if (c?.refreshToken) secrets.push(c.refreshToken);
    });
    if (settings) {
      if (settings.webSearchApiKey) secrets.push(settings.webSearchApiKey);
      Object.values(settings.providers).forEach((c) => {
        if (c.apiKey) secrets.push(c.apiKey);
        if (c.accessToken) secrets.push(c.accessToken);
        if (c.refreshToken) secrets.push(c.refreshToken);
      });
    }
    return secrets;
  }

  isTokenExpiringSoon(creds: ProviderCredentials, bufferMs = 120_000): boolean {
    if (!creds.expiresAt) return false;
    return Date.now() + bufferMs >= creds.expiresAt;
  }

  async ensureValidToken(
    creds: ProviderCredentials,
    tokenEndpoint?: string,
    clientId?: string
  ): Promise<ProviderCredentials> {
    if (!creds.accessToken) return creds;
    if (!this.isTokenExpiringSoon(creds)) return creds;
    if (!creds.refreshToken || !tokenEndpoint) return creds;

    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: creds.refreshToken,
      ...(clientId ? { client_id: clientId } : {}),
    });

    const resp = await fetch(tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: body.toString(),
    });

    if (!resp.ok) {
      throw new Error(`Token refresh failed (HTTP ${resp.status}). Please sign in again.`);
    }

    const data = (await resp.json()) as {
      access_token: string;
      refresh_token?: string;
      expires_in?: number;
    };

    const updated: ProviderCredentials = {
      ...creds,
      accessToken: data.access_token,
      refreshToken: data.refresh_token ?? creds.refreshToken,
      expiresAt: data.expires_in ? Date.now() + data.expires_in * 1000 : creds.expiresAt,
    };
    this.saveCredentials(creds.providerId, updated);
    return updated;
  }

  async startDeviceCodeFlow(
    deviceCodeEndpoint: string,
    clientId: string,
    scope = 'read:user'
  ): Promise<DeviceCodeInitResult> {
    const resp = await fetch(deviceCodeEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams({ client_id: clientId, scope }).toString(),
    });

    if (!resp.ok) {
      throw new Error(`Device code request failed (HTTP ${resp.status}).`);
    }

    const data = (await resp.json()) as {
      device_code: string;
      user_code: string;
      verification_uri: string;
      expires_in: number;
      interval?: number;
    };

    return {
      deviceCode: data.device_code,
      userCode: data.user_code,
      verificationUri: data.verification_uri,
      expiresIn: data.expires_in,
      interval: data.interval ?? 5,
    };
  }

  async pollDeviceCodeToken(
    tokenEndpoint: string,
    clientId: string,
    deviceCode: string,
    intervalSec: number,
    signal?: AbortSignal
  ): Promise<{ accessToken: string; refreshToken?: string; expiresIn?: number }> {
    const waitMs = Math.max(2000, intervalSec * 1000);
    for (let attempt = 0; attempt < 60; attempt++) {
      if (signal?.aborted) throw new Error('Device code authentication cancelled.');
      await new Promise((r) => setTimeout(r, waitMs));

      const resp = await fetch(tokenEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: new URLSearchParams({
          client_id: clientId,
          device_code: deviceCode,
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        }).toString(),
      });

      const data = (await resp.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        error?: string;
      };

      if (data.access_token) {
        return {
          accessToken: data.access_token,
          refreshToken: data.refresh_token,
          expiresIn: data.expires_in,
        };
      }
      if (data.error === 'authorization_pending' || data.error === 'slow_down') {
        continue;
      }
      if (data.error) {
        throw new Error(`Device auth error: ${data.error}`);
      }
    }
    throw new Error('Device code authentication timed out.');
  }

  createLoopbackSession(authorizeEndpoint: string, clientId: string, port = 1455): LoopbackCallbackSession {
    const state = `st_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const redirectUri = `http://127.0.0.1:${port}/oauth/callback`;
    const url = new URL(authorizeEndpoint);
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('state', state);

    return {
      state,
      redirectUri,
      authUrl: url.toString(),
      port,
    };
  }

  /**
   * Captures loopback OAuth callback parameters automatically in Termux/WebView/Node bridge
   * without manual copy-paste when running inside Acode.
   */
  parseLoopbackCallbackUrl(callbackUrl: string, expectedState: string): { code: string } {
    const parsed = new URL(callbackUrl);
    const state = parsed.searchParams.get('state');
    const code = parsed.searchParams.get('code');
    const err = parsed.searchParams.get('error');

    if (err) {
      throw new Error(`OAuth callback returned error: ${err}`);
    }
    if (!state || state !== expectedState) {
      throw new Error('OAuth state mismatch. Rejected for CSRF protection.');
    }
    if (!code) {
      throw new Error('Authorization code missing from loopback callback.');
    }
    return { code };
  }
}
