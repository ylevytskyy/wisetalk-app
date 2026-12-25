// What `expo prebuild` output must carry (plan AC-14). Pure: takes file contents, returns failure messages.

/**
 * @param {{infoPlist: string, appDelegate: string, pbxproj: string, gradleProperties: string}} files
 * @returns {string[]} empty when everything is present
 */
function checkPrebuild({ infoPlist, appDelegate, pbxproj, gradleProperties }) {
  const failures = [];
  if (!/<key>UIApplicationSceneManifest<\/key>/.test(infoPlist)) {
    failures.push('ios Info.plist: UIApplicationSceneManifest missing (withIosScene did not apply)');
  }
  if (
    !appDelegate.includes('class SceneDelegate: ExpoAppSceneDelegate') ||
    !appDelegate.includes('ExpoReactNativeFactoryProvider') ||
    appDelegate.includes('UIWindow(frame')
  ) {
    failures.push('ios AppDelegate.swift: SceneDelegate (ExpoAppSceneDelegate) not adopted, or AppDelegate still creates the window');
  }
  if ((pbxproj.match(/ARCHS = arm64;/g) ?? []).length < 2) {
    failures.push('ios project.pbxproj: "ARCHS = arm64;" expected in the Debug and Release app configurations (withArm64 did not apply)');
  }
  const gradleLines = gradleProperties.split('\n').map((line) => line.trim());
  if (!gradleLines.includes('reactNativeArchitectures=arm64-v8a')) {
    failures.push('android gradle.properties: line "reactNativeArchitectures=arm64-v8a" missing or other ABIs listed');
  }
  if (!gradleLines.includes('newArchEnabled=true')) {
    failures.push('android gradle.properties: "newArchEnabled=true" missing (New Architecture)');
  }
  return failures;
}

const CRYPTO_MODULE = '@wisetalk/crypto-native';
const UNIFFI_RUNTIME = 'uniffi-bindgen-react-native';

/**
 * The generated native projects only get the Rust crypto module if autolinking finds it
 * (pod install and Gradle read the same lists). Pure: takes the `react-native-config` output
 * of each platform and returns failure messages.
 * @param {{ios: {dependencies: object}, android: {dependencies: object}}} config
 * @returns {string[]}
 */
function checkAutolinking({ ios, android }) {
  const failures = [];
  if (!ios.dependencies[CRYPTO_MODULE]?.platforms?.ios?.podspecPath) {
    failures.push(`ios autolinking: ${CRYPTO_MODULE} has no podspec (module not linked)`);
  }
  if (!ios.dependencies[UNIFFI_RUNTIME]?.platforms?.ios?.podspecPath) {
    failures.push(`ios autolinking: ${UNIFFI_RUNTIME} pod missing (the crypto podspec depends on it)`);
  }
  if (!android.dependencies[CRYPTO_MODULE]?.platforms?.android?.packageInstance) {
    failures.push(`android autolinking: ${CRYPTO_MODULE} has no package (module not linked)`);
  }
  return failures;
}

const STORAGE_DEPENDENCIES = ['@op-engineering/op-sqlite', 'expo-secure-store', 'expo-crypto'];

/**
 * What the client secret storage needs in the app (M3 S9/S11): SQLCipher switched on for op-sqlite in the app's package.json (Gradle) and the workspace root's (the iOS pod; without it the library opens
 * a plain file and ignores the key; client-store then refuses to store MLS state), op-sqlite linked on both platforms, and the
 * native packages client-store and the random-source polyfill use declared by the app, because autolinking reads the app's
 * dependencies only. Pure.
 * @param {{packageJson: object, rootPackageJson: object, ios: {dependencies: object}, android: {dependencies: object}}} input
 * @returns {string[]}
 */
function checkNativeStorage({ packageJson, rootPackageJson, ios, android }) {
  const failures = [];
  if (packageJson['op-sqlite']?.sqlcipher !== true) {
    failures.push('package.json: "op-sqlite": { "sqlcipher": true } missing (op-sqlite would build without SQLCipher)');
  }
  if (rootPackageJson['op-sqlite']?.sqlcipher !== true) {
    failures.push('workspace root package.json: "op-sqlite": { "sqlcipher": true } missing (under pnpm the iOS pod reads the root file, so iOS would build without SQLCipher)');
  }
  for (const name of STORAGE_DEPENDENCIES) {
    if (packageJson.dependencies?.[name] === undefined) failures.push(`package.json: ${name} is not an app dependency (autolinking would skip it)`);
  }
  if (!ios.dependencies['@op-engineering/op-sqlite']?.platforms?.ios?.podspecPath) failures.push('ios autolinking: @op-engineering/op-sqlite has no podspec (module not linked)');
  if (!android.dependencies['@op-engineering/op-sqlite']?.platforms?.android?.packageInstance) failures.push('android autolinking: @op-engineering/op-sqlite has no package (module not linked)');
  return failures;
}

module.exports = { checkPrebuild, checkAutolinking, checkNativeStorage };
