import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, AppState, AppStateStatus, Platform } from "react-native";
import { useRouter } from "expo-router";
import { ComprehensiveCalendarTemplate } from "../components/templates/ComprehensiveCalendarTemplate";
import { USE_MOCK_CALENDAR } from "@/lib/config";
import { getMockPlannedEventsForDay } from "@/lib/calendar/mock-planned-events";
import {
  getTodayYmd,
  useAppCategoryOverridesStore,
  useEventsStore,
  useAuthStore,
  useOnboardingStore,
  useUserPreferencesStore,
  useDevFlagsStore,
} from "@/stores";
import type { ScheduledEvent } from "@/stores";
import {
  getIosInsightsSupportStatus,
  getCachedScreenTimeSummarySafeAsync,
  getScreenTimeAuthorizationStatusSafeAsync,
  type ScreenTimeAuthorizationStatus,
  type ScreenTimeSummary,
} from "@/lib/ios-insights";
import {
  getUsageAccessAuthorizationStatusSafeAsync,
  getUsageSummarySafeAsync,
  type UsageSummary,
} from "@/lib/android-insights";
import { deriveActualEventsFromScreenTime } from "@/lib/calendar/derive-screen-time-actual-events";
import { buildActualDisplayEvents } from "@/lib/calendar/actual-display-events";
import {
  buildPatternIndex,
  buildPatternIndexFromSlots,
  serializePatternIndex,
  type PatternIndex,
} from "@/lib/calendar/pattern-recognition";
import { useCalendarEventsSync } from "@/lib/supabase/hooks/use-calendar-events-sync";
import {
  ensurePlannedSleepScheduleForDay,
  syncDerivedActualEvents,
  deleteActualCalendarEventsByIds,
} from "@/lib/supabase/services/calendar-events";
import { upsertUserPlaceFromCoordinates } from "@/lib/supabase/services/user-places";
import { useVerification } from "@/lib/calendar/use-verification";
import { syncActualEvidenceBlocks } from "@/lib/supabase/services/actual-evidence-events";
import {
  DERIVED_ACTUAL_PREFIX,
  DERIVED_EVIDENCE_PREFIX,
} from "@/lib/calendar/actual-display-events";
import {
  fetchActivityPatterns,
  upsertActivityPatterns,
} from "@/lib/supabase/services/activity-patterns";
import { fetchUserAppCategoryOverrides } from "@/lib/supabase/services/user-app-categories";
import { fetchUserDataPreferences } from "@/lib/supabase/services/user-preferences";
import { DEFAULT_USER_PREFERENCES } from "@/stores/user-preferences-store";
import { supabase } from "@/lib/supabase/client";
import { formatLocalIso } from "@/lib/calendar/local-time";
import { useLocationBlocksForDay } from "@/lib/hooks/use-location-blocks-for-day";
import { locationBlocksToScheduledEvents } from "@/lib/calendar/location-blocks-to-events";

