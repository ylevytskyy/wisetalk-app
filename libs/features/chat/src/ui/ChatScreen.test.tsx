import type { StoredConversation, StoredMessage } from '@wisetalk/client-store';
import { setCallsLanguage } from '@wisetalk/features-calls';
import { act, fireEvent, screen } from '@testing-library/react-native';

import { ScrollView } from 'react-native';

import { createFakeChatEngine } from '../test-support/fake-chat-engine';
import { renderWithChat } from '../test-support/render';
import { ChatScreen } from './ChatScreen';

const CONV: StoredConversation = {
  conversationId: 'conv-bob',
  groupId: 'conv-bob',
  peerAccountId: 'acc-bob',
  peerDeviceId: 'dev-bob',
  peerDisplayName: 'Bob',
  lastMessageAt: 1_700_000_200_000,
  unreadCount: 0,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_200_000,
};

describe('ChatScreen call integration', () => {
  it('triggers audio and video call callbacks from header call buttons', async () => {
    const onStartCall = jest.fn();
    const engine = createFakeChatEngine({ conversations: [CONV] });

    await renderWithChat(<ChatScreen conversationId="conv-bob" onStartCall={onStartCall} />, engine, 'en');

    fireEvent.press(screen.getByTestId('chat-call-audio'));
    fireEvent.press(screen.getByTestId('chat-call-video'));

    expect(onStartCall).toHaveBeenNthCalledWith(1, 'audio');
    expect(onStartCall).toHaveBeenNthCalledWith(2, 'video');
  });

  it('renders localized CallEventBubble rows for call_event messages in the timeline', async () => {
    const callMsg: StoredMessage = {
      messageId: 'call-c-1',
      conversationId: 'conv-bob',
      senderAccountId: 'acc-alice',
      senderDeviceId: 'dev-alice',
      body: '',
      sentAt: 1_700_000_100_000,
      receivedAt: 1_700_000_100_000,
      receiptStatus: 'sent',
      isOutgoing: true,
      callEvent: {
        callId: 'c-1',
        callType: 'video',
        outcome: 'completed',
        durationMs: 75_000,
      },
    };
    const engine = createFakeChatEngine({
      conversations: [CONV],
      messagesByConversation: { 'conv-bob': [callMsg] },
    });

    await act(async () => {
      await setCallsLanguage('en');
    });
    await renderWithChat(<ChatScreen conversationId="conv-bob" />, engine, 'en');

    expect(screen.getByTestId('call-event-c-1')).toBeOnTheScreen();
    expect(screen.getByText('Video call · 1:15')).toBeOnTheScreen();
  });
});

const GROUP_CONV: StoredConversation = {
  conversationId: 'grp-weekend',
  groupId: 'grp-weekend',
  kind: 'group',
  peerAccountId: '',
  peerDeviceId: '',
  lastMessageAt: 1_700_000_200_000,
  unreadCount: 0,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_200_000,
  group: {
    title: 'Weekend Trip',
    metaVersion: 1,
    epoch: 1,
    myRole: 'ADMIN',
    removed: false,
    members: [
      { accountId: 'acc-alice', role: 'ADMIN', joinedAtMs: 1_700_000_000_000, devices: [] },
      { accountId: 'acc-bob', role: 'MEMBER', joinedAtMs: 1_700_000_000_100, devices: [] },
      { accountId: 'acc-charlie', role: 'MEMBER', joinedAtMs: 1_700_000_000_200, devices: [] },
    ],
  },
};

