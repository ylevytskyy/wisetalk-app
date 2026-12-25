import { themes } from '@wisetalk/ui-tokens';
import { render, screen } from '@testing-library/react-native';

// The Unistyles jest mock resolves styles against the first registered theme when a component module
// loads and ignores setTheme. Load the components in an isolated registry whose theme registration
// lists dark first (components may not import Unistyles, so registration goes through ui-theme).
function loadComponentsWithDarkFirst(): typeof import('./index') {
  let components: typeof import('./index') | undefined;
  jest.isolateModules(() => {
    jest.doMock('@wisetalk/ui-tokens', () => {
      const actual = jest.requireActual('@wisetalk/ui-tokens');
      return { ...actual, themes: { dark: actual.themes.dark, light: actual.themes.light } };
    });
    require('@wisetalk/ui-theme').registerThemes();
    components = require('./index');
  });
  if (!components) throw new Error('components did not load');
  return components;
}

describe('dark theme', () => {
  const { MessageBubble, ReceiptTicks, SystemEventRow, TypingIndicator } = loadComponentsWithDarkFirst();

  it('fills incoming and outgoing bubbles from the dark tokens', () => {
    render(
      <>
        <MessageBubble direction="incoming" text="In" testID="in" />
        <MessageBubble direction="outgoing" text="Out" testID="out" />
      </>,
    );

    expect(screen.getByTestId('in')).toHaveStyle({ backgroundColor: themes.dark.colors.surfaceRaised });
    expect(screen.getByTestId('out')).toHaveStyle({ backgroundColor: themes.dark.colors.accent });
    expect(screen.getByText('Out')).toHaveStyle({ color: themes.dark.colors.textOnAccent });
    expect(themes.dark.colors.accent).not.toBe(themes.light.colors.accent);
  });

  it('draws read ticks in the dark accent token', () => {
    render(<ReceiptTicks state="read" />);

    for (const tick of screen.getAllByText('✓')) expect(tick).toHaveStyle({ color: themes.dark.colors.accent });
  });

  it('draws the typing dots in the dark muted token', () => {
    render(<TypingIndicator testID="typing" />);

    for (const dot of screen.getAllByTestId('typing-dot')) {
      expect(dot).toHaveStyle({ backgroundColor: themes.dark.colors.textMuted });
    }
  });

  it('draws the system event pill from the dark surface and secondary text tokens', () => {
    render(<SystemEventRow testID="sys" text="Alice created the group" time="12:00" />);

    expect(screen.getByTestId('sys-pill')).toHaveStyle({ backgroundColor: themes.dark.colors.surfaceRaised });
    expect(screen.getByText('Alice created the group')).toHaveStyle({ color: themes.dark.colors.textSecondary });
    expect(screen.getByText('12:00')).toHaveStyle({ color: themes.dark.colors.textMuted });
  });
});
