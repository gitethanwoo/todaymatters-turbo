-- =============================================================================
-- Migration: Add received_at/sent_at columns + phone_call upsert unique index
-- Purpose:
--   1. Add received_at + sent_at timestamp columns to tm.events (used by
--      phone call sync, SMS sync, and communications service queries)
--   2. Add a partial unique index on (user_id, type, received_at) scoped to
--      phone_call rows so that useCallLogSync can upsert with
--      onConflict: 'user_id,type,received_at' without silent write failures
-- =============================================================================

-- 1) Add received_at column (phone_call and sms events use this)
ALTER TABLE tm.events
  ADD COLUMN IF NOT EXISTS received_at timestamptz NULL;

-- 2) Add sent_at column (referenced in communications service queries)
ALTER TABLE tm.events
  ADD COLUMN IF NOT EXISTS sent_at timestamptz NULL;

-- 3) Index for fast ordering / filtering by received_at / sent_at
CREATE INDEX IF NOT EXISTS tm_events_user_received_at_idx
  ON tm.events (user_id, received_at DESC)
  WHERE received_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS tm_events_user_sent_at_idx
  ON tm.events (user_id, sent_at DESC)
  WHERE sent_at IS NOT NULL;

-- 4) Unique index to support phone_call upsert dedup
--    useCallLogSync uses: .upsert(rows, { onConflict: 'user_id,type,received_at' })
--    Without this index Supabase/PostgREST silently no-ops or throws 42P10.
--    Partial index keeps it narrow — only phone_call rows participate.
CREATE UNIQUE INDEX IF NOT EXISTS tm_events_phone_call_upsert_idx
  ON tm.events (user_id, type, received_at)
  WHERE type = 'phone_call' AND received_at IS NOT NULL;

COMMENT ON COLUMN tm.events.received_at IS 'When the event was received (phone calls, SMS). Used as upsert dedup key for phone_call type.';
COMMENT ON COLUMN tm.events.sent_at IS 'When the event was sent (outgoing calls, emails). Used for ordering in communications queries.';