describe('ChatScreen group support', () => {
  it('shows group call buttons, tappable group header, sender names, SystemEventRow, and multi-sender typing', async () => {
    const onOpenGroupInfo = jest.fn();
    const incomingMsg: StoredMessage = {
      messageId: 'gm-1',
      conversationId: 'grp-weekend',
      senderAccountId: 'acc-bob',
      senderDeviceId: 'dev-bob',
      body: 'Ready for the trip!',
      sentAt: 1_700_000_150_000,
      receivedAt: 1_700_000_150_000,
      receiptStatus: 'delivered',
      isOutgoing: false,
    };
    const sysMsg: StoredMessage = {
      messageId: 'gm-sys-1',
      conversationId: 'grp-weekend',
      senderAccountId: 'acc-alice',
      senderDeviceId: 'dev-alice',
      body: '',
      sentAt: 1_700_000_100_000,
      receivedAt: 1_700_000_100_000,
      receiptStatus: 'delivered',
      isOutgoing: false,
      systemEvent: {
        kind: 'created',
        actorAccountId: 'acc-alice',
        newTitle: 'Weekend Trip',
      },
    };
    const engine = createFakeChatEngine({
      conversations: [CONV, GROUP_CONV],
      messagesByConversation: { 'grp-weekend': [sysMsg, incomingMsg] },
      typingSendersByConversation: {
        'grp-weekend': { 'acc-bob': Date.now() + 5000, 'acc-charlie': Date.now() + 5000 },
      },
    });

    await renderWithChat(
      <ChatScreen conversationId="grp-weekend" onOpenGroupInfo={onOpenGroupInfo} />,
      engine,
      'en',
    );

    expect(screen.getByTestId('chat-call-audio')).toBeOnTheScreen();
    expect(screen.getByTestId('chat-call-video')).toBeOnTheScreen();
    expect(screen.getByTestId('chat-peer-name')).toHaveTextContent('Weekend Trip');
    expect(screen.getByTestId('chat-group-member-count')).toHaveTextContent('3 members');
    expect(screen.getByTestId('message-sender-gm-1')).toHaveTextContent('Bob');
    expect(screen.getByTestId('system-event-gm-sys-1')).toBeOnTheScreen();
    expect(screen.getByTestId('chat-typing-label')).toHaveTextContent('Bob, Unknown contact are typing…');
    expect(engine.calls.subscribePresence).toEqual([]);

    fireEvent.press(screen.getByTestId('chat-group-header'));
    expect(onOpenGroupInfo).toHaveBeenCalledWith('grp-weekend');
  });

  it('replaces composer with localized removed banner when group.removed is true', async () => {
    const removedGroup: StoredConversation = {
      ...GROUP_CONV,
      group: { ...GROUP_CONV.group!, removed: true },
    };
    const engine = createFakeChatEngine({ conversations: [removedGroup] });

    await renderWithChat(<ChatScreen conversationId="grp-weekend" />, engine, 'en');

    expect(screen.getByTestId('chat-removed-banner')).toBeOnTheScreen();
    expect(screen.queryByTestId('chat-composer')).toBeNull();
  });
});

