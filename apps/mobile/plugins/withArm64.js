// arm64-only native builds. Re-implemented for M1 from the M0 spike plugin (never imported):
// the Rust crypto core builds for aarch64 targets only, so Android builds arm64-v8a and iOS ARCHS=arm64.
// The logic lives in small functions over plain data; the plugin only wires them to Expo mods.
const { withGradleProperties, withXcodeProject } = require('expo/config-plugins');

const ANDROID_ARCH = 'arm64-v8a';
const IOS_ARCH = 'arm64';
const GRADLE_KEY = 'reactNativeArchitectures';

/**
 * Returns a copy of the gradle.properties item list with `key` set to `value`.
 * Replaces an existing property, appends otherwise; comments and other items stay.
 */
function setGradleProperty(items, key, value) {
  const next = items.map((item) => ({ ...item }));
  const existing = next.find((item) => item.type === 'property' && item.key === key);
  if (existing) existing.value = value;
  else next.push({ type: 'property', key, value });
  return next;
}

/**
 * Sets ARCHS on every app-target build configuration of a parsed pbxproj
 * (the ones that declare PRODUCT_NAME; the project-level configurations stay untouched).
 * Mutates in place, because the section is the xcode library's live object.
 * Returns the number of configurations changed; throws on 0 so a template change
 * can never turn this plugin into a silent no-op.
 */
function setIosArchs(buildConfigurationSection, arch) {
  let changed = 0;
  for (const entry of Object.values(buildConfigurationSection)) {
    const settings = entry && typeof entry === 'object' ? entry.buildSettings : undefined;
    if (settings && settings.PRODUCT_NAME) {
      settings.ARCHS = arch;
      changed += 1;
    }
  }
  if (changed === 0) {
    throw new Error('withArm64: no iOS build configuration with PRODUCT_NAME found; the Expo template changed');
  }
  return changed;
}

function withArm64(config) {
  config = withGradleProperties(config, (c) => {
    c.modResults = setGradleProperty(c.modResults, GRADLE_KEY, ANDROID_ARCH);
    return c;
  });
  return withXcodeProject(config, (c) => {
    setIosArchs(c.modResults.pbxXCBuildConfigurationSection(), IOS_ARCH);
    return c;
  });
}

module.exports = withArm64;
module.exports.setGradleProperty = setGradleProperty;
module.exports.setIosArchs = setIosArchs;
