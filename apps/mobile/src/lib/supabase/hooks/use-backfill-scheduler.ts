/**
 * Backfill Scheduler Hook
 *
 * Detects days with unprocessed GPS data (location_samples exist but no
 * activity_segments) and runs `reprocessDayWithPlaceLookup` to fill them in.
 *
 * WHY: The BRAVO/CHARLIE pipeline runs every 30 min while the app is active.
 * If the app was closed for hours or days, raw GPS samples pile up in
 * `tm.location_samples` but never get transformed into `tm.activity_segments`
 * or `tm.hourly_summaries`. The Activity Timeline shows nothing.
 *
 * STRATEGY:
 * 1. Process today first (most visible to the user)
 * 2. Then yesterday → 30 days back, skipping days without GPS data
 * 3. Serialized (not parallel) to avoid overloading the device
 * 4. Guarded: won't run more than once per hour (AsyncStorage timestamp)
 * 5. Guarded: won't run concurrently (isRunningRef)
 * 6. Skips days that already have window locks + reasonable segment counts
 * 7. Errors on individual days don't stop the backfill
 */

import { useEffect, useRef, useState } from "react";
import { AppState, type AppStateStatus } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useAuthStore } from "@/stores";
import { supabase } from "../client";
import { reprocessDayWithPlaceLookup } from "../services/activity-segments";
import { getLockedWindowsInRange } from "../services/actual-ingestion-window-locks";

// ============================================================================
// Constants
// ============================================================================

/** Minimum interval between backfill runs (1 hour) */
const BACKFILL_COOLDOWN_MS = 60 * 60 * 1000;

/** How many days back to check for missing data */
const BACKFILL_LOOKBACK_DAYS = 30;

/** AsyncStorage key for the last completed backfill timestamp */
const BACKFILL_TIMESTAMP_KEY = "tm:backfill:lastCompletedAt";

/**
 * Minimum number of window locks that indicate a day was reasonably processed.
 * A full day has 48 half-hour windows; 8 locks means ~4 hours were processed
 * which is a reasonable minimum for a day with activity.
 */
const MIN_LOCKS_FOR_PROCESSED_DAY = 8;

/**
 * Minimum number of location samples to consider a day worth backfilling.
 * Fewer than this means there's barely any GPS data to work with.
 */
const MIN_SAMPLES_FOR_BACKFILL = 5;

// ============================================================================
// Helpers
// ============================================================================

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function tmSchema(): any {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-return
  return supabase.schema("tm" as "public");
}

/** Format a Date as "YYYY-MM-DD" in local time. */
function toYmd(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** Get local midnight for a YYYY-MM-DD string. */
function ymdToDate(ymd: string): Date {
  const [year, month, day] = ymd.split("-").map(Number);
  return new Date(year, month - 1, day, 0, 0, 0, 0);
}

/** Subtract N days from a Date. */
function subtractDays(date: Date, days: number): Date {
  const result = new Date(date);
  result.setDate(result.getDate() - days);
  return result;
}

/**
 * Count location_samples for a specific day.
 * Returns 0 if the table doesn't exist or on any error.
 */
async function countLocationSamplesForDay(
  userId: string,
  dateYmd: string,
): Promise<number> {
  try {
    const dayStart = ymdToDate(dateYmd);
    const dayEnd = new Date(dayStart);
    dayEnd.setDate(dayEnd.getDate() + 1);

    const { count, error } = await tmSchema()
      .from("location_samples")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .gte("recorded_at", dayStart.toISOString())
      .lt("recorded_at", dayEnd.toISOString());

    if (error) return 0;
    return count ?? 0;
  } catch {
    return 0;
  }
}

/**
 * Count activity_segments for a specific day.
 * Returns 0 if the table doesn't exist or on any error.
 */
async function countActivitySegmentsForDay(
  userId: string,
  dateYmd: string,
): Promise<number> {
  try {
    const dayStart = ymdToDate(dateYmd);
    const dayEnd = new Date(dayStart);
    dayEnd.setDate(dayEnd.getDate() + 1);

    const { count, error } = await tmSchema()
      .from("activity_segments")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId)
      .gte("started_at", dayStart.toISOString())
      .lt("started_at", dayEnd.toISOString());

    if (error) return 0;
    return count ?? 0;
  } catch {
    return 0;
  }
}

