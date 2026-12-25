/** Keeps ASCII digits only, at most `max`. */
export function digitsOnly(text: string, max: number): string {
  return text.replace(/[^0-9]/g, '').slice(0, max);
}
