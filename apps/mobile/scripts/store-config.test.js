const fs = require('fs');
const path = require('path');

const MOBILE_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(MOBILE_ROOT, '..', '..');
const APP_JSON_PATH = path.join(MOBILE_ROOT, 'app.json');
const EAS_JSON_PATH = path.join(MOBILE_ROOT, 'eas.json');
const CHECKLIST_PATH = path.join(REPO_ROOT, 'docs', 'release', 'store-submission-checklist.md');

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function readPngDimensions(filePath) {
  const bytes = fs.readFileSync(filePath);
  if (bytes.length < 24) {
    throw new Error(`PNG too small (${bytes.length} bytes): ${filePath}`);
  }
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      throw new Error(`Invalid PNG signature in ${filePath}`);
    }
  }
  const chunkType = bytes.subarray(12, 16).toString('ascii');
  if (chunkType !== 'IHDR') {
    throw new Error(`Expected IHDR chunk in ${filePath}, got ${chunkType}`);
  }
  return {
    width: bytes.readUInt32BE(16),
    height: bytes.readUInt32BE(20),
    size: bytes.length,
  };
}

describe('Mobile store configuration (app.json)', () => {
  let appJson;
  let expo;

  beforeEach(() => {
    appJson = JSON.parse(fs.readFileSync(APP_JSON_PATH, 'utf8'));
    expo = appJson.expo;
  });

  it('defines valid semver 1.0.0 and positive buildNumber / versionCode', () => {
    expect(expo.version).toBe('1.0.0');
    expect(expo.version).toMatch(/^\d+\.\d+\.\d+$/);

    expect(expo.ios.bundleIdentifier).toBe('app.wisetalk.mobile');
    expect(expo.ios.supportsTablet).toBe(true);
    expect(expo.ios.buildNumber).toMatch(/^[1-9]\d*$/);

    expect(expo.android.package).toBe('app.wisetalk.mobile');
    expect(Number.isInteger(expo.android.versionCode)).toBe(true);
    expect(expo.android.versionCode).toBeGreaterThanOrEqual(1);
  });

  it('configures iOS infoPlist encryption flag, usage descriptions, and background modes', () => {
    const { infoPlist } = expo.ios;
    expect(infoPlist).toBeDefined();
    expect(infoPlist.ITSAppUsesNonExemptEncryption).toBe(true);

    for (const key of [
      'NSCameraUsageDescription',
      'NSMicrophoneUsageDescription',
      'NSContactsUsageDescription',
      'NSPhotoLibraryUsageDescription',
    ]) {
      expect(typeof infoPlist[key]).toBe('string');
      expect(infoPlist[key].trim().length).toBeGreaterThan(10);
    }

    expect(infoPlist.UIBackgroundModes).toEqual(
      expect.arrayContaining(['voip', 'remote-notification', 'audio']),
    );
  });

  it('declares iOS privacyManifests with tracking disabled, required API reasons, and collected data types', () => {
    const manifests = expo.ios.privacyManifests;
    expect(manifests).toBeDefined();
    expect(manifests.NSPrivacyTracking).toBe(false);
    expect(manifests.NSPrivacyTrackingDomains).toEqual([]);

    const apiTypes = manifests.NSPrivacyAccessedAPITypes;
    expect(Array.isArray(apiTypes)).toBe(true);
    const reasonByCategory = new Map(
      apiTypes.map((entry) => [
        entry.NSPrivacyAccessedAPIType,
        entry.NSPrivacyAccessedAPITypeReasons,
      ]),
    );
    expect(reasonByCategory.get('NSPrivacyAccessedAPICategoryUserDefaults')).toContain('CA92.1');
    expect(reasonByCategory.get('NSPrivacyAccessedAPICategoryFileTimestamp')).toContain('C617.1');
    expect(reasonByCategory.get('NSPrivacyAccessedAPICategorySystemBootTime')).toContain('35F9.1');
    expect(reasonByCategory.get('NSPrivacyAccessedAPICategoryDiskSpace')).toContain('E174.1');

    const collected = manifests.NSPrivacyCollectedDataTypes;
    expect(Array.isArray(collected)).toBe(true);
    const collectedByType = new Map(
      collected.map((entry) => [entry.NSPrivacyCollectedDataType, entry]),
    );
    for (const dataType of [
      'NSPrivacyCollectedDataTypePhoneNumber',
      'NSPrivacyCollectedDataTypeDeviceID',
      'NSPrivacyCollectedDataTypeCrashData',
    ]) {
      const entry = collectedByType.get(dataType);
      expect(entry).toBeDefined();
      expect(entry.NSPrivacyCollectedDataTypeTracking).toBe(false);
      expect(typeof entry.NSPrivacyCollectedDataTypeLinked).toBe('boolean');
      expect(Array.isArray(entry.NSPrivacyCollectedDataTypePurposes)).toBe(true);
      expect(entry.NSPrivacyCollectedDataTypePurposes.length).toBeGreaterThan(0);
    }
  });

  it('declares Android adaptiveIcon, explicit permissions, and blockedPermissions', () => {
    expect(expo.android.adaptiveIcon).toEqual({
      foregroundImage: './assets/adaptive-icon.png',
      backgroundColor: '#0B1220',
    });

    const requiredPermissions = [
      'CAMERA',
      'RECORD_AUDIO',
      'READ_CONTACTS',
      'POST_NOTIFICATIONS',
      'USE_FULL_SCREEN_INTENT',
      'MANAGE_OWN_CALLS',
      'FOREGROUND_SERVICE',
      'FOREGROUND_SERVICE_MICROPHONE',
      'FOREGROUND_SERVICE_CAMERA',
      'FOREGROUND_SERVICE_PHONE_CALL',
      'BLUETOOTH_CONNECT',
      'VIBRATE',
      'WAKE_LOCK',
    ];
    for (const perm of requiredPermissions) {
      expect(expo.android.permissions).toContain(perm);
    }

    const requiredBlocked = [
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.WRITE_EXTERNAL_STORAGE',
      'android.permission.ACCESS_FINE_LOCATION',
      'android.permission.ACCESS_COARSE_LOCATION',
    ];
    for (const perm of requiredBlocked) {
      expect(expo.android.blockedPermissions).toContain(perm);
    }
  });

  it('references valid non-empty PNG assets with expected dimensions', () => {
    expect(expo.icon).toBe('./assets/icon.png');
    expect(expo.splash).toEqual({
      image: './assets/splash-icon.png',
      resizeMode: 'contain',
      backgroundColor: '#0B1220',
    });
    expect(expo.web).toEqual({
      bundler: 'metro',
      output: 'single',
      favicon: './assets/favicon.png',
    });

    const expectedAssets = [
      { relPath: expo.icon, width: 1024, height: 1024 },
      { relPath: expo.android.adaptiveIcon.foregroundImage, width: 1024, height: 1024 },
      { relPath: expo.splash.image, width: 1024, height: 1024 },
      { relPath: expo.web.favicon, width: 48, height: 48 },
    ];

    for (const { relPath, width, height } of expectedAssets) {
      const fullPath = path.resolve(MOBILE_ROOT, relPath);
      expect(fs.existsSync(fullPath)).toBe(true);
      const dims = readPngDimensions(fullPath);
      expect(dims.size).toBeGreaterThan(0);
      expect(dims.width).toBe(width);
      expect(dims.height).toBe(height);
    }
  });
});

