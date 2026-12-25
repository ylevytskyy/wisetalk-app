import { fireEvent, render, screen } from '@testing-library/react-native';
import { Platform, Text } from 'react-native';
import { UnistylesRuntime } from 'react-native-unistyles';

import { resetThemeChoice, withTheme } from './withTheme';

describe('withTheme decorator', () => {
  const story = () => <Text>story body</Text>;

  it('applies the dark theme when the theme global is "dark"', () => {
    const setTheme = jest.spyOn(UnistylesRuntime, 'setTheme');

    render(withTheme(story, { globals: { theme: 'dark' } }));

    expect(setTheme).toHaveBeenCalledWith('dark');
    expect(screen.getByText('story body')).toBeTruthy();
  });

  it('falls back to the light theme when the global is missing', () => {
    const setTheme = jest.spyOn(UnistylesRuntime, 'setTheme');

    render(withTheme(story, { globals: {} }));

    expect(setTheme).toHaveBeenCalledWith('light');
  });
});

describe('withTheme on-device toggle', () => {
  const story = () => <Text>story body</Text>;

  beforeEach(() => resetThemeChoice());
  afterEach(() => jest.restoreAllMocks());

  it('switches light to dark and back from the toggle on native', () => {
    const setTheme = jest.spyOn(UnistylesRuntime, 'setTheme');
    render(withTheme(story, { globals: { theme: 'light' } }));

    fireEvent.press(screen.getByTestId('theme-toggle'));
    expect(setTheme).toHaveBeenLastCalledWith('dark');

    fireEvent.press(screen.getByTestId('theme-toggle'));
    expect(setTheme).toHaveBeenLastCalledWith('light');
  });

  it('keeps the chosen theme when the next story renders', () => {
    const setTheme = jest.spyOn(UnistylesRuntime, 'setTheme');
    const first = render(withTheme(story, { globals: { theme: 'light' } }));
    fireEvent.press(screen.getByTestId('theme-toggle'));
    first.unmount();

    render(withTheme(story, { globals: { theme: 'light' } }));

    expect(setTheme).toHaveBeenLastCalledWith('dark');
  });

  it('renders no toggle on web, so the web snapshots are unchanged', () => {
    jest.replaceProperty(Platform, 'OS', 'web');

    render(withTheme(story, { globals: { theme: 'light' } }));

    expect(screen.queryByTestId('theme-toggle')).toBeNull();
  });
});
