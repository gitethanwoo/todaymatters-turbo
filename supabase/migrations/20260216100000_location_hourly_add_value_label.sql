-- Add value_label and value_subcategory columns to location_hourly view
-- This allows the mobile app to fetch Core Value associations for location blocks
--
-- This migration builds on 20260203000001 which added lat/lng and google place columns
--
-- NOTE: Using DROP + CREATE instead of CREATE OR REPLACE because we're adding columns
-- in the middle of the view, which changes column positions and PostgreSQL doesn't allow that

DROP VIEW IF EXISTS tm.location_hourly;

CREATE VIEW tm.location_hourly AS
WITH hourly AS (
  SELECT
    user_id,
    date_trunc('hour', recorded_at) AS hour_start,
    count(*) AS sample_count,
    avg(accuracy_m) AS avg_accuracy_m,
    st_centroid(st_collect(geom::geometry)) AS centroid_geom,
    array_agg(geom) AS geoms
  FROM tm.location_samples
  GROUP BY 1, 2
)
SELECT
  h.user_id,
  h.hour_start,
  h.sample_count,
  h.avg_accuracy_m,
  -- Keep original centroid for backward compatibility
  (h.centroid_geom::geography) AS centroid,
  -- Explicit lat/lng for easy client parsing
  st_y(h.centroid_geom) AS centroid_latitude,
  st_x(h.centroid_geom) AS centroid_longitude,
  st_geohash(h.centroid_geom, 7) AS geohash7,
  (
    SELECT max(st_distance(g, h.centroid_geom::geography))
    FROM unnest(h.geoms) AS g
  ) AS radius_m,
  -- User place match
  place_match.id AS place_id,
  place_match.label AS place_label,
  place_match.category AS place_category,
  -- NEW: Core Value fields from user_places
  place_match.value_label AS value_label,
  place_match.value_subcategory AS value_subcategory,
  -- Google place cache
  google_match.google_place_id AS google_place_id,
  google_match.place_name AS google_place_name,
  google_match.place_vicinity AS google_place_vicinity,
  google_match.place_types AS google_place_types
FROM hourly h
LEFT JOIN LATERAL (
  SELECT p.id, p.label, p.category, p.value_label, p.value_subcategory
  FROM tm.user_places p
  WHERE p.user_id = h.user_id
    AND st_dwithin(p.center, h.centroid_geom::geography, p.radius_m)
  ORDER BY p.radius_m ASC
  LIMIT 1
) place_match ON true
LEFT JOIN LATERAL (
  SELECT c.google_place_id, c.place_name, c.place_vicinity, c.place_types
  FROM tm.location_place_cache c
  WHERE c.user_id = h.user_id
    AND c.expires_at > now()
    AND st_dwithin(c.geom, h.centroid_geom::geography, 150)
  ORDER BY st_distance(c.geom, h.centroid_geom::geography) ASC, c.fetched_at DESC
  LIMIT 1
) google_match ON true;

-- Ensure authenticated users can still read the view
GRANT SELECT ON tm.location_hourly TO authenticated;
