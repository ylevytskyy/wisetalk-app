import { Controller, Get, Inject, Param, Req, Res, UseGuards } from '@nestjs/common';
import { fail } from '../auth/auth.controller';
import { AuthGuard, type AuthenticatedRequest } from '../auth/auth.guard';
import { CallsClient } from './calls.client';
import { callsFailure, formatCallType } from './calls.controller';

interface ResponseHeaders {
  setHeader(name: string, value: string): void;
}

const MAX_ID_LEN = 128;

/**
 * Conversation-scoped active Group Call lookup (M8 S2).
 * Mounted at `v1/conversations` separately from `CallsController` (`v1/calls`) to avoid prefix collision.
 */
@Controller('v1/conversations')
@UseGuards(AuthGuard)
export class ConversationCallsController {
  constructor(@Inject(CallsClient) private readonly calls: CallsClient) {}

  @Get(':id/active-call')
  async getActiveGroupCall(
    @Param('id') conversationId: string,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: ResponseHeaders,
  ): Promise<{
    activeCall: {
      callId: string;
      conversationId: string;
      callType: 'audio' | 'video';
      mlsEpoch: number;
      startedAtMs: number;
      participants: Array<{ accountId: string; deviceId: string; joinedAtMs: number }>;
    } | null;
  }> {
    if (typeof conversationId !== 'string' || conversationId.length === 0 || conversationId.length > MAX_ID_LEN) {
      throw fail(400, 'INVALID_REQUEST');
    }
    try {
      const out = await this.calls.getActiveGroupCall({
        conversationId,
        accountId: req.auth!.accountId,
        deviceId: req.auth!.deviceId,
      });
      res.setHeader('Cache-Control', 'no-store');
      if (out.activeCall === undefined) {
        return { activeCall: null };
      }
      return {
        activeCall: {
          callId: out.activeCall.callId,
          conversationId: out.activeCall.conversationId,
          callType: formatCallType(out.activeCall.callType),
          mlsEpoch: out.activeCall.mlsEpoch,
          startedAtMs: out.activeCall.startedAtMs,
          participants: out.activeCall.participants ?? [],
        },
      };
    } catch (err) {
      throw callsFailure(err);
    }
  }
}
