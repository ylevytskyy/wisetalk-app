import { themes } from '@wisetalk/ui-tokens';
import { render, screen } from '@testing-library/react-native';
import { Check } from 'lucide-react-native';

import { Icon } from './index';

describe('Icon', () => {
  it('draws the glyph in the textPrimary token color at the xl spacing size by default', () => {
    render(<Icon testID="icon" icon={Check} />);

    const icon = screen.getByTestId('icon', { includeHiddenElements: true });
    expect(icon.props.stroke).toBe(themes.light.colors.textPrimary);
    expect(icon.props.width).toBe(themes.light.spacing.xl);
    expect(icon.props.height).toBe(themes.light.spacing.xl);
  });

  it('draws in the danger token color at the lg spacing size for tone="danger" size="lg"', () => {
    render(<Icon testID="icon" icon={Check} tone="danger" size="lg" />);

    const icon = screen.getByTestId('icon', { includeHiddenElements: true });
    expect(icon.props.stroke).toBe(themes.light.colors.danger);
    expect(icon.props.width).toBe(themes.light.spacing.lg);
    expect(icon.props.height).toBe(themes.light.spacing.lg);
  });

  it('is hidden from accessibility when it has no label', () => {
    render(<Icon testID="icon" icon={Check} />);

    const icon = screen.getByTestId('icon', { includeHiddenElements: true });
    expect(icon.props['aria-hidden']).toBe(true);
    expect(icon.props.accessibilityLabel).toBeUndefined();
  });

  it('is exposed as an image with its label when accessibilityLabel is given', () => {
    render(<Icon testID="icon" icon={Check} accessibilityLabel="Sent" />);

    const icon = screen.getByTestId('icon');
    expect(icon.props).toMatchObject({ accessibilityLabel: 'Sent', accessibilityRole: 'image', accessible: true });
    expect(icon.props['aria-hidden']).not.toBe(true);
  });
});
