import * as grpc from '@grpc/grpc-js';
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import {
  IdentityServiceClient,
  type GetDeviceKeyResponse,
  type ListAccountDevicesResponse,
} from '@wisetalk/contracts-proto';
import { callTraced } from '@wisetalk/server-grpc';
import { APP_CONFIG, type AppConfig } from './groups.database';

const AUDIENCE = 'svc-identity';

export interface IdentityDeviceInfo {
  deviceId: string;
  identityPublicKey: Buffer;
}

export interface GroupsIdentityGateway {
  /** Returns active Devices with their raw 32-byte Ed25519 identity public keys, keyed by accountId. */
  listAccountDevicesWithKeys(accountIds: string[]): Promise<Map<string, IdentityDeviceInfo[]>>;
}

/** Internal authenticated gRPC client to `svc-identity` for enriching Group members with Device identity keys. */
@Injectable()
export class GroupsIdentityClient implements GroupsIdentityGateway, OnApplicationShutdown {
  private readonly client: IdentityServiceClient;
  private readonly deadlineMs: number;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.client = new IdentityServiceClient(config.identityGrpcAddress, grpc.credentials.createInsecure());
    this.deadlineMs = config.upstreamDeadlineMs ?? 3000;
  }

  private deadline(): Date {
    return new Date(Date.now() + this.deadlineMs);
  }

  async listAccountDevicesWithKeys(accountIds: string[]): Promise<Map<string, IdentityDeviceInfo[]>> {
    const result = new Map<string, IdentityDeviceInfo[]>();
    const uniqueAccountIds = [...new Set(accountIds)];
    if (uniqueAccountIds.length === 0) return result;

    const listRes = await callTraced<ListAccountDevicesResponse>(
      'wisetalk.identity.v1.IdentityService/ListAccountDevices',
      (metadata, cb) =>
        this.client.listAccountDevices({ accountIds: uniqueAccountIds }, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );

    const pairs: { accountId: string; deviceId: string }[] = [];
    for (const acc of listRes.accounts) {
      result.set(acc.accountId, []);
      for (const deviceId of acc.deviceIds) {
        pairs.push({ accountId: acc.accountId, deviceId });
      }
    }

    // Fetch each live Device's 32-byte Ed25519 identity public key in parallel.
    // A Device revoked between ListAccountDevices and GetDeviceKey returns NOT_FOUND and is skipped.
    const entries = await Promise.all(
      pairs.map(async ({ accountId, deviceId }) => {
        try {
          const keyRes = await callTraced<GetDeviceKeyResponse>(
            'wisetalk.identity.v1.IdentityService/GetDeviceKey',
            (metadata, cb) => this.client.getDeviceKey({ deviceId }, metadata, { deadline: this.deadline() }, cb),
            { audience: AUDIENCE },
          );
          return { accountId, deviceId, identityPublicKey: Buffer.from(keyRes.identityPublicKey) };
        } catch (err) {
          const { code } = err as { code?: grpc.status };
          if (code === grpc.status.NOT_FOUND) return undefined;
          throw err;
        }
      }),
    );

    for (const entry of entries) {
      if (entry === undefined) continue;
      const list = result.get(entry.accountId) ?? [];
      list.push({ deviceId: entry.deviceId, identityPublicKey: entry.identityPublicKey });
      result.set(entry.accountId, list);
    }
    return result;
  }

  onApplicationShutdown(): void {
    this.client.close();
  }
}
