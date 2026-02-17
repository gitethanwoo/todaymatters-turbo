-- Migration: Add location_block and screen_time_session event types, plus unique constraint
-- for unified chronological view in tm.events

-- Add new event types to the enum (IF NOT EXISTS prevents errors on re-run)
ALTER TYPE tm.event_type ADD VALUE IF NOT EXISTS 'location_block';
ALTER TYPE tm.event_type ADD VALUE IF NOT EXISTS 'screen_time_session';

-- De-dupe existing events that would violate the unique key.
-- Keep one deterministic row per (user_id, type, scheduled_start), remove the rest.
WITH ranked AS (
  SELECT
    ctid,
    ROW_NUMBER() OVER (
      PARTITION BY user_id, type, scheduled_start
      ORDER BY id
    ) AS rn
  FROM tm.events
)
DELETE FROM tm.events e
USING ranked r
WHERE e.ctid = r.ctid
  AND r.rn > 1;

-- Add unique constraint for upsert safety on (user_id, type, scheduled_start).
-- We use a DO block because ALTER TABLE ADD CONSTRAINT does not support IF NOT EXISTS
-- in PostgreSQL < 16.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'events_user_type_scheduled_start_unique'
      AND conrelid = 'tm.events'::regclass
  ) THEN
    ALTER TABLE tm.events
      ADD CONSTRAINT events_user_type_scheduled_start_unique
      UNIQUE (user_id, type, scheduled_start);
  END IF;
END $$;
