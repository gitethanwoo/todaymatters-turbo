/**
 * React hook to sync incoming SMS messages to Supabase tm.events table
 * Android only - uses @maniac-tech/react-native-expo-read-sms
 */

import { useEffect } from 'react';
import { Platform } from 'react-native';
import { useAuthStore } from '@/stores';
import { startSMSListener, checkSMSPermissions } from '@/lib/android/sms-service';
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
 */
export function useSMSSync() {
  const userId = useAuthStore((s) => s.user?.id);

  useEffect(() => {
    // Only run on Android
    if (Platform.OS !== 'android') {
      console.log('[SMS Sync] Skipping - not Android platform');
      return;
    }

    // Only run if user is authenticated
    if (!userId) {
      console.log('[SMS Sync] Skipping - user not authenticated');
      return;
    }

    console.log('[SMS Sync] Initializing SMS sync for user:', userId);

    // Log initialization
    void logDebugEvent(userId, 'init', 'SMS sync initializing', {
      platform: Platform.OS,
      timestamp: new Date().toISOString(),
    });

    // Check permissions and start listener
    (async () => {
      const hasPermissions = await checkSMSPermissions();
      
      // Log permission check result
      await logDebugEvent(userId, 'permission_check', 'SMS permission check', {
        granted: hasPermissions,
        timestamp: new Date().toISOString(),
      });
      
      if (!hasPermissions) {
        console.log('[SMS Sync] SMS permissions not granted - listener not started');
        console.log('[SMS Sync] User must grant permissions from settings screen');
        return;
      }

      console.log('[SMS Sync] SMS permissions granted - starting listener');

      // Start listening for incoming SMS
      try {
        startSMSListener(
          async (phoneNumber, body) => {
            console.log('[SMS Sync] New SMS received from:', phoneNumber);
            
            // Log SMS received
            await logDebugEvent(userId, 'sms_received', 'SMS message received', {
              phone: phoneNumber,
              bodyLength: body.length,
              timestamp: new Date().toISOString(),
            });
            
            await insertSMSEvent({
              userId,
              phoneNumber,
              body,
              timestamp: new Date().toISOString(),
            });
          },
          async (error) => {
            console.error('[SMS Sync] SMS listener error:', error);
            
            // Log error
            await logDebugEvent(userId, 'error', 'SMS listener error', {
              error: error?.toString(),
              timestamp: new Date().toISOString(),
            });
          }
        );

        console.log('[SMS Sync] SMS listener started successfully');
        
        // Log successful start
        await logDebugEvent(userId, 'listener_start', 'SMS listener started successfully', {
          timestamp: new Date().toISOString(),
        });
      } catch (error) {
        console.error('[SMS Sync] Failed to start SMS listener:', error);
        
        // Log startup error
        await logDebugEvent(userId, 'error', 'Failed to start SMS listener', {
          error: error?.toString(),
          timestamp: new Date().toISOString(),
        });
      }
    })();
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
    
    // Log insert failure
    await logDebugEvent(data.userId, 'error', 'Failed to insert SMS event', {
      phone: data.phoneNumber,
      error: error.message,
      code: error.code,
      timestamp: data.timestamp,
    });
  } else {
    console.log('[SMS Sync] ✅ SMS event inserted successfully:', data.phoneNumber);
    
    // Log insert success
    await logDebugEvent(data.userId, 'sms_inserted', 'SMS event inserted to database', {
      phone: data.phoneNumber,
      timestamp: data.timestamp,
    });
  }
}
