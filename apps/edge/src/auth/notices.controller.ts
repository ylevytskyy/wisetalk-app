import { Body, Controller, Get, Headers, HttpCode, Inject, Post, Req, Res, UseGuards } from '@nestjs/common';
import { IdentityClient } from '../identity/identity.client';
import { refreshTokenFailure, refused, upstreamFailure } from './auth.controller';
import { AuthGuard, type AuthenticatedRequest } from './auth.guard';
import { clearRefreshCookie, isWebClient, readRefreshCookie } from './cookie';

const MAX_REFRESH_TOKEN = 512;

interface ResponseHeaders {
  setHeader(name: string, value: string): void;
}

/** What a client sees of a Notice (ADR 0009): which outcome, and when (unix seconds). Nothing about the attempter. */
export interface NoticeBody {
  id: string;
  outcome: string;
  createdAt: number;
}

@Controller('v1/auth')
export class NoticesController {
  constructor(@Inject(IdentityClient) private readonly identity: IdentityClient) {}

  /**
   * The registration attempts on this Account's number that its Primary Device has not yet been told about, newest first. The
   * Account and Device are the ones in the checked access token, never a query or body field, so a caller reads only the
   * Notices addressed to its own Device. A Device revoked by a re-registration still reads its Notice until its access token
   * expires (15 minutes at most, ADR 0008); after that it uses `POST notices/final`.
   */
  @Get('notices')
  @UseGuards(AuthGuard)
  async list(@Req() req: AuthenticatedRequest, @Res({ passthrough: true }) res: ResponseHeaders): Promise<{ notices: NoticeBody[] }> {
    try {
      const { notices } = await this.identity.listNotices({ accountId: req.auth!.accountId, deviceId: req.auth!.deviceId });
      res.setHeader('Cache-Control', 'no-store');
      return { notices: notices.map(({ id, outcome, createdAt }) => ({ id, outcome, createdAt })) };
    } catch (err) {
      throw upstreamFailure(err);
    }
  }

  /**
   * The one read left to a Device revoked by a completed re-registration (R-01, ADR 0009): its access token has expired and its
   * refresh token no longer refreshes, so it presents its LAST refresh token (web clients: the cookie, read only on
   * `X-Client-Type: web`; others: `{refreshToken}` in the body) and gets the Notices addressed to it. The token is spent by the
   * read, so the web cookie is cleared; no Session is issued. Every refusal is the same 401 INVALID_REFRESH as on /refresh. A web
   * client sends `{}` as the JSON body.
   */
  @Post('notices/final')
  @HttpCode(200)
  async listFinal(
    @Body() body: unknown,
    @Headers('x-client-type') clientType: string | undefined,
    @Headers('cookie') cookie: string | undefined,
    @Req() req: { ip?: string },
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{ notices: NoticeBody[] }> {
    const web = isWebClient(clientType);
    const presented = web ? readRefreshCookie(cookie) : (body as { refreshToken?: unknown } | null)?.refreshToken;
    if (typeof presented !== 'string' || presented === '' || presented.length > MAX_REFRESH_TOKEN) throw refused(web, res);
    try {
      const { notices } = await this.identity.readFinalNotices({ refreshToken: presented, clientIp: req.ip ?? '' });
      res.setHeader('Cache-Control', 'no-store');
      if (web) res.setHeader('Set-Cookie', clearRefreshCookie());
      return { notices: notices.map(({ id, outcome, createdAt }) => ({ id, outcome, createdAt })) };
    } catch (err) {
      throw refreshTokenFailure(err, web, res);
    }
  }
}
