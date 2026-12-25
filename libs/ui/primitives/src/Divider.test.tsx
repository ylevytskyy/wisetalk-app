import { themes } from '@wisetalk/ui-tokens';
import { render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';

import { Divider } from './index';

describe('Divider', () => {
  it('draws a hairline in the border token color, full width, by default', () => {
    render(<Divider testID="divider" />);

    expect(screen.getByTestId('divider')).toHaveStyle({
      backgroundColor: themes.light.colors.border,
      height: StyleSheet.hairlineWidth,
      alignSelf: 'stretch',
    });
  });

  it('draws a full-height hairline for orientation="vertical"', () => {
    render(<Divider testID="divider" orientation="vertical" />);

    expect(screen.getByTestId('divider')).toHaveStyle({
      backgroundColor: themes.light.colors.border,
      width: StyleSheet.hairlineWidth,
      alignSelf: 'stretch',
    });
  });

  it('is hidden from the accessibility tree as a pure separator', () => {
    render(<Divider testID="divider" />);

    expect(screen.getByTestId('divider').props.accessibilityRole).toBe('none');
  });
});
