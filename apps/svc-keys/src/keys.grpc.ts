import { status } from '@grpc/grpc-js';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  KeysServiceService,
  type ClaimKeyPackageRequest,
  type ClaimKeyPackageResponse,
  type CountKeyPackagesRequest,
  type CountKeyPackagesResponse,
  type PublishKeyPackagesRequest,
  type PublishKeyPackagesResponse,
} from '@wisetalk/contracts-proto';
import { GrpcError, GrpcServerHost, unary } from '@wisetalk/server-grpc';
import { KeysError, PackagesService, type KeysErrorCode } from './packages/packages.service';

const STATUS: Record<KeysErrorCode, status> = {
  INVALID_ENVELOPE: status.INVALID_ARGUMENT,
  INVALID_SIGNATURE: status.PERMISSION_DENIED,
  POOL_FULL: status.FAILED_PRECONDITION,
  NO_KEY_PACKAGE: status.NOT_FOUND,
  RATE_LIMITED: status.RESOURCE_EXHAUSTED,
};

async function mapped<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof KeysError) throw new GrpcError(STATUS[err.code], err.code);
    throw err;
  }
}

/** Registers the KeysService contract on the gRPC server. Failures carry the error code as the status details. */
@Injectable()
export class KeysGrpc implements OnModuleInit {
  constructor(
    @Inject(GrpcServerHost) private readonly host: GrpcServerHost,
    @Inject(PackagesService) private readonly packages: PackagesService,
  ) {}

  onModuleInit(): void {
    this.host.addService(KeysServiceService, {
      publishKeyPackages: unary(
        (req: PublishKeyPackagesRequest): Promise<PublishKeyPackagesResponse> =>
          mapped(async () => {
            const e = req.envelope;
            if (e === undefined) throw new KeysError('INVALID_ENVELOPE');
            return this.packages.publish(
              { deviceId: e.deviceId, packages: e.packages.map((p) => Buffer.from(p)), lastResort: Buffer.from(e.lastResort), signature: Buffer.from(e.signature) },
              Buffer.from(req.identityPublicKey),
            );
          }),
      ),
      claimKeyPackage: unary(
        (req: ClaimKeyPackageRequest): Promise<ClaimKeyPackageResponse> => mapped(() => this.packages.claim(req.deviceId)),
      ),
      countKeyPackages: unary(
        (req: CountKeyPackagesRequest): Promise<CountKeyPackagesResponse> => mapped(() => this.packages.count(req.deviceId)),
      ),
    });
  }
}
