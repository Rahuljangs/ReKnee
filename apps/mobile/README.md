# ReeKnee mobile v0.5

Expo 58.0.25, React Native 0.88.1 and React 19.3.0 target Android, iOS and the web preview. The app remains a private preview (`extra.previewOnly:true`). Production Firebase configuration is an identity-service choice, not a clinical/store approval flag.

## Verified and pending

TypeScript and all 48 mobile tests pass. Firebase-configured web and Android/iOS Hermes exports pass. The final exported web bundle is `index-19c84555f7a6c1edf119cafea2a78c07.js`; Android is `index-f0f0b2797bbe0a273d452b6e00b720ab.hbc`; iOS is `index-4534a79f551fefa8fa9877d18321f8ad.hbc`. Native exports are in ignored `artifacts/qa/firebase-native-export`.

These are JavaScript/build-input checks. No completed Android APK/AAB or iOS simulator/device binary is recorded yet. TODO: EAS build IDs, resolved images, artifact URLs/checksums, signing fingerprints, installation and physical-device results. No store release, paid membership or organization creation is claimed.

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

Do not use Expo Go for native acceptance: SQLCipher, Google sign-in and speech recognition need a development/standalone binary. Local storage checks `PRAGMA cipher_version`; recovery cache writes fail if the build lacks encryption. Firebase's React Native persistence adapter uses that encrypted store and serializes writes/removal, while the encryption key lives in SecureStore. Actual persistence and deletion behavior still need device verification. [SQLite native configuration](https://docs.expo.dev/versions/v58.0.0/sdk/sqlite/).

Likely first-build prerequisites/blockers are missing profile public env, missing project linkage, Android signing/OAuth SHA registration, native module compilation, or Apple signing when the wrong iOS profile is selected. The installed Expo module versions match Expo's bundled recommendations. JS export success cannot certify CocoaPods/Gradle compilation or native startup. Do not download heavyweight native toolchains onto this disk-constrained Mac just to duplicate the planned cloud build.

## Generated native privacy verification

A disposable prebuild under ignored `artifacts/qa/native-config-inspection` succeeded for Android and iOS without npm, CocoaPods or native SDK installation. SQLCipher is enabled in both platform build properties. `plugins/withPrivateStorage.cjs` creates only `Documents/SQLite` and marks that cache directory excluded from iOS backup before React starts; a protection failure prevents database startup rather than silently dropping the boundary. Its generated Swift block passed local Foundation type checking, and repeated plugin application is tested.

Android keeps `allowBackup=false` and uses explicit exclusions for all declared legacy/cloud/device-transfer app-data domains. SecureStore uses `WHEN_UNLOCKED_THIS_DEVICE_ONLY` for the database key and preview-token writes; an existing database key is upgraded without rotating it. Keychain survival after uninstall remains platform behavior, so reinstall is not account deletion. Actual device backup/restore behavior remains an acceptance test. [Apple backup exclusion](https://developer.apple.com/documentation/foundation/urlresourcevalues/isexcludedfrombackup), [Android backup rules](https://developer.android.com/identity/data/autobackup), [SecureStore accessibility](https://docs.expo.dev/versions/v58.0.0/sdk/securestore/).

The generated iOS entitlement dictionary is empty for the current email-only/local-notification build: installed dependencies no longer implicitly request Apple sign-in or APNs. The unused Face ID usage string is absent. Speech usage strings remain; React Native privacy-manifest aggregation is enabled, with final dependency manifests still to be checked after CocoaPods/native build completion. The prebuild emits a cosmetic warning that `expo-system-ui` is absent for Android's global light-style setting; the app's own colors are explicit. Legacy external-storage and dev-client overlay declarations remain in generated Android input and need final merged-manifest review before store submission.

`ITSAppUsesNonExemptEncryption` is deliberately not guessed. SQLCipher is included, so the appropriate Apple export-compliance answer/documentation remains pending before distribution. EAS's warning is recorded; no blanket encryption exemption is asserted.

The first queued APK and simulator builds were cancelled before completion. Replacement synthetic-QA builds are Android `cc0b7331-59ee-4274-b5e8-0c1ceedf0ff9` and iOS simulator `69a5b8a9-a3fc-4ac6-b3e7-ae67587f8c2d`. Their archive includes the native privacy plugin but predates the final read-only legacy-session retrieval change in `storage.ts`; they are compilation/device-QA candidates, not the final source-matched release. Root will build final artifacts from the frozen source after addressing any native findings.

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

Brand assets live in `assets/`; the project-owned leaf images can be regenerated with `scripts/create-brand-assets.py` using Pillow. The Google sign-in button is an unmodified pre-approved asset with its source recorded there.
