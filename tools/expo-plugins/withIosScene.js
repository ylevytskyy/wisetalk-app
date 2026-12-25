// UIScene adoption for iOS. Re-implemented for M1 from the M0 spike plugin (never imported).
// The Expo SDK 57 bare template predates the iOS 27 SDK rule that apps adopt the UIScene life cycle;
// `ExpoAppSceneDelegate` ships in expo 57 and the template adopts it in SDK 58. This plugin applies
// the SDK 58 template's change (Info.plist manifest, AppDelegate, SceneDelegate) to the SDK 57 template.
// The logic lives in pure functions; the plugin only wires them to Expo mods.
const { withAppDelegate, withInfoPlist } = require('expo/config-plugins');

const SCENE_DELEGATE_CLASS = '@objc(SceneDelegate)\nclass SceneDelegate: ExpoAppSceneDelegate {}\n';

/** Returns a copy of the Info.plist object with the UIScene manifest. */
function setSceneManifest(infoPlist) {
  return {
    ...infoPlist,
    UIApplicationSceneManifest: {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [
          {
            UISceneConfigurationName: 'Default Configuration',
            UISceneDelegateClassName: '$(PRODUCT_MODULE_NAME).SceneDelegate',
          },
        ],
      },
    },
  };
}

const APP_DELEGATE_CLASS = 'class AppDelegate: ExpoAppDelegate {';
const WINDOW_BLOCK = /#if os\(iOS\) \|\| os\(tvOS\)\n\s*window = UIWindow[\s\S]*?#endif\n/;

/**
 * Takes the SDK 57 template AppDelegate.swift source and returns the scene-based version:
 * AppDelegate conforms to ExpoReactNativeFactoryProvider, the window and React Native start move
 * to a SceneDelegate (ExpoAppSceneDelegate) appended to the same file. Idempotent.
 * Throws when an anchor is missing, so a template change fails the prebuild instead of
 * producing an app where AppDelegate and SceneDelegate both create the window.
 */
function adoptSceneDelegate(source) {
  if (source.includes('ExpoAppSceneDelegate')) return source;
  if (!source.includes(APP_DELEGATE_CLASS)) {
    throw new Error(`withIosScene: "${APP_DELEGATE_CLASS}" not found in AppDelegate.swift; the Expo template changed`);
  }
  if (!WINDOW_BLOCK.test(source)) {
    throw new Error('withIosScene: window creation block not found in AppDelegate.swift; the Expo template changed');
  }
  return (
    source
      .replace(APP_DELEGATE_CLASS, 'class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {')
      .replace(WINDOW_BLOCK, '') + `\n${SCENE_DELEGATE_CLASS}`
  );
}

function withIosScene(config) {
  config = withInfoPlist(config, (c) => {
    c.modResults = setSceneManifest(c.modResults);
    return c;
  });
  return withAppDelegate(config, (c) => {
    if (c.modResults.language !== 'swift') {
      throw new Error(`withIosScene: AppDelegate is ${c.modResults.language}, only Swift is supported`);
    }
    c.modResults.contents = adoptSceneDelegate(c.modResults.contents);
    return c;
  });
}

module.exports = withIosScene;
module.exports.setSceneManifest = setSceneManifest;
module.exports.adoptSceneDelegate = adoptSceneDelegate;
