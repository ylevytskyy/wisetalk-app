import { resolveCallParticipantName, resolveCallPeerName, type CallNameConversation } from './call-names';

const group: CallNameConversation = {
  conversationId: 'conv-group',
  groupId: 'grp-group',
  kind: 'group',
  peerAccountId: 'acc-alice',
  group: { title: 'Group_7401' },
};
const dm: CallNameConversation = {
  conversationId: 'conv-dm',
  groupId: 'grp-dm',
  kind: 'dm',
  peerAccountId: 'acc-alice',
  peerDisplayName: 'Alice',
};

describe('resolveCallPeerName', () => {
  it('names a 1:1 call after the peer even when a group with the same sender is listed first', () => {
    expect(resolveCallPeerName([group, dm], 'grp-dm', 'acc-alice', {})).toBe('Alice');
  });

  it('falls back to the 1:1 conversation with the peer, never a group, when the call conversation is unknown', () => {
    expect(resolveCallPeerName([group, dm], 'grp-unknown', 'acc-alice', {})).toBe('Alice');
  });

  it('names a group call after the group', () => {
    expect(resolveCallPeerName([dm, group], 'grp-group', null, {})).toBe('Group_7401');
  });

  it('treats legacy conversations without a kind as 1:1 and matches the call by conversationId too', () => {
    const legacy: CallNameConversation = { conversationId: 'conv-legacy', peerAccountId: 'acc-alice', peerDisplayName: 'Alice' };
    expect(resolveCallPeerName([group, legacy], 'conv-unknown', 'acc-alice', {})).toBe('Alice');
    expect(resolveCallPeerName([group, legacy], 'conv-legacy', null, {})).toBe('Alice');
  });

  it('has no name, never the account id, when nothing matches', () => {
    expect(resolveCallPeerName([group], null, 'acc-bob', {})).toBeUndefined();
  });

  it('has no name for a 1:1 conversation without a label or profile name', () => {
    const unlabeled: CallNameConversation = { conversationId: 'conv-x', groupId: 'grp-x', kind: 'dm', peerAccountId: 'acc-zed' };
    expect(resolveCallPeerName([unlabeled], 'grp-x', 'acc-zed', {})).toBeUndefined();
  });

  it('names a 1:1 call after the peer profile name before the label the user typed', () => {
    expect(resolveCallPeerName([group, dm], 'grp-dm', 'acc-alice', { 'acc-alice': 'Alicia' })).toBe('Alicia');
  });

  it('uses the profile name of a caller who has no conversation yet', () => {
    expect(resolveCallPeerName([group], null, 'acc-bob', { 'acc-bob': 'Bob' })).toBe('Bob');
  });
});

describe('resolveCallParticipantName', () => {
  const bobDm: CallNameConversation = {
    conversationId: 'conv-bob',
    groupId: 'grp-bob',
    kind: 'dm',
    peerAccountId: 'acc-bob',
    peerDisplayName: '+380501112233',
  };
  const team: CallNameConversation & { group: { title: string; members: { accountId: string; devices: { deviceId: string }[] }[] } } = {
    conversationId: 'conv-team',
    groupId: 'grp-team',
    kind: 'group',
    peerAccountId: '',
    group: {
      title: 'Team',
      members: [
        { accountId: 'acc-bob', devices: [{ deviceId: 'dev-bob' }] },
        { accountId: 'acc-zed', devices: [{ deviceId: 'dev-zed' }] },
      ],
    },
  };

  it('names a participant by profile name before the label', () => {
    expect(resolveCallParticipantName([bobDm, team], { 'acc-bob': 'Bob' }, 'conv-team', 'acc-bob', 'dev-bob')).toBe('Bob');
  });

  it('falls back to the label when the participant has no profile name', () => {
    expect(resolveCallParticipantName([bobDm, team], {}, 'conv-team', 'acc-bob', 'dev-bob')).toBe('+380501112233');
  });

  it('finds the account of a participant by device through the group members', () => {
    expect(resolveCallParticipantName([team], { 'acc-zed': 'Zed' }, 'grp-team', null, 'dev-zed')).toBe('Zed');
  });

  it('has no name, never an id fragment, for a participant nobody can name', () => {
    expect(resolveCallParticipantName([team], {}, 'conv-team', 'acc-zed', 'dev-zed')).toBeUndefined();
    expect(resolveCallParticipantName([team], {}, 'conv-team', null, 'dev-unknown')).toBeUndefined();
    expect(resolveCallParticipantName([team], {}, null, null, null)).toBeUndefined();
  });
});
