import { themes } from '@wisetalk/ui-tokens';
import { render, screen } from '@testing-library/react-native';

import { Box } from './index';

describe('Box', () => {
  it('takes background, padding and radius from the tokens named by its props', () => {
    render(<Box testID="box" tone="surfaceRaised" padding="lg" radius="md" />);

    expect(screen.getByTestId('box')).toHaveStyle({
      backgroundColor: themes.light.colors.surfaceRaised,
      padding: themes.light.spacing.lg,
      borderRadius: themes.light.radius.md,
    });
  });

  it('grows and shrinks inside a row, with no minimum width, for grow', () => {
    render(<Box testID="box" grow />);

    expect(screen.getByTestId('box')).toHaveStyle({ flexGrow: 1, flexShrink: 1, minWidth: 0 });
  });

  it('shrinks without growing for shrink', () => {
    render(<Box testID="box" shrink />);

    const style = screen.getByTestId('box').props.style;
    expect(style).toMatchObject({ flexShrink: 1, minWidth: 0 });
    expect(style.flexGrow).toBeUndefined();
  });

  it('sets no flex properties by default', () => {
    render(<Box testID="box" />);

    const style = screen.getByTestId('box').props.style;
    expect(style.flexGrow).toBeUndefined();
    expect(style.flexShrink).toBeUndefined();
  });
});
