import { themes } from '@wisetalk/ui-tokens';
import { render, screen, userEvent } from '@testing-library/react-native';
import { useState } from 'react';

import { CallControls } from './CallControls';

// Owns the muted flag the way a call screen does, so the test sees the state flip after a press.
function Harness({ onToggleMute }: { onToggleMute: () => void }) {
  const [muted, setMuted] = useState(false);
  return (
    <CallControls
      muted={muted}
      cameraOff={false}
      onToggleCamera={() => {}}
      onEnd={() => {}}
      onToggleMute={() => {
        onToggleMute();
        setMuted((value) => !value);
      }}
    />
  );
}

describe('CallControls', () => {
  it('calls onToggleMute once on a mute press and flips accessibilityState.selected', async () => {
    const onToggleMute = jest.fn();
    render(<Harness onToggleMute={onToggleMute} />);
    expect(screen.getByRole('button', { name: 'Mute' }).props.accessibilityState).toMatchObject({ selected: false });

    await userEvent.setup().press(screen.getByRole('button', { name: 'Mute' }));

    expect(onToggleMute).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Mute' }).props.accessibilityState).toMatchObject({ selected: true });
  });

  it('calls onToggleCamera once per press and exposes cameraOff as selected', async () => {
    const onToggleCamera = jest.fn();
    const props = { muted: false, onToggleMute: jest.fn(), onToggleCamera, onEnd: jest.fn() };
    const { rerender } = render(<CallControls {...props} cameraOff={false} />);
    expect(screen.getByRole('button', { name: 'Camera' }).props.accessibilityState).toMatchObject({ selected: false });

    await userEvent.setup().press(screen.getByRole('button', { name: 'Camera' }));
    rerender(<CallControls {...props} cameraOff />);

    expect(onToggleCamera).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Camera' }).props.accessibilityState).toMatchObject({ selected: true });
  });

  it('calls onEnd once when End call is pressed', async () => {
    const onEnd = jest.fn();
    render(<CallControls muted={false} cameraOff={false} onToggleMute={jest.fn()} onToggleCamera={jest.fn()} onEnd={onEnd} />);

    await userEvent.setup().press(screen.getByRole('button', { name: 'End call' }));

    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it('paints an active toggle with the selected token surface and an idle one with the accent surface', () => {
    render(<CallControls muted cameraOff={false} onToggleMute={jest.fn()} onToggleCamera={jest.fn()} onEnd={jest.fn()} />);

    expect(screen.getByTestId('call-mute')).toHaveStyle({ backgroundColor: themes.light.colors.textPrimary });
    expect(screen.getByTestId('call-camera')).toHaveStyle({ backgroundColor: themes.light.colors.accent });
    expect(screen.getByText('Mute')).toBeOnTheScreen();
    expect(screen.getByText('Camera')).toBeOnTheScreen();
    expect(screen.queryByText('Unmute')).toBeNull();
    expect(screen.queryByText('Camera off')).toBeNull();
    expect(screen.queryByText('Camera on')).toBeNull();
  });

  it('shows End call on the danger token and the toggles on the accent token', () => {
    render(<CallControls muted={false} cameraOff={false} onToggleMute={jest.fn()} onToggleCamera={jest.fn()} onEnd={jest.fn()} />);

    expect(screen.getByTestId('call-end')).toHaveStyle({ backgroundColor: themes.light.colors.danger });
    expect(screen.getByTestId('call-mute')).toHaveStyle({ backgroundColor: themes.light.colors.accent });
  });

  it('renders optional speaker toggle, flip camera action, and localized labels when provided', async () => {
    const onToggleSpeaker = jest.fn();
    const onFlipCamera = jest.fn();
    render(
      <CallControls
        muted={false}
        cameraOff={false}
        speakerOn
        onToggleMute={jest.fn()}
        onToggleCamera={jest.fn()}
        onToggleSpeaker={onToggleSpeaker}
        onFlipCamera={onFlipCamera}
        onEnd={jest.fn()}
        labels={{
          mute: 'Мікрофон',
          camera: 'Камера',
          speaker: 'Динамік',
          flipCamera: 'Перемкнути',
          end: 'Завершити',
        }}
      />,
    );

    const speakerBtn = screen.getByTestId('call-speaker');
    expect(speakerBtn.props.accessibilityState).toMatchObject({ selected: true });
    expect(screen.getByText('Динамік')).toBeOnTheScreen();
    expect(screen.getByText('Перемкнути')).toBeOnTheScreen();
    expect(screen.getByText('Завершити')).toBeOnTheScreen();

    await userEvent.setup().press(speakerBtn);
    await userEvent.setup().press(screen.getByTestId('call-flip-camera'));

    expect(onToggleSpeaker).toHaveBeenCalledTimes(1);
    expect(onFlipCamera).toHaveBeenCalledTimes(1);
  });
});
