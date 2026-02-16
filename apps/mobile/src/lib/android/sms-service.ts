import { Platform, Linking, Alert, PermissionsAndroid, NativeModules, DeviceEventEmitter } from "react-native";
import type { EmitterSubscription } from "react-native";

// Access the native module directly — bypasses the library's buggy JS wrapper
const RNExpoReadSms = NativeModules.RNExpoReadSms;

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
 * Parse SMS data from the native module.
 *
 * The native BroadcastReceiver returns SMS data as a Java Arrays.toString()
 * string: "[+1234567890, Hello World]". We need to parse this into
 * [phoneNumber, messageBody].
 */
function parseSmsData(raw: any): { phoneNumber: string; body: string } | null {
  try {
    if (typeof raw === 'string') {
      // Format: "[+1234567890, Hello World]"
      // Remove leading "[" and trailing "]"
      const inner = raw.replace(/^\[/, '').replace(/\]$/, '');
      // Split on first ", " only (message body may contain commas)
      const commaIdx = inner.indexOf(', ');
      if (commaIdx === -1) {
        console.warn('[SMS Service] Could not parse SMS data (no comma):', raw);
        return null;
      }
      const phoneNumber = inner.substring(0, commaIdx).trim();
      const body = inner.substring(commaIdx + 2).trim();
      return { phoneNumber, body };
    }

    // If the native module sends an object or array (future versions)
    if (Array.isArray(raw) && raw.length >= 2) {
      return { phoneNumber: String(raw[0]), body: String(raw[1]) };
    }

    if (raw && typeof raw === 'object' && raw.originatingAddress) {
      return { phoneNumber: raw.originatingAddress, body: raw.messageBody || '' };
    }

    console.warn('[SMS Service] Unknown SMS data format:', typeof raw, raw);
    return null;
  } catch (e) {
    console.error('[SMS Service] Error parsing SMS data:', e);
    return null;
  }
}

/**
 * Start listening for incoming SMS messages.
 *
 * Bypasses the library's JS wrapper (which has NativeEventEmitter issues
 * on RN 0.81+) and talks to the native module + DeviceEventEmitter directly.
 *
 * @returns Cleanup function to remove the event listener
 */
export function startSMSListener(
  onMessage: (phoneNumber: string, body: string) => void,
  onError: (error: any) => void
): (() => void) | undefined {
  console.log('[SMS Service] startSMSListener called');
  console.log('[SMS Service] Native module available:', !!RNExpoReadSms);

  if (!RNExpoReadSms) {
    console.error('[SMS Service] RNExpoReadSms native module not found!');
    onError(new Error('RNExpoReadSms native module not available'));
    return undefined;
  }

  try {
    // Step 1: Set up the DeviceEventEmitter listener FIRST (before registering
    // the native receiver) so we don't miss any events.
    console.log('[SMS Service] Setting up DeviceEventEmitter listener for "received_sms"');
    const subscription: EmitterSubscription = DeviceEventEmitter.addListener(
      'received_sms',
      (smsData: any) => {
        console.log('[SMS Service] received_sms event fired! Raw data:', JSON.stringify(smsData));

        const parsed = parseSmsData(smsData);
        if (parsed) {
          console.log('[SMS Service] Parsed SMS — from:', parsed.phoneNumber, 'body length:', parsed.body.length);
          onMessage(parsed.phoneNumber, parsed.body);
        } else {
          console.warn('[SMS Service] Could not parse SMS data, skipping');
        }
      }
    );

    // Step 2: Call the native module to register the BroadcastReceiver.
    // The native startReadSMS takes (successCallback, errorCallback).
    RNExpoReadSms.startReadSMS(
      (result: string) => {
        console.log('[SMS Service] Native BroadcastReceiver registered:', result);
      },
      (error: string) => {
        console.error('[SMS Service] Native startReadSMS error:', error);
        subscription.remove();
        onError(new Error(error));
      }
    );

    console.log('[SMS Service] SMS listener setup complete');

    // Return cleanup function
    return () => {
      console.log('[SMS Service] Cleaning up SMS listener');
      subscription.remove();
      try {
        RNExpoReadSms.stopReadSMS();
      } catch (e) {
        console.warn('[SMS Service] Error stopping native SMS reader:', e);
      }
    };
  } catch (e) {
    console.error('[SMS Service] startSMSListener threw exception:', e);
    onError(e);
    return undefined;
  }
}
