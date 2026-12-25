import type { ContactsApi } from '@wisetalk/client-api';
import type { OprfBlindResult } from '@wisetalk/client-crypto';
import { bytesToHex, constantTimeEqual, fromBase64, toBase64 } from './encoding';

/** Max elements per `/v1/contacts/oprf/evaluate` and `/v1/contacts/lookup` batch (ADR 0010). */
export const MAX_OPRF_BATCH_SIZE = 500;
const OPRF_TOKEN_BYTES = 64;
const TOKEN_PREFIX_BYTES = 2;

export interface DiscoveredContact {
  /** Normalized E.164 Ukrainian phone number (`+380XXXXXXXXX`). */
  phone: string;
  accountId: string;
  deviceIds: string[];
}

export interface OprfCrypto {
  oprfBlind(inputs: string[]): Promise<OprfBlindResult>;
  oprfFinalize(states: Uint8Array[], evaluated: Uint8Array[]): Promise<Uint8Array[]>;
}

export interface DiscoverContactsDeps {
  contactsApi: Pick<ContactsApi, 'evaluateOprf' | 'lookupContactBuckets'>;
  getAccessToken: () => Promise<string>;
  crypto: OprfCrypto;
}

/**
 * Normalizes a Ukrainian phone number to E.164 `+380XXXXXXXXX`.
 * Accepts `+380XXXXXXXXX`, `380XXXXXXXXX`, or `0XXXXXXXXX` with common formatting characters.
 * Returns `null` if the input is not a valid `+380` number.
 */
export function normalizeUaPhone(raw: string): string | null {
  const cleaned = raw.trim().replace(/[\s\-().]/g, '');
  if (/^\+380\d{9}$/.test(cleaned)) return cleaned;
  if (/^380\d{9}$/.test(cleaned)) return `+${cleaned}`;
  if (/^0\d{9}$/.test(cleaned)) return `+38${cleaned}`;
  return null;
}

/** Returns the first 2 bytes of a 64-byte OPRF token as 4 lowercase hex characters. */
export function tokenPrefixHex(token: Uint8Array): string {
  if (token.length !== OPRF_TOKEN_BYTES) {
    throw new Error(`Expected ${OPRF_TOKEN_BYTES}-byte OPRF token`);
  }
  return bytesToHex(token.subarray(0, TOKEN_PREFIX_BYTES));
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

/**
 * Privacy-preserving RFC 9497 OPRF Contact Discovery flow:
 * 1. Normalizes E.164 `+380` phone numbers and deduplicates them.
 * 2. Chunks into batches of ≤ 500 elements.
 * 3. Blinds locally (`oprfBlind`), evaluates via `/v1/contacts/oprf/evaluate`, finalizes locally (`oprfFinalize`).
 * 4. Queries 4-hex-char prefix buckets via `/v1/contacts/lookup` and matches tokens locally in constant time.
 * Never logs phone numbers or tokens.
 */
export async function discoverContacts(phones: readonly string[], deps: DiscoverContactsDeps): Promise<DiscoveredContact[]> {
  const normalizedSet = new Set<string>();
  for (const raw of phones) {
    const normalized = normalizeUaPhone(raw);
    if (normalized !== null) normalizedSet.add(normalized);
  }
  const uniquePhones = [...normalizedSet];
  if (uniquePhones.length === 0) return [];

  const phoneTokens: { phone: string; token: Uint8Array; prefix: string }[] = [];
  for (const batch of chunk(uniquePhones, MAX_OPRF_BATCH_SIZE)) {
    const { blinded, states } = await deps.crypto.oprfBlind(batch);
    const accessToken = await deps.getAccessToken();
    const { evaluatedElements } = await deps.contactsApi.evaluateOprf(accessToken, blinded.map(toBase64));
    if (evaluatedElements.length !== batch.length) {
      throw new Error('OPRF evaluation response length mismatch');
    }
    const tokens = await deps.crypto.oprfFinalize(states, evaluatedElements.map(fromBase64));
    for (let i = 0; i < batch.length; i += 1) {
      phoneTokens.push({
        phone: batch[i],
        token: tokens[i],
        prefix: tokenPrefixHex(tokens[i]),
      });
    }
  }

  const uniquePrefixes = [...new Set(phoneTokens.map((entry) => entry.prefix))];
  const bucketMatches: { token: Uint8Array; accountId: string; deviceIds: string[] }[] = [];

  for (const prefixBatch of chunk(uniquePrefixes, MAX_OPRF_BATCH_SIZE)) {
    const accessToken = await deps.getAccessToken();
    const { matches } = await deps.contactsApi.lookupContactBuckets(accessToken, prefixBatch);
    for (const match of matches) {
      try {
        bucketMatches.push({
          token: fromBase64(match.token),
          accountId: match.accountId,
          deviceIds: [...match.deviceIds],
        });
      } catch {
        // Skip malformed base64 tokens from server.
      }
    }
  }

  const discovered: DiscoveredContact[] = [];
  for (const entry of phoneTokens) {
    const found = bucketMatches.find((candidate) => constantTimeEqual(candidate.token, entry.token));
    if (found !== undefined) {
      discovered.push({
        phone: entry.phone,
        accountId: found.accountId,
        deviceIds: found.deviceIds,
      });
    }
  }
  return discovered;
}
