import { Platform, Linking, Alert, PermissionsAndroid } from "react-native";

/**
 * Lazily resolve react-native-call-log at call time.
 *
 * Why lazy?
 * - Avoid import-time crashes on non-Android platforms.
 * - Gracefully handle stale dev clients/native builds where module shape differs.
 */
function getCallLogsModule(): { load: (limit: number) => Promise<any[]> } | null {
  if (Platform.OS !== 'android') return null;

  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('react-native-call-log');
    const callLogs = mod?.default ?? mod;

    if (!callLogs || typeof callLogs.load !== 'function') {
      console.warn('🔴 [Call Log Service] react-native-call-log.load is unavailable');
      return null;
    }

    return callLogs;
  } catch (error) {
    console.error('🔴 [Call Log Service] Failed to load react-native-call-log:', error);
    return null;
  }
}

/**
 * Open Android Settings for TodayMatters app
 */
export function openAndroidSettings() {
  console.log('🔧 [Call Log Service] Opening Android Settings...');
  if (Platform.OS === 'android') {
    Linking.openSettings();
  }
}

/**
 * Request call log permissions (READ_CALL_LOG + READ_PHONE_STATE)
 * 
 * Due to Expo dev build limitations, this shows an alert directing users to Settings
 * if the native prompt fails or is denied.
 * 
 * @returns Promise<boolean> - true if permissions granted
 */
export async function requestCallLogPermissions(): Promise<boolean> {
  console.log('🟢 [Call Log Service] requestCallLogPermissions called');
  
  if (Platform.OS !== 'android') {
    console.log('🔴 [Call Log Service] Not Android, returning false');
    return false;
  }

  try {
    // First check if we already have permissions
    const hasPermission = await checkCallLogPermissions();
    console.log('🟢 [Call Log Service] Current permission status:', hasPermission);
    
    if (hasPermission) {
      console.log('✅ [Call Log Service] Permissions already granted');
      return true;
    }

    // Attempt native runtime permission prompt
    console.log('🔧 [Call Log Service] Requesting native call log runtime permissions...');
    const granted = await PermissionsAndroid.requestMultiple([
      PermissionsAndroid.PERMISSIONS.READ_CALL_LOG,
      PermissionsAndroid.PERMISSIONS.READ_PHONE_STATE,
    ]);

    const allGranted = 
      granted['android.permission.READ_CALL_LOG'] === PermissionsAndroid.RESULTS.GRANTED &&
      granted['android.permission.READ_PHONE_STATE'] === PermissionsAndroid.RESULTS.GRANTED;

    if (allGranted) {
      console.log('✅ [Call Log Service] Call log permissions granted via native prompt');
      return true;
    }

    // Fallback path: direct user to Settings
    console.log('🔧 [Call Log Service] Native prompt denied/unavailable; showing Settings redirect alert...');
    return new Promise((resolve) => {
      Alert.alert(
        'Enable Call Log Permissions',
        'To track phone calls, please enable Call Log permissions in Settings.\n\n1. Tap "Open Settings"\n2. Tap "Permissions"\n3. Enable "Phone" and "Call logs"',
        [
          {
            text: 'Cancel',
            style: 'cancel',
            onPress: () => {
              console.log('🔴 [Call Log Service] User cancelled');
              resolve(false);
            },
          },
          {
            text: 'Open Settings',
            onPress: () => {
              console.log('🔧 [Call Log Service] Opening Settings...');
              openAndroidSettings();
              // User will grant manually; caller should re-check on return.
              resolve(false);
            },
          },
        ]
      );
    });
  } catch (error) {
    console.error('🔴 [Call Log Service] Error requesting permissions:', error);
    return false;
  }
}

/**
 * Check if call log permissions are already granted
 * @returns Promise<boolean> - true if both READ_CALL_LOG and READ_PHONE_STATE are granted
 */
export async function checkCallLogPermissions(): Promise<boolean> {
  if (Platform.OS !== 'android') {
    return false;
  }

  try {
    const callLogPermission = await PermissionsAndroid.check(
      PermissionsAndroid.PERMISSIONS.READ_CALL_LOG
    );
    const phoneStatePermission = await PermissionsAndroid.check(
      PermissionsAndroid.PERMISSIONS.READ_PHONE_STATE
    );

    return callLogPermission && phoneStatePermission;
  } catch (error) {
    console.error('🔴 [Call Log Service] Error checking permissions:', error);
    return false;
  }
}

