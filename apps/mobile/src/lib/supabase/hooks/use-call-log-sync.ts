/**
 * React hook to sync phone call logs to Supabase tm.events table.
 * Android only — polls call log on mount and app foreground using react-native-call-log.
 */

import { useEffect, useRef } from 'react';
import { Platform, AppState, AppStateStatus } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useAuthStore } from '@/stores';
import {
  checkCallLogPermissions,
  requestCallLogPermissions,
  fetchCallLogsSince,
  type CallLogEntry,
} from '@/lib/android/call-log-service';
import { supabase } from '../client';

const STORAGE_KEY = 'tm:calls:lastSyncedAt';
// Default: sync calls from the last 7 days on first run
const DEFAULT_LOOKBACK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Automatically syncs phone call logs when:
 * - User is authenticated
 * - Platform is Android
 * - Call log permissions are granted
 *
 * Polls on mount and when app returns to foreground.
 */
export function useCallLogSync() {
  const userId = useAuthStore((s) => s.user?.id);
  const syncingRef = useRef(false);

  useEffect(() => {
    if (Platform.OS !== 'android' || !userId) return;

    console.log('[Call Log Sync] Initializing for user:', userId);

    async function syncCallLogs() {
      if (syncingRef.current) return;
      syncingRef.current = true;

      try {
        // Check permissions first
        const hasPermission = await checkCallLogPermissions();
        if (!hasPermission) {
          console.log('[Call Log Sync] Permissions not granted, requesting...');
          const granted = await requestCallLogPermissions();
          if (!granted) {
            console.log('[Call Log Sync] Permissions denied, skipping sync');
            return;
          }
        }

        // Get last synced timestamp
        const lastSyncedRaw = await AsyncStorage.getItem(STORAGE_KEY);
        const lastSyncedAt = lastSyncedRaw
          ? new Date(lastSyncedRaw).getTime()
          : Date.now() - DEFAULT_LOOKBACK_MS;

        console.log(
          '[Call Log Sync] Fetching calls since:',
          new Date(lastSyncedAt).toISOString()
        );

        const calls = await fetchCallLogsSince(lastSyncedAt);

        if (calls.length === 0) {
          console.log('[Call Log Sync] No new calls to sync');
          return;
        }

        console.log(`[Call Log Sync] Syncing ${calls.length} new call(s)`);

        // Build rows for batch insert
        const rows = calls.map((call: CallLogEntry) => ({
          user_id: userId!,
          type: 'phone_call' as const,
          title: call.name || call.phoneNumber || 'Unknown',
          received_at: new Date(call.timestamp).toISOString(),
          meta: {
            phone_number: call.phoneNumber,
            call_type: call.type, // INCOMING / OUTGOING / MISSED
            duration_seconds: call.duration,
            name: call.name,
          },
        }));

        const { error } = await supabase
          .schema('tm')
          .from('events')
          .upsert(rows, { onConflict: 'user_id,type,received_at' });

        if (error) {
          console.error('[Call Log Sync] Insert error:', error);
          return;
        }

        // Persist the latest timestamp we've synced
        const latestTimestamp = Math.max(...calls.map((c) => c.timestamp));
        await AsyncStorage.setItem(
          STORAGE_KEY,
          new Date(latestTimestamp).toISOString()
        );

        console.log(
          `[Call Log Sync] Successfully synced ${calls.length} call(s). Latest:`,
          new Date(latestTimestamp).toISOString()
        );
      } catch (error) {
        console.error('[Call Log Sync] Sync error:', error);
      } finally {
        syncingRef.current = false;
      }
    }

    // Initial sync
    void syncCallLogs();

    // Re-sync when app returns to foreground
    function handleAppState(state: AppStateStatus) {
      if (state === 'active') {
        console.log('[Call Log Sync] App foregrounded — syncing call logs');
        void syncCallLogs();
      }
    }

    const sub = AppState.addEventListener('change', handleAppState);

    return () => {
      sub.remove();
    };
  }, [userId]);
}
