import * as grpc from '@grpc/grpc-js';
import type { OnApplicationShutdown } from '@nestjs/common';
import { ContactsServiceClient } from '@wisetalk/contracts-proto';
import { callTraced } from '@wisetalk/server-grpc';

const CONTACTS_AUDIENCE = 'svc-contacts';

export interface ContactsIndexer {
  /**
   * Transiently forwards `(accountId, phone)` to `svc-contacts` so it can compute and store
   * the OPRF token without storing or logging the plaintext phone number.
   */
  indexAccount(accountId: string, phone: string): Promise<void>;
}

export class ContactsIndexerClient implements ContactsIndexer, OnApplicationShutdown {
  private client: ContactsServiceClient | undefined;

  constructor(
    private readonly address: string,
    private readonly deadlineMs = 3000,
  ) {}

  private get grpcClient(): ContactsServiceClient {
    if (this.client === undefined) {
      this.client = new ContactsServiceClient(this.address, grpc.credentials.createInsecure());
    }
    return this.client;
  }

  async indexAccount(accountId: string, phone: string): Promise<void> {
    const deadline = new Date(Date.now() + this.deadlineMs);
    await callTraced(
      'wisetalk.contacts.v1.ContactsService/IndexAccount',
      (metadata, cb) => this.grpcClient.indexAccount({ accountId, phone }, metadata, { deadline }, cb),
      { audience: CONTACTS_AUDIENCE },
    );
  }

  onApplicationShutdown(): void {
    this.client?.close();
  }
}
