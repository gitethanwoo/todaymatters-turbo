import { supabase } from "../client";
import { handleSupabaseError } from "../utils/error-handler";
import type { Json } from "../database.types";

/**
 * Default radius in meters for new user places.
 * Reduced from 150m to 100m to prevent matching places user drove near.
 */
const DEFAULT_PLACE_RADIUS_M = 100;

interface LocationSampleRow {
  latitude: number;
  longitude: number;
  accuracy_m: number | null;
}

export interface UserPlaceRow {
  id: string;
  user_id: string;
  label: string;
  category: string | null;
  category_id: string | null;
  radius_m: number;
  value_label: string | null;
  value_subcategory: string | null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function tmSchema(): any {
  return supabase.schema("tm");
}

export async function fetchLocationSamplesForRange(
  userId: string,
  startIso: string,
  endIso: string,
  limit: number = 200,
): Promise<LocationSampleRow[]> {
  try {
    const { data, error } = await tmSchema()
      .from("location_samples")
      .select("latitude, longitude, accuracy_m")
      .eq("user_id", userId)
      .gte("recorded_at", startIso)
      .lt("recorded_at", endIso)
      .order("recorded_at", { ascending: false })
      .limit(limit);

    if (error) throw handleSupabaseError(error);
    return (data ?? []) as LocationSampleRow[];
  } catch (error) {
    throw error instanceof Error ? error : handleSupabaseError(error);
  }
}

function computeCentroid(
  samples: LocationSampleRow[],
): { latitude: number; longitude: number } | null {
  if (samples.length === 0) return null;
  let sumLat = 0;
  let sumLng = 0;
  let sumWeight = 0;
  for (const sample of samples) {
    const accuracy = sample.accuracy_m ?? 50;
    const weight = accuracy > 0 ? 1 / accuracy : 1;
    sumLat += sample.latitude * weight;
    sumLng += sample.longitude * weight;
    sumWeight += weight;
  }
  if (sumWeight === 0) return null;
  return { latitude: sumLat / sumWeight, longitude: sumLng / sumWeight };
}

const USER_PLACE_SELECT = "id, user_id, label, category, category_id, radius_m, value_label, value_subcategory";

/**
 * Fetch a user place by label (case-insensitive match via exact label).
 * Returns null if no place with that label exists.
 */
export async function fetchUserPlaceByLabel(
  userId: string,
  label: string,
): Promise<UserPlaceRow | null> {
  try {
    const { data, error } = await tmSchema()
      .from("user_places")
      .select(USER_PLACE_SELECT)
      .eq("user_id", userId)
      .eq("label", label)
      .maybeSingle();

    if (error) throw handleSupabaseError(error);
    return (data as UserPlaceRow) ?? null;
  } catch (error) {
    throw error instanceof Error ? error : handleSupabaseError(error);
  }
}

/**
 * Fetch all user places for a user, ordered by label.
 */
export async function fetchAllUserPlaces(
  userId: string,
): Promise<UserPlaceRow[]> {
  try {
    const { data, error } = await tmSchema()
      .from("user_places")
      .select(USER_PLACE_SELECT)
      .eq("user_id", userId)
      .order("label", { ascending: true });

    if (error) throw handleSupabaseError(error);
    return (data ?? []) as UserPlaceRow[];
  } catch (error) {
    throw error instanceof Error ? error : handleSupabaseError(error);
  }
}

/**
 * Update a user place's label, category, radius, and/or values.
 */
export async function updateUserPlace(
  placeId: string,
  updates: {
    label?: string;
    category?: string | null;
    category_id?: string | null;
    radius_m?: number;
    value_label?: string | null;
    value_subcategory?: string | null;
  },
): Promise<UserPlaceRow> {
  try {
    const { data, error } = await tmSchema()
      .from("user_places")
      .update(updates)
      .eq("id", placeId)
      .select(USER_PLACE_SELECT)
      .single();

    if (error) throw handleSupabaseError(error);
    return data as UserPlaceRow;
  } catch (error) {
    throw error instanceof Error ? error : handleSupabaseError(error);
  }
}

/**
 * Delete a user place by ID.
 */
export async function deleteUserPlace(placeId: string): Promise<void> {
  try {
    const { error } = await tmSchema()
      .from("user_places")
      .delete()
      .eq("id", placeId);

    if (error) throw handleSupabaseError(error);
  } catch (error) {
    throw error instanceof Error ? error : handleSupabaseError(error);
  }
}

/**
 * Count events auto-tagged from each user place.
 * Queries actual_events meta->>'autoTaggedFrom' matching place labels.
 */
export async function fetchAutoTagCountsByPlaceLabel(
  userId: string,
): Promise<Record<string, number>> {
  try {
    const { data, error } = await tmSchema()
      .from("actual_events")
      .select("meta")
      .eq("user_id", userId)
      .not("meta", "is", null);

    if (error) throw handleSupabaseError(error);

    const counts: Record<string, number> = {};
    for (const row of data ?? []) {
      const meta = row.meta as Record<string, unknown> | null;
      const evidence = meta?.evidence as Record<string, unknown> | null;
      const autoTaggedFrom = evidence?.autoTaggedFrom as string | undefined;
      if (autoTaggedFrom) {
        counts[autoTaggedFrom] = (counts[autoTaggedFrom] ?? 0) + 1;
      }
    }
    return counts;
  } catch (error) {
    // If table doesn't exist yet or query fails, return empty counts
    return {};
  }
}

export async function upsertUserPlaceFromSamples(input: {
  userId: string;
  label: string;
  category?: string | null;
  categoryId?: string | null;
  radiusMeters?: number;
  samples: LocationSampleRow[];
  valueLabel?: string | null;
  valueSubcategory?: string | null;
}): Promise<UserPlaceRow> {
  const centroid = computeCentroid(input.samples);
  if (!centroid) {
    throw new Error("Unable to determine location center from samples.");
  }

  const centerWkt = `POINT(${centroid.longitude} ${centroid.latitude})`;
  
  // Import geohash encoder from location-labels service
  const { encodeGeohash } = await import("./location-labels");
  const geohash7 = encodeGeohash(centroid.latitude, centroid.longitude, 7);

  console.log("[upsertUserPlaceFromSamples] 🔍 UPSERTING FROM SAMPLES:", {
    user_id: input.userId.substring(0, 8) + "...",
    label: input.label,
    category: input.category,
    sampleCount: input.samples.length,
    centroid,
    geohash7,
    radius_m: input.radiusMeters ?? DEFAULT_PLACE_RADIUS_M,
  });

  try {
    const existing = await tmSchema()
      .from("user_places")
      .select(USER_PLACE_SELECT)
      .eq("user_id", input.userId)
      .eq("label", input.label)
      .maybeSingle();

    if (existing.error) throw handleSupabaseError(existing.error);

    console.log("[upsertUserPlaceFromSamples] 🔍 EXISTING PLACE:", existing.data ? `Found (id: ${existing.data.id})` : "Not found");

    const payload: Record<string, unknown> = {
      user_id: input.userId,
      label: input.label,
      category: input.category ?? null,
      category_id: input.categoryId ?? null,
      radius_m: input.radiusMeters ?? DEFAULT_PLACE_RADIUS_M,
      center: centerWkt,
      geohash7, // ✅ CRITICAL: This enables location lookups
      value_label: input.valueLabel ?? null,
      value_subcategory: input.valueSubcategory ?? null,
    };

    console.log("[upsertUserPlaceFromSamples] 🔍 PAYLOAD:", payload);

    if (existing.data?.id) {
      console.log("[upsertUserPlaceFromSamples] 🔍 UPDATING existing place...");
      const { data, error } = await tmSchema()
        .from("user_places")
        .update(payload)
        .eq("id", existing.data.id)
        .select(USER_PLACE_SELECT)
        .single();
      if (error) {
        console.error("[upsertUserPlaceFromSamples] ❌ UPDATE ERROR:", error);
        throw handleSupabaseError(error);
      }
      console.log("[upsertUserPlaceFromSamples] ✅ UPDATE SUCCESS:", data);
      return data as UserPlaceRow;
    }

    console.log("[upsertUserPlaceFromSamples] 🔍 INSERTING new place...");
    const { data, error } = await tmSchema()
      .from("user_places")
      .insert(payload)
      .select(USER_PLACE_SELECT)
      .single();

    if (error) {
      console.error("[upsertUserPlaceFromSamples] ❌ INSERT ERROR:", error);
      throw handleSupabaseError(error);
    }
    console.log("[upsertUserPlaceFromSamples] ✅ INSERT SUCCESS:", data);
    return data as UserPlaceRow;
  } catch (error) {
    console.error("[upsertUserPlaceFromSamples] ❌ CAUGHT ERROR:", error);
    throw error instanceof Error ? error : handleSupabaseError(error);
  }
}

/**
 * Create a user place from latitude/longitude coordinates.
 * Used when user labels a session at an unknown location.
 */
export async function createUserPlace(input: {
  userId: string;
  label: string;
  latitude: number;
  longitude: number;
  category?: string | null;
  categoryId?: string | null;
  radiusMeters?: number;
  valueLabel?: string | null;
  valueSubcategory?: string | null;
}): Promise<UserPlaceRow> {
  const centerWkt = `POINT(${input.longitude} ${input.latitude})`;
  
  // Import geohash encoder from location-labels service
  const { encodeGeohash } = await import("./location-labels");
  const geohash7 = encodeGeohash(input.latitude, input.longitude, 7);

  console.log("[createUserPlace] 🔍 CREATING USER PLACE:", {
    user_id: input.userId.substring(0, 8) + "...",
    label: input.label,
    category: input.category,
    latitude: input.latitude,
    longitude: input.longitude,
    geohash7,
    radius_m: input.radiusMeters ?? DEFAULT_PLACE_RADIUS_M,
  });

  try {
    const payload: Record<string, unknown> = {
      user_id: input.userId,
      label: input.label,
      category: input.category ?? null,
      category_id: input.categoryId ?? null,
      radius_m: input.radiusMeters ?? DEFAULT_PLACE_RADIUS_M,
      center: centerWkt,
      geohash7, // ✅ CRITICAL: This enables location lookups
      value_label: input.valueLabel ?? null,
      value_subcategory: input.valueSubcategory ?? null,
    };

    console.log("[createUserPlace] 🔍 INSERT PAYLOAD:", payload);

    const { data, error } = await tmSchema()
      .from("user_places")
      .insert(payload)
      .select(USER_PLACE_SELECT)
      .single();

    if (error) {
      console.error("[createUserPlace] ❌ INSERT ERROR:", error);
      throw handleSupabaseError(error);
    }
    
    console.log("[createUserPlace] ✅ INSERT SUCCESS:", {
      id: data.id,
      label: data.label,
      user_id: data.user_id.substring(0, 8) + "...",
    });
    
    return data as UserPlaceRow;
  } catch (error) {
    console.error("[createUserPlace] ❌ CAUGHT ERROR:", error);
    throw error instanceof Error ? error : handleSupabaseError(error);
  }
}

/**
 * Create or update a user place from latitude/longitude coordinates.
 * Used when we have coordinates but no raw samples.
 */
export async function upsertUserPlaceFromCoordinates(input: {
  userId: string;
  label: string;
  latitude: number;
  longitude: number;
  category?: string | null;
  categoryId?: string | null;
  radiusMeters?: number;
  valueLabel?: string | null;
  valueSubcategory?: string | null;
}): Promise<UserPlaceRow> {
  const centerWkt = `POINT(${input.longitude} ${input.latitude})`;
  
  // Import geohash encoder from location-labels service
  const { encodeGeohash } = await import("./location-labels");
  const geohash7 = encodeGeohash(input.latitude, input.longitude, 7);

  console.log("[upsertUserPlaceFromCoordinates] 🔍 UPSERTING USER PLACE:", {
    user_id: input.userId.substring(0, 8) + "...",
    label: input.label,
    category: input.category,
    latitude: input.latitude,
    longitude: input.longitude,
    geohash7,
    radius_m: input.radiusMeters ?? DEFAULT_PLACE_RADIUS_M,
  });

  try {
    // Check by geohash7 first (unique constraint is user_id + geohash7),
    // then fall back to label match. This handles label renames correctly.
    const existingByGeohash = await tmSchema()
      .from("user_places")
      .select(USER_PLACE_SELECT)
      .eq("user_id", input.userId)
      .eq("geohash7", geohash7)
      .maybeSingle();

    if (existingByGeohash.error) throw handleSupabaseError(existingByGeohash.error);

    let existing = existingByGeohash;
    if (!existingByGeohash.data) {
      existing = await tmSchema()
        .from("user_places")
        .select(USER_PLACE_SELECT)
        .eq("user_id", input.userId)
        .eq("label", input.label)
        .maybeSingle();
      if (existing.error) throw handleSupabaseError(existing.error);
    }

    console.log("[upsertUserPlaceFromCoordinates] 🔍 EXISTING PLACE:", existing.data ? `Found (id: ${existing.data.id})` : "Not found");

    const payload: Record<string, unknown> = {
      user_id: input.userId,
      label: input.label,
      category: input.category ?? null,
      category_id: input.categoryId ?? null,
      radius_m: input.radiusMeters ?? DEFAULT_PLACE_RADIUS_M,
      center: centerWkt,
      geohash7, // ✅ CRITICAL: This enables location lookups
      value_label: input.valueLabel ?? null,
      value_subcategory: input.valueSubcategory ?? null,
    };

    console.log("[upsertUserPlaceFromCoordinates] 🔍 PAYLOAD:", payload);

    if (existing.data?.id) {
      console.log("[upsertUserPlaceFromCoordinates] 🔍 UPDATING existing place...");
      const { data, error } = await tmSchema()
        .from("user_places")
        .update(payload)
        .eq("id", existing.data.id)
        .select(USER_PLACE_SELECT)
        .single();
      if (error) {
        console.error("[upsertUserPlaceFromCoordinates] ❌ UPDATE ERROR:", error);
        throw handleSupabaseError(error);
      }
      console.log("[upsertUserPlaceFromCoordinates] ✅ UPDATE SUCCESS:", data);
      return data as UserPlaceRow;
    }

    console.log("[upsertUserPlaceFromCoordinates] 🔍 INSERTING new place...");
    const { data, error } = await tmSchema()
      .from("user_places")
      .insert(payload)
      .select(USER_PLACE_SELECT)
      .single();

    if (error) {
      console.error("[upsertUserPlaceFromCoordinates] ❌ INSERT ERROR:", error);
      throw handleSupabaseError(error);
    }
    console.log("[upsertUserPlaceFromCoordinates] ✅ INSERT SUCCESS:", data);
    return data as UserPlaceRow;
  } catch (error) {
    console.error("[upsertUserPlaceFromCoordinates] ❌ CAUGHT ERROR:", error);
    throw error instanceof Error ? error : handleSupabaseError(error);
  }
}

/**
 * Get the most recent value assignment for a place by geohash7.
 * Used for value prediction when creating events at known locations.
 * 
 * @param userId - User ID
 * @param geohash7 - 7-character geohash for the location
 * @returns Object with value_label and value_subcategory, or null if no history
 */
export async function getPreviousValueForPlace(
  userId: string,
  geohash7: string,
): Promise<{ value_label: string | null; value_subcategory: string | null } | null> {
  try {
    const { data, error } = await tmSchema()
      .from("user_places")
      .select("value_label, value_subcategory")
      .eq("user_id", userId)
      .eq("geohash7", geohash7)
      .not("value_label", "is", null)
      .limit(1)
      .maybeSingle();

    if (error) throw handleSupabaseError(error);
    
    if (!data) return null;
    
    return {
      value_label: data.value_label,
      value_subcategory: data.value_subcategory,
    };
  } catch (error) {
    console.error("[getPreviousValueForPlace] Error:", error);
    return null;
  }
}

/** Common place label suggestions */
export const PLACE_LABEL_SUGGESTIONS = [
  "Home",
  "Office",
  "Gym",
  "Coffee Shop",
  "Restaurant",
  "Library",
  "Park",
] as const;

/** Place category for location-based places */
export type PlaceCategory = "home" | "work" | "gym" | "cafe" | "restaurant" | "other" | null;

/**
 * Get suggested category based on place label
 */
export function getSuggestedCategory(label: string): PlaceCategory {
  const lowerLabel = label.toLowerCase();
  if (lowerLabel.includes("home") || lowerLabel.includes("house") || lowerLabel.includes("apartment")) {
    return "home";
  }
  if (lowerLabel.includes("office") || lowerLabel.includes("work") || lowerLabel.includes("company")) {
    return "work";
  }
  if (lowerLabel.includes("gym") || lowerLabel.includes("fitness") || lowerLabel.includes("workout")) {
    return "gym";
  }
  if (lowerLabel.includes("cafe") || lowerLabel.includes("coffee") || lowerLabel.includes("starbucks")) {
    return "cafe";
  }
  if (lowerLabel.includes("restaurant") || lowerLabel.includes("dining") || lowerLabel.includes("food")) {
    return "restaurant";
  }
  return "other";
}
