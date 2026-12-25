import { palette, themes } from '@wisetalk/ui-tokens';
import { Text } from '@wisetalk/ui-primitives';
import { render, screen } from '@testing-library/react-native';

import { ParticipantTile } from './ParticipantTile';

describe('ParticipantTile', () => {
  it('shows the participant name on a raised surface with their initials avatar', () => {
    render(<ParticipantTile testID="tile" name="Ada Lovelace" />);

    expect(screen.getByText('Ada Lovelace')).toHaveStyle({ color: themes.light.colors.textPrimary });
    expect(screen.getByTestId('tile')).toHaveStyle({ backgroundColor: themes.light.colors.surfaceRaised });
  });

  it('says Muted in the muted text tone when the participant is muted', () => {
    render(<ParticipantTile name="Ada Lovelace" muted />);

    expect(screen.getByText('Muted')).toHaveStyle({ color: themes.light.colors.textMuted });
  });

  it('says Speaking in the success text tone, green.700 in light, when the participant speaks', () => {
    render(<ParticipantTile name="Ada Lovelace" speaking />);

    expect(screen.getByText('Speaking')).toHaveStyle({ color: themes.light.colors.success });
    expect(themes.light.colors.success).toBe(palette.green[700]);
  });

  it('shows no status text for a quiet, unmuted participant', () => {
    render(<ParticipantTile name="Ada Lovelace" />);

    expect(screen.queryByText('Muted')).toBeNull();
    expect(screen.queryByText('Speaking')).toBeNull();
  });

  it('shows Muted, not Speaking, when the participant is both', () => {
    render(<ParticipantTile name="Ada Lovelace" muted speaking />);

    expect(screen.getByText('Muted')).toBeOnTheScreen();
    expect(screen.queryByText('Speaking')).toBeNull();
  });

  it('announces the name once: the avatar is decorative', () => {
    render(<ParticipantTile name="Ada Lovelace" />);

    expect(screen.getAllByText('Ada Lovelace')).toHaveLength(1);
    expect(screen.queryByLabelText('Ada Lovelace')).toBeNull();
    expect(screen.queryByRole('image')).toBeNull();
  });

  it('renders a custom videoSlot and localized status labels when provided', () => {
    render(
      <ParticipantTile
        name="Олена"
        muted
        labels={{ muted: 'Без звуку', speaking: 'Говорить' }}
        videoSlot={<Text testID="custom-video-slot">VideoStream</Text>}
      />,
    );

    expect(screen.getByTestId('custom-video-slot')).toBeOnTheScreen();
    expect(screen.getByText('Без звуку')).toBeOnTheScreen();
  });
});
