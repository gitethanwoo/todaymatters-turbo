import { startReadSMS } from "@maniac-tech/react-native-expo-read-sms";
import { Platform, Linking, Alert, PermissionsAndroid } from "react-native";

/**
 * Open Android Settings for TodayMatters app
 */
export function openAndroidSettings() {
  console.log('🔧 [SMS Service] Opening Android Settings...');
  if (Platform.OS === 'android') {
    Linking.openSettings();
  }
}

/**
 * Request SMS permissions (READ_SMS + RECEIVE_SMS)
 *
 * Uses standard PermissionsAndroid.requestMultiple() — the same pattern that
 * works reliably for call-log permissions. Falls back to directing the user
 * to Settings if the native prompt is denied or unavailable.
 *
 * @returns Promise<boolean> - true if permissions granted
 */
export async function requestSMSPermissions(): Promise<boolean> {
  console.log('🟢 [SMS Service] requestSMSPermissions called');

  if (Platform.OS !== 'android') {
    console.log('🔴 [SMS Service] Not Android, returning false');
    return false;
  }

  try {
    // First check if we already have permissions
    const alreadyGranted = await checkSMSPermissions();
    console.log('🟢 [SMS Service] Current permission status:', alreadyGranted);

    if (alreadyGranted) {
      console.log('✅ [SMS Service] Permissions already granted');
      return true;
    }

    // Request via standard Android runtime permission prompt.
    // On Android 13+ sideloaded (dev) builds, SMS is a "restricted setting" and
    // requestMultiple() can hang indefinitely. A 5-second timeout ensures we
    // always fall through to the Settings redirect if the native dialog is blocked.
    console.log('🔧 [SMS Service] Requesting SMS permissions via PermissionsAndroid...');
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
          console.log('✅ [SMS Service] SMS permissions granted via native prompt');
          return true;
        }
      } else {
        console.log('⏱️ [SMS Service] Native prompt timed out (restricted setting on sideloaded build?)');
      }
    } catch (e) {
      console.warn('⚠️ [SMS Service] PermissionsAndroid.requestMultiple failed:', e);
    }

    // Fallback path: direct user to Settings
    console.log('🔧 [SMS Service] Native prompt denied/unavailable; showing Settings redirect alert...');
    return new Promise((resolve) => {
      Alert.alert(
        'Enable SMS Permissions',
        'To track text messages, please enable SMS permissions in Settings.\n\n1. Tap "Open Settings"\n2. Tap "Permissions"\n3. Enable "SMS"',
        [
          {
            text: 'Cancel',
            style: 'cancel',
            onPress: () => {
              console.log('🔴 [SMS Service] User cancelled');
              resolve(false);
            },
          },
          {
            text: 'Open Settings',
            onPress: () => {
              console.log('🔧 [SMS Service] Opening Settings...');
              openAndroidSettings();
              resolve(false);
            },
          },
        ]
      );
    });
  } catch (error) {
    console.error('🔴 [SMS Service] Error requesting permissions:', error);
    return false;
  }
}

/**
 * Check if SMS permissions are already granted
 * @returns Promise<boolean> - true if both READ_SMS and RECEIVE_SMS are granted
 */
export async function checkSMSPermissions(): Promise<boolean> {
  if (Platform.OS !== 'android') return false;

  try {
    const readSms = await PermissionsAndroid.check(
      PermissionsAndroid.PERMISSIONS.READ_SMS,
    );
    const receiveSms = await PermissionsAndroid.check(
      PermissionsAndroid.PERMISSIONS.RECEIVE_SMS,
    );
    return readSms && receiveSms;
  } catch (error) {
    console.error('🔴 [SMS Service] Error checking permissions:', error);
    return false;
  }
}

/**
 * Start listening for incoming SMS messages
 * @param onMessage - Callback fired when new SMS received
 * @param onError - Callback fired on error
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
