import { act, fireEvent, screen } from '@testing-library/react-native';

import { i18n } from '../i18n';
import { fakeAuth } from '../test-support/fake-auth';
import { renderWithAuth } from '../test-support/render';
import { LanguageSwitch } from './LanguageSwitch';

describe('LanguageSwitch', () => {
  it('names both languages in their own language and marks the current one', async () => {
    await renderWithAuth(<LanguageSwitch />, fakeAuth(), 'en');

    expect(screen.getByRole('button', { name: 'English' })).toHaveProp('accessibilityState', expect.objectContaining({ selected: true }));
    expect(screen.getByRole('button', { name: 'Українська' })).toHaveProp('accessibilityState', expect.objectContaining({ selected: false }));
  });

  it('switches the app language', async () => {
    await renderWithAuth(<LanguageSwitch />, fakeAuth(), 'en');

    await act(async () => fireEvent.press(screen.getByRole('button', { name: 'Українська' })));

    expect(i18n.language).toBe('uk');
    expect(screen.getByRole('button', { name: 'Українська' })).toHaveProp('accessibilityState', expect.objectContaining({ selected: true }));
  });
});
