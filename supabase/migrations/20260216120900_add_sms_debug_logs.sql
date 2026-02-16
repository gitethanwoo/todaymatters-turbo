-- Add debug logging table for SMS listener tracking
CREATE TABLE IF NOT EXISTS tm.sms_debug_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  event_type text NOT NULL, -- 'init', 'permission_check', 'listener_start', 'sms_received', 'error'
  message text,
  metadata jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Index for fast user lookups
CREATE INDEX IF NOT EXISTS sms_debug_logs_user_id_created_at_idx 
  ON tm.sms_debug_logs(user_id, created_at DESC);

-- RLS policies
ALTER TABLE tm.sms_debug_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can insert their own SMS debug logs"
  ON tm.sms_debug_logs
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

CREATE POLICY "Users can view their own SMS debug logs"
  ON tm.sms_debug_logs
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

-- Cleanup policy: Delete logs older than 7 days automatically
CREATE OR REPLACE FUNCTION tm.cleanup_old_sms_debug_logs()
RETURNS void
LANGUAGE plpgsql
AS $$
BEGIN
  DELETE FROM tm.sms_debug_logs
  WHERE created_at < now() - interval '7 days';
END;
$$;

COMMENT ON TABLE tm.sms_debug_logs IS 'Debug logs for SMS listener tracking in production builds';
