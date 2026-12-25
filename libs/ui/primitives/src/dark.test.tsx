import { themes } from '@wisetalk/ui-tokens';
import { render, screen, fireEvent } from '@testing-library/react-native';

const touch = { nativeEvent: { touches: [], changedTouches: [], identifier: 1, timestamp: 0 }, persist: () => {} };

// The Unistyles jest mock resolves styles against the first registered theme when a component module
// loads and ignores setTheme. Load the primitives in an isolated registry that registers dark first.
function loadPrimitivesWithDarkFirst(): typeof import('./index') {
  let primitives: typeof import('./index') | undefined;
  jest.isolateModules(() => {
    const { StyleSheet } = require('react-native-unistyles');
    StyleSheet.configure({ themes: { dark: themes.dark, light: themes.light } });
    primitives = require('./index');
  });
  if (!primitives) throw new Error('primitives did not load');
  return primitives;
}

describe('dark theme', () => {
  const { Badge, Box, Pressable, Text } = loadPrimitivesWithDarkFirst();

  it('colors Text from the dark tokens', () => {
    render(<Text>Hello</Text>);

    expect(screen.getByText('Hello')).toHaveStyle({ color: themes.dark.colors.textPrimary });
    expect(themes.dark.colors.textPrimary).not.toBe(themes.light.colors.textPrimary);
  });

  it('fills Box from the dark tokens', () => {
    render(<Box testID="box" tone="surface" />);

    expect(screen.getByTestId('box')).toHaveStyle({ backgroundColor: themes.dark.colors.surface });
  });

  it('fills Badge and writes its label from the dark tokens', () => {
    render(<Badge testID="badge" label="New" tone="success" />);

    expect(screen.getByTestId('badge')).toHaveStyle({ backgroundColor: themes.dark.colors.success });
    expect(screen.getByText('New')).toHaveStyle({ color: themes.dark.colors.textOnAccent });
  });

  it('fills each Pressable tone from the dark tokens', () => {
    render(
      <>
        <Pressable testID="accent" accessibilityLabel="a" />
        <Pressable testID="danger" tone="danger" accessibilityLabel="d" />
        <Pressable testID="plain" tone="plain" accessibilityLabel="p" />
        <Pressable testID="selected" selected accessibilityLabel="s" />
      </>,
    );

    expect(screen.getByTestId('accent')).toHaveStyle({ backgroundColor: themes.dark.colors.accent });
    expect(screen.getByTestId('danger')).toHaveStyle({ backgroundColor: themes.dark.colors.danger });
    expect(screen.getByTestId('plain')).toHaveStyle({ backgroundColor: 'transparent' });
    expect(screen.getByTestId('selected')).toHaveStyle({ backgroundColor: themes.dark.colors.textPrimary });
    expect(themes.dark.colors.danger).not.toBe(themes.light.colors.danger);
  });

  it('shows the dark border token on a pressed plain Pressable', () => {
    render(<Pressable testID="plain" tone="plain" accessibilityLabel="p" />);

    fireEvent(screen.getByTestId('plain'), 'responderGrant', touch);

    expect(screen.getByTestId('plain')).toHaveStyle({ backgroundColor: themes.dark.colors.border });
  });
});
