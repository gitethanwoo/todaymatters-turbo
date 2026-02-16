# Android Permissions Guide

This document explains all Android permissions used by TodayMatters, why we need them, and how to stay compliant with Google Play policies.

## Permissions Overview

### SMS Permissions

**Permissions:**
- `android.permission.READ_SMS` - Read existing SMS messages
- `android.permission.RECEIVE_SMS` - Receive new SMS messages in real-time

**Why We Need Them:**
- Track text message activity for "planned day vs actual day" analysis
- Understand communication patterns and interruptions
- Provide insights into response times and messaging habits

**Implementation:**
- Config Plugin: `plugins/with-sms-permissions.js`
- Service: `src/lib/android/sms-service.ts`
- Library: `@maniac-tech/react-native-expo-read-sms`

**User Flow:**
1. App requests SMS permissions at runtime
2. If denied, shows alert directing to Settings
3. User grants permissions in Android Settings
4. App checks permissions before reading SMS

---

### Call Log Permissions

**Permissions:**
- `android.permission.READ_CALL_LOG` - Read call history (incoming, outgoing, missed)
- `android.permission.READ_PHONE_STATE` - Read phone state (required for call log operations)

**Why We Need Them:**
- Track phone call activity for daily timeline analysis
- Understand communication patterns (call frequency, duration)
- Identify interruptions during focus time
- Correlate calls with calendar events

**Implementation:**
- Config Plugin: `plugins/with-android-call-log.js`
- Service: `src/lib/android/call-log-service.ts`
- Library: `react-native-call-log`

**User Flow:**
1. App requests call log permissions at runtime
2. If denied, shows alert directing to Settings
3. User grants permissions in Android Settings
4. App checks permissions before reading call logs

---

### Location Permissions

**Permissions:**
- `android.permission.ACCESS_COARSE_LOCATION` - Approximate location
- `android.permission.ACCESS_FINE_LOCATION` - Precise location
- `android.permission.ACCESS_BACKGROUND_LOCATION` - Background location access
- `android.permission.ACTIVITY_RECOGNITION` - Detect motion/activity
- `android.permission.FOREGROUND_SERVICE` - Run foreground service
- `android.permission.FOREGROUND_SERVICE_LOCATION` - Location-based foreground service

**Why We Need Them:**
- Build hour-by-hour timeline of user's day
- Compare planned calendar events to actual locations
- Detect activities (walking, driving, stationary)
- Background tracking for continuous monitoring

**Implementation:**
- Config Plugin: Built into `app.config.js`
- Service: `react-native-background-geolocation` (Transistor)
- Foreground service ensures reliable background tracking

---

### Health & Fitness Permissions

**Permissions:**
- `android.permission.health.READ_STEPS` - Read step count
- `android.permission.health.READ_SLEEP` - Read sleep data
- `android.permission.health.READ_HEART_RATE` - Read heart rate
- `android.permission.health.READ_EXERCISE` - Read exercise sessions
- `android.permission.health.READ_ACTIVE_CALORIES_BURNED` - Read active calories
- `android.permission.health.READ_TOTAL_CALORIES_BURNED` - Read total calories

**Why We Need Them:**
- Track physical activity and wellness metrics
- Correlate health data with daily activities
- Provide wellness insights and trends
- Support holistic "planned vs actual" analysis

**Implementation:**
- Config Plugin: `plugins/with-android-insights.js`
- Package Query: `com.google.android.apps.healthdata` (Health Connect)
- API: Android Health Connect SDK

---

### Screen Time / Usage Permissions

**Permissions:**
- `android.permission.PACKAGE_USAGE_STATS` - Access app usage statistics

**Why We Need Them:**
- Track app usage time and patterns
- Identify screen time trends
- Correlate app usage with productivity goals
- Provide digital wellbeing insights

**Implementation:**
- Config Plugin: `plugins/with-android-insights.js`
- User must manually grant "Usage access" in Android Settings
- This is a protected permission requiring special access

**User Flow:**
1. App directs user to "Usage access settings"
2. User manually enables usage access for TodayMatters
3. App can then read app usage statistics

---

### Other Permissions

**Audio & Communication:**
- `android.permission.RECORD_AUDIO` - Record voice for AI coach conversations
- `android.permission.MODIFY_AUDIO_SETTINGS` - Adjust audio settings for voice calls
- `android.permission.BLUETOOTH` - Bluetooth audio devices

