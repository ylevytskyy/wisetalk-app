import { fromBase64 } from './encoding';
import type { ClaimedKeyPackage } from './keys';
import { createRequest, type HttpOptions } from './request';

export interface ContactBucketMatch {
  /** Base64-encoded 64-byte RFC 9497 OPRF token. */
  token: string;
  accountId: string;
  deviceIds: string[];
}

export interface ContactsApi {
  /** `POST /v1/contacts/oprf/evaluate`: evaluates ≤ 500 base64-encoded 32-byte blinded elements. */
  evaluateOprf(accessToken: string, blindedElements: string[]): Promise<{ evaluatedElements: string[] }>;
  /** `POST /v1/contacts/lookup`: queries 4-hex-char prefix buckets, returning candidate matches. */
  lookupContactBuckets(accessToken: string, prefixes: string[]): Promise<{ matches: ContactBucketMatch[] }>;
  /** `POST /v1/keys/claim`: claims one MLS KeyPackage for a peer's Device. */
  claimKeyPackage(accessToken: string, deviceId: string): Promise<ClaimedKeyPackage>;
}

const bearer = (accessToken: string) => ({ authorization: `Bearer ${accessToken}` });

export function createContactsApi(options: HttpOptions): ContactsApi {
  const request = createRequest(options);
  return {
    async evaluateOprf(accessToken, blindedElements) {
      return (await request('POST', '/v1/contacts/oprf/evaluate', { blindedElements }, bearer(accessToken))) as {
        evaluatedElements: string[];
      };
    },
    async lookupContactBuckets(accessToken, prefixes) {
      return (await request('POST', '/v1/contacts/lookup', { prefixes }, bearer(accessToken))) as {
        matches: ContactBucketMatch[];
      };
    },
    async claimKeyPackage(accessToken, deviceId) {
      const res = (await request('POST', '/v1/keys/claim', { deviceId }, bearer(accessToken))) as {
        package: string;
        lastResort: boolean;
      };
      return { package: fromBase64(res.package), lastResort: Boolean(res.lastResort) };
    },
  };
}
