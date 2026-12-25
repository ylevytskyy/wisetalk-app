import { render, screen } from '@testing-library/react-native';
import { themes } from '@wisetalk/ui-tokens';

import { Swatch } from './Swatch';

describe('Swatch (placeholder story component)', () => {
  it('fills with the primary (accent) token of the light theme', () => {
    render(<Swatch label="Primary token" />);

    expect(screen.getByTestId('swatch')).toHaveStyle({ backgroundColor: themes.light.colors.accent });
    expect(screen.getByText('Primary token')).toBeTruthy();
  });
});
