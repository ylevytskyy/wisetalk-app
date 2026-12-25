import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { AccountReregistered } from '@wisetalk/contracts-proto';
import { currentTraceparent } from '@wisetalk/server-observability';
import { devices, outbox } from '../schema';
import type { Session, SessionService } from '../session/session.service';

/** The transaction of the registration. */
export type RegistrationTx = Pick<NodePgDatabase, 'select' | 'insert' | 'update'>;

/** Kafka topic (and event name) of the re-registration event; the payload is the proto message of the same name. */
export const ACCOUNT_REREGISTERED_TOPIC = 'wisetalk.identity.v1.AccountReregistered';

/** Slot 0 is the Primary Device (see `devices` in schema.ts). */
export const PRIMARY_SLOT = 0;

export interface ReregistrationInput {
  accountId: string;
  deviceName: string;
  /** Raw 32-byte Ed25519 public key of the new Device. */
  identityPublicKey: Uint8Array;
}

/**
 * Re-registration (ADR 0009), run inside the registration transaction once the code (and the PIN, if the Account has a lock)
 * is proven: revokes every earlier Device, makes the new Device the Primary, issues its Session.
 */
export async function reregister(tx: RegistrationTx, sessions: SessionService, input: ReregistrationInput): Promise<{ accountId: string; deviceId: string; session: Session }> {
  const revokedDeviceIds = await sessions.revokeAllDevices(tx, input.accountId);
  const [device] = await tx
    .insert(devices)
    .values({ accountId: input.accountId, slot: PRIMARY_SLOT, name: input.deviceName, identityPublicKey: Buffer.from(input.identityPublicKey) })
    .returning({ id: devices.id });
  const session = await sessions.issue(tx, { accountId: input.accountId, deviceId: device!.id });
  // Same transaction as the revocation: the relay publishes it only if the revocation committed, and then exactly this one row.
  await tx.insert(outbox).values({
    topic: ACCOUNT_REREGISTERED_TOPIC,
    key: input.accountId,
    payload: AccountReregistered.toJSON({ accountId: input.accountId, newDeviceId: device!.id, revokedDeviceIds, occurredAt: new Date().toISOString() }) as object,
    traceparent: currentTraceparent(),
  });
  return { accountId: input.accountId, deviceId: device!.id, session };
}
