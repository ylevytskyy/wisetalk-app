import { themes } from '@wisetalk/ui-tokens';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { ConversationListItem } from './ConversationListItem';

describe('ConversationListItem', () => {
  it('shows the avatar, the name in the strong body style, the preview in the secondary token and the time in the muted token', () => {
    render(<ConversationListItem name="Maya Chen" preview="See you at 7" time="09:41" />);

    expect(screen.getByText('MC', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.getByText('Maya Chen')).toHaveStyle({
      color: themes.light.colors.textPrimary,
      fontWeight: themes.light.typography.bodyStrong.fontWeight,
    });
    expect(screen.getByText('See you at 7')).toHaveStyle({ color: themes.light.colors.textSecondary });
    expect(screen.getByText('09:41')).toHaveStyle({ color: themes.light.colors.textMuted });
  });

  it('shows an accent unread badge with the count', () => {
    render(<ConversationListItem name="Maya Chen" preview="Hi" time="09:41" unreadCount={3} testID="item" />);

    expect(screen.getByText('3')).toBeTruthy();
    expect(screen.getByTestId('item-unread')).toHaveStyle({ backgroundColor: themes.light.colors.accent });
  });

  it('shows no badge when nothing is unread', () => {
    render(<ConversationListItem name="Maya Chen" preview="Hi" time="09:41" unreadCount={0} />);

    expect(screen.queryByText('0')).toBeNull();
  });

  it('caps the unread count at 99+', () => {
    render(<ConversationListItem name="Maya Chen" preview="Hi" time="09:41" unreadCount={120} />);

    expect(screen.getByText('99+')).toBeTruthy();
  });

  it('keeps the preview on one line', () => {
    render(<ConversationListItem name="Maya Chen" preview="A very long preview" time="09:41" />);

    expect(screen.getByText('A very long preview').props.numberOfLines).toBe(1);
  });

  it('is announced as one summary with the unread count', () => {
    render(<ConversationListItem name="Maya Chen" preview="Hi" time="09:41" unreadCount={2} testID="item" />);

    expect(screen.getByTestId('item').props.accessibilityLabel).toBe('Maya Chen, 2 unread, Hi, 09:41');
  });

  it('puts the row on the surface token with md padding and gap', () => {
    render(<ConversationListItem name="Maya Chen" preview="Hi" time="09:41" testID="item" />);

    expect(screen.getByTestId('item')).toHaveStyle({ backgroundColor: themes.light.colors.surface });
    expect(screen.getByTestId('item-row')).toHaveStyle({
      padding: themes.light.spacing.md,
      gap: themes.light.spacing.md,
    });
  });

  it.each([
    [99, '99'],
    [100, '99+'],
    [1, '1'],
  ])('shows an unread count of %i as "%s"', (count, shown) => {
    render(<ConversationListItem name="Maya Chen" preview="Hi" time="09:41" unreadCount={count} />);

    expect(screen.getByText(shown)).toBeTruthy();
  });

  it('leaves the unread part out of the summary when nothing is unread', () => {
    render(<ConversationListItem name="Maya Chen" preview="Hi" time="09:41" testID="item" />);

    expect(screen.getByTestId('item').props.accessibilityLabel).toBe('Maya Chen, Hi, 09:41');
  });

  it('lets the text column, the name and the preview shrink and grow so the time and badge sit at the right edge', () => {
    render(<ConversationListItem name="Maya Chen" preview="Hi" time="09:41" unreadCount={2} testID="item" />);

    for (const id of ['item-content', 'item-title', 'item-preview']) {
      expect(screen.getByTestId(id)).toHaveStyle({ flexGrow: 1, flexShrink: 1, minWidth: 0 });
    }
    expect(screen.getByText('09:41').parent?.props.style?.flexGrow).toBeUndefined();
    expect(screen.getByTestId('item-unread').props.style.flexGrow).toBeUndefined();
  });

  it('keeps a long name on one line', () => {
    render(<ConversationListItem name="A very long conversation name" preview="Hi" time="09:41" />);

    expect(screen.getByText('A very long conversation name').props.numberOfLines).toBe(1);
  });

  it('calls onPress once when the row is pressed', () => {
    const onPress = jest.fn();
    render(<ConversationListItem name="Maya Chen" preview="Hi" time="09:41" onPress={onPress} testID="item" />);

    fireEvent.press(screen.getByRole('button', { name: 'Maya Chen, Hi, 09:41' }));

    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('is a button whose label carries name, unread count, preview and time', () => {
    render(<ConversationListItem name="Maya Chen" preview="Hi" time="09:41" unreadCount={2} onPress={() => {}} />);

    expect(screen.getByRole('button', { name: 'Maya Chen, 2 unread, Hi, 09:41' })).toBeTruthy();
  });

  it('is not a button without onPress', () => {
    render(<ConversationListItem name="Maya Chen" preview="Hi" time="09:41" testID="item" />);

    expect(screen.queryByRole('button')).toBeNull();
  });

  it('uses the plain Pressable tone: no fill at rest, so the surface token shows through', () => {
    render(<ConversationListItem name="Maya Chen" preview="Hi" time="09:41" onPress={() => {}} testID="item" />);

    expect(screen.getByTestId('item-press')).toHaveStyle({ backgroundColor: 'transparent' });
    expect(screen.getByTestId('item')).toHaveStyle({ backgroundColor: themes.light.colors.surface });
  });

  it('shows the pressed state in the border token', () => {
    render(<ConversationListItem name="Maya Chen" preview="Hi" time="09:41" onPress={() => {}} testID="item" />);

    fireEvent(screen.getByTestId('item-press'), 'responderGrant', {
      nativeEvent: { touches: [], changedTouches: [], identifier: 1, timestamp: 0 },
      persist: () => {},
    });

    expect(screen.getByTestId('item-press')).toHaveStyle({ backgroundColor: themes.light.colors.border });
  });

  it.each([undefined, () => {}])('announces the name once, not again through the avatar (onPress %#)', (onPress) => {
    render(<ConversationListItem name="Maya Chen" preview="Hi" time="09:41" onPress={onPress} />);

    expect(screen.queryByRole('image', { name: 'Maya Chen' })).toBeNull();
    expect(screen.queryAllByLabelText('Maya Chen')).toHaveLength(0);
    expect(screen.getAllByLabelText(/Maya Chen/)).toHaveLength(1);
  });

  it('stretches the pressable to the row width so time and badge reach the edge', () => {
    render(<ConversationListItem name="Maya Chen" preview="Hi" time="09:41" onPress={() => {}} testID="item" />);

    expect(screen.getByTestId('item-press')).toHaveStyle({ alignSelf: 'stretch', alignItems: 'stretch', minWidth: 0 });
  });
});
