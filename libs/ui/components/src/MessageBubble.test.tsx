import { Text } from '@wisetalk/ui-primitives';
import { themes } from '@wisetalk/ui-tokens';
import { render, screen } from '@testing-library/react-native';

import { MessageBubble } from './MessageBubble';

describe('MessageBubble', () => {
  it('fills an outgoing bubble with the accent token and writes its text in the on-accent token', () => {
    render(<MessageBubble direction="outgoing" text="On my way" testID="bubble" />);

    expect(screen.getByTestId('bubble')).toHaveStyle({
      backgroundColor: themes.light.colors.accent,
      borderRadius: themes.light.radius.lg,
      padding: themes.light.spacing.md,
    });
    expect(screen.getByText('On my way')).toHaveStyle({ color: themes.light.colors.textOnAccent });
  });

  it('fills an incoming bubble with the raised surface token and writes its text in the primary token', () => {
    render(<MessageBubble direction="incoming" text="Where are you?" testID="bubble" />);

    expect(screen.getByTestId('bubble')).toHaveStyle({ backgroundColor: themes.light.colors.surfaceRaised });
    expect(screen.getByText('Where are you?')).toHaveStyle({ color: themes.light.colors.textPrimary });
  });

  it('renders incoming and outgoing bubbles with different fills, each the token for its direction', () => {
    const { rerender } = render(<MessageBubble direction="incoming" text="Hi" testID="bubble" />);
    const incoming = screen.getByTestId('bubble').props.style.backgroundColor;
    rerender(<MessageBubble direction="outgoing" text="Hi" testID="bubble" />);
    const outgoing = screen.getByTestId('bubble').props.style.backgroundColor;

    expect(incoming).toBe(themes.light.colors.surfaceRaised);
    expect(outgoing).toBe(themes.light.colors.accent);
    expect(outgoing).not.toBe(incoming);
  });

  it('shows the time and the receipt under an outgoing bubble', () => {
    render(<MessageBubble direction="outgoing" text="Hi" time="09:41" receipt="read" />);

    expect(screen.getByText('09:41')).toHaveStyle({ color: themes.light.colors.textMuted });
    expect(screen.getAllByText('✓')).toHaveLength(2);
  });

  it('shows no receipt under an incoming bubble even when one is passed', () => {
    render(<MessageBubble direction="incoming" text="Hi" time="09:41" receipt="read" />);

    expect(screen.getByText('09:41')).toBeTruthy();
    expect(screen.queryByText('✓')).toBeNull();
  });

  it('renders no footer without a time or a receipt', () => {
    render(<MessageBubble direction="incoming" text="Hi" />);

    expect(screen.queryByText('✓')).toBeNull();
    expect(screen.queryByText('09:41')).toBeNull();
  });

  it('aligns an outgoing message to the end and an incoming one to the start', () => {
    render(
      <>
        <MessageBubble direction="outgoing" text="Out" testID="out" />
        <MessageBubble direction="incoming" text="In" testID="in" />
      </>,
    );

    expect(screen.getByTestId('out-column')).toHaveStyle({ alignItems: 'flex-end' });
    expect(screen.getByTestId('in-column')).toHaveStyle({ alignItems: 'flex-start' });
  });

  it('shrinks to the row instead of overflowing it', () => {
    render(<MessageBubble direction="incoming" text="Hi" testID="bubble" />);

    expect(screen.getByTestId('bubble-column')).toHaveStyle({ flexShrink: 1, minWidth: 0 });
  });

  it('renders an optional attachmentSlot inside the bubble with or without caption text', () => {
    const { rerender } = render(
      <MessageBubble
        direction="outgoing"
        text=""
        attachmentSlot={<Text testID="att-slot">Attachment</Text>}
        testID="bubble"
      />,
    );
    expect(screen.getByTestId('att-slot')).toBeTruthy();

    rerender(
      <MessageBubble
        direction="incoming"
        text="Look at this"
        attachmentSlot={<Text testID="att-slot">Attachment</Text>}
        testID="bubble"
      />,
    );
    expect(screen.getByTestId('att-slot')).toBeTruthy();
    expect(screen.getByText('Look at this')).toBeTruthy();
  });
});
