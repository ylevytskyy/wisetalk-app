import { themes } from '@wisetalk/ui-tokens';
import { render, screen } from '@testing-library/react-native';

import { Stack } from './index';

describe('Stack', () => {
  it('lays children out in a column with the gap token by default', () => {
    render(<Stack testID="stack" gap="md" />);

    expect(screen.getByTestId('stack')).toHaveStyle({
      flexDirection: 'column',
      gap: themes.light.spacing.md,
    });
  });

  it('lays children out in a row for direction="row" with the padding token', () => {
    render(<Stack testID="stack" direction="row" gap="xs" padding="xl" />);

    expect(screen.getByTestId('stack')).toHaveStyle({
      flexDirection: 'row',
      gap: themes.light.spacing.xs,
      padding: themes.light.spacing.xl,
    });
  });

  it('applies align, justify, tone and radius tokens', () => {
    render(<Stack testID="stack" align="center" justify="space-between" tone="surfaceRaised" radius="lg" />);

    expect(screen.getByTestId('stack')).toHaveStyle({
      alignItems: 'center',
      justifyContent: 'space-between',
      backgroundColor: themes.light.colors.surfaceRaised,
      borderRadius: themes.light.radius.lg,
    });
  });

  it('grows and shrinks inside a row for grow, and only shrinks for shrink', () => {
    render(
      <>
        <Stack testID="grow" grow />
        <Stack testID="shrink" shrink />
        <Stack testID="plain" />
      </>,
    );

    expect(screen.getByTestId('grow')).toHaveStyle({ flexGrow: 1, flexShrink: 1, minWidth: 0 });
    expect(screen.getByTestId('shrink').props.style).toMatchObject({ flexShrink: 1, minWidth: 0 });
    expect(screen.getByTestId('shrink').props.style.flexGrow).toBeUndefined();
    expect(screen.getByTestId('plain').props.style.flexGrow).toBeUndefined();
  });
});