/**
 * Call log entry interface (based on react-native-call-log)
 */
export interface CallLogEntry {
  timestamp: number;           // Unix timestamp in milliseconds
  name: string | null;         // Contact name (null if not in contacts)
  phoneNumber: string;         // Phone number
  type: 'INCOMING' | 'OUTGOING' | 'MISSED';
  duration: number;            // Call duration in seconds
  dateTime: number;            // Same as timestamp
}

/**
 * Fetch recent call logs (default: last 100 calls)
 * 
 * @param limit - Maximum number of calls to fetch (default: 100)
 * @returns Promise<CallLogEntry[]> - Array of call log entries
 */
export async function fetchRecentCallLogs(limit: number = 100): Promise<CallLogEntry[]> {
  console.log(`🟢 [Call Log Service] fetchRecentCallLogs called (limit: ${limit})`);

  if (Platform.OS !== 'android') {
    console.log('🔴 [Call Log Service] Not Android, returning empty array');
    return [];
  }

  try {
    const hasPermission = await checkCallLogPermissions();
    if (!hasPermission) {
      console.log('🔴 [Call Log Service] Missing permissions, returning empty array');
      return [];
    }

    const callLogsModule = getCallLogsModule();
    if (!callLogsModule) {
      console.log('🔴 [Call Log Service] Call log native module unavailable, returning empty array');
      return [];
    }

    const callLogs = await callLogsModule.load(limit);
    console.log(`✅ [Call Log Service] Fetched ${callLogs.length} call logs`);
    
    return callLogs.map((log: any) => ({
      timestamp: Number(log.timestamp),
      name: log.name,
      phoneNumber: log.phoneNumber,
      type: log.type as 'INCOMING' | 'OUTGOING' | 'MISSED',
      duration: log.duration,
      dateTime: log.dateTime,
    }));
  } catch (error) {
    console.error('🔴 [Call Log Service] Error fetching call logs:', error);
    return [];
  }
}

/**
 * Fetch call logs since a specific timestamp
 * 
 * @param sinceTimestamp - Unix timestamp in milliseconds
 * @param limit - Maximum number of calls to fetch (default: 1000)
 * @returns Promise<CallLogEntry[]> - Array of call log entries since the timestamp
 */
export async function fetchCallLogsSince(
  sinceTimestamp: number,
  limit: number = 1000
): Promise<CallLogEntry[]> {
  console.log(`🟢 [Call Log Service] fetchCallLogsSince called (since: ${new Date(sinceTimestamp).toISOString()}, limit: ${limit})`);

  if (Platform.OS !== 'android') {
    console.log('🔴 [Call Log Service] Not Android, returning empty array');
    return [];
  }

  try {
    const hasPermission = await checkCallLogPermissions();
    if (!hasPermission) {
      console.log('🔴 [Call Log Service] Missing permissions, returning empty array');
      return [];
    }

    const callLogsModule = getCallLogsModule();
    if (!callLogsModule) {
      console.log('🔴 [Call Log Service] Call log native module unavailable, returning empty array');
      return [];
    }

    // Fetch recent logs and filter by timestamp
    const allLogs = await callLogsModule.load(limit);
    const filteredLogs = allLogs.filter((log: any) => Number(log.timestamp) >= sinceTimestamp);
    
    console.log(`✅ [Call Log Service] Fetched ${filteredLogs.length} call logs since ${new Date(sinceTimestamp).toISOString()}`);
    
    return filteredLogs.map((log: any) => ({
      timestamp: Number(log.timestamp),
      name: log.name,
      phoneNumber: log.phoneNumber,
      type: log.type as 'INCOMING' | 'OUTGOING' | 'MISSED',
      duration: log.duration,
      dateTime: log.dateTime,
    }));
  } catch (error) {
    console.error('🔴 [Call Log Service] Error fetching call logs:', error);
    return [];
  }
}
