import { themes } from '@wisetalk/ui-tokens';
import { render, screen, fireEvent, userEvent } from '@testing-library/react-native';

import { Pressable } from './Pressable';

const touch = { nativeEvent: { touches: [], changedTouches: [], identifier: 1, timestamp: 0 }, persist: () => {} };

describe('Pressable', () => {
  it('does not call onPress when disabled and exposes accessibilityState.disabled', () => {
    const onPress = jest.fn();
    render(<Pressable testID="btn" disabled onPress={onPress} accessibilityLabel="Send" />);

    fireEvent.press(screen.getByTestId('btn'));

    expect(onPress).not.toHaveBeenCalled();
    expect(screen.getByTestId('btn').props.accessibilityState).toMatchObject({ disabled: true });
  });

  it('shows the accent color at rest and the accentPressed color while pressed', () => {
    render(<Pressable testID="btn" accessibilityLabel="Send" />);

    expect(screen.getByTestId('btn')).toHaveStyle({ backgroundColor: themes.light.colors.accent });

    fireEvent(screen.getByTestId('btn'), 'responderGrant', touch);

    expect(screen.getByTestId('btn')).toHaveStyle({ backgroundColor: themes.light.colors.accentPressed });
  });

  it('calls onPress once for a full press and returns to the rest color', async () => {
    const onPress = jest.fn();
    render(<Pressable testID="btn" onPress={onPress} accessibilityLabel="Send" />);

    await userEvent.setup().press(screen.getByTestId('btn'));

    expect(onPress).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('btn')).toHaveStyle({ backgroundColor: themes.light.colors.accent });
  });

  it('uses the border color and role button with a label when disabled', () => {
    render(<Pressable testID="btn" disabled accessibilityLabel="Send" />);
    const btn = screen.getByRole('button', { name: 'Send' });

    expect(btn).toHaveStyle({ backgroundColor: themes.light.colors.border });
    expect(btn.props.accessibilityState).toMatchObject({ disabled: true });
  });

  it('exposes selected and busy as accessibilityState and shows the selected token color', () => {
    render(<Pressable testID="btn" selected busy accessibilityLabel="Mute" />);
    const btn = screen.getByTestId('btn');

    expect(btn.props.accessibilityState).toMatchObject({ disabled: false, selected: true, busy: true });
    expect(btn).toHaveStyle({ backgroundColor: themes.light.colors.textPrimary });
  });

  it('reports selected and busy as false by default and keeps the accent color', () => {
    render(<Pressable testID="btn" accessibilityLabel="Mute" />);

    expect(screen.getByTestId('btn').props.accessibilityState).toMatchObject({ disabled: false, selected: false, busy: false });
    expect(screen.getByTestId('btn')).toHaveStyle({ backgroundColor: themes.light.colors.accent });
  });

  it('lets disabled win over selected for the surface color', () => {
    render(<Pressable testID="btn" selected disabled accessibilityLabel="Mute" />);

    expect(screen.getByTestId('btn')).toHaveStyle({ backgroundColor: themes.light.colors.border });
  });

  it('uses the danger token at rest for tone="danger"', () => {
    render(<Pressable testID="btn" tone="danger" accessibilityLabel="End call" />);

    expect(screen.getByTestId('btn')).toHaveStyle({ backgroundColor: themes.light.colors.danger });
  });

  it('keeps a danger button recognisable as disabled with the border color', () => {
    render(<Pressable testID="btn" tone="danger" disabled accessibilityLabel="End call" />);

    expect(screen.getByTestId('btn')).toHaveStyle({ backgroundColor: themes.light.colors.border });
  });

  it('has no fill and no horizontal padding for tone="plain" at rest, but keeps the touch target', () => {
    render(<Pressable testID="btn" tone="plain" accessibilityLabel="Back" />);
    const btn = screen.getByTestId('btn');

    expect(btn).toHaveStyle({
      backgroundColor: 'transparent',
      minHeight: themes.light.spacing.xxxl,
      minWidth: themes.light.spacing.xxxl,
      paddingHorizontal: 0,
      paddingVertical: 0,
    });
  });

  it('shows a subtle border-token surface on a pressed plain button', () => {
    render(<Pressable testID="btn" tone="plain" accessibilityLabel="Back" />);

    fireEvent(screen.getByTestId('btn'), 'responderGrant', touch);

    expect(screen.getByTestId('btn')).toHaveStyle({ backgroundColor: themes.light.colors.border });
  });

  it('keeps a disabled plain button unfilled and ignores presses', () => {
    const onPress = jest.fn();
    render(<Pressable testID="btn" tone="plain" disabled onPress={onPress} accessibilityLabel="Back" />);

    fireEvent.press(screen.getByTestId('btn'));

    expect(onPress).not.toHaveBeenCalled();
    expect(screen.getByTestId('btn')).toHaveStyle({ backgroundColor: 'transparent' });
  });

  it('shows a selected plain button on the surfaceRaised token', () => {
    render(<Pressable testID="btn" tone="plain" selected accessibilityLabel="Back" />);

    expect(screen.getByTestId('btn')).toHaveStyle({ backgroundColor: themes.light.colors.surfaceRaised });
    expect(screen.getByTestId('btn').props.accessibilityState).toMatchObject({ selected: true });
  });

  it('makes a pressed selected toggle distinct from both a selected and a pressed one, and keeps the pill shape', () => {
    render(<Pressable testID="btn" selected accessibilityLabel="Mute" />);
    const btn = screen.getByTestId('btn');
    expect(btn).toHaveStyle({ borderRadius: themes.light.radius.pill });

    fireEvent(btn, 'responderGrant', touch);

    expect(screen.getByTestId('btn')).toHaveStyle({
      backgroundColor: themes.light.colors.textSecondary,
      borderRadius: themes.light.radius.pill,
    });
    expect(themes.light.colors.textSecondary).not.toBe(themes.light.colors.textPrimary);
    expect(themes.light.colors.textSecondary).not.toBe(themes.light.colors.accentPressed);
  });

  it('marks a selected toggle with the pill radius and an idle one with the md radius, not only a color', () => {
    const { rerender } = render(<Pressable testID="btn" accessibilityLabel="Mute" />);
    expect(screen.getByTestId('btn')).toHaveStyle({ borderRadius: themes.light.radius.md });

    rerender(<Pressable testID="btn" selected accessibilityLabel="Mute" />);

    expect(screen.getByTestId('btn')).toHaveStyle({ borderRadius: themes.light.radius.pill });
  });

  it('ignores presses while busy, exposes busy but not disabled, and still looks idle', async () => {
    const onPress = jest.fn();
    render(<Pressable testID="btn" busy onPress={onPress} accessibilityLabel="Send" />);

    await userEvent.setup().press(screen.getByTestId('btn'));

    expect(onPress).not.toHaveBeenCalled();
    expect(screen.getByTestId('btn').props.accessibilityState).toMatchObject({ busy: true, disabled: false });
    expect(screen.getByTestId('btn')).toHaveStyle({ backgroundColor: themes.light.colors.accent });
  });

  it('fills the parent and aligns content to the start when stretch, and centers it otherwise', () => {
    render(
      <>
        <Pressable testID="stretch" stretch accessibilityLabel="A" />
        <Pressable testID="plain" accessibilityLabel="B" />
      </>,
    );

    expect(screen.getByTestId('stretch')).toHaveStyle({
      alignSelf: 'stretch',
      alignItems: 'stretch',
      justifyContent: 'flex-start',
      minWidth: 0,
    });
    expect(screen.getByTestId('plain')).toHaveStyle({
      alignItems: 'center',
      justifyContent: 'center',
      minWidth: themes.light.spacing.xxxl,
    });
    expect(screen.getByTestId('plain').props.style.alignSelf).toBeUndefined();
  });
});
