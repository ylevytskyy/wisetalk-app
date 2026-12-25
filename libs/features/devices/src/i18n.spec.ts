import { describe, expect, it } from 'vitest';
import { DEVICES_I18N_EN, DEVICES_I18N_UK, getDevicesStrings } from './i18n';

describe('devices i18n parity', () => {
  it('has 100% key parity between EN and UK with non-empty values', () => {
    const enKeys = Object.keys(DEVICES_I18N_EN).sort();
    const ukKeys = Object.keys(DEVICES_I18N_UK).sort();
    expect(ukKeys).toEqual(enKeys);
    for (const k of enKeys) {
      expect((DEVICES_I18N_EN as Record<string, string>)[k]?.trim().length).toBeGreaterThan(0);
      expect((DEVICES_I18N_UK as Record<string, string>)[k]?.trim().length).toBeGreaterThan(0);
    }
    expect(getDevicesStrings('uk-UA').title).toBe(DEVICES_I18N_UK.title);
    expect(getDevicesStrings('en').title).toBe(DEVICES_I18N_EN.title);
  });
});
