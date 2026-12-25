const fs = require('fs');
const path = require('path');
const xcode = require('xcode');
const plist = require('@expo/plist').default;
const { checkPrebuild } = require('./prebuild-assertions');
const { setSceneManifest, adoptSceneDelegate } = require('@wisetalk/expo-plugins/withIosScene');
const { setIosArchs } = require('../plugins/withArm64');

const fixtures = path.join(__dirname, '..', 'plugins', '__tests__', 'fixtures');
const read = (name) => fs.readFileSync(path.join(fixtures, name), 'utf8');

// What `expo prebuild` writes on the SDK 57 template when none of our plugins ran.
const raw = () => ({
  infoPlist: plist.build({ CFBundleName: '$(PRODUCT_NAME)' }),
  appDelegate: read('template-57.0.28.AppDelegate.swift'),
  pbxproj: read('template-57.0.28.project.pbxproj'),
  gradleProperties: read('template-57.0.28.gradle.properties'),
});

// The same files after our plugins ran.
const patched = () => {
  const project = xcode.project(path.join(fixtures, 'template-57.0.28.project.pbxproj'));
  project.parseSync();
  setIosArchs(project.pbxXCBuildConfigurationSection(), 'arm64');
  return {
    infoPlist: plist.build(setSceneManifest({ CFBundleName: '$(PRODUCT_NAME)' })),
    appDelegate: adoptSceneDelegate(read('template-57.0.28.AppDelegate.swift')),
    pbxproj: project.writeSync(),
    gradleProperties: read('template-57.0.28.gradle.properties').replace(
      /^reactNativeArchitectures=.*$/m,
      'reactNativeArchitectures=arm64-v8a',
    ),
  };
};

describe('checkPrebuild', () => {
  it('reports each of the four requirements missing from an unpatched template', () => {
    const failures = checkPrebuild(raw());

    expect(failures).toHaveLength(4);
    expect(failures.join('\n')).toMatch(/UIApplicationSceneManifest/);
    expect(failures.join('\n')).toMatch(/SceneDelegate/);
    expect(failures.join('\n')).toMatch(/ARCHS = arm64/);
    expect(failures.join('\n')).toMatch(/reactNativeArchitectures=arm64-v8a/);
  });

  it('passes on a template the plugins have patched', () => {
    expect(checkPrebuild(patched())).toEqual([]);
  });

  it('fails when the architecture list still names other ABIs', () => {
    const files = patched();
    files.gradleProperties = files.gradleProperties.replace('arm64-v8a', 'arm64-v8a,x86_64');

    expect(checkPrebuild(files)).toHaveLength(1);
  });

  it('fails when the window is still created in AppDelegate next to the SceneDelegate', () => {
    const files = patched();
    files.appDelegate += '\n  window = UIWindow(frame: UIScreen.main.bounds)\n';

    expect(checkPrebuild(files)).toHaveLength(1);
  });

  it('requires the New Architecture flag', () => {
    const files = patched();
    files.gradleProperties = files.gradleProperties.replace('newArchEnabled=true', 'newArchEnabled=false');

    expect(checkPrebuild(files)).toHaveLength(1);
  });
});

describe('checkAutolinking', () => {
  const { checkAutolinking } = require('./prebuild-assertions');
  const linked = {
    ios: {
      dependencies: {
        '@wisetalk/crypto-native': { platforms: { ios: { podspecPath: '/m/CryptoNative.podspec' } } },
        'uniffi-bindgen-react-native': { platforms: { ios: { podspecPath: '/u/uniffi-bindgen-react-native.podspec' } } },
      },
    },
    android: {
      dependencies: {
        '@wisetalk/crypto-native': { platforms: { android: { packageInstance: 'new CryptoNativePackage()' } } },
      },
    },
  };

  it('passes when the crypto module links on both platforms and the uniffi runtime pod is present', () => {
    expect(checkAutolinking(linked)).toEqual([]);
  });

  it('reports the module missing on each platform', () => {
    const failures = checkAutolinking({ ios: { dependencies: {} }, android: { dependencies: {} } });
    expect(failures).toHaveLength(3);
    expect(failures.join('\n')).toMatch(/ios.*@wisetalk\/crypto-native/);
    expect(failures.join('\n')).toMatch(/android.*@wisetalk\/crypto-native/);
    expect(failures.join('\n')).toMatch(/uniffi-bindgen-react-native/);
  });

  it('reports the uniffi runtime pod missing even when the module itself links', () => {
    const failures = checkAutolinking({ ...linked, ios: { dependencies: { '@wisetalk/crypto-native': linked.ios.dependencies['@wisetalk/crypto-native'] } } });
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/uniffi-bindgen-react-native/);
  });

  it('reports a module that resolved but has no platform entry', () => {
    const failures = checkAutolinking({
      ...linked,
      android: { dependencies: { '@wisetalk/crypto-native': { platforms: { android: null } } } },
    });
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/android/);
  });
});

describe('checkNativeStorage', () => {
  const { checkNativeStorage } = require('./prebuild-assertions');
  const packageJson = {
    dependencies: { '@op-engineering/op-sqlite': '18.2.5', 'expo-secure-store': '~57.0.4', 'expo-crypto': '~57.0.3' },
    'op-sqlite': { sqlcipher: true },
  };
  // Under pnpm the iOS podspec of op-sqlite walks up from node_modules/.pnpm/... and reads the WORKSPACE ROOT package.json (seen in
  // `pod install`: "[OP-SQLITE] Configuration found at <root>/package.json"); Gradle reads the app's.
  const rootPackageJson = { 'op-sqlite': { sqlcipher: true } };
  const linked = {
    ios: { dependencies: { '@op-engineering/op-sqlite': { platforms: { ios: { podspecPath: '/o/op-sqlite.podspec' } } } } },
    android: { dependencies: { '@op-engineering/op-sqlite': { platforms: { android: { packageInstance: 'new OPSQLitePackage()' } } } } },
  };

  it('passes when SQLCipher is on, op-sqlite links on both platforms and the Expo modules are app dependencies', () => {
    expect(checkNativeStorage({ packageJson, rootPackageJson, ...linked })).toEqual([]);
  });

  it('fails without the SQLCipher flag: op-sqlite would then open a plain file and ignore the key', () => {
    const failures = checkNativeStorage({ packageJson: { ...packageJson, 'op-sqlite': {} }, rootPackageJson, ...linked });
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/sqlcipher/i);
  });

  it('fails when the workspace root package.json lacks the flag: the iOS pod reads that one and would build without SQLCipher', () => {
    const failures = checkNativeStorage({ packageJson, rootPackageJson: {}, ...linked });
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/root.*sqlcipher|sqlcipher.*root/i);
  });

  it('fails when op-sqlite is not linked on a platform', () => {
    const failures = checkNativeStorage({ packageJson, rootPackageJson, ios: { dependencies: {} }, android: linked.android });
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/ios.*op-sqlite/);
  });

  it.each(['expo-secure-store', 'expo-crypto', '@op-engineering/op-sqlite'])('fails when %s is not an app dependency (autolinking only looks at the app)', (name) => {
    const { [name]: _gone, ...rest } = packageJson.dependencies;
    const failures = checkNativeStorage({ packageJson: { ...packageJson, dependencies: rest }, rootPackageJson, ...linked });
    expect(failures.join('\n')).toContain(name);
  });
});
