const fs = require('fs');
const path = require('path');
const plist = require('@expo/plist').default;
const withIosScene = require('../withIosScene');
const { introspect } = require('./helpers');

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');

describe('withIosScene (Info.plist)', () => {
  it('adds the same UIApplicationSceneManifest as the Expo SDK 58 template', async () => {
    const expected = plist.parse(fixture('reference-58.0.12.Info.plist')).UIApplicationSceneManifest;
    expect(expected).toBeDefined();

    const results = await introspect(withIosScene({ name: 'base', slug: 'base' }));

    expect(results.ios.infoPlist.UIApplicationSceneManifest).toEqual(expected);
  });
});

const { adoptSceneDelegate } = withIosScene;

describe('adoptSceneDelegate (AppDelegate.swift)', () => {
  const template57 = fixture('template-57.0.28.AppDelegate.swift');
  const reference58 = fixture('reference-58.0.12.AppDelegate.swift');
  const classLine = (source) => source.split('\n').find((line) => line.startsWith('class AppDelegate'));

  it('declares the same AppDelegate conformance as the Expo SDK 58 template', () => {
    expect(classLine(adoptSceneDelegate(template57))).toBe(classLine(reference58));
  });

  it('moves window creation and React Native start out of AppDelegate', () => {
    expect(template57).toContain('UIWindow(frame');
    expect(template57).toContain('startReactNative');

    const out = adoptSceneDelegate(template57);

    expect(out).not.toContain('UIWindow(frame');
    expect(out).not.toContain('startReactNative');
  });

  it('keeps the factory setup, the super call and the Linking overrides', () => {
    const out = adoptSceneDelegate(template57);

    expect(out).toContain('reactNativeFactory = factory');
    expect(out).toContain('return super.application(application, didFinishLaunchingWithOptions: launchOptions)');
    expect(out).toContain('RCTLinkingManager.application(app, open: url, options: options)');
  });

  it('adds the SceneDelegate declared exactly as in the Expo SDK 58 template', () => {
    const ref = fixture('reference-58.0.12.SceneDelegate.swift');
    const declaration = ref.slice(ref.indexOf('@objc(SceneDelegate)')).split('{')[0] + '{';

    expect(adoptSceneDelegate(template57)).toContain(declaration);
  });

  it('is idempotent', () => {
    const once = adoptSceneDelegate(template57);

    expect(adoptSceneDelegate(once)).toBe(once);
  });

  it('throws when the template no longer has the expected AppDelegate class line', () => {
    expect(() => adoptSceneDelegate('class Other {}')).toThrow(/AppDelegate/);
  });

  it('throws when the window block is missing, instead of leaving two owners of the window', () => {
    const noWindow = template57.replace(/#if os\(iOS\) \|\| os\(tvOS\)\n[\s\S]*?#endif\n/, '');

    expect(() => adoptSceneDelegate(noWindow)).toThrow(/window/);
  });
});
