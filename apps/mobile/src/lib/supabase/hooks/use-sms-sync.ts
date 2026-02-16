/**
 * React hook to sync incoming SMS messages to Supabase tm.events table.
 * Android only — uses expo-sms-observer ContentObserver to capture both SMS and RCS.
 */

import { useEffect, useRef } from 'react';
import { Platform, AppState, AppStateStatus } from 'react-native';
import { useAuthStore } from '@/stores';
import {
  startSMSListener,
  getDetailedSMSPermissionStatus,
} from '@/lib/android/sms-service';
import { supabase } from '../client';

/**
 * Log debug event to database for production build debugging
 */
async function logDebugEvent(
  userId: string,
  eventType: string,
  message: string,
  metadata?: Record<string, any>
) {
  try {
    await supabase
      .schema('tm')
      .from('sms_debug_logs')
      .insert({
        user_id: userId,
        event_type: eventType,
        message,
        metadata: metadata || null,
      });
  } catch (error) {
    console.error('[SMS Sync] Failed to log debug event:', error);
  }
}

/**
 * Automatically starts SMS listening when:
 * - User is authenticated
 * - Platform is Android
 * - SMS permissions are granted
 *
 * Also re-checks permissions when the app returns to foreground
 * (e.g. after user enables restricted settings in Android Settings).
 */
export function useSMSSync() {
  const userId = useAuthStore((s) => s.user?.id);
  const listenerStartedRef = useRef(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (Platform.OS !== 'android' || !userId) return;

    console.log('[SMS Sync] Initializing SMS sync for user:', userId);

    async function tryStartListener() {
      if (listenerStartedRef.current) return;

      const status = await getDetailedSMSPermissionStatus();

      // Log detailed diagnostics
      await logDebugEvent(userId!, 'permission_check', 'SMS permission check', {
        readSms: status.readSms,
        receiveSms: status.receiveSms,
        allGranted: status.allGranted,
        apiLevel: status.apiLevel,
        likelyRestricted: status.likelyRestricted,
        timestamp: new Date().toISOString(),
      });

      if (!status.allGranted) {
        console.log('[SMS Sync] SMS permissions not granted - listener not started');
        if (status.likelyRestricted) {
          console.log('[SMS Sync] Android 13+ restricted settings likely blocking SMS permissions');
          console.log('[SMS Sync] User must: App Info → ⋮ → Allow restricted settings → Permissions → SMS → Allow');
        }
        return;
      }

      console.log('[SMS Sync] SMS permissions granted - starting listener');
      listenerStartedRef.current = true;

      try {
        const cleanup = startSMSListener(
          async (phoneNumber, body) => {
            console.log('[SMS Sync] New SMS received from:', phoneNumber);

            await logDebugEvent(userId!, 'sms_received', 'SMS message received', {
              phone: phoneNumber,
              bodyLength: body.length,
              timestamp: new Date().toISOString(),
            });

            await insertSMSEvent({
              userId: userId!,
              phoneNumber,
              body,
              timestamp: new Date().toISOString(),
            });
          },
          async (error) => {
            console.error('[SMS Sync] SMS listener error:', error);
            listenerStartedRef.current = false;
            cleanupRef.current = null;

            await logDebugEvent(userId!, 'error', 'SMS listener error', {
              error: error?.toString(),
              timestamp: new Date().toISOString(),
            });
          }
        );

        if (cleanup) {
          cleanupRef.current = cleanup;
        }

        console.log('[SMS Sync] SMS listener started successfully');

        await logDebugEvent(userId!, 'listener_start', 'SMS listener started successfully', {
          apiLevel: status.apiLevel,
          timestamp: new Date().toISOString(),
        });
      } catch (error) {
        console.error('[SMS Sync] Failed to start SMS listener:', error);
        listenerStartedRef.current = false;

        await logDebugEvent(userId!, 'error', 'Failed to start SMS listener', {
          error: error?.toString(),
          timestamp: new Date().toISOString(),
        });
      }
    }

    // Log initialization with detailed diagnostics
    void (async () => {
      const status = await getDetailedSMSPermissionStatus();
      await logDebugEvent(userId, 'init', 'SMS sync initializing', {
        platform: Platform.OS,
        apiLevel: status.apiLevel,
        readSms: status.readSms,
        receiveSms: status.receiveSms,
        likelyRestricted: status.likelyRestricted,
        timestamp: new Date().toISOString(),
      });
    })();

    // Initial attempt
    void tryStartListener();

    // Re-check when app returns to foreground (user may have just enabled
    // restricted settings or granted SMS permission in Android Settings)
    function handleAppState(state: AppStateStatus) {
      if (state === 'active' && !listenerStartedRef.current) {
        console.log('[SMS Sync] App foregrounded — re-checking SMS permissions');
        void tryStartListener();
      }
    }

    const appStateSub = AppState.addEventListener('change', handleAppState);

    return () => {
      appStateSub.remove();
      if (cleanupRef.current) {
        cleanupRef.current();
        cleanupRef.current = null;
      }
    };
  }, [userId]);
}

/**
 * Insert SMS event into tm.events table
 */
async function insertSMSEvent(data: {
  userId: string;
  phoneNumber: string;
  body: string;
  timestamp: string;
}) {
  console.log('[SMS Sync] Inserting SMS event:', {
    phone: data.phoneNumber,
    bodyLength: data.body.length,
    timestamp: data.timestamp,
  });

  const { error } = await supabase
    .schema('tm')
    .from('events')
    .insert({
      user_id: data.userId,
      type: 'sms',
      title: `SMS from ${data.phoneNumber}`,
      received_at: data.timestamp,
      meta: {
        direction: 'inbound',
        phone_number: data.phoneNumber,
        message_body: data.body,
        raw: {
          date: Date.now(),
        },
      },
    });

  if (error) {
    console.error('[SMS Sync] Failed to insert SMS event:', error);

    await logDebugEvent(data.userId, 'error', 'Failed to insert SMS event', {
      phone: data.phoneNumber,
      error: error.message,
      code: error.code,
      timestamp: data.timestamp,
    });
  } else {
    console.log('[SMS Sync] SMS event inserted successfully:', data.phoneNumber);

    await logDebugEvent(data.userId, 'sms_inserted', 'SMS event inserted to database', {
      phone: data.phoneNumber,
      timestamp: data.timestamp,
    });
  }
}
