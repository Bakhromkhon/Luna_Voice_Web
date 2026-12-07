CREATE TABLE IF NOT EXISTS auth_sessions (
  token_hash TEXT PRIMARY KEY CHECK (length(token_hash) = 64),
  proof_hash TEXT NOT NULL UNIQUE CHECK (length(proof_hash) = 64),
  telegram_user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  proof_expires_at INTEGER NOT NULL,
  revoked_at INTEGER
);

CREATE INDEX IF NOT EXISTS auth_sessions_expiry_idx
  ON auth_sessions (proof_expires_at, expires_at, revoked_at);

CREATE TABLE IF NOT EXISTS cloud_consents (
  telegram_user_id TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('cloud_backup', 'cloud_stt')),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  version TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (telegram_user_id, purpose)
);

CREATE TABLE IF NOT EXISTS cloud_consent_events (
  id TEXT PRIMARY KEY,
  telegram_user_id TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('cloud_backup', 'cloud_stt')),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  version TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS cloud_consent_events_user_idx
  ON cloud_consent_events (telegram_user_id, created_at);

CREATE TABLE IF NOT EXISTS cloud_audio (
  id TEXT PRIMARY KEY,
  telegram_user_id TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  byte_size INTEGER NOT NULL CHECK (byte_size >= 33 AND byte_size <= 26214400),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS cloud_audio_owner_idx
  ON cloud_audio (telegram_user_id, created_at DESC, id);

CREATE TRIGGER IF NOT EXISTS cloud_audio_quota_before_insert
BEFORE INSERT ON cloud_audio
WHEN
  (SELECT COALESCE(SUM(byte_size), 0) FROM cloud_audio
   WHERE telegram_user_id = NEW.telegram_user_id) + NEW.byte_size > 104857600
  OR
  (SELECT COUNT(*) FROM cloud_audio
   WHERE telegram_user_id = NEW.telegram_user_id) >= 200
BEGIN
  SELECT RAISE(ABORT, 'quota_exceeded');
END;

CREATE TABLE IF NOT EXISTS cloud_profiles (
  telegram_user_id TEXT PRIMARY KEY,
  object_key TEXT NOT NULL UNIQUE,
  byte_size INTEGER NOT NULL CHECK (byte_size >= 33 AND byte_size <= 1048576),
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS cloud_stt_daily_usage (
  day TEXT PRIMARY KEY,
  audio_seconds INTEGER NOT NULL CHECK (audio_seconds >= 0 AND audio_seconds <= 600),
  requests INTEGER NOT NULL CHECK (requests >= 0 AND requests <= 20)
);
