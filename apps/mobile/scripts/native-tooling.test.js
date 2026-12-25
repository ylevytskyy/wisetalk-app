const { execFileSync } = require('child_process');
const path = require('path');

const MOBILE_ROOT = path.resolve(__dirname, '..');

// Expo's native tooling (expo-modules-autolinking during the Xcode "[Expo] Configure project" phase, and the CocoaPods
// install in `expo run:ios`) spawns processes through @expo/spawn-async, which require()s cross-spawn as a CommonJS
// function. An ESM-only cross-spawn (8.x) resolved there breaks every iOS build with
// "(0 , cross_spawn_1.default) is not a function". Run in a plain Node process: Jest's module loader does not load ESM
// through require(), so it cannot show what Node does.
const PROBE = `
const { createRequire } = require('module');
const fromApp = createRequire(process.argv[1] + '/package.json');
const fromAutolinking = createRequire(fromApp.resolve('expo-modules-autolinking/package.json'));
fromAutolinking('@expo/spawn-async')(process.execPath, ['-e', 'process.stdout.write("ok")'])
  .then((r) => process.stdout.write(r.stdout))
  .catch((e) => { process.stderr.write(String(e && e.message)); process.exit(1); });
`;

describe('native build tooling', () => {
  it('@expo/spawn-async, as expo-modules-autolinking resolves it, can spawn a process', () => {
    const out = execFileSync(process.execPath, ['-e', PROBE, MOBILE_ROOT], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

    expect(out).toBe('ok');
  });
});
