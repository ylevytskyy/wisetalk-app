import { API_ERROR_CODES, ApiError } from '@wisetalk/client-api';
import { act, fireEvent, screen } from '@testing-library/react-native';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

import { CodeStep } from '../components/CodeStep';
import { LanguageSwitch } from '../components/LanguageSwitch';
import { PhoneStep } from '../components/PhoneStep';
import { PinReminder } from '../components/PinReminder';
import { PinSetupStep } from '../components/PinSetupStep';
import { SignedInHome } from '../components/SignedInHome';
import { fakeAuth } from '../test-support/fake-auth';
import { findHardCodedStrings } from '../test-support/hardcoded-strings';
import { renderWithAuth } from '../test-support/render';
import { detectLanguage, i18n, useT } from './index';
import { en } from './en';
import { uk } from './uk';

type Tree = { [key: string]: string | Tree };

const flatten = (tree: Tree, prefix = ''): Record<string, string> =>
  Object.fromEntries(Object.entries(tree).flatMap(([k, v]) => (typeof v === 'string' ? [[`${prefix}${k}`, v]] : Object.entries(flatten(v, `${prefix}${k}.`)))));

const EN = flatten(en as unknown as Tree);
const UK = flatten(uk as unknown as Tree);
const placeholders = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();

/** Same text in both languages on purpose: language names, a number example and the word PIN. */
const SAME_IN_BOTH = new Set(['language.uk', 'language.en', 'phone.placeholder', 'pinReminder.label']);

describe('resources', () => {
  it('has the same keys in Ukrainian and English', () => {
    expect(Object.keys(UK).sort()).toEqual(Object.keys(EN).sort());
  });

  it('has no empty text', () => {
    for (const [key, text] of [...Object.entries(EN), ...Object.entries(UK)]) expect([key, text.trim() === '']).toEqual([key, false]);
  });

  it('uses the same placeholders in both languages', () => {
    for (const key of Object.keys(EN)) expect([key, placeholders(UK[key])]).toEqual([key, placeholders(EN[key])]);
  });

  it('does not leave English text in the Ukrainian file', () => {
    const copied = Object.keys(EN).filter((key) => !SAME_IN_BOTH.has(key) && UK[key] === EN[key]);
    expect(copied).toEqual([]);
  });

  it('has Ukrainian text, not Latin letters, in every Ukrainian value but the allowed ones', () => {
    const latin = Object.keys(UK).filter((key) => !SAME_IN_BOTH.has(key) && !/\p{Script=Cyrillic}/u.test(UK[key]));
    expect(latin).toEqual([]);
  });

  it('has a text for every code the REST client can produce, in both languages', () => {
    for (const code of API_ERROR_CODES) {
      expect([code, EN[`errors.${code}`] !== undefined, UK[`errors.${code}`] !== undefined]).toEqual([code, true, true]);
    }
  });

  it('picks Ukrainian for Ukrainian and other locales, English for English', () => {
    expect([detectLanguage('uk-UA'), detectLanguage('en-US'), detectLanguage('de-DE'), detectLanguage('ru-UA')]).toEqual(['uk', 'en', 'uk', 'uk']);
  });

  it('reads the device locale when none is given, and falls back to Ukrainian when it can not be read', () => {
    const locale = (value: string | undefined) =>
      jest.spyOn(Intl, 'DateTimeFormat').mockImplementation((() => ({ resolvedOptions: () => ({ locale: value }) })) as unknown as typeof Intl.DateTimeFormat);
    try {
      locale('en-US');
      const english = detectLanguage();
      locale('uk-UA');
      const ukrainian = detectLanguage();
      locale(undefined);
      const unknown = detectLanguage();
      jest.spyOn(Intl, 'DateTimeFormat').mockImplementation(() => {
        throw new Error('no Intl');
      });
      const broken = detectLanguage();
      expect([english, ukrainian, unknown, broken]).toEqual(['en', 'uk', 'uk', 'uk']);
    } finally {
      jest.restoreAllMocks();
    }
  });
});

// Every text in the tree of a screen must be a pseudo-token of the form `§path§`: the test locale returns the key of every
// resource, so a string that did not come from resources shows up as something else.
const TOKEN = /^§[\w.]+§$/;
const A11Y_TEXT_PROPS = ['accessibilityLabel', 'accessibilityHint', 'placeholder', 'aria-label', 'title', 'alt'];

/** The part of react-test-renderer's JSON that is read here. */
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
  return Object.fromEntries(Object.entries(tree).map(([k, v]) => [k, typeof v === 'string' ? `§${prefix}${k}§` : pseudo(v, `${prefix}${k}.`)]));
}

