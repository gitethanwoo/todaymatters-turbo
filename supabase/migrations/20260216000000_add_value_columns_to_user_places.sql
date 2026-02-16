-- Add value tracking to user_places
ALTER TABLE tm.user_places
  ADD COLUMN IF NOT EXISTS value_label text,
  ADD COLUMN IF NOT EXISTS value_subcategory text;

-- Index for querying by value (for pattern prediction)
CREATE INDEX IF NOT EXISTS idx_user_places_value_label 
  ON tm.user_places(user_id, value_label);

COMMENT ON COLUMN tm.user_places.value_label IS 'Core value (Faith, Work, Health, etc)';
COMMENT ON COLUMN tm.user_places.value_subcategory IS 'Value subcategory (Prayer, Deep Work, etc)';
