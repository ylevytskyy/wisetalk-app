import { themes } from '@wisetalk/ui-tokens';
import { render, screen, userEvent } from '@testing-library/react-native';

import { IncomingCallScreen } from './IncomingCallScreen';

const noop = () => {};

describe('IncomingCallScreen', () => {
  it('shows the caller name, their avatar and the incoming-call label on the background surface', () => {
    render(<IncomingCallScreen testID="screen" callerName="Ada Lovelace" onAccept={noop} onDecline={noop} />);

    expect(screen.getByText('Ada Lovelace')).toHaveStyle({ color: themes.light.colors.textPrimary });
    expect(screen.getByText('Incoming call')).toHaveStyle({ color: themes.light.colors.textSecondary });
    expect(screen.getByTestId('screen')).toHaveStyle({ backgroundColor: themes.light.colors.background });
  });

  it('calls onAccept once, and only onAccept, when Accept is pressed', async () => {
    const onAccept = jest.fn();
    const onDecline = jest.fn();
    render(<IncomingCallScreen callerName="Ada Lovelace" onAccept={onAccept} onDecline={onDecline} />);

    await userEvent.setup().press(screen.getByRole('button', { name: 'Accept' }));

    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(onDecline).not.toHaveBeenCalled();
  });

  it('calls onDecline once, and only onDecline, when Decline is pressed', async () => {
    const onAccept = jest.fn();
    const onDecline = jest.fn();
    render(<IncomingCallScreen callerName="Ada Lovelace" onAccept={onAccept} onDecline={onDecline} />);

    await userEvent.setup().press(screen.getByRole('button', { name: 'Decline' }));

    expect(onDecline).toHaveBeenCalledTimes(1);
    expect(onAccept).not.toHaveBeenCalled();
  });

  it('shows Decline on the danger token and Accept on the accent token', () => {
    render(<IncomingCallScreen callerName="Ada Lovelace" onAccept={noop} onDecline={noop} />);

    expect(screen.getByRole('button', { name: 'Decline' })).toHaveStyle({ backgroundColor: themes.light.colors.danger });
    expect(screen.getByRole('button', { name: 'Accept' })).toHaveStyle({ backgroundColor: themes.light.colors.accent });
  });

  it('announces the caller name once: the avatar is decorative', () => {
    render(<IncomingCallScreen callerName="Ada Lovelace" onAccept={noop} onDecline={noop} />);

    expect(screen.getAllByText('Ada Lovelace')).toHaveLength(1);
    expect(screen.queryByLabelText('Ada Lovelace')).toBeNull();
    expect(screen.queryByRole('image')).toBeNull();
  });

  it('supports optional callTypeLabel and localized button labels', () => {
    render(
      <IncomingCallScreen
        callerName="Олена"
        callTypeLabel="Вхідний відеодзвінок"
        labels={{ accept: 'Прийняти', decline: 'Відхилити' }}
        onAccept={noop}
        onDecline={noop}
      />,
    );

    expect(screen.getByText('Вхідний відеодзвінок')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Прийняти' })).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Відхилити' })).toBeOnTheScreen();
  });
});
