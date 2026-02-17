/**
 * Activity Segments Service (BRAVO Layer)
 *
 * Transforms ALPHA layer data (location samples, screen time sessions)
 * into enriched activity segments for the hourly summary pipeline.
 *
 * This is purely algorithmic - no AI calls.
 */

import { supabase } from "../client";
import { handleSupabaseError } from "../utils/error-handler";

// Import for auto place lookup
import type { PlaceLookupResult } from "./location-place-lookup";

// Import for distance verification and confidence scoring
import {
  haversineDistance,
  scorePlaceConfidence,
  formatPlaceName,
  PLACE_MAX_FUZZY_DISTANCE_M,
} from "./place-confidence";

import {
  type EvidenceLocationSample,
  type ScreenTimeSessionRow,
  type HealthWorkoutRow,
  type UserPlaceRow,
  fetchUserPlaces,
} from "./evidence-data";

import {
  generateLocationSegments,
  mergeAdjacentSegments,
  filterShortSegments,
  processSegmentsWithCommutes,
  type LocationSegment,
  type MovementType,
} from "./actual-ingestion";

import {
  type AppCategory,
  type AppSummary,
  type UserAppCategoryOverrides,
  getAppCategory,
} from "./app-categories";

import { fetchUserAppCategoryOverridesForIntent } from "./user-app-categories";

// ============================================================================
// Types
// ============================================================================

/**
 * App usage breakdown within a segment.
 */
export interface AppBreakdownItem {
  /** App identifier (bundle id or app name) */
  appId: string;
  /** Display name of the app */
  displayName: string;
  /** App category */
  category: AppCategory;
  /** Duration in seconds */
  seconds: number;
}

/**
 * Evidence tracking for confidence calculation.
 */
export interface SegmentEvidence {
  /** Number of location samples used */
  locationSamples: number;
  /** Number of screen time sessions used */
  screenSessions: number;
  /** Whether health data was available */
  hasHealthData: boolean;
}

/**
 * Activity types that can be inferred from data.
 */
export type InferredActivityType =
  | "workout"
  | "sleep"
  | "commute"
  | "deep_work"
  | "collaborative_work"
  | "meeting"
  | "distracted_time"
  | "leisure"
  | "extended_social"
  | "social_break"
  | "personal_time"
  | "away_from_desk"
  | "offline_activity"
  | "mixed_activity";

/**
 * Activity segment for the BRAVO layer.
 * Enriched activity block derived from raw telemetry.
 */
export interface ActivitySegment {
  /** Unique identifier */
  id: string;
  /** User ID */
  userId: string;
  /** Start timestamp */
  startedAt: Date;
  /** End timestamp */
  endedAt: Date;
  /** Hour bucket for indexing (floor to hour) */
  hourBucket: Date;
  /** User place ID if matched */
  placeId: string | null;
  /** Denormalized place label */
  placeLabel: string | null;
  /** Place category (work, home, gym, etc.) or 'commute' */
  placeCategory: string | null;
  /** Centroid latitude */
  locationLat: number | null;
  /** Centroid longitude */
  locationLng: number | null;
  /** Inferred activity type */
  inferredActivity: InferredActivityType;
  /** Confidence score (0.00 to 1.00) */
  activityConfidence: number;
  /** Top apps used (up to 5) */
  topApps: AppBreakdownItem[];
  /** Total screen time in seconds */
  totalScreenSeconds: number;
  /** Evidence tracking */
  evidence: SegmentEvidence;
  /** Source IDs from ALPHA layer */
  sourceIds: string[];
  /** Movement type for commute segments (walking, cycling, driving) */
  movementType?: MovementType | null;
  /** Approximate distance traveled in meters (commute segments) */
  distanceM?: number | null;
  // === Place Confidence Fields (for client-side distance verification) ===
  /** Distance in meters from segment centroid to the labeled place */
  placeDistanceM?: number;
  /** Confidence score (0-1) for the place label */
  placeConfidenceScore?: number;
  /** Confidence level for the place label */
  placeConfidenceLevel?: "high" | "medium" | "low" | "very_low";
  /** Whether the place label is fuzzy (uses "Near X" format) */
  placeFuzzy?: boolean;
}

/**
 * Health data context for activity inference.
 */
export interface HealthDataContext {
  /** Whether a workout was detected in this period */
  hasWorkout: boolean;
  /** Workout activity type if available */
  workoutType: string | null;
  /** Whether user is sleeping (based on health data) */
  isSleeping: boolean;
}

/**
 * Context for inferring activity type.
 */
interface ActivityContext {
  placeCategory: string | null;
  appBreakdown: AppBreakdownItem[];
  timeOfDay: number;
  dayOfWeek: number;
  healthData: HealthDataContext | null;
}

/**
 * Evidence for confidence calculation.
 */
interface ConfidenceEvidence {
  locationSampleCount: number;
  screenSessionCount: number;
  placeMatchRatio: number;
  appCategoryConsensus: number;
}

// ============================================================================
// Helpers
// ============================================================================

// Helper to get the tm schema client
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function tmSchema(): any {
  return supabase.schema("tm");
}

/**
 * Generate a UUID v4.
 */
