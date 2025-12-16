import { ScreenTimeTemplate } from '@/components/templates';
import { useScreenTime } from '@/hooks/use-screen-time';
import { useRouter } from 'expo-router';

export default function ScreenTimeScreen() {
  const router = useRouter();
  const {
    isAuthorized,
    isLoading,
    error,
    events,
    activities,
    isMonitoring,
    hasSelection,
    requestAuthorization,
    refreshEvents,
    startMonitoring,
    stopMonitoring,
    getUserDefaults,
    handleSelectionChange,
  } = useScreenTime();

  return (
    <ScreenTimeTemplate
      isAuthorized={isAuthorized}
      isLoading={isLoading}
      error={error}
      events={events}
      activities={activities}
      isMonitoring={isMonitoring}
      hasSelection={hasSelection}
      onRequestAuthorization={requestAuthorization}
      onStartMonitoring={startMonitoring}
      onStopMonitoring={stopMonitoring}
      onRefreshEvents={refreshEvents}
      onGetUserDefaults={getUserDefaults}
      onSelectionChange={handleSelectionChange}
      onBack={() => router.back()}
    />
  );
}
