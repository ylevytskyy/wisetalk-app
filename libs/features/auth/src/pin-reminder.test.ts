import { PIN_REMINDER_INTERVAL_DAYS, shouldRemindPin } from './pin-reminder';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 9, 6);

describe('shouldRemindPin', () => {
  it('defaults to 14 days (R4)', () => {
    expect(PIN_REMINDER_INTERVAL_DAYS).toBe(14);
  });

  it('never reminds an Account that has no PIN', () => {
    expect(shouldRemindPin(undefined, NOW)).toBe(false);
  });

  it('waits out the interval after the PIN was set', () => {
    expect(shouldRemindPin({ setAt: NOW - 14 * DAY + 1 }, NOW)).toBe(false);
    expect(shouldRemindPin({ setAt: NOW - 14 * DAY }, NOW)).toBe(true);
  });

  it('counts the interval from the last prompt when there was one', () => {
    expect(shouldRemindPin({ setAt: NOW - 40 * DAY, lastPromptAt: NOW - 2 * DAY }, NOW)).toBe(false);
    expect(shouldRemindPin({ setAt: NOW - 40 * DAY, lastPromptAt: NOW - 15 * DAY }, NOW)).toBe(true);
  });

  it('takes another interval', () => {
    expect(shouldRemindPin({ setAt: NOW - 8 * DAY }, NOW, 7)).toBe(true);
  });

  it('does not remind when the clock reads earlier than the stored time', () => {
    expect(shouldRemindPin({ setAt: NOW + 30 * DAY }, NOW)).toBe(false);
  });
});
