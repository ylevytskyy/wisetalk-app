/** How often the app asks for the Registration Lock PIN again (R4: every 14 days, never blocking). */
export const PIN_REMINDER_INTERVAL_DAYS = 14;

const DAY_MS = 24 * 60 * 60 * 1000;

/** When the PIN was set and when the person was last asked (answered or skipped), unix milliseconds. */
export interface PinState {
  setAt: number;
  lastPromptAt?: number;
}

/** True once `intervalDays` have passed since the later of setting the PIN and the last prompt. Always false without a PIN. */
export function shouldRemindPin(state: PinState | undefined, now: number, intervalDays: number = PIN_REMINDER_INTERVAL_DAYS): boolean {
  if (state === undefined) return false;
  const since = Math.max(state.setAt, state.lastPromptAt ?? 0);
  return now - since >= intervalDays * DAY_MS;
}
