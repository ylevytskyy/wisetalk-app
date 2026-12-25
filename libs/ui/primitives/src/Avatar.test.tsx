import { themes } from '@wisetalk/ui-tokens';
import { render, screen } from '@testing-library/react-native';

import { Avatar } from './index';

describe('Avatar', () => {
  it('shows the initials of the first two words of the name in a round, accent-filled square of the md spacing size', () => {
    render(<Avatar testID="avatar" name="ada king lovelace" />);

    expect(screen.getByTestId('avatar')).toHaveStyle({
      width: themes.light.spacing.xxl,
      height: themes.light.spacing.xxl,
      borderRadius: themes.light.radius.pill,
      backgroundColor: themes.light.colors.accent,
    });
    expect(screen.getByText('AK')).toHaveStyle({ color: themes.light.colors.textOnAccent });
  });

  it('uses the xxxl spacing token for size="lg" and the single initial of a one-word name', () => {
    render(<Avatar testID="avatar" name="grace" size="lg" />);

    expect(screen.getByTestId('avatar')).toHaveStyle({
      width: themes.light.spacing.xxxl,
      height: themes.light.spacing.xxxl,
    });
    expect(screen.getByText('G')).toBeOnTheScreen();
  });

  it('labels itself with the full name for accessibility', () => {
    render(<Avatar testID="avatar" name="Ada Lovelace" />);

    expect(screen.getByTestId('avatar').props.accessibilityLabel).toBe('Ada Lovelace');
  });

  it('is an accessible image', () => {
    render(<Avatar testID="avatar" name="Ada Lovelace" />);

    expect(screen.getByTestId('avatar').props).toMatchObject({ accessible: true, accessibilityRole: 'image' });
  });

  it('uses the xl spacing token and the caption size for size="sm"', () => {
    render(<Avatar testID="avatar" name="Ada Lovelace" size="sm" />);

    expect(screen.getByTestId('avatar')).toHaveStyle({
      width: themes.light.spacing.xl,
      height: themes.light.spacing.xl,
    });
    expect(screen.getByText('AL')).toHaveStyle({ fontSize: themes.light.typography.caption.fontSize });
  });

  it('writes the initials in the heading size for size="lg"', () => {
    render(<Avatar name="Ada Lovelace" size="lg" />);

    expect(screen.getByText('AL')).toHaveStyle({ fontSize: themes.light.typography.heading.fontSize });
  });

  it('is hidden from accessibility, without a label, when decorative', () => {
    render(<Avatar testID="avatar" name="Ada Lovelace" decorative />);

    expect(screen.queryByLabelText('Ada Lovelace')).toBeNull();
    expect(screen.queryByRole('image')).toBeNull();
    expect(screen.getByTestId('avatar', { includeHiddenElements: true }).props.accessible).toBe(false);
    expect(screen.getByText('AL', { includeHiddenElements: true })).toBeTruthy();
  });
});
