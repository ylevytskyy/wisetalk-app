import { act, render } from '@testing-library/react-native';
import type { ReactElement } from 'react';

import { ChatProvider, type ChatEngineLike } from '../context';
import { chatI18n } from '../i18n';
import { createFakeChatEngine } from './fake-chat-engine';

export async function renderWithChat(
  ui: ReactElement,
  engine: ChatEngineLike = createFakeChatEngine(),
  language: 'uk' | 'en' | 'pseudo' = 'en',
) {
  await act(async () => {
    await chatI18n.changeLanguage(language);
  });
  return render(<ChatProvider engine={engine}>{ui}</ChatProvider>);
}