function generateUuid(): string {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Get hour of day from a date (0-23).
 */
function getHourOfDay(date: Date): number {
  return date.getHours();
}

/**
 * Get day of week from a date (0 = Sunday, 6 = Saturday).
 */
function getDayOfWeek(date: Date): number {
  return date.getDay();
}

/**
 * Floor a date to the start of the hour.
 */
function floorToHour(date: Date): Date {
  const result = new Date(date);
  result.setMinutes(0, 0, 0);
  return result;
}

/**
 * Check if a screen time session overlaps with a time range.
 */
function sessionOverlapsRange(
  session: ScreenTimeSessionRow,
  rangeStart: Date,
  rangeEnd: Date,
): boolean {
  const sessionStart = new Date(session.started_at);
  const sessionEnd = new Date(session.ended_at);
  return sessionStart < rangeEnd && sessionEnd > rangeStart;
}

/**
 * Calculate the overlap duration in seconds between a session and a time range.
 */
function calculateOverlapSeconds(
  session: ScreenTimeSessionRow,
  rangeStart: Date,
  rangeEnd: Date,
): number {
  const sessionStart = new Date(session.started_at);
  const sessionEnd = new Date(session.ended_at);

  const overlapStart = Math.max(sessionStart.getTime(), rangeStart.getTime());
  const overlapEnd = Math.min(sessionEnd.getTime(), rangeEnd.getTime());

  if (overlapEnd <= overlapStart) return 0;

  return Math.round((overlapEnd - overlapStart) / 1000);
}

/**
 * Calculate app breakdown from overlapping screen time sessions.
 */
function calculateAppBreakdown(
  sessions: ScreenTimeSessionRow[],
  rangeStart: Date,
  rangeEnd: Date,
  userOverrides: UserAppCategoryOverrides | null,
): AppBreakdownItem[] {
  const appUsage = new Map<
    string,
    { displayName: string; category: AppCategory; seconds: number }
  >();

  for (const session of sessions) {
    const overlapSeconds = calculateOverlapSeconds(session, rangeStart, rangeEnd);
    if (overlapSeconds <= 0) continue;

    const appId = session.app_id;
    const displayName = session.display_name || appId;
    const category = getAppCategory(appId, userOverrides);

    // Skip ignored apps
    if (category === "ignore") continue;

    const existing = appUsage.get(appId);
    if (existing) {
      existing.seconds += overlapSeconds;
    } else {
      appUsage.set(appId, { displayName, category, seconds: overlapSeconds });
    }
  }

  // Convert to array and sort by duration descending
  const breakdown: AppBreakdownItem[] = [];
  for (const [appId, usage] of appUsage) {
    breakdown.push({
      appId,
      displayName: usage.displayName,
      category: usage.category,
      seconds: usage.seconds,
    });
  }

  breakdown.sort((a, b) => b.seconds - a.seconds);

  return breakdown;
}

/**
 * Get the dominant app category from a breakdown.
 */
function getDominantAppCategory(breakdown: AppBreakdownItem[]): AppCategory | null {
  if (breakdown.length === 0) return null;

  const categorySeconds = new Map<AppCategory, number>();

  for (const app of breakdown) {
    const current = categorySeconds.get(app.category) || 0;
    categorySeconds.set(app.category, current + app.seconds);
  }

  let dominant: AppCategory | null = null;
  let maxSeconds = 0;

  for (const [category, seconds] of categorySeconds) {
    if (seconds > maxSeconds) {
      maxSeconds = seconds;
      dominant = category;
    }
  }

  return dominant;
}

/**
 * Get total screen time in minutes from a breakdown.
 */
function getTotalMinutes(breakdown: AppBreakdownItem[]): number {
  const totalSeconds = breakdown.reduce((sum, app) => sum + app.seconds, 0);
  return Math.round(totalSeconds / 60);
}

/**
 * Get percentage of a specific category in the breakdown.
 */
function getCategoryPercentage(
  breakdown: AppBreakdownItem[],
  category: AppCategory,
): number {
  const totalSeconds = breakdown.reduce((sum, app) => sum + app.seconds, 0);
  if (totalSeconds === 0) return 0;

  const categorySeconds = breakdown
    .filter((app) => app.category === category)
    .reduce((sum, app) => sum + app.seconds, 0);

  return categorySeconds / totalSeconds;
}

/**
 * Check if the time is during typical work hours (9 AM - 6 PM on weekdays).
 */
function isWorkHours(timeOfDay: number, dayOfWeek: number): boolean {
  // Weekends are not work hours
  if (dayOfWeek === 0 || dayOfWeek === 6) return false;

  // 9 AM to 6 PM is work hours
  return timeOfDay >= 9 && timeOfDay < 18;
}

/**
 * Calculate app category consensus (how much agreement there is).
 * Higher consensus means more confidence in the activity type inference.
 */
function calculateCategoryConsensus(breakdown: AppBreakdownItem[]): number {
  if (breakdown.length === 0) return 0;

  const totalSeconds = breakdown.reduce((sum, app) => sum + app.seconds, 0);
  if (totalSeconds === 0) return 0;

  const categorySeconds = new Map<AppCategory, number>();

  for (const app of breakdown) {
    const current = categorySeconds.get(app.category) || 0;
    categorySeconds.set(app.category, current + app.seconds);
  }

  // Find the dominant category's percentage
  let maxPercentage = 0;
  for (const seconds of categorySeconds.values()) {
    const percentage = seconds / totalSeconds;
    if (percentage > maxPercentage) {
      maxPercentage = percentage;
    }
  }

  return maxPercentage;
}

/**
 * Infer activity type from enriched data.
 * Pure algorithmic logic - no AI.
 */
export function inferActivityType(context: ActivityContext): InferredActivityType {
  const { placeCategory, appBreakdown, timeOfDay, dayOfWeek, healthData } = context;

  // Priority 1: Health data trumps everything
  if (healthData?.hasWorkout) {
    return "workout";
  }
  if (healthData?.isSleeping) {
    return "sleep";
  }

  // Priority 2: Commute detection
  if (placeCategory === "commute") {
    return "commute";
  }

  // Priority 3: Infer from app usage
  const dominantCategory = getDominantAppCategory(appBreakdown);
  const screenMinutes = getTotalMinutes(appBreakdown);

  // High screen time with work apps = deep work
  if (dominantCategory === "work" && screenMinutes > 30) {
    // Check for comms mixed in
    const commsPercent = getCategoryPercentage(appBreakdown, "comms");
    if (commsPercent > 0.4) {
      return "collaborative_work"; // Meetings, pair programming
    }
    return "deep_work";
  }

  // High comms with low work = meetings/calls
  if (dominantCategory === "comms" && screenMinutes > 20) {
    return "meeting";
  }

  // Entertainment during typical work hours = distracted
  if (dominantCategory === "entertainment") {
    if (isWorkHours(timeOfDay, dayOfWeek)) {
      return "distracted_time";
    }
    return "leisure";
  }

  // Social media
  if (dominantCategory === "social") {
    if (screenMinutes > 30) {
      return "extended_social";
    }
    return "social_break";
  }

  // Low screen time at known places
  if (screenMinutes < 5) {
    if (placeCategory === "home") {
      return "personal_time";
    }
    if (placeCategory === "work") {
      return "away_from_desk";
    }
    return "offline_activity";
  }

  // Fallback
  return "mixed_activity";
}

/**
 * Calculate confidence score (0-1) for an activity segment.
 */
export function calculateConfidenceScore(evidence: ConfidenceEvidence): number {
  let score = 0;

  // Location confidence (0-0.4)
  if (evidence.locationSampleCount >= 10) {
    score += 0.4 * Math.min(1, evidence.placeMatchRatio);
  } else if (evidence.locationSampleCount >= 5) {
    score += 0.2 * Math.min(1, evidence.placeMatchRatio);
  }

  // Screen time confidence (0-0.3)
  if (evidence.screenSessionCount >= 5) {
    score += 0.3;
  } else if (evidence.screenSessionCount >= 2) {
    score += 0.15;
  }

  // Category consensus (0-0.3)
  score += 0.3 * evidence.appCategoryConsensus;

  return Math.min(1, Math.max(0, score));
}

// ============================================================================
// Data Fetchers
// ============================================================================

/**
 * Fetch location samples for a specific hour.
 */
export async function fetchLocationSamplesForHour(
  userId: string,
  hourStart: Date,
  hourEnd: Date,
): Promise<EvidenceLocationSample[]> {
  try {
    const { data, error } = await tmSchema()
      .from("location_samples")
      .select("recorded_at, latitude, longitude, accuracy_m, speed_mps, activity_type, activity_confidence, is_moving")
      .eq("user_id", userId)
      .gte("recorded_at", hourStart.toISOString())
      .lt("recorded_at", hourEnd.toISOString())
      .order("recorded_at", { ascending: true });

    if (error) {
      if (error.code === "PGRST204" || error.code === "42P01") {
        return [];
      }
      throw handleSupabaseError(error);
    }
    return (data ?? []).map(
      (row: {
        recorded_at: string;
        latitude: number | null;
        longitude: number | null;
        accuracy_m: number | null;
        speed_mps: number | null;
        activity_type: string | null;
        activity_confidence: number | null;
        is_moving: boolean | null;
      }) => ({
        recorded_at: row.recorded_at,
        latitude: row.latitude ?? null,
        longitude: row.longitude ?? null,
        accuracy_m: row.accuracy_m ?? null,
        speed_mps: row.speed_mps ?? null,
        activity_type: row.activity_type ?? null,
        activity_confidence: row.activity_confidence ?? null,
        is_moving: row.is_moving ?? null,
      }),
    );
  } catch (error) {
    if (__DEV__) {
      console.warn("[ActivitySegments] Failed to fetch location samples:", error);
    }
    return [];
  }
}

/**
 * Fetch screen time sessions for a specific hour.
 */
export async function fetchScreenTimeSessionsForHour(
  userId: string,
  hourStart: Date,
  hourEnd: Date,
): Promise<ScreenTimeSessionRow[]> {
  try {
    const { data, error } = await tmSchema()
      .from("screen_time_app_sessions")
      .select("*")
      .eq("user_id", userId)
      // Sessions that overlap with this hour
      .lt("started_at", hourEnd.toISOString())
      .gt("ended_at", hourStart.toISOString())
      .order("started_at", { ascending: true });

    if (error) {
      if (error.code === "PGRST204" || error.code === "42P01") {
        return [];
      }
      throw handleSupabaseError(error);
    }
    return (data ?? []) as ScreenTimeSessionRow[];
  } catch (error) {
    if (__DEV__) {
      console.warn("[ActivitySegments] Failed to fetch screen time sessions:", error);
    }
    return [];
  }
}

/**
 * Fetch health workouts for a specific hour.
 */
export async function fetchHealthWorkoutsForHour(
  userId: string,
  hourStart: Date,
  hourEnd: Date,
): Promise<HealthWorkoutRow[]> {
  try {
    const { data, error } = await tmSchema()
      .from("health_workouts")
      .select("*")
      .eq("user_id", userId)
      // Workouts that overlap with this hour
      .lt("started_at", hourEnd.toISOString())
      .gt("ended_at", hourStart.toISOString())
      .order("started_at", { ascending: true });

    if (error) {
      if (error.code === "PGRST204" || error.code === "42P01") {
        return [];
      }
      throw handleSupabaseError(error);
    }
    return (data ?? []) as HealthWorkoutRow[];
  } catch (error) {
    if (__DEV__) {
      console.warn("[ActivitySegments] Failed to fetch health workouts:", error);
    }
    return [];
  }
}

/**
 * Build health data context from workouts.
 */
function buildHealthDataContext(
  workouts: HealthWorkoutRow[],
  hourStart: Date,
  hourEnd: Date,
): HealthDataContext | null {
  if (workouts.length === 0) {
    return null;
  }

  // Find a workout that overlaps with this hour
  const overlappingWorkout = workouts.find((w) => {
    const workoutStart = new Date(w.started_at);
    const workoutEnd = new Date(w.ended_at);
    return workoutStart < hourEnd && workoutEnd > hourStart;
  });

  if (!overlappingWorkout) {
    return null;
  }

  return {
    hasWorkout: true,
    workoutType: overlappingWorkout.activity_type,
    isSleeping: false, // Would need sleep data from health_daily_metrics
  };
}

// ============================================================================
// Main Function
// ============================================================================

/**
 * Generate BRAVO layer activity segments from ALPHA layer data.
 * This is PURELY ALGORITHMIC - no AI calls.
 *
 * @param userId - User ID
 * @param hourStart - Start of the hour to process
 * @returns Array of ActivitySegment objects for the hour
 */
export async function generateActivitySegments(
  userId: string,
  hourStart: Date,
  options?: { skipDwellFilter?: boolean },
): Promise<ActivitySegment[]> {
  const hourEnd = new Date(hourStart.getTime() + 60 * 60 * 1000);

  // 1. Fetch ALPHA layer data for this hour
  const [locationSamples, screenSessions, healthWorkouts, userPlaces, userAppOverrides] =
    await Promise.all([
      fetchLocationSamplesForHour(userId, hourStart, hourEnd),
      fetchScreenTimeSessionsForHour(userId, hourStart, hourEnd),
      fetchHealthWorkoutsForHour(userId, hourStart, hourEnd),
      fetchUserPlaces(userId),
      fetchUserAppCategoryOverridesForIntent(userId),
    ]);

  // 2. Generate location segments using existing algorithm
  const locationSegments = generateLocationSegments(
    locationSamples,
    userPlaces,
    hourStart,
    hourEnd,
    options,
  );

  // 3. Process with commute detection (finds travel between places)
  const segmentsWithCommutes = processSegmentsWithCommutes(
    locationSegments,
    locationSamples,
    userPlaces,
    hourStart,
  );

  // 4. Merge adjacent segments (after commute processing)
  const mergedSegments = mergeAdjacentSegments(segmentsWithCommutes);

  // If no location segments, create a single segment based on screen time data alone
  // Use actual screen time boundaries, clamped to the hour window
  if (mergedSegments.length === 0 && screenSessions.length > 0) {
    // Calculate actual time boundaries from screen sessions, clamped to hour window
    const sessionStarts = screenSessions.map((s) => new Date(s.started_at).getTime());
    const sessionEnds = screenSessions.map((s) => new Date(s.ended_at).getTime());
    const actualStart = new Date(Math.max(Math.min(...sessionStarts), hourStart.getTime()));
    const actualEnd = new Date(Math.min(Math.max(...sessionEnds), hourEnd.getTime()));

    const appBreakdown = calculateAppBreakdown(
      screenSessions,
      actualStart,
      actualEnd,
      userAppOverrides,
    );

    if (appBreakdown.length > 0) {
      const healthContext = buildHealthDataContext(healthWorkouts, actualStart, actualEnd);
      const inferredActivity = inferActivityType({
        placeCategory: null,
        appBreakdown,
        timeOfDay: getHourOfDay(actualStart),
        dayOfWeek: getDayOfWeek(actualStart),
        healthData: healthContext,
      });

      const confidence = calculateConfidenceScore({
        locationSampleCount: 0,
        screenSessionCount: screenSessions.length,
        placeMatchRatio: 0,
        appCategoryConsensus: calculateCategoryConsensus(appBreakdown),
      });

      return [
        {
          id: generateUuid(),
          userId,
          startedAt: actualStart,
          endedAt: actualEnd,
          hourBucket: floorToHour(hourStart),
          placeId: null,
          placeLabel: null,
          placeCategory: null,
          locationLat: null,
          locationLng: null,
          inferredActivity,
          activityConfidence: confidence,
          topApps: appBreakdown.slice(0, 5),
          totalScreenSeconds: appBreakdown.reduce((sum, app) => sum + app.seconds, 0),
          evidence: {
            locationSamples: 0,
            screenSessions: screenSessions.length,
            hasHealthData: healthContext !== null,
          },
          sourceIds: screenSessions.map((s) => s.id),
        },
      ];
    }
  }

  // 4. Enrich each segment with screen time data
  const enrichedSegments: ActivitySegment[] = [];

  for (const segment of mergedSegments) {
    // Find screen sessions overlapping this segment
    const overlappingSessions = screenSessions.filter((session) =>
      sessionOverlapsRange(session, segment.start, segment.end),
    );

    // Calculate app breakdown
    const appBreakdown = calculateAppBreakdown(
      overlappingSessions,
      segment.start,
      segment.end,
      userAppOverrides,
    );

    // Build health data context
    const healthContext = buildHealthDataContext(healthWorkouts, segment.start, segment.end);

    // Get place category from user places
    const userPlace = segment.placeId
      ? userPlaces.find((p) => p.id === segment.placeId)
      : null;
    const placeCategory =
      segment.meta.kind === "commute"
        ? "commute"
        : userPlace?.category ?? null;

    // Infer activity type from app usage + location
    const inferredActivity = inferActivityType({
      placeCategory,
      appBreakdown,
      timeOfDay: getHourOfDay(segment.start),
      dayOfWeek: getDayOfWeek(segment.start),
      healthData: healthContext,
    });

    // Calculate confidence score
    const confidence = calculateConfidenceScore({
      locationSampleCount: segment.sampleCount,
      screenSessionCount: overlappingSessions.length,
      placeMatchRatio: segment.confidence, // Use segment's match ratio
      appCategoryConsensus: calculateCategoryConsensus(appBreakdown),
    });

    enrichedSegments.push({
      id: generateUuid(),
      userId,
      startedAt: segment.start,
      endedAt: segment.end,
      hourBucket: floorToHour(hourStart),
      placeId: segment.placeId,
      placeLabel: segment.placeLabel,
      placeCategory,
      locationLat: segment.latitude,
      locationLng: segment.longitude,
      inferredActivity,
      activityConfidence: confidence,
      topApps: appBreakdown.slice(0, 5),
      totalScreenSeconds: appBreakdown.reduce((sum, app) => sum + app.seconds, 0),
      evidence: {
        locationSamples: segment.sampleCount,
        screenSessions: overlappingSessions.length,
        hasHealthData: healthContext !== null,
      },
      sourceIds: [
        segment.sourceId,
        ...overlappingSessions.map((s) => s.id),
      ],
      movementType: segment.meta.movement_type ?? null,
      distanceM: segment.meta.distance_m ?? null,
    });
  }

  return enrichedSegments;
}

// ============================================================================
// Database Operations
// ============================================================================

/**
 * Save activity segments to the database.
 * Uses upsert to handle re-processing of the same hour.
 */
export async function saveActivitySegments(
  segments: ActivitySegment[],
): Promise<boolean> {
  if (segments.length === 0) return true;

  try {
    // Get unique hour buckets and userId from segments
    const userId = segments[0].userId;
    const hourBuckets = [...new Set(segments.map((s) => s.hourBucket.toISOString()))];

    // Delete existing segments for these hours first (prevents duplicates)
    for (const hourBucket of hourBuckets) {
      const hourStart = new Date(hourBucket);
      const hourEnd = new Date(hourStart.getTime() + 60 * 60 * 1000);

      const { error: deleteError } = await tmSchema()
        .from("activity_segments")
        .delete()
        .eq("user_id", userId)
        .gte("started_at", hourStart.toISOString())
        .lt("started_at", hourEnd.toISOString());

      if (deleteError) {
        if (__DEV__) {
          console.warn("[ActivitySegments] Failed to delete old segments:", deleteError);
        }
        // Continue anyway - insert may still work
      }
    }

    const rows = segments.map((seg) => ({
      id: seg.id,
      user_id: seg.userId,
      started_at: seg.startedAt.toISOString(),
      ended_at: seg.endedAt.toISOString(),
      hour_bucket: seg.hourBucket.toISOString(),
      place_id: seg.placeId,
      place_label: seg.placeLabel,
      place_category: seg.placeCategory,
      location_lat: seg.locationLat,
      location_lng: seg.locationLng,
      inferred_activity: seg.inferredActivity,
      activity_confidence: seg.activityConfidence,
      top_apps: seg.topApps,
      total_screen_seconds: seg.totalScreenSeconds,
      evidence: seg.evidence,
      source_ids: seg.sourceIds,
    }));

    // Use insert instead of upsert since we deleted first
    const { error } = await tmSchema()
      .from("activity_segments")
      .insert(rows);

    if (error) throw handleSupabaseError(error);
    return true;
  } catch (error) {
    if (__DEV__) {
      console.warn("[ActivitySegments] Failed to save segments:", error);
    }
    return false;
  }
}

/**
 * Fetch activity segments for a specific hour.
 */
export async function fetchActivitySegmentsForHour(
  userId: string,
  hourStart: Date,
): Promise<ActivitySegment[]> {
  try {
    const hourEnd = new Date(hourStart.getTime() + 60 * 60 * 1000);

    const { data, error } = await tmSchema()
      .from("activity_segments")
      .select("*")
      .eq("user_id", userId)
      .gte("started_at", hourStart.toISOString())
      .lt("started_at", hourEnd.toISOString())
      .order("started_at", { ascending: true });

    if (error) {
      if (error.code === "PGRST204" || error.code === "42P01") {
        return [];
      }
      throw handleSupabaseError(error);
    }

    return (data ?? []).map((row: Record<string, unknown>) => ({
      id: row.id as string,
      userId: row.user_id as string,
      startedAt: new Date(row.started_at as string),
      endedAt: new Date(row.ended_at as string),
      hourBucket: new Date(row.hour_bucket as string),
      placeId: (row.place_id as string) ?? null,
      placeLabel: (row.place_label as string) ?? null,
      placeCategory: (row.place_category as string) ?? null,
      locationLat: (row.location_lat as number) ?? null,
      locationLng: (row.location_lng as number) ?? null,
      inferredActivity: row.inferred_activity as InferredActivityType,
      activityConfidence: row.activity_confidence as number,
      topApps: (row.top_apps as AppBreakdownItem[]) ?? [],
      totalScreenSeconds: (row.total_screen_seconds as number) ?? 0,
      evidence: (row.evidence as SegmentEvidence) ?? {
        locationSamples: 0,
        screenSessions: 0,
        hasHealthData: false,
      },
      sourceIds: (row.source_ids as string[]) ?? [],
    }));
  } catch (error) {
    if (__DEV__) {
      console.warn("[ActivitySegments] Failed to fetch segments:", error);
    }
    return [];
  }
}

/**
 * Fetch all activity segments for a specific date.
 * Returns segments in chronological order with actual start/end times.
 */
/**
 * Fetch all activity segments for a specific date.
 * Returns segments in chronological order with actual start/end times.
 *
 * NOW USES the `location_timeline` view which provides:
 * - User-defined place labels (from tm.user_places) with spatial radius matching
 * - Google Places cache fallback
 * - Category fallback
 *
 * This ensures that user-saved places like "Home" are applied to ALL segments
 * within the saved radius, even if GPS variance gives slightly different coords.
 */
export async function fetchActivitySegmentsForDate(
  userId: string,
  dateYmd: string, // "YYYY-MM-DD"
): Promise<ActivitySegment[]> {
  try {
    // Query the location_timeline VIEW instead of raw activity_segments table
    // The view provides:
    // - location_name: user_place label > segment label > google cache > category > unknown
    // - is_user_defined: true if matched via user_places spatial join
    // - user_place_id: the matched user_place id (if any)
    // - All original segment fields
    const { data, error } = await tmSchema()
      .from("location_timeline")
      .select("*")
      .eq("user_id", userId)
      .eq("local_date", dateYmd)
      .order("started_at", { ascending: true });

    if (error) {
      if (error.code === "PGRST204" || error.code === "42P01") {
        // View or table doesn't exist - fall back to raw table query
        return fetchActivitySegmentsForDateRaw(userId, dateYmd);
      }
      throw handleSupabaseError(error);
    }

    return (data ?? []).map((row: Record<string, unknown>) => ({
      id: row.id as string,
      userId: row.user_id as string,
      startedAt: new Date(row.started_at as string),
      endedAt: new Date(row.ended_at as string),
      hourBucket: new Date(row.hour_bucket as string),
      // Use user_place_id if matched via spatial join, else fall back to segment's place_id
      placeId: (row.user_place_id as string) ?? (row.place_id as string) ?? null,
      // KEY FIX: Use location_name from view (has user-defined label priority)
      placeLabel: (row.location_name as string) ?? null,
      // Use user_place_category if available, else segment's category
      placeCategory: (row.user_place_category as string) ?? (row.segment_place_category as string) ?? null,
      locationLat: (row.latitude as number) ?? null,
      locationLng: (row.longitude as number) ?? null,
      inferredActivity: row.activity as InferredActivityType,
      activityConfidence: ((row.confidence_pct as number) ?? 0) / 100,
      topApps: (row.top_apps as AppBreakdownItem[]) ?? [],
      totalScreenSeconds: (row.total_screen_seconds as number) ?? 0,
      evidence: (row.evidence as SegmentEvidence) ?? {
        locationSamples: 0,
        screenSessions: 0,
        hasHealthData: false,
      },
      sourceIds: [],  // View doesn't include source_ids for simplicity
    }));
  } catch (error) {
    if (__DEV__) {
      console.warn("[ActivitySegments] Failed to fetch segments for date:", error);
    }
    return [];
  }
}

/**
 * Fallback: Fetch segments directly from activity_segments table.
 * Used when the location_timeline view is unavailable.
 */
async function fetchActivitySegmentsForDateRaw(
  userId: string,
  dateYmd: string,
): Promise<ActivitySegment[]> {
  const [year, month, day] = dateYmd.split("-").map(Number);
  const dayStart = new Date(year, month - 1, day, 0, 0, 0);
  const dayEnd = new Date(year, month - 1, day + 1, 0, 0, 0);

  const { data, error } = await tmSchema()
    .from("activity_segments")
    .select("*")
    .eq("user_id", userId)
    .gte("started_at", dayStart.toISOString())
    .lt("started_at", dayEnd.toISOString())
    .order("started_at", { ascending: true });

  if (error) {
    if (error.code === "PGRST204" || error.code === "42P01") {
      return [];
    }
    throw handleSupabaseError(error);
  }

  return (data ?? []).map((row: Record<string, unknown>) => ({
    id: row.id as string,
    userId: row.user_id as string,
    startedAt: new Date(row.started_at as string),
    endedAt: new Date(row.ended_at as string),
    hourBucket: new Date(row.hour_bucket as string),
    placeId: (row.place_id as string) ?? null,
    placeLabel: (row.place_label as string) ?? null,
    placeCategory: (row.place_category as string) ?? null,
    locationLat: (row.location_lat as number) ?? null,
    locationLng: (row.location_lng as number) ?? null,
    inferredActivity: row.inferred_activity as InferredActivityType,
    activityConfidence: row.activity_confidence as number,
    topApps: (row.top_apps as AppBreakdownItem[]) ?? [],
    totalScreenSeconds: (row.total_screen_seconds as number) ?? 0,
    evidence: (row.evidence as SegmentEvidence) ?? {
      locationSamples: 0,
      screenSessions: 0,
      hasHealthData: false,
    },
    sourceIds: (row.source_ids as string[]) ?? [],
  }));
}

/**
 * Delete activity segments for a specific hour (for re-processing).
 */
export async function deleteActivitySegmentsForHour(
  userId: string,
  hourStart: Date,
): Promise<boolean> {
  try {
    const hourEnd = new Date(hourStart.getTime() + 60 * 60 * 1000);

    const { error } = await tmSchema()
      .from("activity_segments")
      .delete()
      .eq("user_id", userId)
      .gte("started_at", hourStart.toISOString())
      .lt("started_at", hourEnd.toISOString());

    if (error) throw handleSupabaseError(error);
    return true;
  } catch (error) {
    if (__DEV__) {
      console.warn("[ActivitySegments] Failed to delete segments:", error);
    }
    return false;
  }
}

/**
 * Delete activity segments for an entire day.
 */
export async function deleteActivitySegmentsForDay(
  userId: string,
  dateYmd: string,
): Promise<boolean> {
  try {
    const [year, month, day] = dateYmd.split("-").map(Number);
    const dayStart = new Date(year, month - 1, day, 0, 0, 0, 0);
    const dayEnd = new Date(year, month - 1, day + 1, 0, 0, 0, 0);

    const { error } = await tmSchema()
      .from("activity_segments")
      .delete()
      .eq("user_id", userId)
      .gte("started_at", dayStart.toISOString())
      .lt("started_at", dayEnd.toISOString());

    if (error) throw handleSupabaseError(error);
    return true;
  } catch (error) {
    if (__DEV__) {
      console.warn("[ActivitySegments] Failed to delete segments for day:", error);
    }
    return false;
  }
}

/**
 * Check whether an ActivitySegment represents travel/commute.
 */
function isCommuteActivitySegment(segment: ActivitySegment): boolean {
  return (
    segment.inferredActivity === "commute" || segment.placeCategory === "commute"
  );
}

/**
 * Merge adjacent ActivitySegments that share the same place across hour boundaries.
 * Sorts by startedAt, then merges consecutive segments at the same place/coordinate cluster.
 */
function mergeAdjacentActivitySegments(
  segments: ActivitySegment[],
  maxGapMs: number = 5 * 60 * 1000,
): ActivitySegment[] {
  if (segments.length <= 1) return segments;

  const sorted = [...segments].sort(
    (a, b) => a.startedAt.getTime() - b.startedAt.getTime(),
  );

  const merged: ActivitySegment[] = [];
  let current = sorted[0];

  for (let i = 1; i < sorted.length; i++) {
    const next = sorted[i];
    const gap = next.startedAt.getTime() - current.endedAt.getTime();

    let shouldMerge = false;
    if (gap <= maxGapMs) {
      const currentIsCommute = isCommuteActivitySegment(current);
      const nextIsCommute = isCommuteActivitySegment(next);

      // Never merge commute with stationary segments.
      // But do merge commute→commute across hour boundaries.
      if (currentIsCommute || nextIsCommute) {
        shouldMerge = currentIsCommute && nextIsCommute;
      } else if (current.placeId !== null && current.placeId === next.placeId) {
        shouldMerge = true;
      } else if (
        current.placeId === null &&
        next.placeId === null &&
        current.locationLat !== null &&
        current.locationLng !== null &&
        next.locationLat !== null &&
        next.locationLng !== null
      ) {
        const distance = haversineDistance(
          current.locationLat,
          current.locationLng,
          next.locationLat,
          next.locationLng,
        );
        shouldMerge = distance < 200;
      }
    }

    if (shouldMerge) {
      // Merge: extend current segment to cover both.
      // Prefer non-null coordinates (the segment with actual GPS data).
      const mergedLat = current.locationLat ?? next.locationLat;
      const mergedLng = current.locationLng ?? next.locationLng;
      const mergedPlaceId = current.placeId ?? next.placeId;
      const mergedPlaceLabel = current.placeLabel ?? next.placeLabel;
      const mergedPlaceCategory = current.placeCategory ?? next.placeCategory;
      current = {
        ...current,
        endedAt: next.endedAt,
        locationLat: mergedLat,
        locationLng: mergedLng,
        placeId: mergedPlaceId,
        placeLabel: mergedPlaceLabel,
        placeCategory: mergedPlaceCategory,
        totalScreenSeconds: current.totalScreenSeconds + next.totalScreenSeconds,
        evidence: {
          locationSamples:
            current.evidence.locationSamples + next.evidence.locationSamples,
          screenSessions:
            current.evidence.screenSessions + next.evidence.screenSessions,
          hasHealthData:
            current.evidence.hasHealthData || next.evidence.hasHealthData,
        },
        sourceIds: [...current.sourceIds, ...next.sourceIds],
        // Keep the higher confidence
        activityConfidence: Math.max(
          current.activityConfidence,
          next.activityConfidence,
        ),
        // Merge top apps (deduplicate, sum seconds, keep top 5)
        topApps: mergeTopApps(current.topApps, next.topApps),
      };
    } else {
      merged.push(current);
      current = next;
    }
  }

  merged.push(current);
  return merged;
}

/**
 * Merge two top-app lists: sum seconds for duplicate appIds, keep top 5.
 */
function mergeTopApps(
  a: AppBreakdownItem[],
  b: AppBreakdownItem[],
): AppBreakdownItem[] {
  const map = new Map<string, AppBreakdownItem>();
  for (const item of [...a, ...b]) {
    const existing = map.get(item.appId);
    if (existing) {
      existing.seconds += item.seconds;
    } else {
      map.set(item.appId, { ...item });
    }
  }
  return [...map.values()]
    .sort((x, y) => y.seconds - x.seconds)
    .slice(0, 5);
}

/**
 * Count existing activity segments for a day (used for pre-delete validation).
 */
async function countExistingSegmentsForDay(
  userId: string,
  dateYmd: string,
): Promise<number> {
  try {
    const [year, month, day] = dateYmd.split("-").map(Number);
    const dayStart = new Date(year, month - 1, day, 0, 0, 0, 0);
    const dayEnd = new Date(year, month - 1, day + 1, 0, 0, 0, 0);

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
 * Count existing commute segments for a day (used for regression guardrails).
 */
async function countExistingCommuteSegmentsForDay(
  userId: string,
  dateYmd: string,
): Promise<number> {
  try {
    const [year, month, day] = dateYmd.split("-").map(Number);
    const dayStart = new Date(year, month - 1, day, 0, 0, 0, 0);
    const dayEnd = new Date(year, month - 1, day + 1, 0, 0, 0, 0);

    const { data, error } = await tmSchema()
      .from("activity_segments")
      .select("id, inferred_activity, place_category")
      .eq("user_id", userId)
      .gte("started_at", dayStart.toISOString())
      .lt("started_at", dayEnd.toISOString());

    if (error) return 0;
    const rows = data ?? [];
    return rows.filter(
      (row: { inferred_activity?: string | null; place_category?: string | null }) =>
        row.inferred_activity === "commute" || row.place_category === "commute",
    ).length;
  } catch {
    return 0;
  }
}

/**
 * Reprocess an entire day's activity segments with place lookups.
 *
 * Uses a SAFE generate-then-validate-then-swap pattern:
 * 1. Generate new segments from raw telemetry (WITHOUT deleting existing data)
 * 2. Validate the new data: non-empty, correct day, reasonable count
 * 3. Only THEN delete old data and insert new data
 * 4. Verify the save succeeded
 *
 * If generation or validation fails, existing data is PRESERVED.
 *
 * @returns Object with stats about what was processed
 */
export async function reprocessDayWithPlaceLookup(
  userId: string,
  dateYmd: string,
  onProgress?: (message: string) => void,
): Promise<{
  success: boolean;
  hoursProcessed: number;
  segmentsCreated: number;
  placesLookedUp: number;
  summariesGenerated: number;
  error?: string;
}> {
  const stats = {
    success: false,
    hoursProcessed: 0,
    segmentsCreated: 0,
    placesLookedUp: 0,
    summariesGenerated: 0,
  };

  try {
    // ====================================================================
    // PHASE 1: Generate new segments WITHOUT touching existing data
    // ====================================================================
    onProgress?.("Generating new segments from raw data...");

    const [year, month, day] = dateYmd.split("-").map(Number);
    const currentHour = new Date().getHours();
    const isToday = dateYmd === getTodayYmd();
    const maxHour = isToday ? currentHour : 23;

    // Day boundaries for validation
    const dayStart = new Date(year, month - 1, day, 0, 0, 0, 0);
    const dayEnd = new Date(year, month - 1, day + 1, 0, 0, 0, 0);

    // Baseline counts for non-destructive reprocess guardrails
    const existingCountBefore = await countExistingSegmentsForDay(userId, dateYmd);
    const existingCommuteCountBefore = await countExistingCommuteSegmentsForDay(
      userId,
      dateYmd,
    );

    // Lazy import to avoid creating a module dependency loop at load time.
    let processHourlySummary:
      | ((userId: string, hourStart: Date) => Promise<unknown>)
      | null = null;
    try {
      const mod = await import("./hourly-summaries");
      processHourlySummary = mod.processHourlySummary;
    } catch (error) {
      if (__DEV__) {
        console.warn(
          "[ActivitySegments] Failed to load hourly summaries service for reprocess:",
          error,
        );
      }
    }

    // Collect all segments across all hours with dwell filter deferred,
    // so that short segments at hour boundaries aren't prematurely discarded.
    const allDaySegments: ActivitySegment[] = [];

    for (let hour = 0; hour <= maxHour; hour++) {
      const hourStart = new Date(year, month - 1, day, hour, 0, 0, 0);

      onProgress?.(`Generating hour ${hour}:00...`);

      // Generate segments for this hour WITHOUT dwell filtering
      const segments = await generateActivitySegments(userId, hourStart, {
        skipDwellFilter: true,
      });
      allDaySegments.push(...segments);

      stats.hoursProcessed++;
    }

    // Propagate coordinates to segments that have none (screen-time-only hours).
    // When GPS data is sparse (e.g., Transistor only fires on movement), most hours
    // at a stationary location have zero location samples. Forward-fill from the
    // nearest segment that DOES have coordinates, then back-fill any remaining.
    // This allows the merge step to group adjacent same-location segments and
    // enables spatial place matching for the whole day.
    const sortedForFill = allDaySegments.sort(
      (a, b) => a.startedAt.getTime() - b.startedAt.getTime(),
    );
    // Forward fill: carry last known coords into subsequent null-coord segments.
    // IMPORTANT: Only propagate raw coordinates, NOT placeId/placeLabel/placeCategory.
    // Place metadata must come from spatial matching (location_timeline view or
    // findMatchingPlace) — propagating it could mis-label travel segments with
    // the previous location's place data and cause incorrect merges.
    let lastLat: number | null = null;
    let lastLng: number | null = null;
    for (const seg of sortedForFill) {
      if (seg.locationLat !== null && seg.locationLng !== null) {
        lastLat = seg.locationLat;
        lastLng = seg.locationLng;
      } else if (lastLat !== null && lastLng !== null) {
        seg.locationLat = lastLat;
        seg.locationLng = lastLng;
      }
    }
    // Backward fill: for segments before the first known location
    lastLat = null;
    lastLng = null;
    for (let i = sortedForFill.length - 1; i >= 0; i--) {
      const seg = sortedForFill[i];
      if (seg.locationLat !== null && seg.locationLng !== null) {
        lastLat = seg.locationLat;
        lastLng = seg.locationLng;
      } else if (lastLat !== null && lastLng !== null) {
        seg.locationLat = lastLat;
        seg.locationLng = lastLng;
      }
    }

    if (__DEV__) {
      const filledCount = sortedForFill.filter(
        (s) => s.locationLat !== null && s.evidence.locationSamples === 0,
      ).length;
      if (filledCount > 0) {
        console.log(
          `📍 [reprocess] Propagated coordinates to ${filledCount} screen-time-only segments`,
        );
      }
    }

    // Merge adjacent segments across hour boundaries (same place / close coords)
    onProgress?.("Merging cross-hour segments...");
    const mergedSegments = mergeAdjacentActivitySegments(sortedForFill);

    // Now apply dwell-time filter on the merged result
    // Commutes get a lower threshold to avoid losing short-but-real travel segments.
    const MIN_STATIONARY_SEGMENT_MS = 5 * 60 * 1000;
    const MIN_COMMUTE_SEGMENT_MS = 2 * 60 * 1000;

    const filteredSegments = mergedSegments.filter((seg) => {
      const durationMs = seg.endedAt.getTime() - seg.startedAt.getTime();
      const isCommute = isCommuteActivitySegment(seg);
      const minDurationMs = isCommute
        ? MIN_COMMUTE_SEGMENT_MS
        : MIN_STATIONARY_SEGMENT_MS;

      // Exempt segments at meaningful places (user-saved or Google-resolved).
      // Short arrival/departure segments at known places (e.g., 15-second
      // segment when arriving home) carry valuable location signal and should
      // not be killed by the dwell filter. generateLocationSegments() already
      // has this exemption internally — mirror it here for the reprocess path.
      const hasMeaningfulPlace = !!(seg.placeId || seg.placeLabel);

      if (durationMs < minDurationMs && !hasMeaningfulPlace) {
        if (__DEV__) {
          console.log(
            `📍 [reprocess] Removing ${isCommute ? "commute" : "stationary"} segment at ${seg.placeLabel ?? "unknown"} - duration ${Math.round(durationMs / 1000 / 60)}min < ${Math.round(minDurationMs / 1000 / 60)}min minimum`,
          );
        }
        return false;
      }
      return true;
    });

    // ====================================================================
    // PHASE 2: Validate new data BEFORE deleting anything
    // ====================================================================
    onProgress?.("Validating new segments...");

    // Check: Did we generate ANY segments?
    if (filteredSegments.length === 0) {
      if (existingCountBefore > 0) {
        const errorMsg =
          `Reprocess aborted: Generated 0 segments but ${existingCountBefore} currently exist. ` +
          `Raw location data may be sparse or unavailable. Existing data preserved.`;
        if (__DEV__) {
          console.warn(`[ActivitySegments] ${errorMsg}`);
        }
        return { ...stats, error: errorMsg };
      }
      // If there are also 0 existing segments, there's nothing to lose — continue
      // (this allows reprocessing an already-empty day without error)
    }

    // Guardrail for in-progress days:
    // if regenerated data collapses dramatically, preserve existing timeline.
    const regeneratedCommuteCount = filteredSegments.filter((seg) =>
      isCommuteActivitySegment(seg),
    ).length;

    if (isToday && existingCountBefore > 0 && filteredSegments.length > 0) {
      const minAllowedCount = Math.max(3, Math.floor(existingCountBefore * 0.5));
      if (filteredSegments.length < minAllowedCount) {
        const errorMsg =
          `Reprocess aborted: Regenerated ${filteredSegments.length} segments from ${existingCountBefore} existing ` +
          `(>${Math.round((1 - filteredSegments.length / existingCountBefore) * 100)}% drop). ` +
          `Likely partial telemetry sync. Existing data preserved.`;
        if (__DEV__) {
          console.warn(`[ActivitySegments] ${errorMsg}`);
        }
        return { ...stats, error: errorMsg };
      }
    }

    if (
      isToday &&
      existingCommuteCountBefore > 0 &&
      regeneratedCommuteCount === 0
    ) {
      const errorMsg =
        `Reprocess aborted: Existing day has ${existingCommuteCountBefore} commute segment(s) but regenerated data has none. ` +
        `Likely missing movement samples. Existing data preserved.`;
      if (__DEV__) {
        console.warn(`[ActivitySegments] ${errorMsg}`);
      }
      return { ...stats, error: errorMsg };
    }

    // Check: Are all timestamps within the target day?
    const invalidSegments = filteredSegments.filter(
      (seg) => seg.startedAt < dayStart || seg.endedAt > dayEnd,
    );
    if (invalidSegments.length > 0) {
      const errorMsg =
        `Reprocess aborted: ${invalidSegments.length} segments have timestamps outside ${dateYmd}. ` +
        `This indicates a data generation bug. Existing data preserved.`;
      if (__DEV__) {
        console.warn(`[ActivitySegments] ${errorMsg}`);
        for (const seg of invalidSegments) {
          console.warn(
            `  Invalid: ${seg.startedAt.toISOString()} → ${seg.endedAt.toISOString()} (place: ${seg.placeLabel ?? "unknown"})`,
          );
        }
      }
      return { ...stats, error: errorMsg };
    }

    // Check: Do all segments have valid durations?
    const zeroDurationSegments = filteredSegments.filter(
      (seg) => seg.endedAt.getTime() <= seg.startedAt.getTime(),
    );
    if (zeroDurationSegments.length > 0) {
      const errorMsg =
        `Reprocess aborted: ${zeroDurationSegments.length} segments have zero or negative duration. ` +
        `Existing data preserved.`;
      if (__DEV__) {
        console.warn(`[ActivitySegments] ${errorMsg}`);
      }
      return { ...stats, error: errorMsg };
    }

    // Enrich with place names BEFORE the swap
    let enrichedSegments = filteredSegments;
    if (filteredSegments.length > 0) {
      onProgress?.("Looking up place names...");
      enrichedSegments = await enrichSegmentsWithPlaceNames(filteredSegments);
      const placesFound = enrichedSegments.filter(
        (s, i) => s.placeLabel && !filteredSegments[i].placeLabel,
      ).length;
      stats.placesLookedUp = placesFound;
    }

    // ====================================================================
    // PHASE 3: Delete old data and insert new data (the swap)
    // ====================================================================
    onProgress?.("Replacing old segments with new data...");

    // Delete existing activity segments for the day
    const deleteSuccess = await deleteActivitySegmentsForDay(userId, dateYmd);
    if (!deleteSuccess) {
      const errorMsg =
        "Reprocess aborted: Failed to delete old segments. Existing data may be intact. " +
        "Please try again later.";
      if (__DEV__) {
        console.warn(`[ActivitySegments] ${errorMsg}`);
      }
      return { ...stats, error: errorMsg };
    }

    // Delete existing hourly summaries for the day that are not locked.
    // Locked summaries represent user edits/confirmations and should not be overwritten.
    try {
      const { error } = await tmSchema()
        .from("hourly_summaries")
        .delete()
        .eq("user_id", userId)
        .eq("local_date", dateYmd)
        .is("locked_at", null);

      if (error) throw handleSupabaseError(error);
    } catch (error) {
      // Non-fatal - keep going, we'll upsert summaries for hours we can process.
      if (__DEV__) {
        console.warn(
          "[ActivitySegments] Failed to delete hourly summaries for day:",
          error,
        );
      }
    }

    // Save the new segments
    if (enrichedSegments.length > 0) {
      const saveSuccess = await saveActivitySegments(enrichedSegments);
      if (!saveSuccess) {
        const errorMsg =
          `Reprocess error: Generated ${enrichedSegments.length} segments but save to database failed. ` +
          `Old data was already removed. The background ingestion task will rebuild data over time.`;
        if (__DEV__) {
          console.error(`[ActivitySegments] CRITICAL: ${errorMsg}`);
        }
        return { ...stats, error: errorMsg };
      }
      stats.segmentsCreated = enrichedSegments.length;
    }

    // ====================================================================
    // PHASE 4: Verify the save and regenerate hourly summaries
    // ====================================================================
    if (enrichedSegments.length > 0) {
      onProgress?.("Verifying saved data...");
      const savedCount = await countExistingSegmentsForDay(userId, dateYmd);
      if (savedCount === 0 && enrichedSegments.length > 0) {
        const errorMsg =
          `Reprocess warning: Saved ${enrichedSegments.length} segments but verification found 0. ` +
          `Data may not have persisted. The background ingestion task will rebuild data over time.`;
        if (__DEV__) {
          console.warn(`[ActivitySegments] ${errorMsg}`);
        }
        return { ...stats, error: errorMsg };
      }
    }

    // Generate CHARLIE hourly summaries per hour (reads from saved BRAVO segments)
    onProgress?.("Generating hourly summaries...");
    for (let hour = 0; hour <= maxHour; hour++) {
      const hourStart = new Date(year, month - 1, day, hour, 0, 0, 0);
      if (processHourlySummary) {
        try {
          const summary = await processHourlySummary(userId, hourStart);
          if (summary) stats.summariesGenerated++;
        } catch (error) {
          if (__DEV__) {
            console.warn(
              "[ActivitySegments] Failed to generate hourly summary during reprocess:",
              error,
            );
          }
        }
      }
    }

    stats.success = true;
    onProgress?.(
      `Done! ${stats.segmentsCreated} segments, ${stats.placesLookedUp} places looked up, ${stats.summariesGenerated} summaries generated.`,
    );

    return stats;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    if (__DEV__) {
      console.error("[ActivitySegments] Reprocess failed:", error);
    }
    return { ...stats, error: `Reprocess failed: ${message}. Existing data may be preserved.` };
  }
}

function getTodayYmd(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

// ============================================================================
// Auto Place Lookup for Segments
// ============================================================================

/**
 * Automatically lookup Google place names for segments that:
 * 1. Have coordinates (locationLat, locationLng)
 * 2. Don't have a placeLabel yet
 * 
 * This calls the location-place-lookup edge function to get place names
 * from Google Places API and caches them.
 * 
 * @returns The segments with updated placeLabels where lookups succeeded
 */
export async function enrichSegmentsWithPlaceNames(
  segments: ActivitySegment[],
): Promise<ActivitySegment[]> {
  // Find segments that need place lookup
  // Skip commute/traveling segments - no need to lookup places while moving
  const needsLookup = segments.filter(
    (seg) => 
      seg.locationLat != null && 
      seg.locationLng != null && 
      !seg.placeLabel &&
      !seg.placeId &&  // Don't lookup if already matched to user place
      seg.placeCategory !== "commute"  // Don't lookup for traveling segments
  );

  if (needsLookup.length === 0) {
    return segments;
  }

  // Deduplicate by rounded coordinates (avoid looking up same spot multiple times)
  const dedupe = new Map<string, ActivitySegment>();
  for (const seg of needsLookup) {
    const key = `${seg.locationLat!.toFixed(4)},${seg.locationLng!.toFixed(4)}`;
    if (!dedupe.has(key)) {
      dedupe.set(key, seg);
    }
  }

  const points = Array.from(dedupe.values()).map((seg) => ({
    latitude: seg.locationLat!,
    longitude: seg.locationLng!,
  }));

  if (__DEV__) {
    console.log(`[ActivitySegments] 🔍 Looking up place names for ${points.length} unique locations`);
  }

  try {
    // Get the current session to pass Authorization header explicitly
    // (workaround for potential auth header injection issues)
    const { data: sessionData } = await supabase.auth.getSession();
    const accessToken = sessionData?.session?.access_token;
    
    // Call the edge function to lookup places
    const invokeOptions: Parameters<typeof supabase.functions.invoke>[1] = {
      body: { points },
    };
    
    // Explicitly include the Authorization header
    if (accessToken) {
      invokeOptions.headers = {
        Authorization: `Bearer ${accessToken}`,
      };
    }
    
    const { data, error } = await supabase.functions.invoke(
      "location-place-lookup",
      invokeOptions,
    );

    if (error) {
      if (__DEV__) {
        console.warn("[ActivitySegments] Place lookup failed:", error);
      }
      return segments;
    }

    const results = (data?.results ?? []) as PlaceLookupResult[];
    
    // Build a map of coords -> FULL result (not just name)
    // We need lat/lng from the result to calculate distance
    const placeResultMap = new Map<string, PlaceLookupResult>();
    for (const result of results) {
      if (result.placeName) {
        const key = `${result.latitude.toFixed(4)},${result.longitude.toFixed(4)}`;
        placeResultMap.set(key, result);
      }
    }

    if (__DEV__) {
      console.log(`[ActivitySegments] ✅ Got ${placeResultMap.size} place results from lookup`);
    }

    // Update segments with looked up place names + DISTANCE VERIFICATION
    return segments.map((seg) => {
      if (seg.placeLabel || seg.placeId) return seg; // Already has label
      if (seg.locationLat == null || seg.locationLng == null) return seg;

      const key = `${seg.locationLat.toFixed(4)},${seg.locationLng.toFixed(4)}`;
      const result = placeResultMap.get(key);

      if (!result?.placeName) {
        return seg;
      }

      // ========== DISTANCE VERIFICATION (FIX FOR MIS-TAGGING) ==========
      // Calculate distance from segment centroid to the returned place
      const distanceM = haversineDistance(
        seg.locationLat,
        seg.locationLng,
        result.latitude,
        result.longitude,
      );

      // Calculate dwell time for confidence scoring
      const dwellTimeMs = seg.endedAt.getTime() - seg.startedAt.getTime();

      // Check if this is a reverse geocode result (area label)
      const isReverseGeocode = result.source === "reverse_geocode" ||
        (result.placeName?.startsWith("Near ") ?? false);

      // Score the confidence of this place match
      const confidence = scorePlaceConfidence({
        distanceM,
        dwellTimeMs,
        sampleCount: seg.evidence.locationSamples,
        isReverseGeocode,
        placeTypes: result.types,
      });

      if (__DEV__) {
        console.log(
          `[PlaceVerify] ${result.placeName}: ${Math.round(distanceM)}m from segment ` +
          `(score: ${confidence.score.toFixed(2)}, level: ${confidence.level}, ` +
          `show: ${confidence.shouldShow}, fuzzy: ${confidence.useFuzzyFormat}) - ${confidence.reasoning}`,
        );
      }

      // Apply confidence-based decisions
      if (!confidence.shouldShow) {
        // Confidence too low - don't use this label
        if (__DEV__) {
          console.log(`[PlaceVerify] ❌ Rejecting "${result.placeName}" - confidence too low`);
        }
        return seg;
      }

      // Format the place name (may add "Near" prefix)
      const formattedName = formatPlaceName(result.placeName, confidence.useFuzzyFormat);

      if (__DEV__ && confidence.useFuzzyFormat && !isReverseGeocode) {
        console.log(`[PlaceVerify] ⚠️ Using fuzzy format: "${result.placeName}" → "${formattedName}"`);
      }

      return {
        ...seg,
        placeLabel: formattedName,
        // Add confidence fields for potential UI use
        placeDistanceM: Math.round(distanceM),
        placeConfidenceScore: confidence.score,
        placeConfidenceLevel: confidence.level,
        placeFuzzy: confidence.useFuzzyFormat,
      };
    });
  } catch (error) {
    if (__DEV__) {
      console.warn("[ActivitySegments] Place lookup error:", error);
    }
    return segments;
  }
}

/**
 * Save activity segments with automatic place name lookup.
 * This is the preferred method - it enriches segments with Google place names
 * before saving them to the database.
 */
export async function saveActivitySegmentsWithPlaceLookup(
  segments: ActivitySegment[],
): Promise<boolean> {
  if (segments.length === 0) return true;

  // First, enrich with place names
  const enriched = await enrichSegmentsWithPlaceNames(segments);

  // Then save
  return saveActivitySegments(enriched);
}
