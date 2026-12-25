import { themes } from '@wisetalk/ui-tokens';
import { render, screen } from '@testing-library/react-native';

import { ReceiptTicks } from './ReceiptTicks';

describe('ReceiptTicks', () => {
  it('renders two ticks in the accent token for read', () => {
    render(<ReceiptTicks state="read" />);

    const ticks = screen.getAllByText('✓');
    expect(ticks).toHaveLength(2);
    for (const tick of ticks) expect(tick).toHaveStyle({ color: themes.light.colors.accent });
  });

  it('renders one tick in the muted token for sent', () => {
    render(<ReceiptTicks state="sent" />);

    const ticks = screen.getAllByText('✓');
    expect(ticks).toHaveLength(1);
    expect(ticks[0]).toHaveStyle({ color: themes.light.colors.textMuted });
  });

  it('renders two ticks in the muted token for delivered, so it differs from read only by color', () => {
    render(<ReceiptTicks state="delivered" />);

    const ticks = screen.getAllByText('✓');
    expect(ticks).toHaveLength(2);
    for (const tick of ticks) expect(tick).toHaveStyle({ color: themes.light.colors.textMuted });
  });

  it('renders a single mark in the danger token for failed', () => {
    render(<ReceiptTicks state="failed" />);

    expect(screen.queryByText('✓')).toBeNull();
    expect(screen.getByText('!')).toHaveStyle({ color: themes.light.colors.danger });
  });

  it.each([
    ['sent', 'Sent'],
    ['delivered', 'Delivered'],
    ['read', 'Read'],
    ['failed', 'Failed to send'],
  ] as const)('is announced for state %s as "%s"', (state, label) => {
    render(<ReceiptTicks state={state} testID="receipt" />);

    expect(screen.getByTestId('receipt').props).toMatchObject({ accessibilityLabel: label, accessibilityRole: 'image' });
  });
});
