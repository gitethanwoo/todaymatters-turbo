# Android AAB Version Bump

- Status: In Progress
- Owner: Codex
- Started: 2026-02-16
- Completed: -

## Objective

Bump the mobile app version/build identifiers everywhere they are defined and start a fresh Android App Bundle build for Play Console upload.

## Plan

1. Update version/build fields in Expo config and native Android config.
2. Verify all expected version values are consistent.
3. Start an EAS Android production build (`app-bundle`).

## Done Criteria

- App version, runtime version, Android versionCode/versionName, and iOS buildNumber are incremented.
- Build is started successfully and returns an EAS build URL/job reference.

## Progress

- 2026-02-16: Located all current version fields in `app.config.js`, `package.json`, `android/app/build.gradle`, `android/app/src/main/res/values/strings.xml`, and iOS native project files.
- 2026-02-16: Updated app/native versions to `1.0.19` with build numbers `27` (iOS) and `21` (Android).
- 2026-02-16: Started Android production EAS build; first attempt failed in `:maniac-tech_react-native-expo-read-sms:compileReleaseJavaWithJavac` due upstream package compile errors.
- 2026-02-16: Downgraded `@maniac-tech/react-native-expo-read-sms` from `9.0.2-alpha` to `8.0.2-alpha` and refreshed `pnpm-lock.yaml`.
- 2026-02-16: Started a second Android production EAS build after dependency fix.
- 2026-02-16: Second build failed because the SMS library declares `minSdkVersion 34`; added manifest override (`tools:overrideLibrary="com.reactlibrary"`) in `android/app/src/main/AndroidManifest.xml`.
- 2026-02-16: Started a third Android production EAS build after manifest override fix.
- 2026-02-16: Per follow-up request, bumped versions again and normalized all release identifiers to `1.0.21` (`versionCode: 23`, `iOS buildNumber: 29`, `runtimeVersion: 1.0.21`) across Expo and native files.

## Verification

- `rg` validation across `apps/mobile` confirms the updated values are present in all targeted config/native files.
- `ReadLints` run against all edited files reports no linter errors.
- EAS build attempts:
  - Failed: https://expo.dev/accounts/colezer8/projects/mobile/builds/7a603b4a-8a05-4475-88bb-880764cd9e53
  - Failed: https://expo.dev/accounts/colezer8/projects/mobile/builds/cc3722ad-e066-4dee-bd80-63e857298d86
  - In progress: https://expo.dev/accounts/colezer8/projects/mobile/builds/7449dffa-afab-40cb-b1e7-80ce2263ac5e

## Outcomes

- Version/build identifiers are now aligned for the next Android Play Console AAB release.
- Android AAB build has been re-triggered and is currently running after addressing an upstream SMS package compile issue.

## Follow-ups

- Confirm final EAS build completion and download the resulting `.aab`.
