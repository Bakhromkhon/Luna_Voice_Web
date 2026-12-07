CREATE TABLE IF NOT EXISTS cloud_usage_user_daily (
  telegram_user_id TEXT NOT NULL,
  day TEXT NOT NULL,
  operations INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (telegram_user_id, day)
);

CREATE TABLE IF NOT EXISTS cloud_usage_user_monthly (
  telegram_user_id TEXT NOT NULL,
  month TEXT NOT NULL,
  operations INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (telegram_user_id, month)
);
