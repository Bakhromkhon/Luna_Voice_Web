DROP TRIGGER IF EXISTS cloud_audio_global_quota_before_insert;
DROP TRIGGER IF EXISTS cloud_profiles_global_quota_before_insert;
DROP TRIGGER IF EXISTS cloud_profiles_global_quota_before_update;

CREATE TABLE cloud_profiles_r043 (
  telegram_user_id TEXT PRIMARY KEY,
  object_key TEXT NOT NULL UNIQUE,
  byte_size INTEGER NOT NULL CHECK (byte_size >= 33 AND byte_size <= 8388608),
  updated_at INTEGER NOT NULL
);

INSERT INTO cloud_profiles_r043 (telegram_user_id, object_key, byte_size, updated_at)
  SELECT telegram_user_id, object_key, byte_size, updated_at FROM cloud_profiles;

DROP TABLE cloud_profiles;

ALTER TABLE cloud_profiles_r043 RENAME TO cloud_profiles;

CREATE TRIGGER IF NOT EXISTS cloud_audio_global_quota_before_insert
BEFORE INSERT ON cloud_audio
WHEN
  (SELECT COALESCE(SUM(byte_size), 0) FROM cloud_audio) + NEW.byte_size +
  (SELECT COALESCE(SUM(byte_size), 0) FROM cloud_profiles) > 1073741824
  OR
  (SELECT COUNT(*) FROM cloud_audio) >= 5000
BEGIN
  SELECT RAISE(ABORT, 'global_quota_exceeded');
END;

CREATE TRIGGER IF NOT EXISTS cloud_profiles_global_quota_before_insert
BEFORE INSERT ON cloud_profiles
WHEN
  (SELECT COALESCE(SUM(byte_size), 0) FROM cloud_audio) + NEW.byte_size +
  (SELECT COALESCE(SUM(byte_size), 0) FROM cloud_profiles) > 1073741824
BEGIN
  SELECT RAISE(ABORT, 'global_quota_exceeded');
END;

CREATE TRIGGER IF NOT EXISTS cloud_profiles_global_quota_before_update
BEFORE UPDATE ON cloud_profiles
WHEN
  (SELECT COALESCE(SUM(byte_size), 0) FROM cloud_audio) + NEW.byte_size +
  (SELECT COALESCE(SUM(byte_size), 0) FROM cloud_profiles
   WHERE telegram_user_id <> NEW.telegram_user_id) > 1073741824
BEGIN
  SELECT RAISE(ABORT, 'global_quota_exceeded');
END;