**Network & System:**
- `android.permission.ACCESS_NETWORK_STATE` - Check network connectivity
- `android.permission.INTERNET` - Network access
- `android.permission.WAKE_LOCK` - Keep device awake during background tasks
- `android.permission.POST_NOTIFICATIONS` - Show notifications (Android 13+)
- `android.permission.RECEIVE_BOOT_COMPLETED` - Restart services after device reboot
- `android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` - Request battery optimization exemption

---

## Google Play Compliance

### Sensitive Permissions Policy

Google Play has strict policies for apps using SMS, Call Log, and other sensitive permissions:

**SMS & Call Log Requirements:**
1. **Must be core functionality** - The app's primary purpose must require these permissions
2. **Privacy Policy required** - Must clearly explain data collection and usage
3. **Secure transmission** - Data must be transmitted securely (HTTPS)
4. **No selling/sharing** - Cannot sell or share SMS/call data with third parties
5. **Prominent disclosure** - Must disclose data usage before requesting permission

**Our Compliance Strategy:**
- ✅ Core functionality: SMS/call tracking is essential for "planned vs actual" day analysis
- ✅ Privacy Policy: Clearly explains data usage and user control
- ✅ User consent: Runtime permissions with clear explanations
- ✅ Local processing: Data processed locally, not shared with third parties
- ✅ Secure sync: End-to-end encryption for cloud sync (if implemented)

### Declaration Requirements

When submitting to Google Play, you **must** declare:

1. **Permissions Declaration Form**
   - Why each sensitive permission is needed
   - How the data is used
   - Whether data leaves the device

2. **Privacy Policy URL**
   - Must be publicly accessible
   - Must cover all sensitive permissions
   - Must explain data retention and deletion

3. **Demo Video** (for SMS/Call Log)
   - Show the core feature requiring the permission
   - Demonstrate user flow and consent
   - Show where data is displayed in the app

