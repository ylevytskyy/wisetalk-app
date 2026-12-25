import { themes } from '@wisetalk/ui-tokens';
import type * as Components from '@wisetalk/ui-components';
import { render, screen } from '@testing-library/react-native';

// Lives in ui-kit, not ui-components: the S2 lint rule forbids react-native-unistyles imports in components.
// Same isolated-registry pattern as libs/ui/primitives/src/dark.test.tsx: the Unistyles jest mock resolves
// styles against the first registered theme when a module loads, so register dark first, then load.
function loadComponentsWithDarkFirst(): typeof Components {
  let components: typeof Components | undefined;
  jest.isolateModules(() => {
    const { StyleSheet } = require('react-native-unistyles');
    StyleSheet.configure({ themes: { dark: themes.dark, light: themes.light } });
    components = jest.requireActual<typeof Components>('@wisetalk/ui-components');
  });
  if (!components) throw new Error('components did not load');
  return components;
}

describe('call components in the dark theme', () => {
  const { CallControls, IncomingCallScreen, ParticipantTile } = loadComponentsWithDarkFirst();

  it('paints an active toggle with the dark selected surface and an idle one with the dark accent', () => {
    render(<CallControls muted cameraOff={false} onToggleMute={jest.fn()} onToggleCamera={jest.fn()} onEnd={jest.fn()} />);

    expect(screen.getByTestId('call-mute')).toHaveStyle({ backgroundColor: themes.dark.colors.textPrimary });
    expect(screen.getByTestId('call-camera')).toHaveStyle({ backgroundColor: themes.dark.colors.accent });
    expect(screen.getByTestId('call-end')).toHaveStyle({ backgroundColor: themes.dark.colors.danger });
    expect(themes.dark.colors.accent).not.toBe(themes.light.colors.accent);
  });

  it('puts the participant tile on the dark raised surface with dark status colors', () => {
    render(<ParticipantTile testID="tile" name="Ada Lovelace" speaking />);

    expect(screen.getByTestId('tile')).toHaveStyle({ backgroundColor: themes.dark.colors.surfaceRaised });
    expect(screen.getByText('Speaking')).toHaveStyle({ color: themes.dark.colors.success });
    expect(themes.dark.colors.success).not.toBe(themes.light.colors.success);
  });

  it('puts the incoming-call screen on the dark background with a dark caller name', () => {
    render(<IncomingCallScreen testID="screen" callerName="Ada Lovelace" onAccept={jest.fn()} onDecline={jest.fn()} />);

    expect(screen.getByTestId('screen')).toHaveStyle({ backgroundColor: themes.dark.colors.background });
    expect(screen.getByText('Ada Lovelace')).toHaveStyle({ color: themes.dark.colors.textPrimary });
    expect(screen.getByRole('button', { name: 'Decline' })).toHaveStyle({ backgroundColor: themes.dark.colors.danger });
    expect(screen.getByRole('button', { name: 'Accept' })).toHaveStyle({ backgroundColor: themes.dark.colors.accent });
  });
});
