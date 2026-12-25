/** Formats an epoch millisecond timestamp as `HH:MM` (24-hour) for message rows and last-seen labels. */
export function formatShortTime(epochMs: number): string {
  const date = new Date(epochMs);
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}
