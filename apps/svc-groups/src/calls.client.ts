import * as grpc from '@grpc/grpc-js';
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { CallsServiceClient, type EvictParticipantsResponse } from '@wisetalk/contracts-proto';
import { callTraced } from '@wisetalk/server-grpc';
import { APP_CONFIG, type AppConfig } from './groups.database';

const AUDIENCE = 'svc-calls';

export interface GroupsCallsGateway {
  evictParticipants(conversationId: string, deviceIds: string[], reason: string): Promise<void>;
}

/**
 * Optional best-effort internal gRPC client to `svc-calls` for immediate LiveKit
 * participant eviction when a member is removed or leaves a Group (ADR 0014).
 */
@Injectable()
export class GroupsCallsClient implements GroupsCallsGateway, OnApplicationShutdown {
  private readonly client: CallsServiceClient | undefined;
  private readonly deadlineMs: number;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.deadlineMs = config.upstreamDeadlineMs ?? 2000;
    if (config.callsGrpcAddress !== undefined && config.callsGrpcAddress.length > 0) {
      this.client = new CallsServiceClient(config.callsGrpcAddress, grpc.credentials.createInsecure());
    }
  }

  async evictParticipants(conversationId: string, deviceIds: string[], reason: string): Promise<void> {
    if (this.client === undefined || deviceIds.length === 0) return;
    const deadline = new Date(Date.now() + this.deadlineMs);
    try {
      await callTraced<EvictParticipantsResponse>(
        'wisetalk.calls.v1.CallsService/EvictParticipants',
        (metadata, cb) =>
          this.client!.evictParticipants({ conversationId, deviceIds, reason }, metadata, { deadline }, cb),
        { audience: AUDIENCE },
      );
    } catch {
      // Best-effort: MLS Remove Commit still revokes post-removal call keys even if svc-calls is transiently unreachable.
    }
  }

  onApplicationShutdown(): void {
    this.client?.close();
  }
}
