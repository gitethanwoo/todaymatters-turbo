import { useState, useCallback, useEffect } from 'react';
import * as DeviceActivity from 'react-native-device-activity';

export interface ScreenTimeEvent {
  activityName: string;
  callbackName: string;
  eventName?: string;
  lastCalledAt: Date;
}

/**
 * Hook for accessing Apple Screen Time data via FamilyControls API.
 * Requires native build - cannot run in Expo Go.
 */
export const useScreenTime = () => {
  const [isAuthorized, setIsAuthorized] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [events, setEvents] = useState<ScreenTimeEvent[]>([]);
  const [activities, setActivities] = useState<string[]>([]);
  const [isMonitoring, setIsMonitoring] = useState(false);
  const [selectionToken, setSelectionToken] = useState<string | null>(null);

  // Check authorization status on mount
  useEffect(() => {
    const status = DeviceActivity.getAuthorizationStatus();
    setIsAuthorized(status === DeviceActivity.AuthorizationStatus.approved);
    setActivities(DeviceActivity.getActivities());
  }, []);

  // Listen for device activity events
  useEffect(() => {
    const subscription = DeviceActivity.onDeviceActivityMonitorEvent((event) => {
      console.log('📱 Device Activity Event:', JSON.stringify(event, null, 2));
      // Refresh events when we get a monitor event
      refreshEvents();
    });

    return () => subscription.remove();
  }, []);

  const requestAuthorization = useCallback(async () => {
    try {
      setIsLoading(true);
      setError(null);
      await DeviceActivity.requestAuthorization();
      const status = DeviceActivity.getAuthorizationStatus();
      setIsAuthorized(status === DeviceActivity.AuthorizationStatus.approved);
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Authorization failed';
      setError(message);
      setIsAuthorized(false);
    } finally {
      setIsLoading(false);
    }
  }, []);

  const refreshEvents = useCallback(() => {
    try {
      const rawEvents = DeviceActivity.getEvents();
      const currentActivities = DeviceActivity.getActivities();
      const userDefaults = DeviceActivity.userDefaultsAll();

      console.log('📊 Raw events:', JSON.stringify(rawEvents, null, 2));
      console.log('📊 Active monitors:', currentActivities);
      console.log('📊 User defaults keys:', Object.keys(userDefaults));
      console.log('📊 User defaults:', JSON.stringify(userDefaults, null, 2));

      setEvents(rawEvents);
      setActivities(currentActivities);
    } catch (e) {
      console.error('Failed to get events:', e);
    }
  }, []);

  const handleSelectionChange = useCallback((token: string) => {
    console.log('📱 Selection changed, token:', token?.substring(0, 50) + '...');
    setSelectionToken(token);
  }, []);

  const startMonitoring = useCallback(async (thresholdMinutes: number = 1) => {
    try {
      setError(null);

      if (!selectionToken) {
        setError('Please select apps first using the picker above');
        return;
      }

      // Create a schedule that runs all day, every day
      const schedule: DeviceActivity.DeviceActivitySchedule = {
        intervalStart: { hour: 0, minute: 0 },
        intervalEnd: { hour: 23, minute: 59 },
        repeats: true,
      };

      // Create an event that triggers at the threshold using the captured token
      const events: DeviceActivity.DeviceActivityEvent[] = [
        {
          familyActivitySelection: selectionToken,
          threshold: { minute: thresholdMinutes },
          eventName: `threshold_${thresholdMinutes}min`,
          includesPastActivity: true,
        },
      ];

      console.log('🚀 Starting monitoring with token:', selectionToken?.substring(0, 50) + '...');

      await DeviceActivity.startMonitoring(
        `screen_time_monitor_${thresholdMinutes}min`,
        schedule,
        events
      );

      setIsMonitoring(true);
      setActivities(DeviceActivity.getActivities());
      console.log('✅ Started monitoring with threshold:', thresholdMinutes, 'minutes');
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Failed to start monitoring';
      console.error('❌ Start monitoring error:', e);
      setError(message);
    }
  }, [selectionToken]);

  const stopMonitoring = useCallback(() => {
    try {
      DeviceActivity.stopMonitoring();
      setIsMonitoring(false);
      setActivities([]);
      console.log('🛑 Stopped monitoring');
    } catch (e) {
      console.error('Failed to stop monitoring:', e);
    }
  }, []);

  const getUserDefaults = useCallback(() => {
    try {
      const all = DeviceActivity.userDefaultsAll();
      console.log('📦 User defaults:', JSON.stringify(all, null, 2));
      return all;
    } catch (e) {
      console.error('Failed to get user defaults:', e);
      return {};
    }
  }, []);

  return {
    isAuthorized,
    isLoading,
    error,
    events,
    activities,
    isMonitoring,
    hasSelection: !!selectionToken,
    requestAuthorization,
    refreshEvents,
    startMonitoring,
    stopMonitoring,
    getUserDefaults,
    handleSelectionChange,
  };
};
