const { compileModsAsync } = require('expo/config-plugins');

/**
 * Runs a config through Expo's own mod compiler in introspection mode (no file IO)
 * and returns the mod results for ios/android. Mods without an introspection base
 * (xcodeproj, AppDelegate, dangerous) are not run here; their logic is tested as pure functions.
 */
async function introspect(config) {
  const out = await compileModsAsync(config, {
    projectRoot: '/tmp/wisetalk-plugin-test',
    platforms: ['ios', 'android'],
    introspect: true,
  });
  return out._internal.modResults;
}

module.exports = { introspect };
