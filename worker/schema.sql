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
