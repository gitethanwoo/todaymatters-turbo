import { GradientButton } from '@/components/atoms';
import { LinearGradient } from 'expo-linear-gradient';
import { StatusBar } from 'expo-status-bar';
import { ArrowLeft, Smartphone, CheckCircle, XCircle, Loader, Play, Square, RefreshCw } from 'lucide-react-native';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { DeviceActivitySelectionView } from 'react-native-device-activity';
import type { ScreenTimeEvent } from '@/hooks/use-screen-time';

interface ScreenTimeTemplateProps {
  isAuthorized: boolean;
  isLoading: boolean;
  error: string | null;
  events: ScreenTimeEvent[];
  activities: string[];
  isMonitoring: boolean;
  hasSelection: boolean;
  onRequestAuthorization: () => void;
  onStartMonitoring: (minutes: number) => void;
  onStopMonitoring: () => void;
  onRefreshEvents: () => void;
  onGetUserDefaults: () => Record<string, unknown>;
  onSelectionChange: (token: string) => void;
  onBack?: () => void;
}

export const ScreenTimeTemplate = ({
  isAuthorized,
  isLoading,
  error,
  events,
  activities,
  isMonitoring,
  hasSelection,
  onRequestAuthorization,
  onStartMonitoring,
  onStopMonitoring,
  onRefreshEvents,
  onGetUserDefaults,
  onSelectionChange,
  onBack,
}: ScreenTimeTemplateProps) => {
  return (
    <LinearGradient
      colors={['#f8fafc', '#eff6ff', '#f0f9ff']}
      start={{ x: 0, y: 0 }}
      end={{ x: 0, y: 1 }}
      style={styles.gradient}
    >
      <StatusBar style="dark" />
      <SafeAreaView style={styles.safeArea}>
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
        >
          {/* Header */}
          <View className="flex-row items-center justify-between">
            {onBack && (
              <Pressable
                accessibilityRole="button"
                onPress={onBack}
                className="flex-row items-center gap-1 px-3 py-1.5 rounded-full bg-white/80 active:opacity-70"
              >
                <ArrowLeft size={14} color="#334155" />
                <Text className="text-xs font-semibold text-slate-700">Back</Text>
              </Pressable>
            )}
            <Text className="text-sm font-semibold text-slate-500">Screen Time</Text>
          </View>

          {/* Title */}
          <View className="mt-8 gap-3">
            <View className="flex-row items-center gap-3">
              <View className="w-12 h-12 rounded-2xl items-center justify-center bg-orange-500">
                <Smartphone size={24} color="#fff" />
              </View>
              <Text className="text-3xl font-extrabold text-slate-900 tracking-tight flex-1">
                Screen Time
              </Text>
            </View>
            <Text className="text-base leading-6 text-slate-600">
              Track how you spend time on your device. Select apps, then start monitoring.
            </Text>
          </View>

          {/* Authorization Status */}
          <View className="mt-8 p-4 rounded-2xl bg-white shadow-sm">
            <Text className="text-lg font-bold text-slate-900 mb-3">Authorization Status</Text>
            <View className="flex-row items-center gap-3">
              {isLoading ? (
                <>
                  <Loader size={24} color="#3b82f6" />
                  <Text className="text-base text-slate-600">Requesting authorization...</Text>
                </>
              ) : isAuthorized ? (
                <>
                  <CheckCircle size={24} color="#22c55e" />
                  <Text className="text-base text-green-600 font-medium">Authorized</Text>
                </>
              ) : (
                <>
                  <XCircle size={24} color="#ef4444" />
                  <Text className="text-base text-slate-600">Not authorized</Text>
                </>
              )}
            </View>
            {error && (
              <View className="mt-3 p-3 rounded-xl bg-red-50">
                <Text className="text-sm text-red-600">{error}</Text>
              </View>
            )}
            {!isAuthorized && !isLoading && (
              <View className="mt-4">
                <GradientButton
                  label="Request Authorization"
                  onPress={onRequestAuthorization}
                />
              </View>
            )}
          </View>

          {/* App Selection */}
          {isAuthorized && (
            <View className="mt-6">
              <View className="flex-row items-center justify-between mb-3">
                <Text className="text-lg font-bold text-slate-900">1. Select Apps to Monitor</Text>
                {hasSelection && (
                  <View className="px-2 py-1 rounded-full bg-green-100">
                    <Text className="text-xs font-semibold text-green-700">✓ Selected</Text>
                  </View>
                )}
              </View>
              <Text className="text-sm text-slate-500 mb-4">
                Tap to choose which apps you want to track.
              </Text>
              <View className="rounded-2xl overflow-hidden bg-white shadow-sm" style={styles.pickerContainer}>
                <DeviceActivitySelectionView
                  style={styles.picker}
                  onSelectionChange={(e) => {
                    const selection = e.nativeEvent?.familyActivitySelection;
                    console.log('📱 Selection event:', JSON.stringify(e.nativeEvent, null, 2));
                    if (selection) {
                      onSelectionChange(selection);
                    }
                  }}
                />
              </View>
            </View>
          )}

          {/* Monitoring Controls */}
          {isAuthorized && (
            <View className="mt-6 p-4 rounded-2xl bg-white shadow-sm">
              <Text className="text-lg font-bold text-slate-900 mb-3">2. Start Monitoring</Text>
              <Text className="text-sm text-slate-500 mb-4">
                Set a threshold and monitor. Events will be logged when threshold is hit.
              </Text>

              <View className="flex-row gap-3 mb-4">
                <Pressable
                  onPress={() => onStartMonitoring(1)}
                  disabled={isMonitoring || !hasSelection}
                  className={`flex-1 flex-row items-center justify-center gap-2 py-3 rounded-xl ${isMonitoring || !hasSelection ? 'bg-slate-200' : 'bg-green-500'}`}
                >
                  <Play size={18} color={isMonitoring || !hasSelection ? '#94a3b8' : '#fff'} />
                  <Text className={`font-semibold ${isMonitoring || !hasSelection ? 'text-slate-400' : 'text-white'}`}>
                    Start (1 min)
                  </Text>
                </Pressable>

                <Pressable
                  onPress={onStopMonitoring}
                  disabled={!isMonitoring}
                  className={`flex-1 flex-row items-center justify-center gap-2 py-3 rounded-xl ${!isMonitoring ? 'bg-slate-200' : 'bg-red-500'}`}
                >
                  <Square size={18} color={!isMonitoring ? '#94a3b8' : '#fff'} />
                  <Text className={`font-semibold ${!isMonitoring ? 'text-slate-400' : 'text-white'}`}>
                    Stop
                  </Text>
                </Pressable>
              </View>

              {isMonitoring && (
                <View className="p-3 rounded-xl bg-green-50">
                  <Text className="text-sm text-green-700 font-medium">
                    ✓ Monitoring active. Use your phone for 1 minute then check events.
                  </Text>
                </View>
              )}
            </View>
          )}

          {/* Active Activities */}
          {isAuthorized && activities.length > 0 && (
            <View className="mt-6 p-4 rounded-2xl bg-white shadow-sm">
              <Text className="text-lg font-bold text-slate-900 mb-3">Active Monitors</Text>
              {activities.map((activity, i) => (
                <Text key={i} className="text-sm text-slate-600 font-mono">
                  • {activity}
                </Text>
              ))}
            </View>
          )}

          {/* Events Display */}
          {isAuthorized && (
            <View className="mt-6 p-4 rounded-2xl bg-white shadow-sm">
              <View className="flex-row items-center justify-between mb-3">
                <Text className="text-lg font-bold text-slate-900">3. Events</Text>
                <Pressable
                  onPress={onRefreshEvents}
                  className="flex-row items-center gap-1 px-3 py-1.5 rounded-full bg-blue-100 active:opacity-70"
                >
                  <RefreshCw size={14} color="#2563eb" />
                  <Text className="text-xs font-semibold text-blue-600">Refresh</Text>
                </Pressable>
              </View>

              {events.length === 0 ? (
                <Text className="text-sm text-slate-500">
                  No events yet. Start monitoring, use selected apps for 1+ min, then refresh.
                </Text>
              ) : (
                <View className="gap-2">
                  {events.map((event, i) => (
                    <View key={i} className="p-3 rounded-xl bg-slate-50">
                      <Text className="text-sm font-semibold text-slate-800">
                        {event.eventName}
                      </Text>
                      <Text className="text-xs text-slate-500 mt-1">
                        Activity: {event.activityName}
                      </Text>
                      <Text className="text-xs text-slate-500">
                        Callback: {event.callbackName}
                      </Text>
                      <Text className="text-xs text-slate-400 mt-1">
                        {event.lastCalledAt.toLocaleString()}
                      </Text>
                    </View>
                  ))}
                </View>
              )}
            </View>
          )}

          {/* Debug: User Defaults */}
          {isAuthorized && (
            <View className="mt-6">
              <Pressable
                onPress={() => {
                  const defaults = onGetUserDefaults();
                  console.log('User defaults:', JSON.stringify(defaults, null, 2));
                }}
                className="py-3 rounded-xl bg-slate-200 items-center"
              >
                <Text className="text-sm font-semibold text-slate-600">
                  Log User Defaults (check console)
                </Text>
              </Pressable>
            </View>
          )}

          {/* Info */}
          <View className="mt-6 p-4 rounded-2xl bg-blue-50">
            <Text className="text-sm font-semibold text-blue-900 mb-1">How it works</Text>
            <Text className="text-sm text-blue-700 leading-5">
              1. Select apps/categories to monitor{'\n'}
              2. Start monitoring with a threshold{'\n'}
              3. Use those apps until threshold is hit{'\n'}
              4. Events are logged when threshold triggers
            </Text>
          </View>
        </ScrollView>
      </SafeAreaView>
    </LinearGradient>
  );
};

const styles = StyleSheet.create({
  gradient: {
    flex: 1,
  },
  safeArea: {
    flex: 1,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    paddingHorizontal: 24,
    paddingTop: 20,
    paddingBottom: 32,
  },
  pickerContainer: {
    minHeight: 300,
  },
  picker: {
    flex: 1,
    minHeight: 300,
  },
});
