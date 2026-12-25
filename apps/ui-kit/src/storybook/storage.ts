import AsyncStorage from '@react-native-async-storage/async-storage';

// Storybook uses this to remember the last opened story; without it getStorybookUI warns on every launch.
export const storybookStorage = {
  getItem: (key: string) => AsyncStorage.getItem(key),
  setItem: (key: string, value: string) => AsyncStorage.setItem(key, value),
};