describe('EAS Build & Submit configuration (eas.json)', () => {
  it('defines cli, build profiles, and a secret-free submit.production skeleton', () => {
    expect(fs.existsSync(EAS_JSON_PATH)).toBe(true);
    const raw = fs.readFileSync(EAS_JSON_PATH, 'utf8');
    const eas = JSON.parse(raw);

    expect(typeof eas.cli.version).toBe('string');
    expect(eas.cli.appVersionSource).toBe('local');

    expect(eas.build.development).toBeDefined();
    expect(eas.build.preview).toBeDefined();
    expect(eas.build.production).toBeDefined();
    expect(eas.build.production.autoIncrement).toBe(true);

    expect(eas.submit).toBeDefined();
    expect(eas.submit.production).toBeDefined();
    expect(eas.submit.production.ios).toBeDefined();
    expect(eas.submit.production.android).toBeDefined();

    // Ensure no real credentials or private keys are committed.
    expect(raw).not.toMatch(/BEGIN [A-Z ]*PRIVATE KEY/);
    expect(raw).not.toMatch(/AIza[0-9A-Za-z_-]{20,}/);
    expect(raw).not.toMatch(/@[a-z0-9.-]+\.[a-z]{2,}/i);
    expect(eas.submit.production.ios.appleId).toBeUndefined();
    expect(eas.submit.production.ios.ascAppId).toBeUndefined();
    expect(eas.submit.production.ios.appleTeamId).toBeUndefined();
    expect(eas.submit.production.android.serviceAccountKeyPath).toBeUndefined();
  });
});

describe('Store submission checklist', () => {
  it('exists and covers EN/UK metadata, privacy, encryption export, Ukraine notice, and device QA', () => {
    expect(fs.existsSync(CHECKLIST_PATH)).toBe(true);
    const content = fs.readFileSync(CHECKLIST_PATH, 'utf8');
    expect(content).toMatch(/App Store/);
    expect(content).toMatch(/Google Play/);
    expect(content).toMatch(/Data Safety|Privacy Nutrition/i);
    expect(content).toMatch(/EAR|ITSAppUsesNonExemptEncryption/);
    expect(content).toMatch(/2297-VI/);
    expect(content).toMatch(/CallKit|Telecom/);
  });
});
