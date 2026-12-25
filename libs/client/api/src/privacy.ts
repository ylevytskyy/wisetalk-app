import { createRequest, type HttpOptions } from './request';

export type PresencePrivacy = 'contacts' | 'nobody';

export interface PrivacySettings {
  readReceipts: boolean;
  presence: PresencePrivacy;
}

export interface PrivacyApi {
  /** `GET /v1/privacy/settings` */
  getPrivacySettings(accessToken: string): Promise<PrivacySettings>;
  /** `PUT /v1/privacy/settings` */
  updatePrivacySettings(accessToken: string, settings: PrivacySettings): Promise<PrivacySettings>;
}

const bearer = (accessToken: string) => ({ authorization: `Bearer ${accessToken}` });

export function createPrivacyApi(options: HttpOptions): PrivacyApi {
  const request = createRequest(options);
  return {
    async getPrivacySettings(accessToken) {
      return (await request('GET', '/v1/privacy/settings', undefined, bearer(accessToken))) as PrivacySettings;
    },
    async updatePrivacySettings(accessToken, settings) {
      return (await request('PUT', '/v1/privacy/settings', settings, bearer(accessToken))) as PrivacySettings;
    },
  };
}
