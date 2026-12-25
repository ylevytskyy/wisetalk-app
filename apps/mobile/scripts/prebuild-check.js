#!/usr/bin/env node
// AC-14: run a clean `expo prebuild` on a temp copy of the app and check the generated native projects.
// No pod install, no native build. Usage (from apps/mobile): node scripts/prebuild-check.js [--keep]
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { checkPrebuild, checkAutolinking, checkNativeStorage } = require('./prebuild-assertions');

const appRoot = path.resolve(__dirname, '..');
const keep = process.argv.includes('--keep');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wisetalk-prebuild-'));
const copy = path.join(tmp, 'app');
const SKIP = new Set(['node_modules', 'ios', 'android', '.expo', 'dist']);

let exitCode = 2;
try {
  fs.cpSync(appRoot, copy, { recursive: true, filter: (src) => !SKIP.has(path.basename(src)) });
  fs.symlinkSync(path.join(appRoot, 'node_modules'), path.join(copy, 'node_modules'));

  const expo = path.join(appRoot, 'node_modules', '.bin', 'expo');
  const run = spawnSync(expo, ['prebuild', '--clean', '--no-install', '--platform', 'all'], {
    cwd: copy,
    stdio: 'inherit',
    env: { ...process.env, CI: '1', EXPO_NO_TELEMETRY: '1' },
  });
  if (run.status !== 0) throw new Error(`expo prebuild exited ${run.status}`);

  const iosApp = fs.readdirSync(path.join(copy, 'ios')).find((name) => fs.existsSync(path.join(copy, 'ios', name, 'AppDelegate.swift')));
  const xcodeproj = fs.readdirSync(path.join(copy, 'ios')).find((name) => name.endsWith('.xcodeproj'));
  if (!iosApp || !xcodeproj) throw new Error('prebuild produced no ios app directory or .xcodeproj');
  const read = (...p) => fs.readFileSync(path.join(copy, ...p), 'utf8');
  const failures = checkPrebuild({
    infoPlist: read('ios', iosApp, 'Info.plist'),
    appDelegate: read('ios', iosApp, 'AppDelegate.swift'),
    pbxproj: read('ios', xcodeproj, 'project.pbxproj'),
    gradleProperties: read('android', 'gradle.properties'),
  });
  // Autolinking (what pod install and Gradle read) must find the Rust crypto module on both platforms.
  const linkConfig = (platform) => {
    const out = spawnSync(path.join(appRoot, 'node_modules', '.bin', 'expo-modules-autolinking'), ['react-native-config', '--platform', platform, '--json'], {
      cwd: copy,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    if (out.status !== 0) throw new Error(`expo-modules-autolinking react-native-config --platform ${platform} exited ${out.status}: ${out.stderr}`);
    return JSON.parse(out.stdout);
  };
  const ios = linkConfig('ios');
  const android = linkConfig('android');
  failures.push(...checkAutolinking({ ios, android }));
  failures.push(...checkNativeStorage({ packageJson: JSON.parse(read('package.json')), rootPackageJson: JSON.parse(fs.readFileSync(path.join(appRoot, '..', '..', 'package.json'), 'utf8')), ios, android }));
  if (failures.length > 0) {
    for (const f of failures) console.error(`prebuild-check: FAIL ${f}`);
    exitCode = 1;
  } else {
    console.log('prebuild-check: OK (UIScene adopted, ARCHS = arm64, reactNativeArchitectures=arm64-v8a, newArchEnabled=true, crypto module autolinked on iOS and Android, SQLCipher on for op-sqlite)');
    exitCode = 0;
  }
} catch (error) {
  console.error(`prebuild-check: could not run: ${error.message}`);
  exitCode = 2;
} finally {
  if (keep) console.log(`prebuild-check: kept ${tmp}`);
  else fs.rmSync(tmp, { recursive: true, force: true });
}
process.exit(exitCode);
