import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import { createFakeGroupsEngine, createSampleGroupConversation } from '../test-support/fake-groups-engine';
import { renderWithGroups } from '../test-support/render';
import { GroupInfoScreen } from './GroupInfoScreen';

describe('GroupInfoScreen', () => {
  it('shows Admin-only controls for an Admin and wires add, remove, role change, edit, invite, and leave', async () => {
    const engine = createFakeGroupsEngine();
    const conv = createSampleGroupConversation();
    const onCopyInviteUrl = jest.fn();
    const onLeft = jest.fn();

    await renderWithGroups(
      <GroupInfoScreen
        conversation={conv}
        currentAccountId="acc-alice"
        availableContacts={[{ accountId: 'acc-dave', deviceIds: ['dev-dave'], displayName: 'Dave' }]}
        resolveMemberName={(id) => (id === 'acc-alice' ? 'Alice' : id === 'acc-bob' ? 'Bob' : id)}
        onCopyInviteUrl={onCopyInviteUrl}
        onLeft={onLeft}
      />,
      engine,
      'en',
    );

    expect(screen.getByTestId('group-info-title')).toHaveTextContent('Weekend Trip');
    expect(screen.getByTestId('group-info-description')).toHaveTextContent('Carpathians hiking');
    expect(screen.getByTestId('group-info-admin-badge-acc-alice')).toBeOnTheScreen();
    expect(screen.queryByTestId('group-info-admin-badge-acc-bob')).toBeNull();

    // Promote Bob
    fireEvent.press(screen.getByTestId('group-info-promote-acc-bob'));
    await waitFor(() =>
      expect(engine.calls.setMemberRole).toEqual([
        { conversationId: 'grp-1', targetAccountId: 'acc-bob', role: 'ADMIN' },
      ]),
    );

    // Remove Bob
    fireEvent.press(screen.getByTestId('group-info-remove-acc-bob'));
    await waitFor(() =>
      expect(engine.calls.removeMember).toEqual([{ conversationId: 'grp-1', targetAccountId: 'acc-bob' }]),
    );

    // Edit metadata
    fireEvent.press(screen.getByTestId('group-info-edit-toggle'));
    fireEvent.changeText(screen.getByTestId('group-info-edit-title-input'), 'After Removal');
    fireEvent.press(screen.getByTestId('group-info-edit-save'));
    await waitFor(() =>
      expect(engine.calls.updateMetadata).toEqual([
        { conversationId: 'grp-1', patch: { title: 'After Removal', description: 'Carpathians hiking' } },
      ]),
    );

    // Add Dave
    fireEvent.press(screen.getByTestId('group-info-add-member-toggle'));
    fireEvent.press(screen.getByTestId('group-info-add-candidate-acc-dave'));
    fireEvent.press(screen.getByTestId('group-info-add-member-submit'));
    await waitFor(() =>
      expect(engine.calls.addMembers).toEqual([
        { conversationId: 'grp-1', members: [{ accountId: 'acc-dave', deviceIds: ['dev-dave'] }] },
      ]),
    );

    // Create, copy, and revoke invite link
    fireEvent.press(screen.getByTestId('group-info-invite-create'));
    expect(await screen.findByTestId('group-info-invite-url')).toHaveTextContent(/^https:\/\/wisetalk\.wiseland\.dev\/g\/tok-123#/);
    fireEvent.press(screen.getByTestId('group-info-invite-copy'));
    await waitFor(() => expect(onCopyInviteUrl).toHaveBeenCalledTimes(1));
    fireEvent.press(screen.getByTestId('group-info-invite-revoke'));
    await waitFor(() =>
      expect(engine.calls.revokeInviteLink).toEqual([{ conversationId: 'grp-1', inviteId: 'inv-1' }]),
    );

    // Leave group
    fireEvent.press(screen.getByTestId('group-info-leave'));
    await waitFor(() => expect(onLeft).toHaveBeenCalledWith('grp-1'));
  });

  it('hides Admin-only controls for a non-Admin MEMBER while keeping Leave Group available', async () => {
    const engine = createFakeGroupsEngine();
    const base = createSampleGroupConversation();
    const memberConv = createSampleGroupConversation({
      group: { ...base.group!, myRole: 'MEMBER' },
    });

    await renderWithGroups(
      <GroupInfoScreen conversation={memberConv} currentAccountId="acc-bob" />,
      engine,
      'en',
    );

    expect(screen.queryByTestId('group-info-edit-toggle')).toBeNull();
    expect(screen.queryByTestId('group-info-add-member-toggle')).toBeNull();
    expect(screen.queryByTestId('group-info-remove-acc-alice')).toBeNull();
    expect(screen.queryByTestId('group-info-promote-acc-alice')).toBeNull();
    expect(screen.queryByTestId('group-info-invite-create')).toBeNull();
    expect(screen.getByTestId('group-info-leave')).toBeOnTheScreen();
  });
});