describe('ChatScreen profile names', () => {
  const NO_LABEL: StoredConversation = { ...CONV, peerDisplayName: undefined };

  it('titles a 1:1 chat with the peer profile name instead of the label the user typed', async () => {
    const engine = createFakeChatEngine({
      conversations: [{ ...CONV, peerDisplayName: '+380501112233' }],
      profileNamesByAccount: { 'acc-bob': 'Robert' },
    });
    await renderWithChat(<ChatScreen conversationId="conv-bob" />, engine, 'en');
    expect(screen.getByTestId('chat-peer-name')).toHaveTextContent('Robert');
  });

  it('titles a 1:1 chat with the label when the peer has no profile name', async () => {
    const engine = createFakeChatEngine({ conversations: [{ ...CONV, peerDisplayName: '+380501112233' }] });
    await renderWithChat(<ChatScreen conversationId="conv-bob" />, engine, 'en');
    expect(screen.getByTestId('chat-peer-name')).toHaveTextContent('+380501112233');
  });

  it('titles a 1:1 chat "Unknown contact" and never the account id when nothing names the peer', async () => {
    const engine = createFakeChatEngine({ conversations: [NO_LABEL] });
    await renderWithChat(<ChatScreen conversationId="conv-bob" />, engine, 'en');
    expect(screen.getByTestId('chat-peer-name')).toHaveTextContent('Unknown contact');
    expect(screen.queryByText('acc-bob')).toBeNull();
  });

  it('shows the Ukrainian fallback when nothing names the peer', async () => {
    const engine = createFakeChatEngine({ conversations: [NO_LABEL] });
    await renderWithChat(<ChatScreen conversationId="conv-bob" />, engine, 'uk');
    expect(screen.getByTestId('chat-peer-name')).toHaveTextContent('Невідомий контакт');
  });

  it('names group senders and system event people by profile name, with the fallback for strangers', async () => {
    const fromBob: StoredMessage = {
      messageId: 'gm-1',
      conversationId: 'grp-weekend',
      senderAccountId: 'acc-bob',
      senderDeviceId: 'dev-bob',
      body: 'hi',
      sentAt: 1_700_000_150_000,
      receivedAt: 1_700_000_150_000,
      receiptStatus: 'delivered',
      isOutgoing: false,
    };
    const fromStranger: StoredMessage = { ...fromBob, messageId: 'gm-2', senderAccountId: 'acc-zed', sentAt: 1_700_000_160_000 };
    const added: StoredMessage = {
      ...fromBob,
      messageId: 'gm-sys-1',
      senderAccountId: 'acc-alice',
      body: '',
      sentAt: 1_700_000_100_000,
      systemEvent: { kind: 'members_added', actorAccountId: 'acc-alice', targetAccountIds: ['acc-bob', 'acc-zed'] },
    };
    const engine = createFakeChatEngine({
      conversations: [GROUP_CONV],
      messagesByConversation: { 'grp-weekend': [added, fromBob, fromStranger] },
      profileNamesByAccount: { 'acc-alice': 'Alice', 'acc-bob': 'Bob' },
    });
    await renderWithChat(<ChatScreen conversationId="grp-weekend" />, engine, 'en');
    expect(screen.getByTestId('message-sender-gm-1')).toHaveTextContent('Bob');
    expect(screen.getByTestId('message-sender-gm-2')).toHaveTextContent('Unknown contact');
    expect(screen.getByTestId('system-event-gm-sys-1')).toHaveTextContent(/^Alice added Bob, Unknown contact/);
    expect(screen.queryByText(/acc-/)).toBeNull();
  });

  it('names the signed-in user "You" in system events', async () => {
    const added: StoredMessage = {
      messageId: 'gm-sys-2',
      conversationId: 'grp-weekend',
      senderAccountId: 'acc-me',
      senderDeviceId: 'dev-me',
      body: '',
      sentAt: 1_700_000_100_000,
      receivedAt: 1_700_000_100_000,
      receiptStatus: 'sent',
      isOutgoing: true,
      systemEvent: { kind: 'members_added', actorAccountId: 'acc-me', targetAccountIds: ['acc-bob'] },
    };
    const engine = createFakeChatEngine({
      conversations: [GROUP_CONV],
      messagesByConversation: { 'grp-weekend': [added] },
      profileNamesByAccount: { 'acc-bob': 'Bob' },
      selfAccountId: 'acc-me',
    });
    await renderWithChat(<ChatScreen conversationId="grp-weekend" />, engine, 'en');
    expect(screen.getByTestId('system-event-gm-sys-2')).toHaveTextContent(/^You added Bob/);
  });
});

const scrollToEnd = ScrollView.prototype.scrollToEnd as jest.Mock;

function textMessage(n: number): StoredMessage {
  return {
    messageId: `m-${n}`,
    conversationId: 'conv-bob',
    senderAccountId: 'acc-bob',
    senderDeviceId: 'dev-bob',
    body: `message ${n}`,
    sentAt: 1_700_000_100_000 + n,
    receivedAt: 1_700_000_100_000 + n,
    receiptStatus: 'delivered',
    isOutgoing: false,
  };
}

async function renderLongChat() {
  const engine = createFakeChatEngine({
    conversations: [CONV],
    messagesByConversation: { 'conv-bob': [1, 2, 3].map(textMessage) },
  });
  await renderWithChat(<ChatScreen conversationId="conv-bob" />, engine, 'en');
  return screen.getByTestId('chat-scroll');
}

