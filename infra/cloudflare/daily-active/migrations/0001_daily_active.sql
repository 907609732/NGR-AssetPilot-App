-- The visitor key changes every Shanghai calendar day. No IP or durable device ID is stored.
CREATE TABLE IF NOT EXISTS daily_active_visitors (
  day TEXT NOT NULL CHECK (length(day) = 10),
  device_day_id TEXT NOT NULL CHECK (length(device_day_id) = 64 AND device_day_id NOT GLOB '*[^0-9a-f]*'),
  version TEXT NOT NULL CHECK (length(version) BETWEEN 5 AND 48),
  PRIMARY KEY (day, device_day_id)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS daily_active_totals (
  day TEXT PRIMARY KEY NOT NULL CHECK (length(day) = 10),
  active_devices INTEGER NOT NULL DEFAULT 0 CHECK (active_devices >= 0)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS daily_active_versions (
  day TEXT NOT NULL CHECK (length(day) = 10),
  version TEXT NOT NULL CHECK (length(version) BETWEEN 5 AND 48),
  active_devices INTEGER NOT NULL DEFAULT 0 CHECK (active_devices >= 0),
  PRIMARY KEY (day, version)
) WITHOUT ROWID;

-- A single successful visitor INSERT and both counter updates share SQLite's transaction.
-- INSERT OR IGNORE never triggers this for an already-counted device/day/version change.
CREATE TRIGGER IF NOT EXISTS daily_active_count_insert
AFTER INSERT ON daily_active_visitors
BEGIN
  INSERT INTO daily_active_totals (day, active_devices) VALUES (NEW.day, 1)
  ON CONFLICT (day) DO UPDATE SET active_devices = active_devices + 1;

  INSERT INTO daily_active_versions (day, version, active_devices) VALUES (NEW.day, NEW.version, 1)
  ON CONFLICT (day, version) DO UPDATE SET active_devices = active_devices + 1;
END;

-- Deliberately no DELETE trigger: expiring visitor identifiers must preserve historical totals.
