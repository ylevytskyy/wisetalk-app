import * as grpc from '@grpc/grpc-js';
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import {
  KeysServiceClient,
  type ClaimKeyPackageRequest,
  type ClaimKeyPackageResponse,
  type CountKeyPackagesRequest,
  type CountKeyPackagesResponse,
  type PublishKeyPackagesRequest,
  type PublishKeyPackagesResponse,
} from '@wisetalk/contracts-proto';
import { callTraced } from '@wisetalk/server-grpc';
import { EDGE_CONFIG, type EdgeConfig } from '../echo.client';

/** The audience svc-keys expects in internal tokens. */
const AUDIENCE = 'svc-keys';

@Injectable()
export class KeysClient implements OnApplicationShutdown {
  private client: KeysServiceClient | undefined;

  constructor(@Inject(EDGE_CONFIG) private readonly config: EdgeConfig) {}

  /** Built on first use so edge starts without svc-keys configured. */
  private get grpcClient(): KeysServiceClient {
    if (this.client === undefined) {
      if (this.config.keysGrpcAddress === undefined) throw new Error('keysGrpcAddress is not configured');
      this.client = new KeysServiceClient(this.config.keysGrpcAddress, grpc.credentials.createInsecure());
    }
    return this.client;
  }

  publishKeyPackages(req: PublishKeyPackagesRequest): Promise<PublishKeyPackagesResponse> {
    const deadline = new Date(Date.now() + (this.config.deadlineMs ?? 3000));
    return callTraced('wisetalk.keys.v1.KeysService/PublishKeyPackages', (metadata, cb) => this.grpcClient.publishKeyPackages(req, metadata, { deadline }, cb), {
      audience: AUDIENCE,
    });
  }

  countKeyPackages(req: CountKeyPackagesRequest): Promise<CountKeyPackagesResponse> {
    const deadline = new Date(Date.now() + (this.config.deadlineMs ?? 3000));
    return callTraced('wisetalk.keys.v1.KeysService/CountKeyPackages', (metadata, cb) => this.grpcClient.countKeyPackages(req, metadata, { deadline }, cb), {
      audience: AUDIENCE,
    });
  }

  claimKeyPackage(req: ClaimKeyPackageRequest): Promise<ClaimKeyPackageResponse> {
    const deadline = new Date(Date.now() + (this.config.deadlineMs ?? 3000));
    return callTraced('wisetalk.keys.v1.KeysService/ClaimKeyPackage', (metadata, cb) => this.grpcClient.claimKeyPackage(req, metadata, { deadline }, cb), {
      audience: AUDIENCE,
    });
  }

  onApplicationShutdown(): void {
    this.client?.close();
  }
}
