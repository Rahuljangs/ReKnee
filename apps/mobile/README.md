# ReeKnee mobile v0.5

Expo 58.0.25, React Native 0.88.1 and React 19.3.0 target Android, iOS and the web preview. The app remains a private preview (`extra.previewOnly:true`). Production Firebase configuration is an identity-service choice, not a clinical/store approval flag.

## Verified and pending

The 54-test mobile suite passed before the final hydration regression; the affected 12-test account/session suite and mobile TypeScript passed afterward, giving 55 mobile tests in the current verified inventory. Firebase-configured web and Android/iOS Hermes exports pass. The latest exported web bundle is `index-c1a8f13bb545811b427aa7f9c2e40ef8.js`. The earlier separate Hermes exports predate the timezone correction: Android is `index-f0f0b2797bbe0a273d452b6e00b720ab.hbc`; iOS is `index-4534a79f551fefa8fa9877d18321f8ad.hbc`. Native exports are in ignored `artifacts/qa/firebase-native-export`; subsequent manifest hardening and timezone/hydration corrections are tracked separately below.

The reviewed-source Android APK/App Bundle and iOS simulator artifact are compiled, downloaded and statically inspected. Android signatures match Firebase registration, compiled permission/backup hardening passes, SQLCipher markers are present, and all 40 ARM64/x86-64 libraries pass static 16KB alignment; APK ZIP alignment also passes. Exact artifacts are listed below. Runtime acceptance remains separate, and no store release, paid membership or organization creation is claimed.

## Build identity and profiles

App package/bundle identifier: `app.reeknee.companion`. Schemes: `reeknee` and `app.reeknee.companion`. Visible version: `0.5.0`; initial native build numbers: Android 1, iOS 1. EAS manages subsequent versions remotely, with production auto-increment enabled.

Expo account `reeknee` owns workspace `reeknee-app`; project ID is `2617601f-0480-47e0-81ed-ba551eef40e9`. `app.config.ts` pins the owner and defaults to that project ID. `EXPO_PUBLIC_EAS_PROJECT_ID` may deliberately override the project ID; do not point a build at a different project accidentally.

Profiles in `eas.json`:

- `development`: internal development client, Android APK.
- `preview`: internal Android APK for direct device installation.
- `ios-simulator`: preview profile with an iOS simulator binary. This does not install on an iPhone and does not imply device signing.
- `production`: Android App Bundle and device-signed iOS build, with remote version increment. This profile does not submit to a store.

Run EAS from `apps/mobile`, retaining the root workspace packages and lockfile in its upload. The root pins pnpm 11.25.0. Expo's SDK-58 images support Node 22.23 and pnpm 11; default `auto` image selection is appropriate. Inspect the actual selected image in build logs rather than forcing generic `latest`. [Monorepo setup](https://docs.expo.dev/build-reference/build-with-monorepos/), [build images](https://docs.expo.dev/build-reference/infrastructure/).

Example commands after CLI authentication, project linking and profile environment setup:

```sh
# From apps/mobile; these create cloud build jobs, not store submissions.
eas build --platform android --profile preview
eas build --platform ios --profile ios-simulator
```

Root coordinates the free build allowance and credentials. Android signing can produce a directly installable APK without a Play account. An iOS simulator build avoids device signing; device distribution/TestFlight needs the appropriate Apple team and membership, which is outside the currently authorized no-membership setup.

## Public client environment

Each selected EAS environment needs:

- `EXPO_PUBLIC_AUTH_MODE=firebase` (set by the profiles).
- `EXPO_PUBLIC_API_URL=https://reeknee.129-154-239-50.sslip.io`.
- `EXPO_PUBLIC_FIREBASE_API_KEY`, `EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN`, `EXPO_PUBLIC_FIREBASE_PROJECT_ID`, `EXPO_PUBLIC_FIREBASE_APP_ID` from the Firebase web client configuration.
- `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` for Android's Google ID-token audience.

Firebase JS SDK configuration is intentionally public, including the API key identifying the project. Firebase Admin credentials, Hive keys, preview access tokens and signing private keys never enter the client environment. EAS builds fail configuration checks if required Firebase fields or the HTTPS API URL are missing. Native environment changes require rebuilding the binary.

The runtime does not use native Firebase SDK configuration files: Firebase JS handles authentication. The native Google SDK is autolinked on Android and configured with the explicit web client ID. The EAS signing certificate SHA-1 and SHA-256 have been registered in Firebase for `app.reeknee.companion`, and the corresponding Android OAuth client exists. Private JKS/credential backups are outside source under `~/.config/reeknee/android-signing` on the configured operator machines; public fingerprint metadata is `~/.config/reeknee/firebase/android-signing.json`. Do not copy signing secrets into the repository. Verify Google login against the actual resulting binary. A future Play App Signing certificate is a separate registration from the local/EAS upload or debug certificate.

