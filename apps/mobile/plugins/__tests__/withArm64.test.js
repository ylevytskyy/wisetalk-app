const withArm64 = require('../withArm64');
const { introspect } = require('./helpers');

describe('withArm64 (Android)', () => {
  it('sets reactNativeArchitectures=arm64-v8a on a base config', async () => {
    const results = await introspect(withArm64({ name: 'base', slug: 'base' }));

    expect(results.android.gradleProperties).toContainEqual({
      type: 'property',
      key: 'reactNativeArchitectures',
      value: 'arm64-v8a',
    });
  });
});

const fs = require('fs');
const path = require('path');
const xcode = require('xcode');
const { setGradleProperty, setIosArchs } = withArm64;

const fixture = (name) => path.join(__dirname, 'fixtures', name);

describe('setGradleProperty', () => {
  it('replaces the template architecture list in place and keeps every other property', () => {
    const template = fs.readFileSync(fixture('template-57.0.28.gradle.properties'), 'utf8');
    const items = template
      .split('\n')
      .filter((line) => /^[A-Za-z.]+=/.test(line))
      .map((line) => ({ type: 'property', key: line.split('=')[0], value: line.slice(line.indexOf('=') + 1) }));
    expect(items.find((i) => i.key === 'reactNativeArchitectures').value).toBe('armeabi-v7a,arm64-v8a,x86,x86_64');

    const next = setGradleProperty(items, 'reactNativeArchitectures', 'arm64-v8a');

    expect(next.filter((i) => i.key === 'reactNativeArchitectures')).toEqual([
      { type: 'property', key: 'reactNativeArchitectures', value: 'arm64-v8a' },
    ]);
    expect(next).toHaveLength(items.length);
    expect(next.find((i) => i.key === 'newArchEnabled').value).toBe('true');
  });

  it('does not mutate its input', () => {
    const items = [{ type: 'property', key: 'reactNativeArchitectures', value: 'x86' }];
    setGradleProperty(items, 'reactNativeArchitectures', 'arm64-v8a');
    expect(items[0].value).toBe('x86');
  });
});

describe('setIosArchs', () => {
  const parse = () => {
    const project = xcode.project(fixture('template-57.0.28.project.pbxproj'));
    project.parseSync();
    return project;
  };

  it('sets ARCHS=arm64 on the app target configurations of the real template and on nothing else', () => {
    const section = parse().pbxXCBuildConfigurationSection();
    const configs = Object.values(section).filter((c) => typeof c === 'object');
    const appConfigs = configs.filter((c) => c.buildSettings.PRODUCT_NAME);
    const otherConfigs = configs.filter((c) => !c.buildSettings.PRODUCT_NAME);
    expect(appConfigs).toHaveLength(2); // Debug + Release
    expect(otherConfigs.length).toBeGreaterThan(0);

    const changed = setIosArchs(section, 'arm64');

    expect(changed).toBe(2);
    expect(appConfigs.map((c) => c.buildSettings.ARCHS)).toEqual(['arm64', 'arm64']);
    expect(otherConfigs.some((c) => 'ARCHS' in c.buildSettings)).toBe(false);
  });

  it('throws instead of silently doing nothing when no app target is found', () => {
    expect(() => setIosArchs({ A: { buildSettings: { SDKROOT: 'iphoneos' } } }, 'arm64')).toThrow(/template changed/);
  });
});
