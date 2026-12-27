import { sign } from 'node:crypto';
import * as http2 from 'node:http2';
import { toIncomingCallPushEvent, type PushPayload } from '../payload';
import type { PushDeliveryProvider, PushSendResult, PushTokenRecord } from './types';

export interface ApnsProviderConfig {
  /** Apple Developer Team ID (10-char). */
  teamId: string;
  /** APNs Auth Key ID (10-char). */
  keyId: string;
  /** PKCS#8 PEM contents of the .p8 ES256 private key. */
  privateKeyPem: string;
  /** Fallback iOS bundle ID if a token row does not specify bundleId. */
  defaultBundleId: string;
  /** APNs origin (default: https://api.push.apple.com, or https://api.sandbox.push.apple.com). */
  endpoint?: string;
  /** Request timeout in ms (default: 5000). */
  timeoutMs?: number;
}

const JWT_TTL_MS = 50 * 60 * 1000;
const DEFAULT_APNS_ENDPOINT = 'https://api.push.apple.com';

function toBase64Url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

function voipTopic(bundleId: string): string {
  return bundleId.endsWith('.voip') ? bundleId : `${bundleId}.voip`;
}

/**
 * APNs PushKit HTTP/2 provider using Node built-in `node:http2` and `node:crypto` ES256 `.p8` JWT signing.
 * Zero third-party push SDK dependencies.
 */
export class ApnsPushProvider implements PushDeliveryProvider {
  private readonly endpoint: string;
  private readonly timeoutMs: number;
  private cachedJwt: { token: string; issuedAtMs: number } | undefined;
  private session: http2.ClientHttp2Session | undefined;

  constructor(private readonly config: ApnsProviderConfig) {
    this.endpoint = config.endpoint ?? DEFAULT_APNS_ENDPOINT;
    this.timeoutMs = config.timeoutMs ?? 5000;
  }

  private getJwt(nowMs = Date.now()): string {
    if (this.cachedJwt !== undefined && nowMs - this.cachedJwt.issuedAtMs < JWT_TTL_MS) {
      return this.cachedJwt.token;
    }
    const header = toBase64Url(JSON.stringify({ alg: 'ES256', kid: this.config.keyId }));
    const claims = toBase64Url(JSON.stringify({ iss: this.config.teamId, iat: Math.floor(nowMs / 1000) }));
    const signingInput = `${header}.${claims}`;
    const sig = sign('sha256', Buffer.from(signingInput), {
      key: this.config.privateKeyPem,
      dsaEncoding: 'ieee-p1363',
    });
    const token = `${signingInput}.${toBase64Url(sig)}`;
    this.cachedJwt = { token, issuedAtMs: nowMs };
    return token;
  }

  private getSession(): http2.ClientHttp2Session {
    if (this.session !== undefined && !this.session.closed && !this.session.destroyed) {
      return this.session;
    }
    const session = http2.connect(this.endpoint);
    session.on('error', () => {
      if (this.session === session) this.session = undefined;
    });
    session.on('close', () => {
      if (this.session === session) this.session = undefined;
    });
    this.session = session;
    return session;
  }

  async send(target: PushTokenRecord, payload: PushPayload): Promise<PushSendResult> {
    const bundleId = target.bundleId ?? this.config.defaultBundleId;
    const isAlert = target.tokenKind === 'apns_alert' || payload.type === 'groupCallStarted';
    const bodyObj = isAlert
      ? {
          aps: {
            'content-available': 1,
            alert: { 'loc-key': 'WISETALK_GROUP_CALL_STARTED' },
            sound: 'default',
          },
          wisetalk: payload,
        }
      : { incomingCall: toIncomingCallPushEvent(payload) };
    const body = Buffer.from(JSON.stringify(bodyObj), 'utf8');
    const session = this.getSession();
    const expirationSec =
      payload.type === 'groupCallStarted'
        ? Math.floor(payload.startedAtMs / 1000) + 3600
        : Math.floor(payload.expiresAtMs / 1000);

    return new Promise<PushSendResult>((resolve) => {
      let settled = false;
      const done = (result: PushSendResult) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };

      const req = session.request({
        ':method': 'POST',
        ':path': `/3/device/${encodeURIComponent(target.token)}`,
        authorization: `bearer ${this.getJwt()}`,
        'apns-push-type': isAlert ? 'alert' : 'voip',
        'apns-topic': isAlert ? bundleId : voipTopic(bundleId),
        'apns-priority': '10',
        'apns-expiration': String(expirationSec),
        'content-type': 'application/json',
        'content-length': String(body.byteLength),
      });

      req.setTimeout(this.timeoutMs, () => {
        req.close(http2.constants.NGHTTP2_CANCEL);
        done({ status: 'failed', reason: 'APNS_TIMEOUT' });
      });

      let statusCode = 0;
      const chunks: Buffer[] = [];

      req.on('response', (headers) => {
        statusCode = Number(headers[':status'] ?? 0);
      });
      req.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
      });
      req.on('error', (err) => {
        done({ status: 'failed', reason: err.message });
      });
      req.on('end', () => {
        if (statusCode === 200) {
          done({ status: 'delivered' });
          return;
        }
        let reason = `HTTP_${statusCode}`;
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { reason?: string };
          if (typeof parsed.reason === 'string' && parsed.reason.length > 0) reason = parsed.reason;
        } catch {
          // ignore non-JSON error body
        }
        if (statusCode === 410 || reason === 'Unregistered' || reason === 'BadDeviceToken') {
          done({ status: 'unregistered' });
          return;
        }
        done({ status: 'failed', reason });
      });

      req.end(body);
    });
  }

  async close(): Promise<void> {
    const session = this.session;
    this.session = undefined;
    if (session === undefined || session.closed) return;
    await new Promise<void>((resolve) => session.close(() => resolve()));
  }
}
