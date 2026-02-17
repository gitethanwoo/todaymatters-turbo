/**
 * React hook to sync incoming SMS messages to Supabase tm.events table.
 * Android only — uses expo-sms-observer ContentObserver to capture both SMS and RCS.
 *
 * Architecture:
 * 1. Primary: ContentObserver on content://sms (real-time, fires on new SMS)
 * 2. Fallback: Polling on app foreground (reads new SMS since last known ID)
 *
 * The polling fallback handles:
 * - Android 14+ where ContentObserver may not work for non-default SMS apps
 * - Expo bridgeless mode where reactContext WeakReference is null
 * - Any other case where the observer silently fails
 */

import { useEffect, useRef } from 'react';
import { Platform, AppState, AppStateStatus } from 'react-native';
import { useAuthStore } from '@/stores';
import {
  startSMSListener,
  getDetailedSMSPermissionStatus,
  getLastError,
  pollNewMessages,
  getMaxSmsId,
  isObserving,
} from '@/lib/android/sms-service';
import { supabase } from '../client';

/** Minimum interval between polls (ms) to avoid hammering */
const POLL_COOLDOWN_MS = 10_000; // 10 seconds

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
 * Uses ContentObserver as primary mechanism with polling fallback
 * on app foreground for reliability on Android 14+.
 */
