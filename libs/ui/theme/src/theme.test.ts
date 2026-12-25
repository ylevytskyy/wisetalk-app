import { themes as tokenThemes } from '@wisetalk/ui-tokens';
import { StyleSheet, UnistylesRuntime } from 'react-native-unistyles';

import { registerThemes, setTheme } from './index';

describe('theme registration', () => {
  it('registers the light and dark token themes with Unistyles', () => {
    const configure = jest.spyOn(StyleSheet, 'configure');

    registerThemes();

    expect(configure).toHaveBeenCalledTimes(1);
    const config = configure.mock.calls[0][0];
    expect(Object.keys(config.themes ?? {}).sort()).toEqual(['dark', 'light']);
    expect(config.themes?.light).toEqual(tokenThemes.light);
    expect(config.themes?.dark).toEqual(tokenThemes.dark);
    expect(config.themes?.light.colors.background).not.toBe(config.themes?.dark.colors.background);
    expect(config.settings?.initialTheme).toBe('light');
  });
});

describe('theme switch', () => {
  it('asks the Unistyles runtime for the named theme', () => {
    const runtimeSetTheme = jest.spyOn(UnistylesRuntime, 'setTheme');

    setTheme('dark');

    expect(runtimeSetTheme).toHaveBeenCalledTimes(1);
    expect(runtimeSetTheme).toHaveBeenCalledWith('dark');
  });
});
