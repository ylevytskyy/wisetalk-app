import AsyncStorage from '@react-native-async-storage/async-storage';

import { storybookStorage } from './storage';

jest.mock('@react-native-async-storage/async-storage', () =>
  jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

describe('storybookStorage', () => {
  beforeEach(() => AsyncStorage.clear());

  it('returns null for a key that was never set', async () => {
    expect(await storybookStorage.getItem('lastStory')).toBeNull();
  });

  it('persists a value through AsyncStorage', async () => {
    await storybookStorage.setItem('lastStory', 'avatar--default');

    expect(await storybookStorage.getItem('lastStory')).toBe('avatar--default');
    expect(await AsyncStorage.getItem('lastStory')).toBe('avatar--default');
  });
});
