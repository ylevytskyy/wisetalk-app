import { themes } from '@wisetalk/ui-tokens';
import { render, screen } from '@testing-library/react-native';

import { Text } from './index';

describe('Text', () => {
  it('renders the body typography token font size for variant="body"', () => {
    render(<Text variant="body">Hello</Text>);

    expect(screen.getByText('Hello')).toHaveStyle({ fontSize: themes.light.typography.body.fontSize });
  });
});

describe('Text tone and variant', () => {
  it('colors the text with the textSecondary token for tone="textSecondary"', () => {
    render(<Text tone="textSecondary">Muted</Text>);

    expect(screen.getByText('Muted')).toHaveStyle({ color: themes.light.colors.textSecondary });
  });

  it('applies the title token size, line height and weight for variant="title"', () => {
    render(<Text variant="title">Big</Text>);

    expect(screen.getByText('Big')).toHaveStyle({
      fontSize: themes.light.typography.title.fontSize,
      lineHeight: themes.light.typography.title.lineHeight,
      fontWeight: themes.light.typography.title.fontWeight,
    });
  });

  it('defaults to the textPrimary token color and carries the variant letter spacing', () => {
    render(<Text variant="label">Plain</Text>);

    expect(screen.getByText('Plain')).toHaveStyle({
      color: themes.light.colors.textPrimary,
      letterSpacing: themes.light.typography.label.letterSpacing,
    });
    expect(themes.light.typography.label.letterSpacing).toBeGreaterThan(0);
  });
});
