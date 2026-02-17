/**
 * SMS Debug Screen
 *
 * Self-service debug tool for testing SMS functionality in production builds.
 * Shows permission status, native module availability, and recent logs.
 */

import { useState, useEffect, useCallback } from 'react';
import { View, Text, ScrollView, TouchableOpacity, StyleSheet, RefreshControl, Alert, AppState } from 'react-native';
import { Stack } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CheckCircle, XCircle, AlertCircle, RefreshCw, AlertTriangle } from 'lucide-react-native';
import {
  requestSMSPermissions,
  getDetailedSMSPermissionStatus,
  openAndroidSettings,
  isSmsObserverAvailable,
  isObserving,
  getLastError,
  getMaxSmsId,
  type SMSPermissionStatus,
} from '@/lib/android/sms-service';
import { useAuthStore } from '@/stores';
import { supabase } from '@/lib/supabase/client';

interface DebugLog {
  event_type: string;
  message: string;
  metadata: any;
  created_at: string;
}

export default function SMSDebugScreen() {
  const insets = useSafeAreaInsets();
  const userId = useAuthStore((s) => s.user?.id);

  const [detailedStatus, setDetailedStatus] = useState<SMSPermissionStatus | null>(null);
  const [nativeModuleAvailable, setNativeModuleAvailable] = useState<boolean | null>(null);
  const [observerActive, setObserverActive] = useState<boolean | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);
  const [maxSmsId, setMaxSmsId] = useState<number | null>(null);
  const [recentLogs, setRecentLogs] = useState<DebugLog[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [lastCheck, setLastCheck] = useState<Date | null>(null);

  const checkStatus = useCallback(async () => {
    if (!userId) return;

    setIsRefreshing(true);

    // Get detailed permission status
    const status = await getDetailedSMSPermissionStatus();
    setDetailedStatus(status);

    // Check native module directly
    const moduleExists = isSmsObserverAvailable();
    setNativeModuleAvailable(moduleExists);

    // Check observer state and error info
    try {
      setObserverActive(isObserving());
      setLastError(getLastError());
      setMaxSmsId(getMaxSmsId());
    } catch {
      setObserverActive(null);
      setLastError(null);
      setMaxSmsId(null);
    }

    // Fetch recent logs
    try {
      const { data, error } = await supabase
        .schema('tm')
        .from('sms_debug_logs')
        .select('event_type, message, metadata, created_at')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(15);

      if (!error && data) {
        setRecentLogs(data as DebugLog[]);
      }
    } catch (err) {
      console.error('Failed to fetch debug logs:', err);
    }

    setLastCheck(new Date());
    setIsRefreshing(false);
  }, [userId]);

  useEffect(() => {
    void checkStatus();
  }, [checkStatus]);

  // Auto-refresh when returning from Settings
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void checkStatus();
      }
    });
    return () => sub.remove();
  }, [checkStatus]);

  const handleRequestPermissions = async () => {
    const granted = await requestSMSPermissions();
    if (granted) {
      Alert.alert('Success', 'SMS permissions granted!');
    }
    // Always refresh — user may have partially enabled
    await checkStatus();
  };

  const handleTestInsert = async () => {
    if (!userId) return;

    Alert.alert(
      'Test SMS Capture',
      'This will insert a test SMS event. Have someone send you a text message, then check if it appears in the logs.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Send Test Text Now',
          onPress: async () => {
            await supabase
              .schema('tm')
              .from('sms_debug_logs')
              .insert({
                user_id: userId,
                event_type: 'manual_test',
                message: 'Manual test triggered from debug screen',
                metadata: { timestamp: new Date().toISOString() },
              });

            Alert.alert('Waiting for SMS', 'Send yourself a text message now. Wait 5 seconds, then tap Refresh.');
          },
        },
      ]
    );
  };

  const StatusBadge = ({ status, label }: { status: boolean | null; label: string }) => {
    const icon = status === true
      ? <CheckCircle size={20} color="#10B981" />
      : status === false
      ? <XCircle size={20} color="#EF4444" />
      : <AlertCircle size={20} color="#F59E0B" />;

    const color = status === true ? '#10B981' : status === false ? '#EF4444' : '#F59E0B';

    return (
      <View style={styles.statusRow}>
        {icon}
        <Text style={styles.statusLabel}>{label}</Text>
        <Text style={[styles.statusValue, { color }]}>
          {status === true ? 'OK' : status === false ? 'DENIED' : 'UNKNOWN'}
        </Text>
      </View>
    );
  };

  return (
    <View style={[styles.container, { paddingBottom: insets.bottom }]}>
      <Stack.Screen
        options={{
          title: 'SMS Debug',
          headerStyle: { backgroundColor: '#FFFFFF' },
        }}
      />

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl refreshing={isRefreshing} onRefresh={checkStatus} />
        }
      >
        {/* Status Card */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>SMS System Status</Text>

          {detailedStatus && (
            <View style={styles.apiLevelRow}>
              <Text style={styles.apiLevelLabel}>Android API Level</Text>
              <Text style={styles.apiLevelValue}>{detailedStatus.apiLevel}</Text>
            </View>
          )}

          <StatusBadge
            status={detailedStatus?.readSms ?? null}
            label="READ_SMS Permission"
          />

          <StatusBadge
            status={detailedStatus?.receiveSms ?? null}
            label="RECEIVE_SMS Permission"
          />

          <StatusBadge
            status={nativeModuleAvailable}
            label="SMS Observer Module"
          />

          <StatusBadge
            status={observerActive}
            label="Observer Active"
          />

          {lastError && (
            <View style={styles.apiLevelRow}>
              <Text style={[styles.apiLevelLabel, { color: '#EF4444' }]}>Last Error</Text>
              <Text style={[styles.apiLevelValue, { color: '#EF4444', fontSize: 11 }]} numberOfLines={2}>
                {lastError}
              </Text>
            </View>
          )}

          {maxSmsId !== null && maxSmsId >= 0 && (
            <View style={styles.apiLevelRow}>
              <Text style={styles.apiLevelLabel}>Max SMS ID (polling)</Text>
              <Text style={styles.apiLevelValue}>{maxSmsId}</Text>
            </View>
          )}

          {lastCheck && (
            <Text style={styles.lastCheck}>
              Last checked: {lastCheck.toLocaleTimeString()}
            </Text>
          )}

          {detailedStatus && !detailedStatus.allGranted && (
            <TouchableOpacity
              style={styles.button}
              onPress={handleRequestPermissions}
            >
              <Text style={styles.buttonText}>Grant Permissions</Text>
            </TouchableOpacity>
          )}
        </View>

        {/* Restricted Settings Warning */}
        {detailedStatus?.likelyRestricted && (
          <View style={styles.warningCard}>
            <View style={styles.warningHeader}>
              <AlertTriangle size={22} color="#92400E" />
              <Text style={styles.warningTitle}>Restricted Settings Detected</Text>
            </View>
            <Text style={styles.warningText}>
              Android 13+ (API {detailedStatus.apiLevel}) blocks SMS permissions on sideloaded/dev builds. You must enable "restricted settings" first:
            </Text>
            <Text style={styles.warningSteps}>
              1. Tap "Open App Info" below{'\n'}
              2. Tap the ⋮ menu (top-right corner){'\n'}
              3. Tap "Allow restricted settings"{'\n'}
              4. Verify with your PIN/pattern/fingerprint{'\n'}
              5. Go back, tap "Permissions"{'\n'}
              6. Find "SMS" and set to "Allow"{'\n'}
              7. Return here and tap "Refresh Status"
            </Text>
            <TouchableOpacity
              style={styles.warningButton}
              onPress={openAndroidSettings}
            >
              <Text style={styles.warningButtonText}>Open App Info</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Action Buttons */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Actions</Text>

          <TouchableOpacity
            style={styles.button}
            onPress={handleTestInsert}
          >
            <Text style={styles.buttonText}>Test SMS Capture</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.button, styles.secondaryButton]}
            onPress={checkStatus}
          >
            <RefreshCw size={16} color="#2563EB" style={{ marginRight: 8 }} />
            <Text style={styles.secondaryButtonText}>Refresh Status</Text>
          </TouchableOpacity>
        </View>

        {/* Recent Logs */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Recent Debug Logs</Text>

          {recentLogs.length === 0 ? (
            <Text style={styles.noLogs}>No logs yet. Restart the app to initialize SMS sync.</Text>
          ) : (
            recentLogs.map((log, idx) => (
              <View key={idx} style={styles.logItem}>
                <View style={styles.logHeader}>
                  <Text style={styles.logType}>{log.event_type}</Text>
                  <Text style={styles.logTime}>
                    {new Date(log.created_at).toLocaleTimeString()}
                  </Text>
                </View>
                <Text style={styles.logMessage}>{log.message}</Text>
                {log.metadata && (
                  <Text style={styles.logMeta}>
                    {JSON.stringify(log.metadata, null, 2)}
                  </Text>
                )}
              </View>
            ))
          )}
        </View>

        {/* Instructions */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>How to Test</Text>
          <Text style={styles.instruction}>
            1. Ensure READ_SMS and RECEIVE_SMS both show "OK" above{'\n'}
            2. Ensure "SMS Observer Module" and "Observer Active" show "OK"{'\n'}
            3. If you see the restricted settings warning, follow those steps first{'\n'}
            4. Tap "Test SMS Capture"{'\n'}
            5. Have someone send you a text (SMS or RCS){'\n'}
            6. Wait 5 seconds{'\n'}
            7. Tap "Refresh Status"{'\n'}
            8. Check logs below for "sms_received" event
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#F7FAFF',
  },
  scroll: {
    flex: 1,
  },
  content: {
    padding: 16,
    gap: 16,
  },
  card: {
    backgroundColor: '#FFFFFF',
    borderRadius: 12,
    padding: 16,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 4,
    elevation: 2,
  },
  cardTitle: {
    fontSize: 18,
    fontWeight: '600',
    color: '#111827',
    marginBottom: 12,
  },
  apiLevelRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 6,
    paddingHorizontal: 4,
    marginBottom: 4,
    backgroundColor: '#F3F4F6',
    borderRadius: 6,
  },
  apiLevelLabel: {
    fontSize: 14,
    color: '#6B7280',
  },
  apiLevelValue: {
    fontSize: 14,
    fontWeight: '700',
    color: '#111827',
    fontFamily: 'monospace',
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
    gap: 12,
  },
  statusLabel: {
    flex: 1,
    fontSize: 16,
    color: '#374151',
  },
  statusValue: {
    fontSize: 14,
    fontWeight: '600',
  },
  lastCheck: {
    fontSize: 12,
    color: '#6B7280',
    marginTop: 8,
  },
  button: {
    backgroundColor: '#2563EB',
    borderRadius: 8,
    paddingVertical: 12,
    paddingHorizontal: 16,
    alignItems: 'center',
    marginTop: 12,
    flexDirection: 'row',
    justifyContent: 'center',
  },
  buttonText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '600',
  },
  secondaryButton: {
    backgroundColor: '#EFF6FF',
  },
  secondaryButtonText: {
    color: '#2563EB',
    fontSize: 16,
    fontWeight: '600',
  },
  // Restricted settings warning
  warningCard: {
    backgroundColor: '#FFFBEB',
    borderRadius: 12,
    padding: 16,
    borderWidth: 1,
    borderColor: '#F59E0B',
  },
  warningHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 8,
  },
  warningTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: '#92400E',
  },
  warningText: {
    fontSize: 14,
    color: '#78350F',
    marginBottom: 8,
    lineHeight: 20,
  },
  warningSteps: {
    fontSize: 14,
    color: '#92400E',
    lineHeight: 22,
    fontWeight: '500',
    marginBottom: 12,
  },
  warningButton: {
    backgroundColor: '#F59E0B',
    borderRadius: 8,
    paddingVertical: 12,
    paddingHorizontal: 16,
    alignItems: 'center',
  },
  warningButtonText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '600',
  },
  // Logs
  logItem: {
    borderLeftWidth: 3,
    borderLeftColor: '#2563EB',
    paddingLeft: 12,
    paddingVertical: 8,
    marginBottom: 12,
  },
  logHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  logType: {
    fontSize: 14,
    fontWeight: '600',
    color: '#2563EB',
  },
  logTime: {
    fontSize: 12,
    color: '#6B7280',
  },
  logMessage: {
    fontSize: 14,
    color: '#374151',
    marginBottom: 4,
  },
  logMeta: {
    fontSize: 12,
    color: '#6B7280',
    fontFamily: 'monospace',
  },
  noLogs: {
    fontSize: 14,
    color: '#6B7280',
    fontStyle: 'italic',
  },
  instruction: {
    fontSize: 14,
    color: '#374151',
    lineHeight: 20,
  },
});