**Resources:**
- [Google Play SMS & Call Log Policy](https://support.google.com/googleplay/android-developer/answer/9047303)
- [Permissions Best Practices](https://developer.android.com/training/permissions/requesting)
- [Privacy Policy Guidelines](https://support.google.com/googleplay/android-developer/answer/9859455)

---

## Testing Checklist

### Before Building

- [ ] All config plugins are imported in `app.config.js`
- [ ] Permissions are declared in `android.permissions` array
- [ ] Run `npx expo prebuild --clean` to regenerate native code
- [ ] Verify `android/app/src/main/AndroidManifest.xml` contains all permissions

### Manifest Verification

Check `AndroidManifest.xml` includes:

```xml
<!-- SMS Permissions -->
<uses-permission android:name="android.permission.READ_SMS" />
<uses-permission android:name="android.permission.RECEIVE_SMS" />

<!-- Call Log Permissions -->
<uses-permission android:name="android.permission.READ_CALL_LOG" />
<uses-permission android:name="android.permission.READ_PHONE_STATE" />

<!-- Location Permissions -->
<uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />
<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
<uses-permission android:name="android.permission.ACCESS_BACKGROUND_LOCATION" />

<!-- Health Connect Permissions -->
<uses-permission android:name="android.permission.health.READ_STEPS" />
<!-- ... other health permissions ... -->

<!-- Usage Stats Permission -->
<uses-permission android:name="android.permission.PACKAGE_USAGE_STATS" />

<!-- Queries for Health Connect -->
<queries>
  <package android:name="com.google.android.apps.healthdata" />
</queries>
```

### Runtime Testing

**SMS Permissions:**
- [ ] Fresh install: Permission prompt appears when requesting SMS access
- [ ] Deny flow: Alert directs to Settings
- [ ] Grant flow: App can read SMS messages
- [ ] Revoke: App handles missing permissions gracefully
- [ ] Log output: Check console logs for permission status

**Call Log Permissions:**
- [ ] Fresh install: Permission prompt appears when requesting call log access
- [ ] Deny flow: Alert directs to Settings
- [ ] Grant flow: App can read call logs
- [ ] Revoke: App handles missing permissions gracefully
- [ ] Data accuracy: Verify call types (incoming/outgoing/missed) and durations

**Location Permissions:**
- [ ] Foreground permission request works
- [ ] Background permission request works (separate prompt)
- [ ] Foreground service notification shows during tracking
- [ ] Location updates are received in background

**Health Connect:**
- [ ] Health Connect app is installed (or prompt to install)
- [ ] Permission prompts for each health data type
- [ ] Data can be read from Health Connect

**Usage Stats:**
- [ ] App directs to Usage Access settings
- [ ] Can grant usage access manually
- [ ] App can read usage statistics after grant

### Edge Cases

- [ ] Test on Android 6+ (runtime permissions)
- [ ] Test on Android 10+ (background location restrictions)
- [ ] Test on Android 11+ (package visibility / queries)
- [ ] Test on Android 13+ (runtime notification permission)
- [ ] Test with battery optimization enabled/disabled
- [ ] Test with app in background/killed
- [ ] Test after device reboot

### Logging & Debugging

Enable verbose logging in services:
- SMS Service: Check `[SMS Service]` logs
- Call Log Service: Check `[Call Log Service]` logs
- Location Service: Check Transistor logs
- Health Connect: Check `[Health Connect]` logs

Use `adb logcat` for native permission logs:
```bash
adb logcat | grep -E "(Permission|SMS|CallLog|Location)"
```

---

## Troubleshooting

### SMS Permissions Not Working
1. Check `AndroidManifest.xml` has `READ_SMS` and `RECEIVE_SMS`
2. Verify `@maniac-tech/react-native-expo-read-sms` is installed
3. Check runtime permission status in Settings
4. Look for errors in `sms-service.ts` logs

### Call Log Permissions Not Working
1. Check `AndroidManifest.xml` has `READ_CALL_LOG` and `READ_PHONE_STATE`
2. Verify `react-native-call-log` is installed
3. Check runtime permission status in Settings
4. Look for errors in `call-log-service.ts` logs

### Location Not Tracking in Background
1. Check foreground service is running (notification visible)
2. Verify background location permission is granted
3. Check battery optimization is disabled for TodayMatters
4. Verify Transistor license is valid
5. Check `react-native-background-geolocation` configuration

### Health Connect Not Working
1. Verify Health Connect app is installed
2. Check health permissions are granted in Health Connect settings
3. Verify `com.google.android.apps.healthdata` is in `<queries>`
4. Test on Android 14+ (Health Connect is built-in)

### Usage Stats Not Available
1. Verify user granted "Usage access" in Settings
2. Check `PACKAGE_USAGE_STATS` permission in manifest
3. This is a protected permission - requires manual grant
4. Test `UsageStatsManager` API availability

---

## Development Commands

```bash
# Clean prebuild and regenerate native code
npx expo prebuild --clean

# Build Android app locally
npx expo run:android

# Check Android permissions
adb shell dumpsys package com.todaymatters.mobile | grep permission

# Monitor logs
adb logcat | grep -E "(TodayMatters|Permission|SMS|CallLog)"

# Install on device
npx expo run:android --device

# Build for Play Store
eas build --platform android --profile production
```

---

## Resources

**Official Android Docs:**
- [Permissions Overview](https://developer.android.com/guide/topics/permissions/overview)
- [Request Runtime Permissions](https://developer.android.com/training/permissions/requesting)
- [SMS Permissions](https://developer.android.com/reference/android/Manifest.permission#READ_SMS)
- [Call Log Permissions](https://developer.android.com/reference/android/Manifest.permission#READ_CALL_LOG)
- [Location Permissions](https://developer.android.com/training/location/permissions)
- [Health Connect](https://developer.android.com/health-and-fitness/guides/health-connect)

**Google Play Policies:**
- [SMS & Call Log Policy](https://support.google.com/googleplay/android-developer/answer/9047303)
- [User Data Policy](https://support.google.com/googleplay/android-developer/answer/10144311)
- [Privacy Policy Requirements](https://support.google.com/googleplay/android-developer/answer/9859455)

**Expo Docs:**
- [Config Plugins](https://docs.expo.dev/config-plugins/introduction/)
- [Android Permissions](https://docs.expo.dev/versions/latest/config/app/#permissions)
- [Prebuild](https://docs.expo.dev/workflow/prebuild/)

**Libraries:**
- [react-native-background-geolocation](https://github.com/transistorsoft/react-native-background-geolocation)
- [react-native-call-log](https://github.com/muhammetbolat/react-native-call-log)
- [@maniac-tech/react-native-expo-read-sms](https://github.com/maniac-tech/react-native-expo-read-sms)

---

## Next Steps

1. ✅ Create config plugins (`with-sms-permissions.js`, `with-android-call-log.js`)
2. ✅ Update `app.config.js` to import plugins
3. ✅ Create `call-log-service.ts` with permission handling
4. ✅ Install `react-native-call-log` library
5. ✅ Document permissions and compliance requirements
6. ⏭️ Run `npx expo prebuild --clean` to regenerate manifest
7. ⏭️ Test permission flows on Android device
8. ⏭️ Verify manifest contains all required permissions
9. ⏭️ Update Privacy Policy with SMS/call log disclosures
10. ⏭️ Prepare Google Play declaration forms and demo video

---

**Last Updated:** February 15, 2026  
**Maintainer:** TodayMatters Development Team
