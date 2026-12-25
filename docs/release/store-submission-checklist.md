# WiseTalk Mobile Store Submission Checklist (v1.0.0)

Target platforms: **Apple App Store** (`app.wisetalk.mobile`) and **Google Play** (`app.wisetalk.mobile`).
Build & submission config: `apps/mobile/app.json`, `apps/mobile/eas.json`.

> **Secrets policy:** Never commit Apple IDs, App Store Connect App IDs, Team IDs, `.p8` keys, or Google Play service-account JSON files into `eas.json` or the repository. Supply them via EAS Secrets / CI environment variables (`EXPO_TOKEN`, `ASC_API_KEY_*`, `GOOGLE_SERVICE_ACCOUNT_KEY`) at release time.

---

## 1. Store Listing Metadata (EN / UK)

### English (`en-US` / `en-GB`)
- **App Name:** WiseTalk
- **Subtitle (iOS, <= 30 chars):** Private E2EE Chats & Calls
- **Short Description (Play, <= 80 chars):** End-to-end encrypted messaging, group chats, and voice/video calls.
- **Full Description (draft):**
  WiseTalk is a private messenger built with end-to-end encryption (MLS for 1:1 and group chats, LiveKit E2EE for voice and video calls). Your messages, media attachments, and calls are encrypted on your device before leaving it.
  - End-to-end encrypted 1:1 and group messaging (MLS)
  - Encrypted voice and video calls (1:1 and group)
  - Multi-device linking via QR code
  - Minimal metadata retention, zero ad tracking
- **Category:** Social Networking (iOS) / Communication (Google Play)
- **Age Rating:** 12+ (iOS) / Teen (Google Play — user-generated communications)
- **Support URL / Privacy Policy URL:** Must be live HTTPS pages before submission (hosted on `wisetalk.wiseland.dev`).

### Ukrainian (`uk`)
- **Назва застосунку:** WiseTalk
- **Підзаголовок (iOS, <= 30 символів):** Зашифровані чати та дзвінки
- **Короткий опис (Play, <= 80 символів):** Наскрізно зашифровані чати, групи та голосові/відеодзвінки.
- **Повний опис (чернетка):**
  WiseTalk — приватний месенджер із наскрізним шифруванням (MLS для особистих і групових чатів, LiveKit E2EE для голосових і відеодзвінків). Ваші повідомлення, медіафайли та дзвінки шифруються на пристрої перед відправленням.
  - Наскрізно зашифровані особисті та групові чати (MLS)
  - Зашифровані аудіо- та відеодзвінки (1:1 та групові)
  - Підключення додаткових пристроїв за QR-кодом
  - Мінімальне зберігання метаданих, без рекламного трекінгу

### Visual Assets Verification
- [ ] App Icon (`1024x1024` PNG, no alpha on iOS App Store upload — `apps/mobile/assets/icon.png`)
- [ ] Android Adaptive Icon (`1024x1024` foreground PNG — `apps/mobile/assets/adaptive-icon.png` on `#0B1220`)
- [ ] Splash Icon (`1024x1024` PNG — `apps/mobile/assets/splash-icon.png`)
- [ ] Store screenshots prepared in EN and UK:
  - [ ] iOS 6.9" (iPhone 16 Pro Max) and 6.5" (iPhone 14 Plus)
  - [ ] iPad Pro 13" (`supportsTablet: true`)
  - [ ] Android Phone + Feature Graphic (`1024x500`)

---

## 2. Privacy & Data Safety Declarations

### Apple App Store — Privacy Nutrition Labels & `PrivacyInfo.xcprivacy`
Configured in `apps/mobile/app.json` (`expo.ios.privacyManifests`):
- **Tracking (`NSPrivacyTracking`):** `false` (`NSPrivacyTrackingDomains: []`)
- **Required Reason APIs (`NSPrivacyAccessedAPITypes`):**
  - `NSPrivacyAccessedAPICategoryUserDefaults` — `CA92.1`
  - `NSPrivacyAccessedAPICategoryFileTimestamp` — `C617.1`
  - `NSPrivacyAccessedAPICategorySystemBootTime` — `35F9.1`
  - `NSPrivacyAccessedAPICategoryDiskSpace` — `E174.1`
- **Collected Data (`NSPrivacyCollectedDataTypes`):**
  - **Phone Number** (`NSPrivacyCollectedDataTypePhoneNumber`): Linked to user (`true`), Not used for tracking (`false`), Purpose: App Functionality (account registration & OTP verification).
  - **Device ID / Push Token** (`NSPrivacyCollectedDataTypeDeviceID`): Linked to user (`true`), Not used for tracking (`false`), Purpose: App Functionality (APNs/VoIP push delivery & multi-device management).
  - **Crash Data** (`NSPrivacyCollectedDataTypeCrashData`): Not linked to user (`false`), Not used for tracking (`false`), Purpose: App Functionality (stability diagnostics).
