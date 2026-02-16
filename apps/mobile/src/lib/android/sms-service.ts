import { startReadSMS } from "@maniac-tech/react-native-expo-read-sms";
import { Platform, Linking, Alert, PermissionsAndroid } from "react-native";

/** Detailed permission status for diagnostics */
export interface SMSPermissionStatus {
  readSms: boolean;
  receiveSms: boolean;
  allGranted: boolean;
  apiLevel: number;
  /** True when API 33+ and both permissions denied — likely restricted settings */
  likelyRestricted: boolean;
}

/**
 * Get detailed SMS permission status including Android API level and
 * restricted-settings detection (Android 13+ sideloaded builds).
 */
export async function getDetailedSMSPermissionStatus(): Promise<SMSPermissionStatus> {
  if (Platform.OS !== 'android') {
    return { readSms: false, receiveSms: false, allGranted: false, apiLevel: 0, likelyRestricted: false };
  }

  const apiLevel = typeof Platform.Version === 'number' ? Platform.Version : parseInt(String(Platform.Version), 10);

  try {
    const readSms = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.READ_SMS);
    const receiveSms = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECEIVE_SMS);
    const allGranted = readSms && receiveSms;

    // On API 33+ (Android 13), SMS is a "restricted setting" for sideloaded apps.
    // If both permissions are denied, it's almost certainly the restricted-settings block.
    const likelyRestricted = apiLevel >= 33 && !readSms && !receiveSms;

    return { readSms, receiveSms, allGranted, apiLevel, likelyRestricted };
  } catch (error) {
    console.error('[SMS Service] Error getting detailed status:', error);
    return { readSms: false, receiveSms: false, allGranted: false, apiLevel, likelyRestricted: apiLevel >= 33 };
  }
}

/**
 * Open Android Settings for TodayMatters app
 */
export function openAndroidSettings() {
  console.log('[SMS Service] Opening Android Settings...');
  if (Platform.OS === 'android') {
    Linking.openSettings();
  }
}

/**
 * Request SMS permissions (READ_SMS + RECEIVE_SMS)
 *
 * Uses standard PermissionsAndroid.requestMultiple(). On Android 13+
 * sideloaded builds, SMS is a "restricted setting" — the native prompt
 * is blocked. We detect this and show specific instructions to enable
 * restricted settings first.
 */
export async function requestSMSPermissions(): Promise<boolean> {
  console.log('[SMS Service] requestSMSPermissions called');

  if (Platform.OS !== 'android') {
    return false;
  }

  try {
    const status = await getDetailedSMSPermissionStatus();
    console.log('[SMS Service] Current status:', JSON.stringify(status));

    if (status.allGranted) {
      console.log('[SMS Service] Permissions already granted');
      return true;
    }

    // On Android 13+ sideloaded builds, the runtime permission prompt is blocked
    // for "restricted" permissions like SMS. Skip straight to Settings guidance.
    if (status.likelyRestricted) {
      console.log('[SMS Service] Android 13+ restricted settings detected, skipping native prompt');
      return showRestrictedSettingsAlert();
    }

    // Try standard runtime permission prompt with a timeout
    console.log('[SMS Service] Requesting SMS permissions via PermissionsAndroid...');
    try {
      const granted = await Promise.race([
        PermissionsAndroid.requestMultiple([
          PermissionsAndroid.PERMISSIONS.READ_SMS,
          PermissionsAndroid.PERMISSIONS.RECEIVE_SMS,
        ]),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 5_000)),
      ]);

      if (granted !== null) {
        const allGranted =
          granted['android.permission.READ_SMS'] === PermissionsAndroid.RESULTS.GRANTED &&
          granted['android.permission.RECEIVE_SMS'] === PermissionsAndroid.RESULTS.GRANTED;

        if (allGranted) {
          console.log('[SMS Service] SMS permissions granted via native prompt');
          return true;
        }
      } else {
        console.log('[SMS Service] Native prompt timed out — likely restricted setting');
      }
    } catch (e) {
      console.warn('[SMS Service] PermissionsAndroid.requestMultiple failed:', e);
    }

    // Fallback: direct user to Settings
    if (status.apiLevel >= 33) {
      return showRestrictedSettingsAlert();
    }

    return showStandardSettingsAlert();
  } catch (error) {
    console.error('[SMS Service] Error requesting permissions:', error);
    return false;
  }
}

/**
 * Alert with Android 13+ restricted-settings specific instructions.
 */
function showRestrictedSettingsAlert(): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      'Allow Restricted Settings',
      'On Android 13+, SMS is a restricted permission for sideloaded apps.\n\n' +
      'To enable:\n' +
      '1. Tap "Open App Info"\n' +
      '2. Tap the ⋮ menu (top right)\n' +
      '3. Tap "Allow restricted settings"\n' +
      '4. Verify with your PIN/pattern\n' +
      '5. Go back → Permissions → SMS → Allow\n\n' +
      'Then return to TodayMatters and tap Refresh.',
      [
        {
          text: 'Cancel',
          style: 'cancel',
          onPress: () => resolve(false),
        },
        {
          text: 'Open App Info',
          onPress: () => {
            openAndroidSettings();
            resolve(false);
          },
        },
      ]
    );
  });
}

/**
 * Standard settings redirect for pre-Android 13.
 */
function showStandardSettingsAlert(): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      'Enable SMS Permissions',
      'To track text messages, please enable SMS permissions in Settings.\n\n' +
      '1. Tap "Open Settings"\n' +
      '2. Tap "Permissions"\n' +
      '3. Enable "SMS"',
      [
        {
          text: 'Cancel',
          style: 'cancel',
          onPress: () => resolve(false),
        },
        {
          text: 'Open Settings',
          onPress: () => {
            openAndroidSettings();
            resolve(false);
          },
        },
      ]
    );
  });
}

/**
 * Check if SMS permissions are already granted
 */
export async function checkSMSPermissions(): Promise<boolean> {
  if (Platform.OS !== 'android') return false;

  try {
    const readSms = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.READ_SMS);
    const receiveSms = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECEIVE_SMS);
    return readSms && receiveSms;
  } catch (error) {
    console.error('[SMS Service] Error checking permissions:', error);
    return false;
  }
}

/**
 * Start listening for incoming SMS messages
 */
export function startSMSListener(
  onMessage: (phoneNumber: string, body: string) => void,
  onError: (error: any) => void
) {
  console.log('[SMS Service] startSMSListener called');
  console.log('[SMS Service] startReadSMS function exists:', typeof startReadSMS);

  try {
    startReadSMS(
      (status, sms, error) => {
        console.log('[SMS Service] startReadSMS callback fired - status:', status);
        if (status === "success") {
          const [phoneNumber, body] = sms;
          console.log('[SMS Service] Received SMS from:', phoneNumber);
          onMessage(phoneNumber, body);
        } else if (error) {
          console.error('[SMS Service] Error receiving SMS:', error);
          onError(error);
        }
      },
      (error) => {
        console.error('[SMS Service] startReadSMS error callback:', error);
        onError(error);
      }
    );
    console.log('[SMS Service] startReadSMS called successfully');
  } catch (e) {
    console.error('[SMS Service] startReadSMS threw exception:', e);
    onError(e);
  }
}
