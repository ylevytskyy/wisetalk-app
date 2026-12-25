import { themes } from '@wisetalk/ui-tokens';
import { render, screen } from '@testing-library/react-native';

import { TypingIndicator } from './TypingIndicator';

describe('TypingIndicator', () => {
  it('draws three dots in the muted token on the raised surface token', () => {
    render(<TypingIndicator testID="typing" />);

    expect(screen.getByTestId('typing')).toHaveStyle({
      backgroundColor: themes.light.colors.surfaceRaised,
      borderRadius: themes.light.radius.lg,
    });
    const dots = screen.getAllByTestId('typing-dot');
    expect(dots).toHaveLength(3);
    for (const dot of dots) {
      expect(dot).toHaveStyle({ backgroundColor: themes.light.colors.textMuted, borderRadius: themes.light.radius.pill });
    }
  });

  it('is announced as "Typing" without a name', () => {
    render(<TypingIndicator testID="typing" />);

    expect(screen.getByTestId('typing').props.accessibilityLabel).toBe('Typing');
  });

  it('is announced with the name when one is given', () => {
    render(<TypingIndicator testID="typing" name="Maya" />);

    expect(screen.getByTestId('typing').props.accessibilityLabel).toBe('Maya is typing');
  });

  it('announces itself politely as a live region', () => {
    render(<TypingIndicator testID="typing" />);

    expect(screen.getByTestId('typing').props.accessibilityLiveRegion).toBe('polite');
  });
});