- **Not Collected:** Message contents, media payloads, call audio/video (all E2EE — unreadable by servers), precise/coarse location, advertising identifiers.

### Google Play — Data Safety Form
- [ ] Declare encryption in transit (TLS 1.3 + E2EE MLS/LiveKit) and account deletion flow (in-app + web URL).
- [ ] Data collected: Phone number (Account management / App functionality), Device or other IDs / FCM token (App functionality), Crash logs (App functionality).
- [ ] Data shared with third parties: None (SMS OTP provider acts solely as a data processor for verification).
- [ ] Declare `USE_FULL_SCREEN_INTENT` justification (incoming VoIP call UI on locked screen) and `FOREGROUND_SERVICE_PHONE_CALL` / `FOREGROUND_SERVICE_MICROPHONE` / `FOREGROUND_SERVICE_CAMERA` justifications with a short screen-recording video for Play review.
- [ ] Confirm blocked permissions (`READ_EXTERNAL_STORAGE`, `WRITE_EXTERNAL_STORAGE`, `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`) are absent from the merged release APK/AAB manifest.

---

## 3. Encryption Export Compliance (US EAR & Apple)

`apps/mobile/app.json` sets `expo.ios.infoPlist.ITSAppUsesNonExemptEncryption: true` because WiseTalk ships custom/non-exempt end-to-end encryption:
- **Messaging:** OpenMLS (RFC 9420 — X25519 / Ed25519 / AES-GCM / ChaCha20-Poly1305) compiled into `@wisetalk/crypto-native`.
- **Voice/Video Calls:** LiveKit E2EE (WebRTC Insertable Streams / SFrame AES-GCM).
- **Local Storage:** SQLCipher via `@op-engineering/op-sqlite`.

Pre-submission actions:
- [ ] File US BIS **ERN / Mass Market Encryption Self-Classification** (or confirm exemption under EAR 740.17(b)(1) / 5D002 publicly available open-source notification to BIS + NSA ENC Encryption Request Coordinator).
- [ ] Upload the BIS self-classification / compliance documentation in **App Store Connect → App Information → Export Compliance** before promoting the first production build.
- [ ] France encryption declaration (ANSSI) if distributing on the French App Store.

---

## 4. Regional Legal & Privacy Notice (Ukraine)

- [ ] **Ukraine Law No. 2297-VI ("On Personal Data Protection"):** Ensure the published Privacy Policy (EN and UK) and in-app onboarding notice clearly state:
  - Identity and contact details of the personal data controller.
  - Exact scope of personal data processed (phone number, push tokens, minimal connection metadata; message/call contents are end-to-end encrypted).
  - Purpose and legal basis of processing, retention periods, and cross-border transfer disclosures (OKE/AWS hosting regions).
  - User rights under Art. 8 of Law No. 2297-VI (access, rectification, deletion/account erasure, withdrawal of consent, right to lodge a complaint with the Ukrainian Parliament Commissioner for Human Rights).

---

## 5. Physical-Device Release QA Checklist

Run on physical iOS (TestFlight) and Android (Internal Testing track) devices against the staging/production backend before promoting to public release:

### Push Notifications & Background Delivery
- [ ] **iOS APNs (Alert + VoIP):** App receives encrypted message notification when backgrounded and when force-killed; tapping notification opens the exact conversation.
- [ ] **Android FCM:** High-priority message and call pushes wake device from Doze mode; notification channels display properly with `POST_NOTIFICATIONS` granted and degrade gracefully when denied.

### Incoming Calls (CallKit / Android Telecom — Killed State)
- [ ] **iOS CallKit:** Incoming 1:1 and group calls wake a force-killed app via PushKit VoIP push, present the native CallKit lock-screen UI, connect LiveKit E2EE audio/video on accept, and clean up cleanly on decline/hangup.
- [ ] **Android Telecom (`expo-callkit-telecom`):** Incoming call from killed/locked state displays full-screen intent UI, routes audio through Bluetooth headset (`BLUETOOTH_CONNECT`), and maintains call audio via foreground service (`FOREGROUND_SERVICE_PHONE_CALL` / `MICROPHONE` / `CAMERA`) when switching apps.

### Native Camera, QR Device Linking & Permissions
- [ ] **QR Device Linking:** Primary device generates QR code; secondary physical device scans via native camera (`NSCameraUsageDescription` / `CAMERA`), completes MLS device link, and syncs active conversations.
- [ ] **Permission Denials:** Denying Camera, Microphone, Contacts, or Photo Library shows clear recovery prompts without crashing.
- [ ] **Web Build & Sanity:** `CI=true NX_DAEMON=false pnpm nx run-many -t lint test build -p mobile --skip-nx-cache` passes with 0 errors.
