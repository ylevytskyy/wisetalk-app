import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import { createFakeGroupsEngine } from '../test-support/fake-groups-engine';
import { renderWithGroups } from '../test-support/render';
import { CreateGroupScreen, type SelectableContact } from './CreateGroupScreen';

const CONTACTS: SelectableContact[] = [
  { accountId: 'acc-bob', deviceIds: ['dev-bob'], displayName: 'Bob' },
  { accountId: 'acc-charlie', deviceIds: ['dev-charlie'], displayName: 'Charlie' },
];

describe('CreateGroupScreen', () => {
  it('validates that group title is non-empty before calling createGroup', async () => {
    const engine = createFakeGroupsEngine();
    const onCreated = jest.fn();

    await renderWithGroups(<CreateGroupScreen contacts={CONTACTS} onCreated={onCreated} />, engine, 'en');

    fireEvent.press(screen.getByTestId('create-group-submit'));

    expect(await screen.findByTestId('create-group-error')).toBeOnTheScreen();
    expect(engine.calls.createGroup).toEqual([]);
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('creates a group with selected contacts, title, description, and optional avatar', async () => {
    const engine = createFakeGroupsEngine();
    const onCreated = jest.fn();
    const avatar = { bytes: Uint8Array.of(1, 2, 3), mimeType: 'image/png' };
    const onPickAvatar = jest.fn().mockResolvedValue(avatar);

    await renderWithGroups(
      <CreateGroupScreen contacts={CONTACTS} onCreated={onCreated} onPickAvatar={onPickAvatar} />,
      engine,
      'en',
    );

    fireEvent.changeText(screen.getByTestId('create-group-title-input'), 'Weekend Trip');
    fireEvent.changeText(screen.getByTestId('create-group-description-input'), 'Mountains');
    fireEvent.press(screen.getByTestId('create-group-avatar-pick'));
    await waitFor(() => expect(screen.getByTestId('create-group-avatar-selected')).toBeOnTheScreen());

    fireEvent.press(screen.getByTestId('create-group-contact-acc-bob'));
    fireEvent.press(screen.getByTestId('create-group-contact-acc-charlie'));
    fireEvent.press(screen.getByTestId('create-group-submit'));

    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1));
    expect(engine.calls.createGroup).toEqual([
      {
        title: 'Weekend Trip',
        description: 'Mountains',
        avatar,
        members: [
          { accountId: 'acc-bob', deviceIds: ['dev-bob'] },
          { accountId: 'acc-charlie', deviceIds: ['dev-charlie'] },
        ],
      },
    ]);
  });
});
