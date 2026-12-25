import { themes } from '@wisetalk/ui-tokens';
import { render, screen } from '@testing-library/react-native';

import { SystemEventRow } from './SystemEventRow';

describe('SystemEventRow', () => {
  it('renders centered system event text on the raised surface pill token', () => {
    render(<SystemEventRow testID="sys-event" text="Alice created the group" />);

    expect(screen.getByTestId('sys-event')).toHaveStyle({ alignItems: 'center' });
    expect(screen.getByTestId('sys-event-pill')).toHaveStyle({
      backgroundColor: themes.light.colors.surfaceRaised,
      borderRadius: themes.light.radius.pill,
    });
    expect(screen.getByText('Alice created the group')).toHaveStyle({
      color: themes.light.colors.textSecondary,
    });
  });

  it('renders optional timestamp in muted text and includes it in accessibilityLabel', () => {
    render(<SystemEventRow testID="sys-event" text="Bob joined via invite link" time="14:22" />);

    expect(screen.getByText('Bob joined via invite link')).toBeOnTheScreen();
    expect(screen.getByText('14:22')).toHaveStyle({ color: themes.light.colors.textMuted });
    expect(screen.getByTestId('sys-event').props.accessibilityLabel).toBe('Bob joined via invite link, 14:22');
  });

  it('uses only text as accessibilityLabel when time is omitted', () => {
    render(<SystemEventRow testID="sys-event" text="Charlie left the group" />);

    expect(screen.getByTestId('sys-event').props.accessibilityLabel).toBe('Charlie left the group');
  });
});
