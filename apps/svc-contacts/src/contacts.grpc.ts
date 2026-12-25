import { status } from '@grpc/grpc-js';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  ContactsServiceService,
  type EvaluateBlindedRequest,
  type EvaluateBlindedResponse,
  type IndexAccountRequest,
  type IndexAccountResponse,
  type LookupPrefixBucketsRequest,
  type LookupPrefixBucketsResponse,
} from '@wisetalk/contracts-proto';
import { GrpcError, GrpcServerHost, unary } from '@wisetalk/server-grpc';
import { ContactsError, type ContactsErrorCode } from './contacts.errors';
import { DirectoryService } from './directory/directory.service';

const STATUS: Record<ContactsErrorCode, status> = {
  INVALID_REQUEST: status.INVALID_ARGUMENT,
  BATCH_TOO_LARGE: status.INVALID_ARGUMENT,
  RATE_LIMITED: status.RESOURCE_EXHAUSTED,
};

async function mapped<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ContactsError) throw new GrpcError(STATUS[err.code], err.code);
    throw err;
  }
}

/** Registers ContactsService on the gRPC server. Failures carry the error code as status details. */
@Injectable()
export class ContactsGrpc implements OnModuleInit {
  constructor(
    @Inject(GrpcServerHost) private readonly host: GrpcServerHost,
    @Inject(DirectoryService) private readonly directory: DirectoryService,
  ) {}

  onModuleInit(): void {
    this.host.addService(ContactsServiceService, {
      indexAccount: unary(
        (req: IndexAccountRequest): Promise<IndexAccountResponse> =>
          mapped(async () => {
            await this.directory.indexAccount({ accountId: req.accountId, phone: req.phone });
            return {};
          }),
      ),
      evaluateBlinded: unary(
        (req: EvaluateBlindedRequest): Promise<EvaluateBlindedResponse> =>
          mapped(async () => {
            const res = await this.directory.evaluateBlinded({
              accountId: req.accountId,
              blindedElements: req.blindedElements.map((b) => new Uint8Array(b)),
            });
            return {
              evaluatedElements: res.evaluatedElements.map((e) => Buffer.from(e)),
            };
          }),
      ),
      lookupPrefixBuckets: unary(
        (req: LookupPrefixBucketsRequest): Promise<LookupPrefixBucketsResponse> =>
          mapped(() =>
            this.directory.lookupPrefixBuckets({
              accountId: req.accountId,
              prefixes: req.prefixes,
            }),
          ),
      ),
    });
  }
}
