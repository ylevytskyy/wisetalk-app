import type { StoredConversation, StoredMessage } from '@wisetalk/client-store';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';

import { createFakeChatEngine } from '../test-support/fake-chat-engine';
import { renderWithChat } from '../test-support/render';
import { ChatScreen } from './ChatScreen';
import { ContactsScreen } from './ContactsScreen';
import { ConversationListScreen } from './ConversationListScreen';
import { PrivacySettingsScreen } from './PrivacySettingsScreen';

const CONV_A: StoredConversation = {
  conversationId: 'conv-bob',
  groupId: 'conv-bob',
  peerAccountId: 'acc-bob',
  peerDeviceId: 'dev-bob',
  peerDisplayName: '+380501112233',
  lastMessageAt: 1_700_000_200_000,
  lastMessagePreview: 'See you soon',
  unreadCount: 2,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_200_000,
};

const CONV_B: StoredConversation = {
  conversationId: 'conv-carol',
  groupId: 'conv-carol',
  peerAccountId: 'acc-carol',
  peerDeviceId: 'dev-carol',
  peerDisplayName: '+380504445566',
  lastMessageAt: 1_700_000_100_000,
  lastMessagePreview: 'Earlier hello',
  unreadCount: 0,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_100_000,
};

describe('ConversationListScreen', () => {
  it('shows empty state and triggers Contacts and Settings navigation', async () => {
    const onOpenContacts = jest.fn();
    const onOpenSettings = jest.fn();

    await renderWithChat(
      <ConversationListScreen
        onOpenConversation={jest.fn()}
        onOpenContacts={onOpenContacts}
        onOpenSettings={onOpenSettings}
      />,
      createFakeChatEngine(),
      'en',
    );

    expect(screen.getByTestId('conversations-empty')).toBeOnTheScreen();
    fireEvent.press(screen.getByTestId('nav-contacts'));
    fireEvent.press(screen.getByTestId('nav-settings'));
    expect(onOpenContacts).toHaveBeenCalledTimes(1);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('renders conversations with unread badges and opens the tapped conversation', async () => {
    const onOpenConversation = jest.fn();
    const engine = createFakeChatEngine({ conversations: [CONV_A, CONV_B] });

    await renderWithChat(
      <ConversationListScreen
        onOpenConversation={onOpenConversation}
        onOpenContacts={jest.fn()}
        onOpenSettings={jest.fn()}
      />,
      engine,
      'en',
    );

    expect(screen.getByText('+380501112233')).toBeOnTheScreen();
    expect(screen.getByText('See you soon')).toBeOnTheScreen();
    expect(screen.getByText('+380504445566')).toBeOnTheScreen();
    expect(screen.getByTestId('conversation-item-conv-bob-unread')).toBeOnTheScreen();

    fireEvent.press(screen.getByTestId('conversation-item-conv-bob-press'));
    expect(onOpenConversation).toHaveBeenCalledWith('conv-bob');
  });

  it('lists a person by profile name instead of the label the user typed', async () => {
    const engine = createFakeChatEngine({
      conversations: [CONV_A],
      profileNamesByAccount: { 'acc-bob': 'Bob' },
    });
    await renderWithChat(
      <ConversationListScreen onOpenConversation={jest.fn()} onOpenContacts={jest.fn()} onOpenSettings={jest.fn()} />,
      engine,
      'en',
    );
    expect(screen.getByText('Bob')).toBeOnTheScreen();
    expect(screen.queryByText('+380501112233')).toBeNull();
  });

  it('lists a person without a profile name or label as "Unknown contact", never the account id', async () => {
    const engine = createFakeChatEngine({ conversations: [{ ...CONV_A, peerDisplayName: undefined }] });
    await renderWithChat(
      <ConversationListScreen onOpenConversation={jest.fn()} onOpenContacts={jest.fn()} onOpenSettings={jest.fn()} />,
      engine,
      'en',
    );
    expect(screen.getByText('Unknown contact')).toBeOnTheScreen();
    expect(screen.queryByText('acc-bob')).toBeNull();
  });

  it('shows the Ukrainian fallback for a person without a profile name or label', async () => {
    const engine = createFakeChatEngine({ conversations: [{ ...CONV_A, peerDisplayName: undefined }] });
    await renderWithChat(
      <ConversationListScreen onOpenConversation={jest.fn()} onOpenContacts={jest.fn()} onOpenSettings={jest.fn()} />,
      engine,
      'uk',
    );
    expect(screen.getByText('Невідомий контакт')).toBeOnTheScreen();
  });

  it('shows New Group button and renders group title with member count subtitle', async () => {
    const onNewGroup = jest.fn();
    const groupConv: StoredConversation = {
      conversationId: 'grp-1',
      groupId: 'grp-1',
      kind: 'group',
      peerAccountId: '',
      peerDeviceId: '',
      lastMessageAt: 1_700_000_300_000,
      lastMessagePreview: 'Packing list',
      unreadCount: 1,
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_300_000,
      group: {
        title: 'Weekend Trip',
        metaVersion: 1,
        epoch: 1,
        myRole: 'ADMIN',
        removed: false,
        members: [
          { accountId: 'acc-alice', role: 'ADMIN', joinedAtMs: 1_700_000_000_000, devices: [] },
          { accountId: 'acc-bob', role: 'MEMBER', joinedAtMs: 1_700_000_000_100, devices: [] },
        ],
      },
    };
    const engine = createFakeChatEngine({ conversations: [groupConv] });

    await renderWithChat(
      <ConversationListScreen
        onOpenConversation={jest.fn()}
        onOpenContacts={jest.fn()}
        onOpenSettings={jest.fn()}
        onNewGroup={onNewGroup}
      />,
      engine,
      'en',
    );

    expect(screen.getByText('Weekend Trip')).toBeOnTheScreen();
    expect(screen.getByText('2 members · Packing list')).toBeOnTheScreen();
    fireEvent.press(screen.getByTestId('new-group-button'));
    expect(onNewGroup).toHaveBeenCalledTimes(1);
  });
});

describe('ContactsScreen', () => {
  it('rejects non-+380 numbers locally before calling discoverContacts', async () => {
    const engine = createFakeChatEngine();
    await renderWithChat(<ContactsScreen onOpenConversation={jest.fn()} />, engine, 'en');

    fireEvent.changeText(screen.getByTestId('contacts-phone-input'), '+48501234567');
    fireEvent.press(screen.getByTestId('contacts-discover-btn'));

    expect(await screen.findByTestId('contacts-error')).toBeOnTheScreen();
    expect(engine.calls.discoverContacts).toEqual([]);
  });

  it('discovers a +380 peer via OPRF and starts a 1:1 conversation', async () => {
    const onOpenConversation = jest.fn();
    const engine = createFakeChatEngine(
      {},
      {
        discoverContacts: async (phones) => {
          engine.calls.discoverContacts.push([...phones]);
          return [{ phone: '+380501112233', accountId: 'acc-bob', deviceIds: ['dev-bob'] }];
        },
      },
    );

    await renderWithChat(<ContactsScreen onOpenConversation={onOpenConversation} />, engine, 'en');

    fireEvent.changeText(screen.getByTestId('contacts-phone-input'), '+380501112233');
    fireEvent.press(screen.getByTestId('contacts-discover-btn'));

    const startBtn = await screen.findByTestId('contact-start-chat-acc-bob');
    expect(engine.calls.discoverContacts).toEqual([['+380501112233']]);

    fireEvent.press(startBtn);
    await waitFor(() => expect(onOpenConversation).toHaveBeenCalledWith('conv-acc-bob'));
    expect(engine.calls.startOrGetConversation).toEqual([
      { peerAccountId: 'acc-bob', peerDeviceId: 'dev-bob', peerLabel: '+380501112233' },
    ]);
  });

  it('supports optional native readDeviceContacts adapter', async () => {
    const engine = createFakeChatEngine(
      {},
      {
        discoverContacts: async (phones) => {
          engine.calls.discoverContacts.push([...phones]);
          return [{ phone: '+380931112233', accountId: 'acc-nat', deviceIds: ['dev-nat'] }];
        },
      },
    );

    await renderWithChat(
      <ContactsScreen
        onOpenConversation={jest.fn()}
        readDeviceContacts={async () => ['+380931112233', '+380939998877']}
      />,
      engine,
      'en',
    );

    fireEvent.press(screen.getByTestId('contacts-import-btn'));
    expect(await screen.findByTestId('contact-start-chat-acc-nat')).toBeOnTheScreen();
    expect(engine.calls.discoverContacts).toEqual([['+380931112233', '+380939998877']]);
  });
});

describe('ChatScreen', () => {
  const MSG_IN: StoredMessage = {
    messageId: 'm-in-1',
    conversationId: 'conv-bob',
    senderAccountId: 'acc-bob',
    senderDeviceId: 'dev-bob',
    body: 'Hello Alice',
    sentAt: 1_700_000_100_000,
    receivedAt: 1_700_000_100_500,
    receiptStatus: 'delivered',
    isOutgoing: false,
    envelopeId: 'env-1',
  };

  const MSG_OUT: StoredMessage = {
    messageId: 'm-out-1',
    conversationId: 'conv-bob',
    senderAccountId: 'acc-alice',
    senderDeviceId: 'dev-alice',
    body: 'Hi Bob!',
    sentAt: 1_700_000_200_000,
    receivedAt: 1_700_000_200_000,
    receiptStatus: 'read',
    isOutgoing: true,
    envelopeId: 'env-2',
  };

  it('renders messages, receipt ticks, typing indicator, presence states, and marks incoming messages read', async () => {
    const engine = createFakeChatEngine({
      conversations: [CONV_A],
      messagesByConversation: { 'conv-bob': [MSG_IN, MSG_OUT] },
      typingByConversation: { 'conv-bob': true },
      presenceByAccount: { 'acc-bob': { accountId: 'acc-bob', status: 'online' } },
    });

    await renderWithChat(<ChatScreen conversationId="conv-bob" onBack={jest.fn()} />, engine, 'en');

    expect(screen.getByTestId('chat-peer-name')).toHaveTextContent('+380501112233');
    expect(screen.getByTestId('chat-presence')).toHaveTextContent('Online');
    expect(screen.getByText('Hello Alice')).toBeOnTheScreen();
    expect(screen.getByText('Hi Bob!')).toBeOnTheScreen();
    expect(screen.getByLabelText('Read')).toBeOnTheScreen();
    expect(screen.getByTestId('chat-typing-indicator')).toBeOnTheScreen();

    await waitFor(() =>
      expect(engine.calls.markRead).toEqual([{ conversationId: 'conv-bob', messageIds: ['m-in-1'] }]),
    );
    expect(engine.calls.subscribePresence).toEqual([['acc-bob']]);

    // Presence transitions: coarse lastSeen, then hidden
    act(() => {
      engine.setSnapshot({
        presenceByAccount: {
          'acc-bob': { accountId: 'acc-bob', status: 'offline', lastSeen: 1_700_000_400 },
        },
      });
    });
    expect(screen.getByTestId('chat-presence').props.children).toMatch(/^Last seen at \d{2}:\d{2}$/);

    act(() => {
      engine.setSnapshot({
        presenceByAccount: { 'acc-bob': { accountId: 'acc-bob', status: 'hidden' } },
      });
    });
    expect(screen.getByTestId('chat-presence')).toHaveTextContent('Status hidden');
  });

  it('sends typing indicator on composer change and sends encrypted text on submit', async () => {
    const engine = createFakeChatEngine({ conversations: [CONV_A] });

    await renderWithChat(<ChatScreen conversationId="conv-bob" />, engine, 'en');

    const input = screen.getByLabelText('Message');
    fireEvent.changeText(input, 'Encrypted hello');
    expect(engine.calls.sendTyping).toEqual([{ conversationId: 'conv-bob', state: 'typing' }]);

    fireEvent.press(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() =>
      expect(engine.calls.sendText).toEqual([{ conversationId: 'conv-bob', body: 'Encrypted hello' }]),
    );
    expect(await screen.findByText('Encrypted hello')).toBeOnTheScreen();
  });
});

describe('PrivacySettingsScreen', () => {
  it('toggles Read Receipts and Presence privacy settings through ChatEngine', async () => {
    const engine = createFakeChatEngine({
      privacySettings: { readReceipts: true, presence: 'contacts' },
    });

    await renderWithChat(<PrivacySettingsScreen onBack={jest.fn()} />, engine, 'en');

    expect(screen.getByTestId('privacy-read-receipts-toggle')).toHaveTextContent('On');
    expect(screen.getByTestId('privacy-presence-toggle')).toHaveTextContent('Contacts');

    fireEvent.press(screen.getByTestId('privacy-read-receipts-toggle'));
    await waitFor(() => expect(screen.getByTestId('privacy-read-receipts-toggle')).toHaveTextContent('Off'));

    fireEvent.press(screen.getByTestId('privacy-presence-toggle'));
    await waitFor(() => expect(screen.getByTestId('privacy-presence-toggle')).toHaveTextContent('Nobody'));

    expect(engine.calls.setPrivacySettings).toEqual([
      { readReceipts: false, presence: 'contacts' },
      { readReceipts: false, presence: 'nobody' },
    ]);
  });
});
