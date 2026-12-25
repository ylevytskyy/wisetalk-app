import { Body, Controller, Get, HttpCode, HttpException, Inject, Put, Req, Res, UseGuards } from '@nestjs/common';
import { signInternalToken } from '@wisetalk/server-grpc';
import { fail } from '../auth/auth.controller';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { EDGE_CONFIG, type EdgeConfig } from '../echo.client';

interface ResponseHeaders {
  setHeader(name: string, value: string): void;
}

export interface PrivacySettingsBody {
  readReceipts: boolean;
  presence: 'contacts' | 'nobody';
}

function parsePrivacyBody(raw: unknown): PrivacySettingsBody | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const { readReceipts, presence } = raw as Record<string, unknown>;
  if (typeof readReceipts !== 'boolean') return undefined;
  if (presence !== 'contacts' && presence !== 'nobody') return undefined;
  return { readReceipts, presence };
}

/**
 * Per-Account privacy settings routes (`GET/PUT /v1/privacy/settings`, plan S5).
 * Proxies to `realtime`'s internal privacy endpoint with internal EdDSA auth so
 * `edge` remains DB-free and stateless while `realtime` owns Valkey state + live presence broadcasts.
 */
@Controller('v1/privacy')
@UseGuards(AuthGuard)
export class PrivacyController {
  constructor(@Inject(EDGE_CONFIG) private readonly config: EdgeConfig) {}

  private endpoint(accountId: string): string {
    const base = this.config.realtimeUrl;
    if (base === undefined || base === '') {
      throw new HttpException('realtimeUrl is not configured', 502);
    }
    return `${base.replace(/\/+$/, '')}/internal/privacy/${encodeURIComponent(accountId)}`;
  }

  private async requestRealtime(method: 'GET' | 'PUT', accountId: string, body?: PrivacySettingsBody): Promise<PrivacySettingsBody> {
    const url = this.endpoint(accountId);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.config.deadlineMs ?? 3000);
    try {
      const token = signInternalToken('realtime');
      const res = await fetch(url, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new HttpException('upstream error', 502);
      }
      const parsed = parsePrivacyBody(await res.json());
      if (parsed === undefined) {
        throw new HttpException('upstream error', 502);
      }
      return parsed;
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new HttpException('upstream unavailable', 502);
    } finally {
      clearTimeout(timer);
    }
  }

  @Get('settings')
  async getSettings(@Req() req: AuthenticatedRequest, @Res({ passthrough: true }) res: ResponseHeaders): Promise<PrivacySettingsBody> {
    const settings = await this.requestRealtime('GET', req.auth!.accountId);
    res.setHeader('Cache-Control', 'no-store');
    return settings;
  }

  @Put('settings')
  @HttpCode(200)
  async putSettings(
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<PrivacySettingsBody> {
    const parsed = parsePrivacyBody(body);
    if (parsed === undefined) throw fail(400, 'INVALID_REQUEST');
    const saved = await this.requestRealtime('PUT', req.auth!.accountId, parsed);
    res.setHeader('Cache-Control', 'no-store');
    return saved;
  }
}