/**
 * Check if a day needs backfill processing.
 *
 * A day needs backfill if:
 * 1. It has location_samples (GPS data was collected)
 * 2. It has zero or very few activity_segments (pipeline didn't run)
 * 3. It doesn't have a healthy number of window locks (wasn't processed live)
 */
async function dayNeedsBackfill(
  userId: string,
  dateYmd: string,
): Promise<boolean> {
  // Step 1: Check if there are enough location samples to be worth processing
  const sampleCount = await countLocationSamplesForDay(userId, dateYmd);
  if (sampleCount < MIN_SAMPLES_FOR_BACKFILL) {
    return false; // No GPS data, nothing to backfill
  }

  // Step 2: Check existing activity segments
  const segmentCount = await countActivitySegmentsForDay(userId, dateYmd);
  if (segmentCount > 0) {
    return false; // Already has segments — skip to avoid overwriting good data
  }

  // Step 3: Check window locks — if the day was processed live, skip it
  const dayStart = ymdToDate(dateYmd);
  const dayEnd = new Date(dayStart);
  dayEnd.setDate(dayEnd.getDate() + 1);

  try {
    const locks = await getLockedWindowsInRange(userId, dayStart, dayEnd);
    if (locks.length >= MIN_LOCKS_FOR_PROCESSED_DAY) {
      return false; // Day was processed live with enough windows
    }
  } catch {
    // If lock check fails, err on the side of processing
  }

  // Has GPS data, no segments, and few/no locks → needs backfill
  return true;
}

/**
 * Check if enough time has passed since the last backfill.
 * Returns true if we should run, false if cooldown hasn't elapsed.
 */
async function isCooldownElapsed(): Promise<boolean> {
  try {
    const lastRun = await AsyncStorage.getItem(BACKFILL_TIMESTAMP_KEY);
    if (!lastRun) return true; // Never run before

    const lastRunTime = new Date(lastRun).getTime();
    if (isNaN(lastRunTime)) return true; // Invalid stored value

    return Date.now() - lastRunTime >= BACKFILL_COOLDOWN_MS;
  } catch {
    return true; // If we can't read, allow the run
  }
}

/** Save the current timestamp as the last backfill completion time. */
async function saveBackfillTimestamp(): Promise<void> {
  try {
    await AsyncStorage.setItem(BACKFILL_TIMESTAMP_KEY, new Date().toISOString());
  } catch {
    // Non-fatal — worst case we run again sooner than intended
  }
}

/** Read the last backfill timestamp from AsyncStorage. */
async function readBackfillTimestamp(): Promise<Date | null> {
  try {
    const value = await AsyncStorage.getItem(BACKFILL_TIMESTAMP_KEY);
    if (!value) return null;
    const date = new Date(value);
    return isNaN(date.getTime()) ? null : date;
  } catch {
    return null;
  }
}

// ============================================================================
// Main backfill logic (non-hook, testable)
// ============================================================================

/**
 * Run the backfill process for a given user.
 *
 * @returns Number of days successfully backfilled.
 */
