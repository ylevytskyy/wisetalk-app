import { sign } from 'node:crypto';
import { toIncomingCallPushEvent, type PushPayload } from '../payload';
import type { PushDeliveryProvider, PushSendResult, PushTokenRecord } from './types';

export interface FcmProviderConfig {
  /** Firebase / GCP project ID. */
  projectId: string;
  /** Service account client_email. */
  clientEmail: string;
  /** Service account PKCS#8 RSA private key PEM. */
  privateKeyPem: string;
  /** Google OAuth2 token endpoint (default: https://oauth2.googleapis.com/token). */
  tokenUri?: string;
  /** FCM API origin (default: https://fcm.googleapis.com). */
  endpoint?: string;
  /** Request timeout in ms (default: 5000). */
  timeoutMs?: number;
}

const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const DEFAULT_FCM_ENDPOINT = 'https://fcm.googleapis.com';
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';

function toBase64Url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

function serializeDataFields(payload: PushPayload): Record<string, string> {
  if (payload.type === 'groupCallStarted') {
    return {
      type: payload.type,
      callId: payload.callId,
      conversationId: payload.conversationId,
      callType: payload.callType,
      startedAtMs: String(payload.startedAtMs),
    };
  }
  if (payload.type === 'callInvite') {
    return { messageType: 'incomingCall', incomingCall: JSON.stringify(toIncomingCallPushEvent(payload)) };
  }
  return {
    type: payload.type,
    callId: payload.callId,
    conversationId: payload.conversationId,
    callType: payload.callType,
    expiresAtMs: String(payload.expiresAtMs),
  };
}

/** A call push that arrives after the call stopped ringing would ring for nobody. */
function androidOptions(payload: PushPayload): { priority: 'HIGH'; ttl?: string } {
  if (payload.type === 'groupCallStarted') return { priority: 'HIGH' };
  return { priority: 'HIGH', ttl: `${Math.max(0, Math.floor((payload.expiresAtMs - Date.now()) / 1000))}s` };
}

function isFcmUnregistered(status: number, body: unknown): boolean {
  if (status === 404) return true;
  if (typeof body !== 'object' || body === null) return false;
  const error = (body as { error?: { status?: string; details?: { errorCode?: string }[] } }).error;
  if (error === undefined) return false;
  if (error.status === 'NOT_FOUND') return true;
  if (Array.isArray(error.details)) {
    return error.details.some((d) => d.errorCode === 'UNREGISTERED');
  }
  return false;
}

/**
 * FCM HTTP v1 provider using Node built-in `fetch` and `node:crypto` RS256 OAuth2 service-account JWT exchange.
 * Sends strictly data-only high-priority Android messages (`android.priority: HIGH`), zero `notification` block.
 */
export class FcmPushProvider implements PushDeliveryProvider {
  private readonly tokenUri: string;
  private readonly endpoint: string;
  private readonly timeoutMs: number;
  private cachedAccessToken: { token: string; expiresAtMs: number } | undefined;

  constructor(private readonly config: FcmProviderConfig) {
    this.tokenUri = config.tokenUri ?? DEFAULT_TOKEN_URI;
    this.endpoint = (config.endpoint ?? DEFAULT_FCM_ENDPOINT).replace(/\/$/, '');
    this.timeoutMs = config.timeoutMs ?? 5000;
  }

  private createServiceAccountJwt(nowMs: number): string {
    const iat = Math.floor(nowMs / 1000);
    const exp = iat + 3600;
    const header = toBase64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = toBase64Url(
      JSON.stringify({
        iss: this.config.clientEmail,
        scope: FCM_SCOPE,
        aud: this.tokenUri,
        iat,
        exp,
      }),
    );
    const signingInput = `${header}.${claims}`;
    const sig = sign('RSA-SHA256', Buffer.from(signingInput), this.config.privateKeyPem);
    return `${signingInput}.${toBase64Url(sig)}`;
  }

  private async getAccessToken(nowMs = Date.now()): Promise<string> {
    if (this.cachedAccessToken !== undefined && nowMs < this.cachedAccessToken.expiresAtMs - 60_000) {
      return this.cachedAccessToken.token;
    }
    const assertion = this.createServiceAccountJwt(nowMs);
    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    });
    const res = await fetch(this.tokenUri, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      throw new Error(`FCM_OAUTH_HTTP_${res.status}`);
    }
    const json = (await res.json()) as { access_token?: string; expires_in?: number };
    if (typeof json.access_token !== 'string' || json.access_token.length === 0) {
      throw new Error('FCM_OAUTH_INVALID_RESPONSE');
    }
    const expiresInSec = typeof json.expires_in === 'number' && json.expires_in > 0 ? json.expires_in : 3600;
    this.cachedAccessToken = { token: json.access_token, expiresAtMs: nowMs + expiresInSec * 1000 };
    return json.access_token;
  }

  async send(target: PushTokenRecord, payload: PushPayload): Promise<PushSendResult> {
    try {
      const accessToken = await this.getAccessToken();
      const url = `${this.endpoint}/v1/projects/${encodeURIComponent(this.config.projectId)}/messages:send`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${accessToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          message: {
            token: target.token,
            data: serializeDataFields(payload),
            android: androidOptions(payload),
          },
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (res.ok) {
        return { status: 'delivered' };
      }

      let parsed: unknown;
      try {
        parsed = await res.json();
      } catch {
        parsed = undefined;
      }

      if (isFcmUnregistered(res.status, parsed)) {
        return { status: 'unregistered' };
      }
      return { status: 'failed', reason: `FCM_HTTP_${res.status}` };
    } catch (err) {
      return { status: 'failed', reason: err instanceof Error ? err.message : 'FCM_ERROR' };
    }
  }
}
