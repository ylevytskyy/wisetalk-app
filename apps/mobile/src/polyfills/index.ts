import { getRandomValues } from 'expo-crypto';

import { installRandomValues } from './random-values';

installRandomValues(globalThis as Parameters<typeof installRandomValues>[0], getRandomValues);
