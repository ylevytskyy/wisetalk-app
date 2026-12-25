import { themes } from '@wisetalk/ui-tokens';
import { render, screen } from '@testing-library/react-native';

import { Badge } from './index';

describe('Badge', () => {
  it('fills a pill with the accent token and writes the label in the on-accent token by default', () => {
    render(<Badge testID="badge" label="New" />);

    expect(screen.getByTestId('badge')).toHaveStyle({
      backgroundColor: themes.light.colors.accent,
      borderRadius: themes.light.radius.pill,
      paddingHorizontal: themes.light.spacing.sm,
    });
    expect(screen.getByText('New')).toHaveStyle({
      color: themes.light.colors.textOnAccent,
      fontSize: themes.light.typography.caption.fontSize,
    });
  });

  it('fills with the danger token for tone="danger"', () => {
    render(<Badge testID="badge" label="3" tone="danger" />);

    expect(screen.getByTestId('badge')).toHaveStyle({ backgroundColor: themes.light.colors.danger });
  });
});
