import { themes } from '@wisetalk/ui-tokens';
import { Dimensions, Text } from 'react-native';
import { fireGestureHandler, getByGestureTestId } from 'react-native-gesture-handler/jest-utils';
import { State } from 'react-native-gesture-handler';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { Sheet } from './Sheet';

const { duration } = themes.light.motion;
const windowHeight = Dimensions.get('window').height;
const settle = () => act(() => jest.advanceTimersByTime(duration.normal + 50));

describe('Sheet', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('renders nothing while closed', () => {
    render(<Sheet visible={false} onClose={jest.fn()} accessibilityLabel="Options"><Text>Body</Text></Sheet>);

    expect(screen.queryByText('Body')).toBeNull();
    expect(screen.queryByLabelText('Options')).toBeNull();
  });

  it('shows its content in a labelled modal dialog when visible', () => {
    render(<Sheet visible onClose={jest.fn()} accessibilityLabel="Options"><Text>Body</Text></Sheet>);

    // Not getByRole: the container must stay non-accessible so screen readers can reach its children.
    const dialog = screen.getByLabelText('Options');
    expect(dialog.props.role).toBe('dialog');
    expect(dialog.props.accessibilityViewIsModal).toBe(true);
    expect(screen.getByText('Body')).toBeOnTheScreen();
  });

  it('calls onClose once when the backdrop is pressed, and exposes it as a button', () => {
    const onClose = jest.fn();
    render(<Sheet visible onClose={onClose} accessibilityLabel="Options"><Text>Body</Text></Sheet>);

    const backdrop = screen.getByRole('button', { name: 'Dismiss' });
    fireEvent.press(backdrop);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('calls onClose once when the drag handle is activated, and exposes it as a button', () => {
    const onClose = jest.fn();
    render(<Sheet visible onClose={onClose} accessibilityLabel="Options"><Text>Body</Text></Sheet>);

    fireEvent.press(screen.getByRole('button', { name: 'Close sheet' }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('slides the panel in from below the window and fades the backdrop in when opened', () => {
    render(<Sheet visible onClose={jest.fn()} accessibilityLabel="Options"><Text>Body</Text></Sheet>);

    expect(screen.getByTestId('sheet-panel')).toHaveAnimatedStyle({ transform: [{ translateY: windowHeight }] });
    expect(screen.getByTestId('sheet-backdrop')).toHaveAnimatedStyle({ opacity: 0 });

    // Mid-flight the panel is strictly between off-screen and rest: it animates, it does not jump.
    act(() => jest.advanceTimersByTime(duration.normal / 2));
    const midway = screen.getByTestId('sheet-panel').props.jestAnimatedStyle.value.transform[0].translateY;
    expect(midway).toBeGreaterThan(0);
    expect(midway).toBeLessThan(windowHeight);

    settle();

    expect(screen.getByTestId('sheet-panel')).toHaveAnimatedStyle({ transform: [{ translateY: 0 }] });
    expect(screen.getByTestId('sheet-backdrop')).toHaveAnimatedStyle({ opacity: 1 });
  });

  it('keeps the content mounted while sliding out and removes it once closed', () => {
    const { rerender } = render(<Sheet visible onClose={jest.fn()} accessibilityLabel="Options"><Text>Body</Text></Sheet>);
    settle();

    rerender(<Sheet visible={false} onClose={jest.fn()} accessibilityLabel="Options"><Text>Body</Text></Sheet>);
    act(() => jest.advanceTimersByTime(duration.normal / 2));
    expect(screen.getByText('Body')).toBeOnTheScreen();

    settle();
    expect(screen.queryByText('Body')).toBeNull();
    expect(screen.queryByLabelText('Options')).toBeNull();
  });

  // Handle drag: the dismiss distance is twice the xxxl spacing token.
  const drag = (translationY: number) =>
    fireGestureHandler(getByGestureTestId('sheet-handle-pan'), [
      { state: State.BEGAN },
      { state: State.ACTIVE, translationY: translationY / 2 },
      { translationY },
      { state: State.END, translationY },
    ]);

  it('calls onClose when the handle is dragged down past the dismiss distance', () => {
    const onClose = jest.fn();
    render(<Sheet visible onClose={onClose} accessibilityLabel="Options"><Text>Body</Text></Sheet>);
    settle();

    drag(themes.light.spacing.xxxl * 2 + 1);
    act(() => jest.runOnlyPendingTimers());

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('follows the finger while dragging and springs back when released short of the dismiss distance', () => {
    const onClose = jest.fn();
    const shortDrag = themes.light.spacing.xxxl;
    render(<Sheet visible onClose={onClose} accessibilityLabel="Options"><Text>Body</Text></Sheet>);
    settle();
    const handlePan = getByGestureTestId('sheet-handle-pan');

    fireGestureHandler(handlePan, [{ state: State.BEGAN }, { state: State.ACTIVE }, { translationY: shortDrag }]);
    expect(screen.getByTestId('sheet-panel')).toHaveAnimatedStyle({ transform: [{ translateY: shortDrag }] });

    fireGestureHandler(handlePan, [{ state: State.END, translationY: shortDrag }]);
    settle();

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('sheet-panel')).toHaveAnimatedStyle({ transform: [{ translateY: 0 }] });
  });

  it('takes panel surface, corner radius and padding from tokens', () => {
    render(<Sheet visible onClose={jest.fn()} accessibilityLabel="Options"><Text>Body</Text></Sheet>);

    expect(screen.getByTestId('sheet-surface')).toHaveStyle({
      backgroundColor: themes.light.colors.surfaceRaised,
      borderTopLeftRadius: themes.light.radius.lg,
      borderTopRightRadius: themes.light.radius.lg,
      paddingHorizontal: themes.light.spacing.lg,
    });
  });

  it('paints the backdrop with the scrim color token', () => {
    render(<Sheet visible onClose={jest.fn()} accessibilityLabel="Options"><Text>Body</Text></Sheet>);

    expect(screen.getByTestId('sheet-backdrop')).toHaveStyle({ backgroundColor: themes.light.colors.scrim });
  });

  it('springs back when the drag passes the dismiss distance but the parent keeps the sheet open', () => {
    const onClose = jest.fn(); // the parent ignores the request: visible stays true
    render(<Sheet visible onClose={onClose} accessibilityLabel="Options"><Text>Body</Text></Sheet>);
    settle();

    drag(themes.light.spacing.xxxl * 2 + 1);
    act(() => jest.runOnlyPendingTimers());
    expect(onClose).toHaveBeenCalledTimes(1);
    settle();

    expect(screen.getByTestId('sheet-panel')).toHaveAnimatedStyle({ transform: [{ translateY: 0 }] });
  });

  it('treats a cancelled gesture as no dismissal even past the distance, and springs back', () => {
    const onClose = jest.fn();
    render(<Sheet visible onClose={onClose} accessibilityLabel="Options"><Text>Body</Text></Sheet>);
    settle();
    const far = themes.light.spacing.xxxl * 3;

    fireGestureHandler(getByGestureTestId('sheet-handle-pan'), [
      { state: State.BEGAN },
      { state: State.ACTIVE },
      { translationY: far },
      { state: State.CANCELLED, translationY: far },
    ]);
    act(() => jest.runOnlyPendingTimers());
    settle();

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('sheet-panel')).toHaveAnimatedStyle({ transform: [{ translateY: 0 }] });
  });
});
