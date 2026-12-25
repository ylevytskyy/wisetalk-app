import { Platform } from 'react-native';

import { resolveEndpoints, type Endpoints } from './endpoints';

/**
 * Endpoints for the running app. EXPO_PUBLIC_* values are inlined by Metro at bundle time.
 * Resolved on first use, not at import: a production bundle without EXPO_PUBLIC_API_URL
 * still starts and fails only where it needs the API.
 */
export function getEndpoints(): Endpoints {
  return resolveEndpoints({
    platform: Platform.OS,
    dev: __DEV__,
    devHost: process.env.EXPO_PUBLIC_DEV_HOST,
    apiUrl: process.env.EXPO_PUBLIC_API_URL,
  });
}