async function runBackfill(
  userId: string,
  onProgress?: (message: string) => void,
): Promise<number> {
  const today = new Date();
  const todayYmd = toYmd(today);

  // Build the list of candidate days: today first, then yesterday → 30 days back
  const candidateDays: string[] = [todayYmd];
  for (let i = 1; i <= BACKFILL_LOOKBACK_DAYS; i++) {
    candidateDays.push(toYmd(subtractDays(today, i)));
  }

  let daysBackfilled = 0;

  for (const dateYmd of candidateDays) {
    try {
      const needsBackfill = await dayNeedsBackfill(userId, dateYmd);
      if (!needsBackfill) {
        continue;
      }

      onProgress?.(`Backfilling ${dateYmd}...`);
      console.log(`📅 [BackfillScheduler] Processing ${dateYmd}`);

      const result = await reprocessDayWithPlaceLookup(userId, dateYmd, (msg) => {
        if (__DEV__) {
          console.log(`  [Backfill ${dateYmd}] ${msg}`);
        }
      });

      if (result.success) {
        daysBackfilled++;
        console.log(
          `✅ [BackfillScheduler] ${dateYmd}: ${result.segmentsCreated} segments, ` +
          `${result.hoursProcessed} hours, ${result.placesLookedUp} places`,
        );
      } else {
        console.warn(
          `⚠️ [BackfillScheduler] ${dateYmd} failed: ${result.error ?? "unknown"}`,
        );
        // Continue to next day — don't let one failure stop the whole backfill
      }
    } catch (error) {
      console.warn(
        `⚠️ [BackfillScheduler] ${dateYmd} threw:`,
        error instanceof Error ? error.message : error,
      );
      // Continue to next day
    }
  }

  return daysBackfilled;
}

// ============================================================================
// Hook
// ============================================================================

export interface BackfillSchedulerState {
  /** Whether a backfill is currently running */
  isBackfilling: boolean;
  /** Timestamp of the last completed backfill (null if never) */
  lastBackfillAt: Date | null;
}

/**
 * Hook that automatically backfills missing activity segments on app foreground.
 *
 * Call this once in your root layout (_layout.tsx). It will:
 * - Check on mount and on every AppState → "active" transition
 * - Skip if already running or if cooldown hasn't elapsed (1 hour)
 * - Process today first, then yesterday → 30 days back
 * - Only process days that have GPS data but no activity segments
 *
 * @returns Current backfill state for optional UI display
 */
export function useBackfillScheduler(): BackfillSchedulerState {
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  const isRunningRef = useRef(false);
  const [isBackfilling, setIsBackfilling] = useState(false);
  const [lastBackfillAt, setLastBackfillAt] = useState<Date | null>(null);

  // Load the last backfill timestamp on mount
  useEffect(() => {
    void readBackfillTimestamp().then(setLastBackfillAt);
  }, []);

  useEffect(() => {
    if (!isAuthenticated || !userId) return;

    const tryBackfill = async () => {
      // Guard: don't run concurrently
      if (isRunningRef.current) return;

      // Guard: respect cooldown
      const cooldownOk = await isCooldownElapsed();
      if (!cooldownOk) {
        if (__DEV__) {
          console.log("[BackfillScheduler] Skipping — cooldown not elapsed");
        }
        return;
      }

      isRunningRef.current = true;
      setIsBackfilling(true);

      try {
        console.log("[BackfillScheduler] Starting backfill scan...");
        const daysProcessed = await runBackfill(userId);

        // Save completion timestamp regardless of how many days were processed
        // (even 0 means we checked and nothing was needed)
        await saveBackfillTimestamp();
        const now = new Date();
        setLastBackfillAt(now);

        console.log(
          `[BackfillScheduler] Complete — ${daysProcessed} day(s) backfilled`,
        );
      } catch (error) {
        console.warn(
          "[BackfillScheduler] Backfill failed:",
          error instanceof Error ? error.message : error,
        );
      } finally {
        isRunningRef.current = false;
        setIsBackfilling(false);
      }
    };

    // Run on mount
    void tryBackfill();

    // Run on app foreground
    const subscription = AppState.addEventListener(
      "change",
      (state: AppStateStatus) => {
        if (state === "active") {
          void tryBackfill();
        }
      },
    );

    return () => {
      subscription.remove();
    };
  }, [isAuthenticated, userId]);

  return { isBackfilling, lastBackfillAt };
}
