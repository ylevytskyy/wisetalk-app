import { act, screen } from '@testing-library/react-native';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { createFakeChatEngine } from '../test-support/fake-chat-engine';
import { findHardCodedStrings } from '../test-support/hardcoded-strings';
import { renderWithChat } from '../test-support/render';
import { ChatScreen } from '../ui/ChatScreen';
import { ContactsScreen } from '../ui/ContactsScreen';
import { ConversationListScreen } from '../ui/ConversationListScreen';
import { PrivacySettingsScreen } from '../ui/PrivacySettingsScreen';
import { en } from './en';
import { chatI18n, detectChatLanguage } from './index';
import { uk } from './uk';

type Tree = { [key: string]: string | Tree };

const flatten = (tree: Tree, prefix = ''): Record<string, string> =>
  Object.fromEntries(
    Object.entries(tree).flatMap(([k, v]) =>
      typeof v === 'string' ? [[`${prefix}${k}`, v]] : Object.entries(flatten(v, `${prefix}${k}.`)),
    ),
  );

const EN = flatten(en as unknown as Tree);
const UK = flatten(uk as unknown as Tree);
const placeholders = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();

/** Same text in both languages on purpose: phone number example. */
const SAME_IN_BOTH = new Set(['contacts.phonePlaceholder']);

describe('chat i18n resources', () => {
  it('has the same keys in Ukrainian and English', () => {
    expect(Object.keys(UK).sort()).toEqual(Object.keys(EN).sort());
  });

  it('has no empty text', () => {
    for (const [key, text] of [...Object.entries(EN), ...Object.entries(UK)]) {
      expect([key, text.trim() === '']).toEqual([key, false]);
    }
  });

  it('uses the same placeholders in both languages', () => {
    for (const key of Object.keys(EN)) {
      expect([key, placeholders(UK[key])]).toEqual([key, placeholders(EN[key])]);
    }
  });

  it('does not leave English text in the Ukrainian catalog', () => {
    const copied = Object.keys(EN).filter((key) => !SAME_IN_BOTH.has(key) && UK[key] === EN[key]);
    expect(copied).toEqual([]);
  });

  it('uses Cyrillic script in every Ukrainian value except allowed ones', () => {
    const latin = Object.keys(UK).filter((key) => !SAME_IN_BOTH.has(key) && !/\p{Script=Cyrillic}/u.test(UK[key]));
    expect(latin).toEqual([]);
  });

  it('picks Ukrainian by default and English for en-* locales', () => {
    expect([
      detectChatLanguage('uk-UA'),
      detectChatLanguage('en-US'),
      detectChatLanguage('de-DE'),
      detectChatLanguage(''),
    ]).toEqual(['uk', 'en', 'uk', 'uk']);
  });
});

const TOKEN = /^§[\w.]+§$/;
const A11Y_TEXT_PROPS = ['accessibilityLabel', 'accessibilityHint', 'placeholder', 'aria-label', 'title', 'alt'];

interface TreeNode {
  props: Record<string, unknown>;
  children: Array<string | TreeNode> | null;
}

function collectTexts(node: TreeNode | TreeNode[] | null, out: string[] = []): string[] {
  if (node === null) return out;
  if (Array.isArray(node)) {
    node.forEach((n) => collectTexts(n, out));
    return out;
  }
  for (const prop of A11Y_TEXT_PROPS) {
    const value = node.props[prop];
    if (typeof value === 'string') out.push(value);
  }
  for (const child of node.children ?? []) {
    if (typeof child === 'string') out.push(child);
    else collectTexts(child, out);
  }
  return out;
}

function pseudo(tree: Tree, prefix = ''): Tree {
  return Object.fromEntries(
    Object.entries(tree).map(([k, v]) => [k, typeof v === 'string' ? `§${prefix}${k}§` : pseudo(v, `${prefix}${k}.`)]),
  );
}

describe('visible text in chat screens', () => {
  beforeAll(() => {
    chatI18n.addResourceBundle('pseudo', 'chat', pseudo(en as unknown as Tree), true, true);
  });

  afterAll(async () => {
    await act(async () => {
      await chatI18n.changeLanguage('en');
    });
  });

  const texts = () => collectTexts(screen.toJSON() as TreeNode | TreeNode[] | null);
  const expectAllFromResources = (min: number) => {
    const found = texts();
    expect(found.length).toBeGreaterThanOrEqual(min);
    expect(found.filter((text) => !TOKEN.test(text))).toEqual([]);
  };

  it('ConversationListScreen empty state comes only from resources', async () => {
    await renderWithChat(
      <ConversationListScreen onOpenConversation={jest.fn()} onOpenContacts={jest.fn()} onOpenSettings={jest.fn()} />,
      createFakeChatEngine(),
      'pseudo',
    );
    expectAllFromResources(5);
  });

  it('ChatScreen empty state comes only from resources', async () => {
    await renderWithChat(<ChatScreen conversationId="conv-1" onBack={jest.fn()} />, createFakeChatEngine(), 'pseudo');
    expectAllFromResources(6);
  });

  it('ContactsScreen comes only from resources', async () => {
    await renderWithChat(
      <ContactsScreen onOpenConversation={jest.fn()} onBack={jest.fn()} readDeviceContacts={async () => []} />,
      createFakeChatEngine(),
      'pseudo',
    );
    expectAllFromResources(8);
  });

  it('PrivacySettingsScreen comes only from resources', async () => {
    await renderWithChat(<PrivacySettingsScreen onBack={jest.fn()} />, createFakeChatEngine(), 'pseudo');
    expectAllFromResources(9);
  });
});

const root = resolve(__dirname, '..', '..', '..', '..', '..');
function sourcesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'test-support' || name === 'node_modules' ? [] : sourcesUnder(path);
    return /\.tsx$/.test(name) && !/\.(test|spec|stories)\.tsx$/.test(name) ? [path] : [];
  });
}

describe('chat screen sources', () => {
  const dirs = [join(root, 'libs/features/chat/src/ui'), join(root, 'apps/mobile/src/app/(app)')];

  it('finds screen files so the scan is not vacuous', () => {
    const files = dirs.flatMap((dir) => (statSync(dir, { throwIfNoEntry: false }) ? sourcesUnder(dir) : []));
    expect(files.length).toBeGreaterThanOrEqual(4);
    expect(files.some((f) => f.includes('ChatScreen'))).toBe(true);
  });

  it('contains no hard-coded visible strings', () => {
    const findings = dirs
      .flatMap((dir) => (statSync(dir, { throwIfNoEntry: false }) ? sourcesUnder(dir) : []))
      .flatMap((file) => findHardCodedStrings(readFileSync(file, 'utf8'), relative(root, file)))
      .map((f) => `${f.file}:${f.line} ${JSON.stringify(f.text)}`);

    expect(findings).toEqual([]);
  });
});
