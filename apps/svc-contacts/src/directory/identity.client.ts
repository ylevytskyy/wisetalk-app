import * as grpc from '@grpc/grpc-js';
import type { OnApplicationShutdown } from '@nestjs/common';
import { IdentityServiceClient, type ListAccountDevicesResponse } from '@wisetalk/contracts-proto';
import { callTraced } from '@wisetalk/server-grpc';

const IDENTITY_AUDIENCE = 'svc-identity';

export interface AccountDevicesResolver {
  listAccountDevices(accountIds: string[]): Promise<Map<string, string[]>>;
}

export class IdentityDevicesClient implements AccountDevicesResolver, OnApplicationShutdown {
  private client: IdentityServiceClient | undefined;

  constructor(
    private readonly address: string | undefined,
    private readonly deadlineMs = 3000,
  ) {}

  private get grpcClient(): IdentityServiceClient {
    if (this.client === undefined) {
      if (this.address === undefined) throw new Error('identityGrpcAddress is not configured');
      this.client = new IdentityServiceClient(this.address, grpc.credentials.createInsecure());
    }
    return this.client;
  }

  async listAccountDevices(accountIds: string[]): Promise<Map<string, string[]>> {
    if (accountIds.length === 0) return new Map();
    const deadline = new Date(Date.now() + this.deadlineMs);
    const res = await callTraced<ListAccountDevicesResponse>(
      'wisetalk.identity.v1.IdentityService/ListAccountDevices',
      (metadata, cb) => this.grpcClient.listAccountDevices({ accountIds }, metadata, { deadline }, cb),
      { audience: IDENTITY_AUDIENCE },
    );
    const out = new Map<string, string[]>();
    for (const item of res.accounts) {
      out.set(item.accountId, item.deviceIds);
    }
    return out;
  }

  onApplicationShutdown(): void {
    this.client?.close();
  }
}

export const noopDevicesResolver: AccountDevicesResolver = {
  async listAccountDevices(): Promise<Map<string, string[]>> {
    return new Map();
  },
};