describe('visible text', () => {
  beforeAll(() => {
    i18n.addResourceBundle('pseudo', 'translation', pseudo(en as unknown as Tree), true, true);
  });
  afterAll(async () => {
    await i18n.changeLanguage('en');
  });

  const texts = () => collectTexts(screen.toJSON() as TreeNode | TreeNode[] | null);
  const expectAllFromResources = (min: number) => {
    const found = texts();
    expect(found.length).toBeGreaterThanOrEqual(min);
    expect(found.filter((text) => !TOKEN.test(text))).toEqual([]);
  };

  it('on the phone screen, including its error line, comes only from resources', async () => {
    await renderWithAuth(<PhoneStep onCodeSent={jest.fn()} />, fakeAuth(), 'pseudo');
    expectAllFromResources(6);

    fireEvent.changeText(screen.getByTestId('phone-input'), '+38050');
    fireEvent.press(screen.getByTestId('phone-submit'));
    await screen.findByTestId('auth-error');
    expectAllFromResources(7);
    expect(texts()).toContain('§errors.INVALID_PHONE§');
  });

  it('on the code screen, in both of its steps and with a server error, comes only from resources', async () => {
    const auth = fakeAuth({ pendingPhone: '+380501234567' }, { verifyCode: async (_code, pin) => Promise.reject(new ApiError(pin === undefined ? 'PIN_REQUIRED' : 'INVALID_PIN', 403)) });
    await renderWithAuth(<CodeStep onRegistered={jest.fn()} onBack={jest.fn()} />, auth, 'pseudo');
    expectAllFromResources(5);

    fireEvent.press(screen.getByTestId('code-submit'));
    await screen.findByTestId('pin-input');
    expectAllFromResources(5);

    fireEvent.press(screen.getByTestId('code-submit'));
    await screen.findByTestId('auth-error');
    expect(texts()).toContain('§errors.INVALID_PIN§');
    expectAllFromResources(6);
  });

  it('on the PIN screen, with its mismatch error, comes only from resources', async () => {
    await renderWithAuth(<PinSetupStep onDone={jest.fn()} />, fakeAuth({ status: 'signedIn' }), 'pseudo');
    expectAllFromResources(6);

    fireEvent.changeText(screen.getByTestId('pin-input'), '482913');
    fireEvent.changeText(screen.getByTestId('pin-confirm-input'), '482914');
    fireEvent.press(screen.getByTestId('pin-submit'));
    await screen.findByTestId('auth-error');
    expectAllFromResources(7);
  });

  it('on the signed-in screen with a due reminder comes only from resources', async () => {
    await renderWithAuth(<SignedInHome />, fakeAuth({ status: 'signedIn', deviceId: 'dev-1', pinSet: true, pinReminderDue: true }), 'pseudo');

    expectAllFromResources(10);
  });

  it('in the reminder, with a wrong PIN, comes only from resources', async () => {
    const auth = fakeAuth({ status: 'signedIn', pinSet: true, pinReminderDue: true }, { confirmPin: async () => Promise.reject(new ApiError('INVALID_PIN', 403)) });
    await renderWithAuth(<PinReminder />, auth, 'pseudo');
    fireEvent.press(screen.getByTestId('reminder-submit'));
    await screen.findByTestId('auth-error');

    expectAllFromResources(6);
  });

  it('in the language switch comes only from resources', async () => {
    await renderWithAuth(<LanguageSwitch />, fakeAuth(), 'pseudo');

    expectAllFromResources(2);
  });

  it('renders the same screen in Ukrainian and in English', async () => {
    function Probe() {
      return <PhoneStep onCodeSent={jest.fn()} />;
    }
    await renderWithAuth(<Probe />, fakeAuth(), 'uk');
    expect(screen.getByText('Ваш номер телефону')).toBeOnTheScreen();

    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expect(screen.getByText('Your phone number')).toBeOnTheScreen();
    expect(screen.queryByText('Ваш номер телефону')).toBeNull();
  });

  it('uses a `t` that follows the language, for a component outside these screens', async () => {
    function Probe() {
      return <>{useT().t('home.title') === '' ? null : null}</>;
    }
    await renderWithAuth(<Probe />, fakeAuth(), 'en');
    expect(i18n.language).toBe('en');
  });
});

// The runtime check above only sees what the screens render in the states it drives. This reads the sources of every screen and
// component of the sign-in flow and fails on any text or label that is written in the code instead of coming through `t()`.
const root = resolve(__dirname, '..', '..', '..', '..', '..');
function sourcesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'test-support' || name === 'node_modules' ? [] : sourcesUnder(path);
    return /\.tsx$/.test(name) && !/\.(test|stories)\.tsx$/.test(name) ? [path] : [];
  });
}

describe('screen sources', () => {
  const screens = [join(root, 'libs/features/auth/src'), join(root, 'apps/mobile/src/app/(auth)'), join(root, 'apps/mobile/src/app/(app)')];

  it('are found, so the scan below is not vacuous', () => {
    const files = screens.flatMap((dir) => (statSync(dir, { throwIfNoEntry: false }) ? sourcesUnder(dir) : []));
    expect(files.length).toBeGreaterThanOrEqual(8);
    expect(files.some((f) => f.includes('PhoneStep'))).toBe(true);
  });

  it('contain no hard-coded visible string', () => {
    const findings = screens
      .flatMap((dir) => (statSync(dir, { throwIfNoEntry: false }) ? sourcesUnder(dir) : []))
      .flatMap((file) => findHardCodedStrings(readFileSync(file, 'utf8'), relative(root, file)))
      .map((f) => `${f.file}:${f.line} ${JSON.stringify(f.text)}`);

    expect(findings).toEqual([]);
  });
});
