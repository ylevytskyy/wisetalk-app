import { themes } from '@wisetalk/ui-tokens';
import { render, screen } from '@testing-library/react-native';

import { MessageListRow } from './MessageListRow';

describe('MessageListRow', () => {
  it('shows the sender avatar left of an incoming bubble', () => {
    render(<MessageListRow direction="incoming" senderName="Maya Chen" text="Lunch?" testID="row" />);

    expect(screen.getByRole('image', { name: 'Maya Chen' })).toBeTruthy();
    expect(screen.getByText('MC')).toBeTruthy();
    expect(screen.getByText('Lunch?')).toHaveStyle({ color: themes.light.colors.textPrimary });
    expect(screen.getByTestId('row')).toHaveStyle({ justifyContent: 'flex-start' });
  });

  it('pushes an outgoing bubble to the end, with no avatar, and passes time and receipt through', () => {
    render(
      <MessageListRow direction="outgoing" senderName="Me" text="Sure" time="09:41" receipt="delivered" testID="row" />,
    );

    expect(screen.queryByRole('image', { name: 'Me' })).toBeNull();
    expect(screen.getByTestId('row')).toHaveStyle({ justifyContent: 'flex-end' });
    expect(screen.getByText('Sure')).toHaveStyle({ color: themes.light.colors.textOnAccent });
    expect(screen.getByText('09:41')).toBeTruthy();
    expect(screen.getAllByText('✓')).toHaveLength(2);
  });

  it('spaces the row with the xs padding and sm gap tokens', () => {
    render(<MessageListRow direction="incoming" senderName="Maya Chen" text="Hi" testID="row" />);

    expect(screen.getByTestId('row')).toHaveStyle({ padding: themes.light.spacing.xs, gap: themes.light.spacing.sm });
  });

  it('lets the bubble shrink inside the row so long messages wrap', () => {
    render(<MessageListRow direction="incoming" senderName="Maya Chen" text="Hi" testID="row" />);

    expect(screen.getByTestId('row-message-column')).toHaveStyle({ flexShrink: 1, minWidth: 0 });
  });
});