export function useSMSSync() {
  const userId = useAuthStore((s) => s.user?.id);
  const listenerStartedRef = useRef(false);
  const cleanupRef = useRef<(() => void) | null>(null);
  const lastPollSmsIdRef = useRef<number>(-1);
  const lastPollTimeRef = useRef<number>(0);
  const observerWorkingRef = useRef(false);
  const processedIdsRef = useRef(new Set<number>());

  useEffect(() => {
    if (Platform.OS !== 'android' || !userId) return;

    console.log('[SMS Sync] Initializing SMS sync for user:', userId);

    /**
     * Process an SMS message — insert into events table.
     * Deduplicates by SMS ID to avoid double-processing from both
     * observer and polling.
     */
    async function handleSmsMessage(
      smsId: number,
      phoneNumber: string,
      body: string,
      source: 'observer' | 'poll'
    ) {
      // Deduplicate: skip if we've already processed this SMS ID
      if (processedIdsRef.current.has(smsId)) {
        console.log(`[SMS Sync] Skipping duplicate SMS id=${smsId} from ${source}`);
        return;
      }
      processedIdsRef.current.add(smsId);

      // Keep the set from growing unbounded (keep last 200)
      if (processedIdsRef.current.size > 200) {
        const arr = Array.from(processedIdsRef.current);
        processedIdsRef.current = new Set(arr.slice(-100));
      }

      console.log(`[SMS Sync] Processing SMS id=${smsId} from ${source}: ${phoneNumber}`);

      await logDebugEvent(userId!, 'sms_received', `SMS received via ${source}`, {
        smsId,
        phone: phoneNumber,
        bodyLength: body.length,
        source,
        timestamp: new Date().toISOString(),
      });

      await insertSMSEvent({
        userId: userId!,
        phoneNumber,
        body,
        timestamp: new Date().toISOString(),
      });
    }

    /**
     * Get max SMS ID defensively.
     *
     * In stale native builds, getMaxSmsId may be unavailable and return -1.
     */
    function getSafeMaxSmsId(reason: string): number | null {
      const maxId = getMaxSmsId();
      if (!Number.isFinite(maxId) || maxId < 0) {
        console.warn(`[SMS Sync] getMaxSmsId unavailable (${reason})`);
        return null;
      }
      return maxId;
    }

    /**
     * Poll for new SMS messages since last known ID.
     * Used as fallback when ContentObserver isn't working.
     */
    async function pollForNewMessages() {
      const now = Date.now();
      if (now - lastPollTimeRef.current < POLL_COOLDOWN_MS) {
        console.log('[SMS Sync] Poll cooldown — skipping');
        return;
      }
      lastPollTimeRef.current = now;

      try {
        // Initialize high-water mark on first poll
        if (lastPollSmsIdRef.current === -1) {
          const maxId = getSafeMaxSmsId('poll_init');
          if (maxId === null) {
            await logDebugEvent(userId!, 'poll_init_skipped', 'Polling init skipped: getMaxSmsId unavailable', {
              timestamp: new Date().toISOString(),
            });
            return;
          }

          lastPollSmsIdRef.current = maxId;
          console.log('[SMS Sync] Poll initialized with maxId:', lastPollSmsIdRef.current);

          await logDebugEvent(userId!, 'poll_init', 'Polling initialized', {
            maxSmsId: lastPollSmsIdRef.current,
            timestamp: new Date().toISOString(),
          });
          return; // Don't process existing messages on first init
        }

        const newMessages = pollNewMessages(lastPollSmsIdRef.current);
        if (newMessages.length > 0) {
          console.log(`[SMS Sync] Poll found ${newMessages.length} new messages`);

          await logDebugEvent(userId!, 'poll_found', `Poll found ${newMessages.length} new SMS`, {
            count: newMessages.length,
            sinceId: lastPollSmsIdRef.current,
            timestamp: new Date().toISOString(),
          });

          for (const msg of newMessages) {
            // Update high-water mark
            if (msg.id > lastPollSmsIdRef.current) {
              lastPollSmsIdRef.current = msg.id;
            }

            // Only process received messages (type 1 = inbox)
            if (msg.type !== 1) continue;

            await handleSmsMessage(msg.id, msg.address, msg.body, 'poll');
          }
        }
      } catch (error) {
        console.error('[SMS Sync] Poll error:', error);
        await logDebugEvent(userId!, 'poll_error', 'Polling failed', {
          error: String(error),
          timestamp: new Date().toISOString(),
        });
      }
    }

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
        }
        return;
      }

      console.log('[SMS Sync] SMS permissions granted - starting listener');
      listenerStartedRef.current = true;

      try {
        const result = startSMSListener(
          async (phoneNumber, body) => {
            // Observer-sourced messages — we don't have the SMS ID here,
            // but we can use the high-water mark to deduplicate
            observerWorkingRef.current = true;

            // Get the latest ID to use as dedup key.
            // Fallback to timestamp if native max-id API is unavailable.
            const maxId = getSafeMaxSmsId('observer_event') ?? Date.now();
            await handleSmsMessage(maxId, phoneNumber, body, 'observer');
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

        if (result) {
          cleanupRef.current = result.cleanup;

          const observerStarted = result.observerResult.success;
          observerWorkingRef.current = observerStarted;

          console.log('[SMS Sync] SMS listener started. Observer active:', observerStarted);

          await logDebugEvent(userId!, 'listener_start', 'SMS listener started', {
            observerSuccess: observerStarted,
            observerError: result.observerResult.error || null,
            observerMessage: result.observerResult.message || null,
            contextType: result.observerResult.contextType || null,
            apiLevel: status.apiLevel,
            willPoll: !observerStarted,
            timestamp: new Date().toISOString(),
          });

          // Initialize polling high-water mark regardless
          // (we poll as fallback even if observer reports success,
          //  because observer may silently fail on some devices)
          if (lastPollSmsIdRef.current === -1) {
            const maxId = getSafeMaxSmsId('listener_start');
            if (maxId !== null) {
              lastPollSmsIdRef.current = maxId;
              console.log('[SMS Sync] Poll high-water mark initialized:', lastPollSmsIdRef.current);
            } else {
              console.warn('[SMS Sync] Poll high-water mark not initialized (getMaxSmsId unavailable)');
            }
          }
        }
      } catch (error) {
        console.error('[SMS Sync] Failed to start SMS listener:', error);
        listenerStartedRef.current = false;

        await logDebugEvent(userId!, 'error', 'Failed to start SMS listener', {
          error: error?.toString(),
          timestamp: new Date().toISOString(),
        });
      }
    }

    // Log initialization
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

    // On app foreground: re-check permissions AND poll for new messages
    function handleAppState(state: AppStateStatus) {
      if (state === 'active') {
        if (!listenerStartedRef.current) {
          console.log('[SMS Sync] App foregrounded — re-checking SMS permissions');
          void tryStartListener();
        } else {
          // Always poll on foreground as belt-and-suspenders
          console.log('[SMS Sync] App foregrounded — polling for new messages');
          void pollForNewMessages();
        }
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
