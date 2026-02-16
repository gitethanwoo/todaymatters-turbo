/**
 * SMS Debug Screen
 * 
 * Self-service debug tool for testing SMS functionality in production builds.
 * Shows permission status, native module availability, and recent logs.
 */

import { useState, useEffect, useCallback } from 'react';
import { View, Text, ScrollView, TouchableOpacity, StyleSheet, RefreshControl, Alert } from 'react-native';
import { Stack } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CheckCircle, XCircle, AlertCircle, RefreshCw } from 'lucide-react-native';
import { checkSMSPermissions, requestSMSPermissions } from '@/lib/android/sms-service';
import { useAuthStore } from '@/stores';
import { supabase } from '@/lib/supabase/client';
import { startReadSMS } from '@maniac-tech/react-native-expo-read-sms';

interface DebugLog {
  event_type: string;
  message: string;
  metadata: any;
  created_at: string;
}

export default function SMSDebugScreen() {
  const insets = useSafeAreaInsets();
  const userId = useAuthStore((s) => s.user?.id);
  
  const [permissionStatus, setPermissionStatus] = useState<boolean | null>(null);
  const [nativeModuleAvailable, setNativeModuleAvailable] = useState<boolean | null>(null);
  const [recentLogs, setRecentLogs] = useState<DebugLog[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [lastCheck, setLastCheck] = useState<Date | null>(null);

  const checkStatus = useCallback(async () => {
    if (!userId) return;

    setIsRefreshing(true);
    
    // Check permissions
    const hasPermissions = await checkSMSPermissions();
    setPermissionStatus(hasPermissions);

    // Check native module
    const moduleExists = typeof startReadSMS === 'function';
    setNativeModuleAvailable(moduleExists);

    // Fetch recent logs
    try {
      const { data, error } = await supabase
        .schema('tm')
        .from('sms_debug_logs')
        .select('event_type, message, metadata, created_at')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(10);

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

  const handleRequestPermissions = async () => {
    const granted = await requestSMSPermissions();
    if (granted) {
      Alert.alert('Success', 'SMS permissions granted!');
      await checkStatus();
    }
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
            // Log a test event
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
          {status === true ? 'OK' : status === false ? 'FAILED' : 'UNKNOWN'}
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
          
          <StatusBadge 
            status={permissionStatus} 
            label="SMS Permissions" 
          />
          
          <StatusBadge 
            status={nativeModuleAvailable} 
            label="Native Module" 
          />

          {lastCheck && (
            <Text style={styles.lastCheck}>
              Last checked: {lastCheck.toLocaleTimeString()}
            </Text>
          )}

          {permissionStatus === false && (
            <TouchableOpacity 
              style={styles.button}
              onPress={handleRequestPermissions}
            >
              <Text style={styles.buttonText}>Grant Permissions</Text>
            </TouchableOpacity>
          )}
        </View>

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
            1. Ensure both status checks show "OK" above{'\n'}
            2. Tap "Test SMS Capture"{'\n'}
            3. Have someone send you a text message{'\n'}
            4. Wait 5 seconds{'\n'}
            5. Tap "Refresh Status"{'\n'}
            6. Check logs below for "sms_received" event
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