export default function ComprehensiveCalendarScreen() {
  // ── Feature flag ──────────────────────────────────────────────────────
  // When true, the Actual column is populated from the BRAVO/CHARLIE
  // location-block pipeline instead of the old buildActualDisplayEvents()
  // monster.  Toggle via dev settings or the useDevFlagsStore.
  const USE_NEW_LOCATION_PIPELINE = useDevFlagsStore(
    (s) => s.useNewLocationPipeline,
  );
  const router = useRouter();
  const [status, setStatus] =
    useState<ScreenTimeAuthorizationStatus>("unsupported");
  const [summary, setSummary] = useState<ScreenTimeSummary | null>(null);
  const [usageSummary, setUsageSummary] = useState<UsageSummary | null>(null);
  const isMountedRef = useRef(true);

  const supportStatus = useMemo(() => getIosInsightsSupportStatus(), []);
  const setDerivedActualEvents = useEventsStore(
    (state) => state.setDerivedActualEvents,
  );
  const appCategoryOverrides = useAppCategoryOverridesStore(
    (state) => state.overrides,
  );
  const setAppCategoryOverrides = useAppCategoryOverridesStore(
    (state) => state.setOverrides,
  );
  const userPreferences = useUserPreferencesStore((state) => state.preferences);
  const setUserPreferences = useUserPreferencesStore(
    (state) => state.setPreferences,
  );

  const selectedDateYmd = useEventsStore((s) => s.selectedDateYmd);
  const setSelectedDateYmd = useEventsStore((s) => s.setSelectedDateYmd);
  const plannedEvents = useEventsStore((s) => s.scheduledEvents);
  const plannedCount = useEventsStore(
    (s) => (s.plannedEventsByDate[s.selectedDateYmd] ?? []).length,
  );
  const setPlannedEventsForDate = useEventsStore(
    (s) => s.setPlannedEventsForDate,
  );

  const userId = useAuthStore((s) => s.user?.id ?? null);
  const wakeTimeIso = useOnboardingStore((s) => s.wakeTime);
  const sleepTimeIso = useOnboardingStore((s) => s.sleepTime);
  const updateScheduledEvent = useEventsStore((s) => s.updateScheduledEvent);
  const removeScheduledEvent = useEventsStore((s) => s.removeScheduledEvent);
  const setActualDateYmd = useEventsStore((s) => s.setActualDateYmd);
  const actualDateYmd = useEventsStore((s) => s.actualDateYmd);
  const actualEvents = useEventsStore((s) => s.actualEvents);
  const setActualEventsForDate = useEventsStore(
    (s) => s.setActualEventsForDate,
  );
  const updateActualEvent = useEventsStore((s) => s.updateActualEvent);
  const removeActualEvent = useEventsStore((s) => s.removeActualEvent);
  const derivedActualEvents = useEventsStore((s) => s.derivedActualEvents);
  const [patternIndex, setPatternIndex] = useState<PatternIndex | null>(null);

  // ── New BRAVO/CHARLIE location-block pipeline ──────────────────────────
  const {
    blocks: locationBlocks,
    isLoading: blocksLoading,
    refresh: refreshBlocks,
  } = useLocationBlocksForDay({
    userId: userId ?? "",
    date: selectedDateYmd,
    enabled: USE_NEW_LOCATION_PIPELINE && !!userId,
  });

  const handleCalendarSyncError = useCallback((error: Error) => {
    if (__DEV__) {
      console.error("[Calendar] Failed to load planned events:", error.message);
    }
  }, []);

  const {
    loadPlannedForDay,
    loadActualForDay,
    loadActualForRange,
    updatePlanned,
    updateActual,
    deletePlanned,
    deleteActual,
  } = useCalendarEventsSync({
    onError: handleCalendarSyncError,
  });

  // Verification: cross-reference planned events with evidence (location, screen time, health)
  const {
    actualBlocks,
    evidence,
    verificationResults,
    refresh: refreshVerification,
  } = useVerification(plannedEvents, selectedDateYmd, {
    autoFetch: true,
    appCategoryOverrides,
    verificationStrictness: userPreferences.verificationStrictness,
    onError: (err) => {
      if (__DEV__) {
        console.warn("[Calendar] Verification error:", err.message);
      }
    },
  });

  const selectedDate = useMemo(
    () => ymdToDate(selectedDateYmd),
    [selectedDateYmd],
  );

  useEffect(() => {
    setSelectedDateYmd(getTodayYmd());
  }, [setSelectedDateYmd]);

  const evidenceSyncRef = useRef<{ ymd: string; fingerprint: string } | null>(
    null,
  );
  const derivedEventsSyncRef = useRef<{
    ymd: string;
    fingerprint: string;
  } | null>(null);
  const derivedEventsSyncAtRef = useRef<number | null>(null);
  const cleanupRef = useRef<Set<string>>(new Set());

  const isStale = useCallback(
    (generatedAtIso: string | undefined, maxAgeMinutes: number): boolean => {
      if (!generatedAtIso) return true;
      const parsed = new Date(generatedAtIso);
      if (Number.isNaN(parsed.getTime())) return true;
      return Date.now() - parsed.getTime() > maxAgeMinutes * 60_000;
    },
    [],
  );

  useEffect(() => {
    if (USE_MOCK_CALENDAR) {
      if (plannedCount > 0) return;
      setPlannedEventsForDate(
        selectedDateYmd,
        getMockPlannedEventsForDay(selectedDateYmd),
      );
      return;
    }

    if (!userId) return;
    let cancelled = false;
    (async () => {
      // Ensure sleep schedule exists (for today + previous day so morning sleep appears).
      try {
        const prev = new Date(selectedDate);
        prev.setDate(prev.getDate() - 1);
        const prevYmd = dateToYmd(prev);
        await ensurePlannedSleepScheduleForDay({
          userId,
          startYmd: prevYmd,
          wakeTimeIso,
          sleepTimeIso,
        });
        await ensurePlannedSleepScheduleForDay({
          userId,
          startYmd: selectedDateYmd,
          wakeTimeIso,
          sleepTimeIso,
        });
      } catch (error) {
        if (__DEV__) {
          console.warn("[Calendar] Failed to ensure sleep schedule:", error);
        }
      }

      const events = await loadPlannedForDay(selectedDateYmd);
      if (cancelled) return;
      setPlannedEventsForDate(selectedDateYmd, events);
    })();
    return () => {
      cancelled = true;
    };
  }, [
    loadPlannedForDay,
    plannedCount,
    selectedDate,
    selectedDateYmd,
    setPlannedEventsForDate,
    sleepTimeIso,
    userId,
    wakeTimeIso,
  ]);

  useEffect(() => {
    if (actualDateYmd !== selectedDateYmd) {
      setActualDateYmd(selectedDateYmd);
    }
    if (!userId) return;
    let cancelled = false;
    (async () => {
      const events = await loadActualForDay(selectedDateYmd);
      if (cancelled) return;
      setActualEventsForDate(selectedDateYmd, events);
      if (cleanupRef.current.has(selectedDateYmd)) return;
      cleanupRef.current.add(selectedDateYmd);
      const toRemove: string[] = [];
      const overlaps = (a: ScheduledEvent, b: ScheduledEvent) => {
        const start = Math.max(a.startMinutes, b.startMinutes);
        const end = Math.min(
          a.startMinutes + a.duration,
          b.startMinutes + b.duration,
        );
        return end > start;
      };
      for (const event of events) {
        const sourceId = event.meta?.source_id;
        if (!sourceId || typeof sourceId !== "string") continue;
        if (
          !sourceId.startsWith("derived_actual:") &&
          !sourceId.startsWith("derived_evidence:")
        )
          continue;
        const hasOverlap = events.some((other) => {
          if (other.id === event.id) return false;
          const otherSourceId = other.meta?.source_id;
          if (!otherSourceId || typeof otherSourceId !== "string") return false;
          if (
            !otherSourceId.startsWith("derived_actual:") &&
            !otherSourceId.startsWith("derived_evidence:")
          ) {
            return false;
          }
          if (!overlaps(event, other)) return false;
          const eventKind = event.meta?.kind;
          const otherKind = other.meta?.kind;
          return Boolean(eventKind && otherKind && eventKind === otherKind);
        });
        if (hasOverlap) {
          toRemove.push(event.id);
        }
      }
      if (toRemove.length > 0) {
        try {
          await deleteActualCalendarEventsByIds(userId, toRemove);
          if (cancelled) return;
          setActualEventsForDate(
            selectedDateYmd,
            events.filter((item) => !toRemove.includes(item.id)),
          );
        } catch (error) {
          if (__DEV__) {
            console.warn(
              "[Calendar] Failed cleanup of derived overlaps:",
              error,
            );
          }
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    actualDateYmd,
    loadActualForDay,
    selectedDateYmd,
    setActualDateYmd,
    setActualEventsForDate,
    userId,
  ]);

  useEffect(() => {
    if (!userId) {
      setAppCategoryOverrides({});
      return;
    }
    let cancelled = false;
    (async () => {
      const overrides = await fetchUserAppCategoryOverrides(userId);
      if (cancelled) return;
      setAppCategoryOverrides(overrides);
    })();
    return () => {
      cancelled = true;
    };
  }, [setAppCategoryOverrides, userId]);

  useEffect(() => {
    if (!userId) {
      setUserPreferences(DEFAULT_USER_PREFERENCES);
      return;
    }
    let cancelled = false;
    (async () => {
      const preferences = await fetchUserDataPreferences(userId);
      if (cancelled) return;
      setUserPreferences(preferences);
    })();
    return () => {
      cancelled = true;
    };
  }, [setUserPreferences, userId]);

  useEffect(() => {
    if (!userId || USE_MOCK_CALENDAR) {
      setPatternIndex(null);
      return;
    }
    let cancelled = false;
    const run = async () => {
      const baseDate = ymdToDate(selectedDateYmd);
      const start = new Date(baseDate);
      start.setDate(start.getDate() - 14);
      const startYmd = dateToYmd(start);
      const endYmd = dateToYmd(baseDate);
      const stored = await fetchActivityPatterns(userId);
      if (cancelled) return;
      if (stored?.slots?.length) {
        setPatternIndex(buildPatternIndexFromSlots(stored.slots));
      }
      const history = await loadActualForRange(startYmd, endYmd);
      if (cancelled) return;
      const filtered = history.filter((entry) => entry.ymd !== selectedDateYmd);
      const nextIndex = buildPatternIndex(filtered);
      setPatternIndex(nextIndex);
      await upsertActivityPatterns({
        userId,
        slots: serializePatternIndex(nextIndex),
        windowStartYmd: startYmd,
        windowEndYmd: endYmd,
      });
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [loadActualForRange, selectedDateYmd, userId]);

  const maybeAutoSync = useCallback(async (): Promise<void> => {
    if (Platform.OS !== "ios") return;
    if (supportStatus !== "available") return;

    const nextStatus = await getScreenTimeAuthorizationStatusSafeAsync();
    setStatus(nextStatus);
    if (nextStatus !== "approved") {
      setSummary(null);
      return;
    }

    const cached = await getCachedScreenTimeSummarySafeAsync("today");
    // Important UX choice: Do NOT automatically present the iOS Screen Time report UI when the user
    // opens the calendar. The system report view is intrusive and feels like a modal “pop up”.
    //
    // Instead:
    // - Read cached data if present (non-intrusive).
    // - A future explicit “Sync Screen Time” action can call `presentScreenTimeReportSafeAsync`.
    //
    // Keep the same staleness logic for future explicit sync; for now, just display cached if available.
    if (cached && !isStale(cached.generatedAtIso, 60)) {
      setSummary(cached);
      return;
    }

    setSummary(cached ?? null);
  }, [isStale, supportStatus]);

  useEffect(() => {
    void maybeAutoSync();
  }, [maybeAutoSync]);

  useEffect(() => {
    if (Platform.OS !== "android") return;
    if (selectedDateYmd !== getTodayYmd()) {
      setUsageSummary(null);
      return;
    }
    let cancelled = false;
    const run = async () => {
      const status = await getUsageAccessAuthorizationStatusSafeAsync();
      if (cancelled) return;
      if (status !== "authorized") {
        setUsageSummary(null);
        return;
      }
      const usage = await getUsageSummarySafeAsync("today");
      if (cancelled) return;
      setUsageSummary(usage);
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [selectedDateYmd]);

  const refreshActualEventsForSelectedDay =
    useCallback(async (): Promise<void> => {
      if (!userId) return;
      const events = await loadActualForDay(selectedDateYmd);
      if (!isMountedRef.current) return;
      setActualEventsForDate(selectedDateYmd, events);
    }, [loadActualForDay, selectedDateYmd, setActualEventsForDate, userId]);

  // Core subscription for user_places changes (always active for Core Values)
  useEffect(() => {
    if (!userId) return;
    
    const channel = supabase.channel(`tm-user-places-${userId}`);
    
    // Listen for user_places changes (Core Values) - ALWAYS active
    channel.on(
      "postgres_changes",
      {
        event: "*",
        schema: "tm",
        table: "user_places",
        filter: `user_id=eq.${userId}`,
      },
      () => {
        if (__DEV__) {
          console.log("[Calendar] user_places changed, refreshing location blocks...");
        }
        // Refresh location blocks to pick up new Core Values
        if (USE_NEW_LOCATION_PIPELINE) void refreshBlocks();
        void refreshVerification();
      },
    );
    
    channel.subscribe();
    return () => {
      void channel.unsubscribe();
    };
  }, [userId, refreshBlocks, refreshVerification, USE_NEW_LOCATION_PIPELINE]);

  // Optional subscriptions (gated by realTimeUpdates preference)
  useEffect(() => {
    if (!userId || !userPreferences.realTimeUpdates) return;
    const channel = supabase.channel(`tm-events-${userId}`);
    channel.on(
      "postgres_changes",
      {
        event: "*",
        schema: "tm",
        table: "events",
        filter: `user_id=eq.${userId}`,
      },
      () => {
        void loadPlannedForDay(selectedDateYmd).then((events) => {
          setPlannedEventsForDate(selectedDateYmd, events);
        });
        void refreshActualEventsForSelectedDay();
      },
    );
    channel.on(
      "postgres_changes",
      {
        event: "*",
        schema: "tm",
        table: "screen_time_app_sessions",
        filter: `user_id=eq.${userId}`,
      },
      () => {
        void refreshVerification();
      },
    );
    channel.on(
      "postgres_changes",
      {
        event: "*",
        schema: "tm",
        table: "health_workouts",
        filter: `user_id=eq.${userId}`,
      },
      () => {
        void refreshVerification();
      },
    );
    channel.on(
      "postgres_changes",
      {
        event: "*",
        schema: "tm",
        table: "location_hourly",
        filter: `user_id=eq.${userId}`,
      },
      () => {
        void refreshVerification();
        if (USE_NEW_LOCATION_PIPELINE) void refreshBlocks();
      },
    );
    // Listen for CHARLIE hourly_summaries changes (new pipeline)
    if (USE_NEW_LOCATION_PIPELINE) {
      channel.on(
        "postgres_changes",
        {
          event: "*",
          schema: "tm",
          table: "hourly_summaries",
          filter: `user_id=eq.${userId}`,
        },
        () => {
          void refreshBlocks();
        },
      );
    }
    channel.subscribe();
    return () => {
      void channel.unsubscribe();
    };
  }, [
    loadPlannedForDay,
    refreshActualEventsForSelectedDay,
    refreshBlocks,
    refreshVerification,
    selectedDateYmd,
    setPlannedEventsForDate,
    userId,
    userPreferences.realTimeUpdates,
    USE_NEW_LOCATION_PIPELINE,
  ]);

  const lastAlertRef = useRef<string>("");
  useEffect(() => {
    if (!userPreferences.verificationAlerts) return;
    if (!verificationResults || verificationResults.size === 0) return;
    const flagged = plannedEvents.filter((event) => {
      const result = verificationResults.get(event.id);
      return (
        result?.status === "contradicted" || result?.status === "distracted"
      );
    });
    const actionable = flagged.filter((event) => event.category !== "sleep" && !event.isAllDay);
    if (actionable.length === 0) return;
    const alertKey = actionable.map((event) => event.id).join("|");
    if (alertKey === lastAlertRef.current) return;
    lastAlertRef.current = alertKey;
    const preview = actionable
      .slice(0, 3)
      .map((event) => event.title)
      .join(", ");
    const suffix = actionable.length > 3 ? "…" : "";
    Alert.alert(
      "Verification alert",
      `We found conflicts for: ${preview}${suffix}`,
    );
  }, [plannedEvents, userPreferences.verificationAlerts, verificationResults]);

  useEffect(() => {
    // Derive “display actual” events when Screen Time is present; otherwise clear derivation.
    if (!(supportStatus === "available" && status === "approved" && summary)) {
      setDerivedActualEvents(null);
      return;
    }

    // Remove the hardcoded demo Screen Time block when we have real Screen Time data.
    const baseActualEvents = actualEvents.filter(
      (e) => e.id !== "a_screen_time",
    );

    const derived = deriveActualEventsFromScreenTime({
      existingActualEvents: baseActualEvents,
      screenTimeSummary: summary,
      appCategoryOverrides,
    });

    setDerivedActualEvents(derived);
  }, [
    actualEvents,
    appCategoryOverrides,
    setDerivedActualEvents,
    status,
    summary,
    supportStatus,
  ]);

  // Actual events are Supabase-backed (no mock defaults). Screen Time derivation remains separate.
  const displayActualEvents = actualEvents;

  // Refresh actual events when the app returns to foreground while this screen is mounted.
  useEffect(() => {
    isMountedRef.current = true;
    const subscription = AppState.addEventListener(
      "change",
      (nextAppState: AppStateStatus) => {
        if (nextAppState !== "active") return;
        void refreshActualEventsForSelectedDay();
        if (USE_NEW_LOCATION_PIPELINE) void refreshBlocks();
      },
    );
    return () => {
      isMountedRef.current = false;
      subscription.remove();
    };
  }, [refreshActualEventsForSelectedDay]);

  // While the calendar screen is visible, periodically refresh actual events.
  // This allows backend ingested Google events (e.g. every ~4h) to appear without requiring navigation.
  useEffect(() => {
    if (!userId) return;
    const interval = setInterval(() => {
      void refreshActualEventsForSelectedDay();
      if (USE_NEW_LOCATION_PIPELINE) void refreshBlocks();
    }, 30 * 60_000); // 30 minutes
    return () => clearInterval(interval);
  }, [refreshActualEventsForSelectedDay, userId]);

  const openAddEventPicker = useCallback(
    (column?: "planned" | "actual", startMinutes?: number) => {
      router.push({
        pathname: "/add-event",
        params: {
          date: selectedDateYmd,
          column: column ?? "planned",
          startMinutes:
            startMinutes !== undefined ? String(startMinutes) : undefined,
        },
      });
    },
    [router, selectedDateYmd],
  );

  // Combine Supabase actual events with verified/derived actual blocks
  const gapFillingPreference = userPreferences.gapFillingPreference;
  const confidenceThreshold = userPreferences.confidenceThreshold;
  const allowAutoSuggestions = userPreferences.autoSuggestEvents;

  const combinedActualEvents = useMemo(() => {
    // ── NEW pipeline: BRAVO/CHARLIE location blocks ──────────────────────
    if (USE_NEW_LOCATION_PIPELINE) {
      // User-created / user-edited actual events always take priority
      const userActualEvents = displayActualEvents.filter(
        (e) =>
          e.meta?.source === "user" ||
          e.meta?.source === "actual_adjust",
      );

      return locationBlocksToScheduledEvents({
        blocks: locationBlocks,
        ymd: selectedDateYmd,
        plannedEvents,
        userActualEvents,
      });
    }

    // ── OLD pipeline (legacy — kept for rollback) ────────────────────────
    return buildActualDisplayEvents({
      ymd: selectedDateYmd,
      plannedEvents,
      actualEvents: displayActualEvents,
      derivedActualEvents,
      actualBlocks,
      evidence,
      verificationResults,
      usageSummary,
      patternIndex,
      appCategoryOverrides,
      gapFillingPreference,
      confidenceThreshold,
      allowAutoSuggestions,
    });
  }, [
    locationBlocks,
    actualBlocks,
    appCategoryOverrides,
    derivedActualEvents,
    displayActualEvents,
    evidence,
    plannedEvents,
    patternIndex,
    selectedDateYmd,
    gapFillingPreference,
    confidenceThreshold,
    allowAutoSuggestions,
    usageSummary,
    verificationResults,
  ]);

  useEffect(() => {
    if (USE_NEW_LOCATION_PIPELINE) return; // Old pipeline only
    if (!userId) return;
    if (!actualBlocks || actualBlocks.length === 0) return;
    const fingerprint = actualBlocks
      .map(
        (block) => `${block.source}:${block.startMinutes}:${block.endMinutes}`,
      )
      .join("|");
    if (
      evidenceSyncRef.current?.ymd === selectedDateYmd &&
      evidenceSyncRef.current?.fingerprint === fingerprint
    ) {
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        await syncActualEvidenceBlocks({
          userId,
          ymd: selectedDateYmd,
          blocks: actualBlocks,
        });
        if (cancelled) return;
        evidenceSyncRef.current = { ymd: selectedDateYmd, fingerprint };
        await refreshActualEventsForSelectedDay();
      } catch (error) {
        if (__DEV__) {
          console.warn(
            "[Calendar] Failed to sync actual evidence blocks:",
            error,
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    actualBlocks,
    refreshActualEventsForSelectedDay,
    selectedDateYmd,
    userId,
  ]);

  // Automatically sync derived actual events to Supabase (old pipeline only)
  useEffect(() => {
    if (USE_NEW_LOCATION_PIPELINE) return; // Old pipeline only
    if (!userId || USE_MOCK_CALENDAR) return;
    if (!combinedActualEvents || combinedActualEvents.length === 0) return;

    // Filter for derived events that need to be saved
    const derivedEvents = combinedActualEvents.filter(
      (event) =>
        event.id.startsWith(DERIVED_ACTUAL_PREFIX) ||
        event.id.startsWith(DERIVED_EVIDENCE_PREFIX),
    );

    if (derivedEvents.length === 0) return;

    const now = Date.now();
    const minIntervalMs = 30 * 60_000;
    if (
      derivedEventsSyncAtRef.current &&
      now - derivedEventsSyncAtRef.current < minIntervalMs
    ) {
      return;
    }

    // Create fingerprint to avoid duplicate syncs
    const fingerprint = derivedEvents
      .map((event) => `${event.id}:${event.startMinutes}:${event.duration}`)
      .sort()
      .join("|");

    if (
      derivedEventsSyncRef.current?.ymd === selectedDateYmd &&
      derivedEventsSyncRef.current?.fingerprint === fingerprint
    ) {
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const saved = await syncDerivedActualEvents({
          userId,
          ymd: selectedDateYmd,
          derivedEvents,
        });
        if (cancelled) return;
        if (saved.length > 0) {
          // Refresh actual events to include the newly saved ones
          await refreshActualEventsForSelectedDay();
        }
        derivedEventsSyncRef.current = { ymd: selectedDateYmd, fingerprint };
        derivedEventsSyncAtRef.current = Date.now();
      } catch (error) {
        if (__DEV__) {
          console.warn(
            "[Calendar] Failed to sync derived actual events:",
            error,
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    combinedActualEvents,
    refreshActualEventsForSelectedDay,
    selectedDateYmd,
    userId,
  ]);

  return (
    <ComprehensiveCalendarTemplate
      selectedDate={selectedDate}
      plannedEvents={plannedEvents}
      actualEvents={combinedActualEvents}
      actualEventsLoading={USE_NEW_LOCATION_PIPELINE && blocksLoading}
      onPrevDay={() => {
        const prev = new Date(selectedDate);
        prev.setDate(prev.getDate() - 1);
        setSelectedDateYmd(dateToYmd(prev));
      }}
      onNextDay={() => {
        const next = new Date(selectedDate);
        next.setDate(next.getDate() + 1);
        setSelectedDateYmd(dateToYmd(next));
      }}
      onAddEvent={openAddEventPicker}
      onUpdatePlannedEvent={async (eventId, updates) => {
        const existing = plannedEvents.find((e) => e.id === eventId);
        if (!existing) return;

        const startMinutes = updates.startMinutes ?? existing.startMinutes;
        const duration = updates.duration ?? existing.duration;
        const location = updates.location ?? existing.location;
        const valueLabel = updates.valueLabel ?? existing.meta?.value_label ?? null;
        const valueSubcategory =
          updates.valueSubcategory ?? existing.meta?.value_subcategory ?? null;

        if (USE_MOCK_CALENDAR) {
          updateScheduledEvent(
            {
              ...existing,
              title:
                typeof updates.title === "string" && updates.title.trim()
                  ? updates.title.trim()
                  : existing.title,
              location,
              category: updates.category ?? existing.category,
              isBig3: updates.isBig3 ?? existing.isBig3,
              startMinutes,
              duration,
              meta: {
                ...existing.meta,
                category: updates.category ?? existing.category,
                isBig3: updates.isBig3 ?? existing.isBig3,
                source: "user",
                value_label: valueLabel,
                value_subcategory: valueSubcategory,
              },
            },
            selectedDateYmd,
          );
          return;
        }

        const newStart = new Date(selectedDate);
        newStart.setHours(
          Math.floor(startMinutes / 60),
          startMinutes % 60,
          0,
          0,
        );
        const newEnd = new Date(newStart);
        newEnd.setMinutes(newEnd.getMinutes() + duration);

        // Save Core Value to user_places if valueLabel is set and we have coordinates
        if (valueLabel && userId && existing.meta?.latitude != null && existing.meta?.longitude != null) {
          try {
            const lat = existing.meta.latitude as number;
            const lng = existing.meta.longitude as number;
            const label = location || existing.title || "Location";
            
            if (__DEV__) {
              console.log("[Calendar] [Planned] Saving Core Value:", {
                valueLabel,
                valueSubcategory,
                lat,
                lng,
                label,
              });
            }
            
            await upsertUserPlaceFromCoordinates({
              userId,
              label,
              latitude: lat,
              longitude: lng,
              category: null,
              radiusMeters: 100,
              valueLabel,
              valueSubcategory,
            });

            // Refresh location blocks to pick up the new Core Value
            if (USE_NEW_LOCATION_PIPELINE) {
              await refreshBlocks();
            }
          } catch (err) {
            console.error("[Calendar] [Planned] Failed to save Core Value:", err);
            Alert.alert(
              "Save Error",
              `Failed to save Core Value: ${err instanceof Error ? err.message : String(err)}`
            );
            return; // Don't proceed with updating the event if Core Value save failed
          }
        }

        const updated = await updatePlanned(eventId, {
          title:
            typeof updates.title === "string" && updates.title.trim()
              ? updates.title.trim()
              : undefined,
          description: existing.description,
          location,
          scheduledStartIso: formatLocalIso(newStart),
          scheduledEndIso: formatLocalIso(newEnd),
          meta: {
            ...existing.meta,
            category: updates.category ?? existing.category,
            isBig3: updates.isBig3 ?? existing.isBig3,
            source: "user",
            value_label: valueLabel,
            value_subcategory: valueSubcategory,
          },
        });

        updateScheduledEvent(updated, selectedDateYmd);
      }}
      onDeletePlannedEvent={async (eventId) => {
        if (USE_MOCK_CALENDAR) {
          removeScheduledEvent(eventId, selectedDateYmd);
          return;
        }
        await deletePlanned(eventId);
        removeScheduledEvent(eventId, selectedDateYmd);
      }}
      onUpdateActualEvent={async (eventId, updates) => {
        const existing = displayActualEvents.find((e) => e.id === eventId);
        if (!existing) return;

        const startMinutes = updates.startMinutes ?? existing.startMinutes;
        const duration = updates.duration ?? existing.duration;
        const location = updates.location ?? existing.location;
        const valueLabel = updates.valueLabel ?? existing.meta?.value_label ?? null;
        const valueSubcategory =
          updates.valueSubcategory ?? existing.meta?.value_subcategory ?? null;

        // Check if this is a location block (derived event, not a database event)
        const isLocationBlock = eventId.startsWith('lb:');

        if (USE_MOCK_CALENDAR) {
          updateActualEvent(
            {
              ...existing,
              title:
                typeof updates.title === "string" && updates.title.trim()
                  ? updates.title.trim()
                  : existing.title,
              location,
              category: updates.category ?? existing.category,
              isBig3: updates.isBig3 ?? existing.isBig3,
              startMinutes,
              duration,
              meta: {
                ...existing.meta,
                category: updates.category ?? existing.category,
                isBig3: updates.isBig3 ?? existing.isBig3,
                source: "user",
                value_label: valueLabel,
                value_subcategory: valueSubcategory,
              },
            },
            selectedDateYmd,
          );
          return;
        }

        // Save Core Value to user_places if valueLabel is set and we have coordinates
        if (valueLabel && userId && existing.meta?.latitude != null && existing.meta?.longitude != null) {
          try {
            const lat = existing.meta.latitude as number;
            const lng = existing.meta.longitude as number;
            const label = location || existing.title || "Location";
            
            if (__DEV__) {
              console.log("[Calendar] [Actual] Saving Core Value:", {
                eventId,
                isLocationBlock,
                valueLabel,
                valueSubcategory,
                lat,
                lng,
                label,
              });
            }
            
            await upsertUserPlaceFromCoordinates({
              userId,
              label,
              latitude: lat,
              longitude: lng,
              category: null,
              radiusMeters: 100,
              valueLabel,
              valueSubcategory,
            });

            // Refresh location blocks to pick up the new Core Value
            if (USE_NEW_LOCATION_PIPELINE) {
              await refreshBlocks();
            }

            // If this is a location block, we're done - don't try to update database
            if (isLocationBlock) {
              if (__DEV__) {
                console.log("[Calendar] [Actual] Location block saved, skipping database update");
              }
              return;
            }
          } catch (err) {
            console.error("[Calendar] [Actual] Failed to save Core Value:", err);
            Alert.alert(
              "Save Error",
              `Failed to save Core Value: ${err instanceof Error ? err.message : String(err)}`
            );
            return;
          }
        }

        // If this is a location block with no Core Value change, don't try to update database
        if (isLocationBlock) {
          if (__DEV__) {
            console.log("[Calendar] [Actual] Location block - cannot edit in database");
          }
          Alert.alert(
            "Cannot Edit Location Block",
            "This is an automatically detected location. To customize it, assign a Core Value first."
          );
          return;
        }

        const newStart = new Date(selectedDate);
        newStart.setHours(
          Math.floor(startMinutes / 60),
          startMinutes % 60,
          0,
          0,
        );
        const newEnd = new Date(newStart);
        newEnd.setMinutes(newEnd.getMinutes() + duration);

        const updated = await updateActual(eventId, {
          title:
            typeof updates.title === "string" && updates.title.trim()
              ? updates.title.trim()
              : undefined,
          description: existing.description,
          location,
          scheduledStartIso: formatLocalIso(newStart),
          scheduledEndIso: formatLocalIso(newEnd),
          meta: {
            ...existing.meta,
            category: updates.category ?? existing.category,
            isBig3: updates.isBig3 ?? existing.isBig3,
            source: "user",
            value_label: valueLabel,
            value_subcategory: valueSubcategory,
          },
        });
        updateActualEvent(updated, selectedDateYmd);
      }}
      onDeleteActualEvent={async (eventId) => {
        await deleteActual(eventId);
        removeActualEvent(eventId, selectedDateYmd);
      }}
      onAddPlace={async (placeLabel) => {
        // Refresh location blocks to pick up the new place label
        if (USE_NEW_LOCATION_PIPELINE) {
          await refreshBlocks();
        }
        // Refresh actual events to show updated labels
        await refreshActualEventsForSelectedDay();
      }}
    />
  );
}

function ymdToDate(ymd: string): Date {
  const match = ymd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return new Date();
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  return new Date(year, month, day);
}

function dateToYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
