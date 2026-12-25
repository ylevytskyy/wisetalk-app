import { selectVisibleParticipants } from '@wisetalk/ui-components';
import { en } from '../i18n/en';
import { uk } from '../i18n/uk';

function flattenKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      out.push(...flattenKeys(v as Record<string, unknown>, path));
    } else {
      out.push(path);
    }
  }
  return out.sort();
}

describe('Group Calls UI helpers & i18n parity (M8 S4)', () => {
  it('caps ParticipantGrid to 8 tiles prioritizing active speakers first, then video-on', () => {
    const participants = Array.from({ length: 12 }, (_, i) => ({
      id: `p-${i}`,
      name: `Member ${i}`,
      speaking: i === 10 || i === 11,
      hasVideo: i < 9,
      muted: i % 2 === 0,
    }));

    const visible = selectVisibleParticipants(participants);
    expect(visible).toHaveLength(8);
    // Speakers p-10 and p-11 must be placed first even though they are at the end and audio-only.
    expect(visible[0]?.id).toBe('p-10');
    expect(visible[1]?.id).toBe('p-11');
    // Remaining 6 slots go to video-on participants p-0..p-5.
    expect(visible.slice(2).map((p) => p.id)).toEqual(['p-0', 'p-1', 'p-2', 'p-3', 'p-4', 'p-5']);
  });

  it('maintains 100% UK/EN key parity across calls i18n catalogs', () => {
    expect(flattenKeys(en as unknown as Record<string, unknown>)).toEqual(
      flattenKeys(uk as unknown as Record<string, unknown>),
    );
  });
});