Email/password and verification are implemented for all platforms. iOS deliberately hides Google unless `EXPO_PUBLIC_APPLE_SIGN_IN_ENABLED=true`. Do not enable it until Firebase Apple provider, Apple entitlements, team and callbacks are configured and tested. The optional iOS Google path additionally needs `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` and `EXPO_PUBLIC_GOOGLE_IOS_URL_SCHEME`; app config adds the Google plugin when that gated scheme is present. Existing Google-only users need a verified account-linking/access path before general iOS release. [Google Expo setup](https://react-native-google-signin.github.io/docs/setting-up/expo), [Apple login policy](https://developer.apple.com/app-store/review/guidelines/#login-services).

## Native module checks before first build

Native configuration includes SQLCipher SQLite, SecureStore, speech-recognition permissions, notification channel/icon, splash and app icons. Apple auth remains disabled by default. Android exact-alarm permissions are explicitly blocked because current reminders use best-effort date delivery. No APNs/FCM registration, background remote-notification entitlement or always-running background agent is implemented.

Do not use Expo Go for native acceptance: SQLCipher, Google sign-in and speech recognition need a development/standalone binary. Local storage checks `PRAGMA cipher_version`; recovery cache writes fail if the build lacks encryption. Firebase's React Native persistence adapter uses that encrypted store and serializes writes/removal, while the encryption key lives in SecureStore. Final-APK emulator session/onboarding persistence across restart and upgrade passed. Broader cache/deletion behavior still needs device verification. An initial-APK check read only the first 16 cache database bytes and found no plain SQLite header; it read no key or plaintext health content and is not a cryptographic audit. [SQLite native configuration](https://docs.expo.dev/versions/v58.0.0/sdk/sqlite/).

Profile environment, project linkage and Android signing/OAuth SHA registration are configured. The installed Expo module versions match Expo's bundled recommendations. JS export success does not certify CocoaPods/Gradle compilation or native startup; record the actual cloud build and runtime results. Local QA uses a minimal official Android SDK and ARM64 emulator under `~/.local/share/reeknee-android`; Android Studio, full Xcode and an iOS simulator runtime are not installed.

## Generated native privacy verification

A disposable prebuild under ignored `artifacts/qa/native-config-inspection` succeeded for Android and iOS without npm, CocoaPods or native SDK installation. SQLCipher is enabled in both platform build properties. `plugins/withPrivateStorage.cjs` creates only `Documents/SQLite` and marks that cache directory excluded from iOS backup before React starts; a protection failure prevents database startup rather than silently dropping the boundary. Its generated Swift block passed local Foundation type checking, and repeated plugin application is tested.

Android keeps `allowBackup=false` and uses explicit exclusions for all declared legacy/cloud/device-transfer app-data domains. SecureStore uses `WHEN_UNLOCKED_THIS_DEVICE_ONLY` for the database key and preview-token writes; an existing database key is upgraded without rotating it. Keychain survival after uninstall remains platform behavior, so reinstall is not account deletion. Actual device backup/restore behavior remains an acceptance test. [Apple backup exclusion](https://developer.apple.com/documentation/foundation/urlresourcevalues/isexcludedfrombackup), [Android backup rules](https://developer.android.com/identity/data/autobackup), [SecureStore accessibility](https://docs.expo.dev/versions/v58.0.0/sdk/securestore/).

The generated iOS entitlement dictionary is empty for the current email-only/local-notification build: installed dependencies no longer implicitly request Apple sign-in or APNs. The unused Face ID usage string is absent. Speech usage strings remain; React Native privacy-manifest aggregation is enabled, with final dependency manifests still to be checked after CocoaPods/native build completion. The prebuild emits a cosmetic warning that `expo-system-ui` is absent for Android's global light-style setting; the app's own colors are explicit.

Following signed-APK inspection, Android explicitly blocks unused overlay, legacy shared-storage, biometric/fingerprint and FCM-receive permissions in addition to exact alarms. Local-notification, boot, vibration, network and microphone permissions remain available. Expo still bundles native FCM, so Android also sets both `firebase_messaging_auto_init_enabled=false` and `firebase_analytics_collection_enabled=false`, following [Firebase's automatic-registration opt-out](https://firebase.google.com/docs/cloud-messaging/android/get-started#prevent-auto-init). The generated manifest contains all eight removal directives and both opt-outs. This Android-only change leaves generated iOS files unchanged apart from regenerated Xcode object IDs/order. Final compiled APK/AAB manifests independently confirm all eight removals and both opt-outs. The compiled legacy, cloud-backup and device-transfer XML excludes all nine declared data domains with path `.`; `allowBackup=false` is present. Prebuild evidence remains in `artifacts/qa/native-config-inspection/android-permission-hardening-verification.json`; final evidence is in `artifacts/qa/android-final-apk` and `artifacts/qa/android-final-aab`.

`ITSAppUsesNonExemptEncryption` is deliberately not guessed. SQLCipher is included, so the appropriate Apple export-compliance answer/documentation remains pending before distribution. EAS's warning is recorded; no blanket encryption exemption is asserted.

The first queued APK and simulator builds were cancelled before completion. Earlier QA builds Android `cc0b7331-59ee-4274-b5e8-0c1ceedf0ff9` and iOS simulator `69a5b8a9-a3fc-4ac6-b3e7-ae67587f8c2d` predate the final read-only legacy-session retrieval fix and are superseded. The queued hardened Android code-3 APK/AAB builds were cancelled after native QA exposed a fresh-account timezone defect. The correction is reviewed and frozen in source archive `8aa9c1ce89baf85fb86b8136e48383be6250e04594215d55c03a740e8b2fdd8b`. All three replacement artifacts are now complete and statically inspected. Runtime results remain separate.

Completed Android artifacts from the reviewed archive:

- APK build `96bdbb88-41a1-4ec2-9b9f-f4a284bdc7ea`, versionCode 4: `artifacts/builds/reeknee-android-0.5.0.apk`, 94,879,581 bytes, SHA-256 `3ccb0d1735307580410c93ac906a29fd6bf3c0da66a8b39f9cce6fca780b4216`.
- AAB build `49990081-e819-4c5c-abf0-6bcbeaa7ac18`, versionCode 4: `artifacts/builds/reeknee-android-0.5.0.aab`, 71,501,830 bytes, SHA-256 `b2db87b2b922ee39ee355602b592dd7e377838a350a749358518f68fcc99f582`.

Both identify version 0.5.0, minimum Android API 24 and target API 36. APK v2 signature and AAB JAR signature match the registered certificate SHA-1 `5ca2176d4e399fbd3a8adb123ab3c47e67e0c59a` and SHA-256 `aa7b9a21207a1b1c5e56d1e2256475c65cae8d45d2a17925f61e1a7210fda9f9`. Bundletool validation passed; its configuration requests 16KB alignment. The AAB jarsigner output records self-signed/no-timestamp and archive stream-order warnings; full diagnostics are retained, and Play acceptance is not implied. Static native/backup/manifest results are recorded in `artifacts/qa/android-final-{apk,aab}/verification.json`. The APK has received the limited emulator regression checks below; the broader installed-app acceptance matrix remains incomplete.

Reviewed-source iOS simulator build: `68d706bd-804d-4f82-a22d-a450ac456692`. Local artifact: `artifacts/builds/reeknee-ios-simulator-0.5.0.tar.gz`, 20,910,739 bytes, SHA-256 `6016464a3360c65565c336edc50fbf428d7392e831817b8c8560e92b452fbe9e`. Static Info.plist inspection confirms bundle `app.reeknee.companion`, version 0.5.0/build 1, iPhoneSimulator, minimum iOS 16.4 and iPhone/iPad families. Face ID and background modes are absent; microphone/speech descriptions remain. Receipt: `artifacts/qa/native-ios-v4-artifact.json`. It has not run in an iOS simulator or on an iPhone. The earlier `e118afcb…` artifact is preserved as `artifacts/builds/reeknee-ios-simulator-0.5.0-prior-e118afcb.tar.gz` and is not the current candidate.

The local Android QA environment uses official emulator 37.2.13, platform-tools 37.0.1, build-tools 37.0.0, a Google APIs API 37.0 ARM64 image and an isolated `ReeKneeQA` AVD. Source `~/.local/share/reeknee-android/environment.sh` for tool paths. Setup accepted the SDK license as part of authorized installation; official downloads/checksums are recorded there. Google APIs includes Play services but this image has no Play Store. Initial-APK email/password sign-in, blank onboarding and notification permission grant passed. On final APK code 4, the synthetic Firebase session and onboarding persisted through a full emulator restart and APK upgrade; blank-name fallback and normal keyboard input worked.

A manual daily Apple reminder at 15:40 UTC saved as one backend record, and the app reported 14 upcoming local notifications. A generic alert was visually confirmed while the app was in the background, after the requested time; its exact dispatch timestamp was not captured. Tapping opened/highlighted Apple under My Recovery → Reminders. Evidence: `artifacts/qa/android-final-apk/reminder-delivered.png` and `reminder-alarm-timing.json`. The attempted `reminder-opened.png` is absent; that navigation result was observed without a saved second screenshot. This is one emulator delivery, not proof of every physical-device, reboot, force-stop or battery-restriction scenario.

The earlier two disposable native QA accounts were subsequently erased through the supported API, with local erasure, provider absence and old-token 401 verified. Credentials were removed from the private fixtures and all 25 pre-existing baseline records were preserved. Receipt: `artifacts/qa/native-fixtures-cleanup.json`. Only the owned QA emulator’s ReeKnee app data was then cleared; scoped alarm inspection found zero matching entries (`artifacts/qa/android-final-apk/test-device-cleanup.json`). These technical cleanups are not proof of in-app sign-out or cancellation of local alerts.

Fresh final-APK email/password sign-in detected Asia/Kolkata automatically. Blank-name/skip-health onboarding saved matching preference/progress zones and the correct local date, with zero plans, reminders, messages and concerns before test setup. Screenshots: `artifacts/qa/android-final-apk/fresh-timezone-{onboarding,workspace,preferences}.png`; API receipt: `artifacts/qa/timezone-recheck-api.json`.

For the logout test, one synthetic daily 09:00 Asia/Kolkata reminder was set up through the API. Read-only active-alarm counts were 14 before UI logout, zero afterward, zero on the settled follow-up and zero after Home/reopen. Logout returned to blank sign-in with private workspace/modal removed; no app-data clearing, uninstall or force-stop was used in that test. Home/reopen still showed blank sign-in. The cancellation and settled zero were measured before backend fixture deletion; that cleanup occurred before the final post-reopen alarm read. Evidence: `artifacts/qa/android-final-apk/reminder-logout-cancellation.json`, `signed-out.png` and `signed-out-reopened.png`. This verifies ordinary sign-out on one Android emulator.

The final fresh-account fixture was then erased through the supported API at `2026-11-13T17:15:42.636Z`; provider absence, old-token 401 and private credential removal passed. Receipt: `artifacts/qa/native-timezone-recheck-cleanup-20261113T171542Z.json`. The subsequent managed backup/journal and temporary-access cleanup passed; see `docs/OPERATIONS.md`.

Native Google sign-in, iOS runtime, physical-device acceptance, the full cached A/B/concurrent-session matrix, in-app deletion and the remaining checklist cases are unverified. Initial storage-header evidence is limited to `artifacts/qa/android-initial-apk/runtime-storage.json`; no database key or plaintext health content was read.

## Installed-device acceptance

Use synthetic accounts and recovery data, preserving the user's existing sessions. Record device/OS, binary build ID and result for each check:

1. Cold launch, Google Android sign-in, verified-email signup/login/reset, restart-persisted auth, revoked/disabled-user rejection, and explicit sign-out. No sign-in test is proved by SDK configuration alone.
2. Account A/B switch, including unverified accounts and a same-UID re-login during a slow request. Old UI, queued edits, token refresh and deletion confirmation must not cross sessions. Delete A without deleting B; inspect that A's scoped cache is removed.
3. Legacy preview import/retry, pending offline changes, explicit recovery after interrupted AI attempts, and restart during writes. An attempted failed chat must not silently spend another provider turn.
4. AI sharing permission before first real-account send, withdrawal, per-answer report receipt, history/bookmarks and exact saved-action navigation. Verify the privacy/support/deletion links in the actual binary.
5. Dictation permission denied/allowed, on-device-only mode when available, editable transcript, accessibility labels/font sizes, keyboard/IME submission and OS read-aloud voice/rate. No guaranteed neural/female voice is claimed.
6. Notification permission is requested only by explicit opt-in. Test denied/re-enabled states, two daily slots, weekdays/rest days, quiet hours, DST/travel zones, app closed/locked and battery restrictions. Pause/edit/complete a reminder while offline, then verify old alarms are cancelled before relying on the replacement schedule.
7. Sign-out/deletion/account change must cancel on-device reminders, including a schedule operation in flight. Generic notification text must not reveal health details; tapping opens only the current owner's matching record.

The notification schedule is server-derived, capped at 60 occurrences over 14 days, and refreshed on foreground/sync. `validUntil` is the exclusive coverage boundary when capped. Remote edits cannot change an offline phone until it syncs. Unrelated failed AI replies and bookmarks do not permanently suppress reminders. The operating system may delay best-effort notifications; this is not a medical alarm or guaranteed minute-accurate timer.

## Reproducible source checks

From the repository root:

```sh
pnpm --filter @reeknee/mobile typecheck
pnpm --filter @reeknee/mobile test
pnpm --filter @reeknee/mobile build:web
```

Run native exports separately so they cannot replace `apps/mobile/dist` used by deployment:

```sh
# From apps/mobile, with the intended public environment loaded:
pnpm exec expo export --platform ios --platform android --output-dir ../../artifacts/qa/firebase-native-export
```

Brand assets live in `assets/` and use the project-owned leaf geometry in `assets/mark.svg`. Store artwork is generated separately with `swift scripts/create-store-assets.swift` from the repository root; see `assets/README.md`. The Google sign-in button is an unmodified pre-approved asset with its source recorded there.
