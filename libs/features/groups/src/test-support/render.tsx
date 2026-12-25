import { act, render } from '@testing-library/react-native';
import type { ReactElement } from 'react';

import { GroupsProvider, type GroupsEngineLike } from '../context';
import { groupsI18n } from '../i18n';
import { createFakeGroupsEngine } from './fake-groups-engine';

export async function renderWithGroups(
  ui: ReactElement,
  engine: GroupsEngineLike = createFakeGroupsEngine(),
  language: 'uk' | 'en' = 'en',
) {
  await act(async () => {
    await groupsI18n.changeLanguage(language);
  });
  return render(<GroupsProvider engine={engine}>{ui}</GroupsProvider>);
}
