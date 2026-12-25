import { findHardCodedStrings } from './hardcoded-strings';

const find = (source: string) => findHardCodedStrings(source, 'x.tsx').map((f) => f.text);

describe('findHardCodedStrings', () => {
  it('finds text written between JSX tags', () => {
    expect(find(`const a = <Text>Hello there</Text>;`)).toEqual(['Hello there']);
  });

  it('finds a string literal in an expression child', () => {
    expect(find(`const a = <Text>{'Hello'}</Text>;`)).toEqual(['Hello']);
  });

  it('finds literals in user-facing attributes, as a string or in an expression', () => {
    expect(find(`const a = <Input accessibilityLabel="Phone" placeholder={'Number'} />;`)).toEqual(['Phone', 'Number']);
  });

  it('finds a literal title in an options object, as screens set header titles', () => {
    expect(find(`const o = { title: 'Sign in', headerTitle: 'Welcome' };`)).toEqual(['Sign in', 'Welcome']);
  });

  it('finds a text-looking literal in a ternary or logical branch of a child', () => {
    expect(find(`const a = <Text>{ok ? 'Yes' : t('x')}</Text>;`)).toEqual(['Yes']);
  });

  it('does not mistake attributes of JSX nested in an expression for text', () => {
    expect(find(`const a = <View>{ok ? <Stack gap="sm" testID="x"><Text variant="title">{t('a')}</Text></Stack> : null}</View>;`)).toEqual([]);
    expect(find(`const a = <View>{ok ? <Text>Plain words</Text> : null}</View>;`)).toEqual(['Plain words']);
  });

  it('accepts text that comes from t()', () => {
    expect(find(`const a = <Text accessibilityLabel={t('phone.label')}>{t('phone.title')}</Text>;`)).toEqual([]);
  });

  it('accepts identifiers, test ids, route names and punctuation-only text', () => {
    expect(find(`const a = <View testID="phone-screen" role="alert"><Link href="/code">{' '}</Link>{' • '}</View>;`)).toEqual([]);
  });

  it('ignores whitespace between tags', () => {
    expect(find(`const a = (\n  <View>\n    <Text>{t('a')}</Text>\n  </View>\n);`)).toEqual([]);
  });
});