describe('ChatScreen message list', () => {
  beforeEach(() => scrollToEnd.mockClear());

  it('opens a conversation on its newest message', async () => {
    const list = await renderLongChat();

    fireEvent(list, 'contentSizeChange', 402, 2000);

    expect(scrollToEnd).toHaveBeenCalled();
  });

  it('keeps the newest message in view when the visible area shrinks, as when the keyboard opens', async () => {
    const list = await renderLongChat();
    fireEvent(list, 'contentSizeChange', 402, 2000);
    scrollToEnd.mockClear();

    fireEvent(list, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 402, height: 340 } } });

    expect(scrollToEnd).toHaveBeenCalled();
  });

  it('leaves a reader who scrolled up to older messages where they are', async () => {
    const list = await renderLongChat();
    fireEvent(list, 'contentSizeChange', 402, 2000);
    fireEvent.scroll(list, {
      nativeEvent: { contentOffset: { x: 0, y: 200 }, layoutMeasurement: { width: 402, height: 630 }, contentSize: { width: 402, height: 2000 } },
    });
    scrollToEnd.mockClear();

    fireEvent(list, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width: 402, height: 340 } } });
    fireEvent(list, 'contentSizeChange', 402, 2100);

    expect(scrollToEnd).not.toHaveBeenCalled();
  });

  it('jumps to the newest message when the reader sends one while scrolled up to older messages', async () => {
    const list = await renderLongChat();
    fireEvent(list, 'contentSizeChange', 402, 2000);
    fireEvent.scroll(list, {
      nativeEvent: { contentOffset: { x: 0, y: 200 }, layoutMeasurement: { width: 402, height: 630 }, contentSize: { width: 402, height: 2000 } },
    });
    scrollToEnd.mockClear();

    fireEvent.changeText(screen.getByLabelText('Message'), 'my reply');
    fireEvent.press(screen.getByRole('button', { name: 'Send' }));
    // A late scroll event from the reader's flick arrives before the sent message shows up.
    fireEvent.scroll(list, {
      nativeEvent: { contentOffset: { x: 0, y: 200 }, layoutMeasurement: { width: 402, height: 630 }, contentSize: { width: 402, height: 2000 } },
    });
    expect(await screen.findByText('my reply')).toBeOnTheScreen();
    fireEvent(list, 'contentSizeChange', 402, 2100);

    expect(scrollToEnd).toHaveBeenCalled();
  });

  it('leaves a reader who scrolled up in place when an incoming message arrives', async () => {
    const engine = createFakeChatEngine({
      conversations: [CONV],
      messagesByConversation: { 'conv-bob': [1, 2, 3].map(textMessage) },
    });
    await renderWithChat(<ChatScreen conversationId="conv-bob" />, engine, 'en');
    const list = screen.getByTestId('chat-scroll');
    fireEvent(list, 'contentSizeChange', 402, 2000);
    fireEvent.scroll(list, {
      nativeEvent: { contentOffset: { x: 0, y: 200 }, layoutMeasurement: { width: 402, height: 630 }, contentSize: { width: 402, height: 2000 } },
    });
    scrollToEnd.mockClear();

    act(() => {
      engine.setSnapshot({ messagesByConversation: { 'conv-bob': [1, 2, 3, 4].map(textMessage) } });
    });
    expect(screen.getByText('message 4')).toBeOnTheScreen();
    fireEvent(list, 'contentSizeChange', 402, 2100);

    expect(scrollToEnd).not.toHaveBeenCalled();
  });

  it('follows the newest message again once the reader scrolls back down to it', async () => {
    const list = await renderLongChat();
    fireEvent(list, 'contentSizeChange', 402, 2000);
    const scrollTo = (y: number) =>
      fireEvent.scroll(list, {
        nativeEvent: { contentOffset: { x: 0, y }, layoutMeasurement: { width: 402, height: 630 }, contentSize: { width: 402, height: 2000 } },
      });
    scrollTo(200);
    scrollTo(1350); // 20pt above the end
    scrollToEnd.mockClear();

    fireEvent(list, 'contentSizeChange', 402, 2100);

    expect(scrollToEnd).toHaveBeenCalled();
  });
});
