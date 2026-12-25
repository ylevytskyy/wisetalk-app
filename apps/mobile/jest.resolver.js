// Reanimated and Worklets need their JS (non-.native) runtime under jest, which is what the worklets resolver arranges. That
// resolver also matches any path that merely contains "react-native-worklets" (pnpm puts peer names into folder names), which
// wrongly hits expo-modules-core, so it is applied only to requests made from inside those two packages.
const workletsResolver = require('react-native-worklets/jest/resolver');

const PACKAGES = /[\\/]node_modules[\\/]react-native-(worklets|reanimated)([\\/]|$)/;

/** @type {import('jest-resolve').SyncResolver} */
module.exports = (request, options) => {
  if (PACKAGES.test(options.basedir) || /^react-native-(worklets|reanimated)/.test(request)) return workletsResolver(request, options);
  return options.defaultResolver(request, options);
};
