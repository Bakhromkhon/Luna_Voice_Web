ALTER TABLE cloud_audio ADD COLUMN idempotency_key TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS cloud_audio_idempotency_idx
  ON cloud_audio (telegram_user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS cloud_accounts (
  telegram_user_id TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'blocked')),
  object_prefix TEXT
);

CREATE TABLE IF NOT EXISTS cloud_account_state (
  telegram_user_id TEXT PRIMARY KEY,
  generation INTEGER NOT NULL DEFAULT 0 CHECK (generation >= 0),
  purge_status TEXT NOT NULL DEFAULT 'idle' CHECK (purge_status IN ('idle', 'purging')),
  purge_id TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS cloud_account_locks (
  telegram_user_id TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  acquired_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS cloud_operations (
  id TEXT PRIMARY KEY,
  telegram_user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('upload', 'profile_put', 'delete_object', 'purge')),
  state TEXT NOT NULL CHECK (state IN ('pending', 'committed', 'failed', 'aborted')),
  idempotency_key TEXT,
  object_key TEXT,
  old_object_key TEXT,
  row_id TEXT,
  byte_size INTEGER,
  sha256 TEXT,
  generation INTEGER,
  error_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS cloud_operations_idempotency_idx
  ON cloud_operations (telegram_user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS cloud_operations_pending_idx
  ON cloud_operations (state, created_at);

CREATE TABLE IF NOT EXISTS cloud_purge_items (
  purge_id TEXT NOT NULL,
  telegram_user_id TEXT NOT NULL,
  object_key TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('audio', 'profile')),
  row_id TEXT,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'deleted')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (purge_id, object_key)
);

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

CREATE TABLE IF NOT EXISTS cloud_stt_user_daily (
  telegram_user_id TEXT NOT NULL,
  day TEXT NOT NULL,
  audio_seconds INTEGER NOT NULL CHECK (audio_seconds >= 0),
  requests INTEGER NOT NULL CHECK (requests >= 0),
  PRIMARY KEY (telegram_user_id, day)
);

CREATE TABLE IF NOT EXISTS cloud_usage_daily (
  day TEXT PRIMARY KEY,
  operations INTEGER NOT NULL DEFAULT 0,
  bytes_added INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS cloud_usage_monthly (
  month TEXT PRIMARY KEY,
  operations INTEGER NOT NULL DEFAULT 0,
  bytes_added INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS cloud_rate_limits (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS cloud_new_accounts_daily (
  day TEXT PRIMARY KEY,
  accounts INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS cloud_new_accounts_monthly (
  month TEXT PRIMARY KEY,
  accounts INTEGER NOT NULL DEFAULT 0
);
