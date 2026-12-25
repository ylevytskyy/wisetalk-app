import { GroupsApiError } from '@wisetalk/client-api';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import { createFakeGroupsEngine } from '../test-support/fake-groups-engine';
import { renderWithGroups } from '../test-support/render';
import { JoinInviteScreen } from './JoinInviteScreen';

const VALID_URL = 'https://wisetalk.wiseland.dev/g/tok-123#ERERERERERERERERERERERERERERERERERERERERERE';

describe('JoinInviteScreen', () => {
  it('displays decrypted E2EE group preview and joins on tap', async () => {
    const engine = createFakeGroupsEngine();
    const onJoined = jest.fn();

    await renderWithGroups(<JoinInviteScreen inviteUrl={VALID_URL} onJoined={onJoined} />, engine, 'en');

    expect(await screen.findByTestId('join-invite-title')).toHaveTextContent('Weekend Trip');
    expect(screen.getByTestId('join-invite-member-count')).toHaveTextContent('3 members');

    fireEvent.press(screen.getByTestId('join-invite-submit'));
    await waitFor(() => expect(onJoined).toHaveBeenCalledTimes(1));
    expect(engine.calls.joinByInviteLink).toEqual([VALID_URL]);
  });

  it('shows revoked error state when server responds with INVITE_REVOKED', async () => {
    const engine = createFakeGroupsEngine({
      previewInviteLink: async () => {
        throw new GroupsApiError('INVITE_REVOKED', 410);
      },
    });

    await renderWithGroups(<JoinInviteScreen inviteUrl={VALID_URL} onJoined={jest.fn()} />, engine, 'en');

    expect(await screen.findByTestId('join-invite-error')).toHaveTextContent(/revoked/i);
  });

  it('shows expired error state when server responds with INVITE_EXPIRED', async () => {
    const engine = createFakeGroupsEngine({
      previewInviteLink: async () => {
        throw new GroupsApiError('INVITE_EXPIRED', 410);
      },
    });

    await renderWithGroups(<JoinInviteScreen inviteUrl={VALID_URL} onJoined={jest.fn()} />, engine, 'en');

    expect(await screen.findByTestId('join-invite-error')).toHaveTextContent(/expired/i);
  });

  it('shows invalid link error without calling previewInviteLink when #metaKey fragment is missing', async () => {
    const engine = createFakeGroupsEngine();

    await renderWithGroups(
      <JoinInviteScreen inviteUrl="https://wisetalk.wiseland.dev/g/tok-123" onJoined={jest.fn()} />,
      engine,
      'en',
    );

    expect(await screen.findByTestId('join-invite-error')).toBeOnTheScreen();
    expect(engine.calls.previewInviteLink).toEqual([]);
  });
});
