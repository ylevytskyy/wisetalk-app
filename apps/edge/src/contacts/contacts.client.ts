import * as grpc from '@grpc/grpc-js';
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import {
  ContactsServiceClient,
  type EvaluateBlindedRequest,
  type EvaluateBlindedResponse,
  type LookupPrefixBucketsRequest,
  type LookupPrefixBucketsResponse,
} from '@wisetalk/contracts-proto';
import { callTraced } from '@wisetalk/server-grpc';
import { EDGE_CONFIG, type EdgeConfig } from '../echo.client';

/** The audience svc-contacts expects in internal tokens. */
const AUDIENCE = 'svc-contacts';

@Injectable()
export class ContactsClient implements OnApplicationShutdown {
  private client: ContactsServiceClient | undefined;

  constructor(@Inject(EDGE_CONFIG) private readonly config: EdgeConfig) {}

  /** Built on first use so edge starts without svc-contacts configured. */
  private get grpcClient(): ContactsServiceClient {
    if (this.client === undefined) {
      if (this.config.contactsGrpcAddress === undefined) throw new Error('contactsGrpcAddress is not configured');
      this.client = new ContactsServiceClient(this.config.contactsGrpcAddress, grpc.credentials.createInsecure());
    }
    return this.client;
  }

  private deadline(): Date {
    return new Date(Date.now() + (this.config.deadlineMs ?? 3000));
  }

  evaluateBlinded(req: EvaluateBlindedRequest): Promise<EvaluateBlindedResponse> {
    return callTraced(
      'wisetalk.contacts.v1.ContactsService/EvaluateBlinded',
      (metadata, cb) => this.grpcClient.evaluateBlinded(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  lookupPrefixBuckets(req: LookupPrefixBucketsRequest): Promise<LookupPrefixBucketsResponse> {
    return callTraced(
      'wisetalk.contacts.v1.ContactsService/LookupPrefixBuckets',
      (metadata, cb) => this.grpcClient.lookupPrefixBuckets(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  onApplicationShutdown(): void {
    this.client?.close();
  }
}
