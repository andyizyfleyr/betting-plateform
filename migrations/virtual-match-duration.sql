-- Preserve the historical 60-second contract for existing virtual match rows.
-- The scheduler explicitly stores 300 for every new five-minute virtual match.
ALTER TABLE "matches"
  ADD COLUMN IF NOT EXISTS "virtual_duration_seconds" integer NOT NULL DEFAULT 60;
