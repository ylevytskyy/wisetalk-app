// Jest stand-in for `@wisetalk/crypto-native`: the real module registers a TurboModule at import time, which exists only in a
// native binary. Tests that import the crypto barrel (features-auth, the app) map the package here; behaviour under test is
// mocked at a higher seam (overrideAuthService, jest.mock of '@wisetalk/client-crypto'), so any call that reaches this stub
// is a missing mock and fails loudly.
const unmocked = (name) => () => {
  throw new Error(`@wisetalk/crypto-native.${name} is not available under jest; mock '@wisetalk/client-crypto' in the test`);
};

module.exports = {
  Device: { fromKeys: unmocked('Device.fromKeys') },
  generateDevice: unmocked('generateDevice'),
  signPublish: unmocked('signPublish'),
  validateKeyPackage: unmocked('validateKeyPackage'),
  verifyEnvelope: unmocked('verifyEnvelope'),
};
