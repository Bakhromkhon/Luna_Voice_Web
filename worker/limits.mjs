/* R04.3 account serialization, quota and abuse guards.
 *
 * D1 has no row locks. The lease table below gives one writer per Telegram
 * account; the generation in cloud_account_state fences off a writer whose
 * lease expired while a purge was starting. Operation rows are the durable
 * journal used by reconciliation after a Worker/R2 failure.
 */

export const DEFAULT_LIMITS = Object.freeze({
  maxUserBytes: 100 * 1024 * 1024,
  maxUserObjects: 200,
  globalBytes: 1024 * 1024 * 1024,
  globalObjects: 5000,
  dailyOperations: 5000,
  monthlyOperations: 100_000,
  userDailyOperations: 1000,
  userMonthlyOperations: 10_000,
  dailyNewAccounts: 10,
  monthlyNewAccounts: 50,
  accountRequestsPerMinute: 60,
  globalRequestsPerMinute: 600,
  sttUserSecondsPerDay: 300,
  sttUserRequestsPerDay: 10,
  sttGlobalSecondsPerDay: 600,
  sttGlobalRequestsPerDay: 20,
  lockTtlSeconds: 300,
});

const HARD_LIMITS = Object.freeze({
  userBytes: 100 * 1024 * 1024,
  userObjects: 200,
  globalBytes: 1024 * 1024 * 1024,
  globalObjects: 5000,
  sttSeconds: 600,
  sttRequests: 20,
});

export class GuardError extends Error {
  constructor(code, status = 429, retryAfterSeconds = 0) {
    super(code);
    this.name = "GuardError";
    this.code = code;
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

function positiveInteger(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function parseLimits(env) {
  const integerNames = [
    "CLOUD_MAX_USER_BYTES",
    "CLOUD_MAX_USER_OBJECTS",
    "CLOUD_GLOBAL_BYTES",
    "CLOUD_GLOBAL_OBJECTS",
    "CLOUD_DAILY_OPERATIONS",
    "CLOUD_MONTHLY_OPERATIONS",
    "CLOUD_USER_DAILY_OPERATIONS",
    "CLOUD_USER_MONTHLY_OPERATIONS",
    "CLOUD_DAILY_NEW_ACCOUNTS",
    "CLOUD_MONTHLY_NEW_ACCOUNTS",
    "CLOUD_ACCOUNT_RPM",
    "CLOUD_GLOBAL_RPM",
    "CLOUD_STT_USER_SECONDS",
    "CLOUD_STT_USER_REQUESTS",
    "CLOUD_STT_GLOBAL_SECONDS",
    "CLOUD_STT_GLOBAL_REQUESTS",
    "CLOUD_LOCK_TTL_SECONDS",
  ];
  for (const name of integerNames) {
    const raw = env[name];
    if (raw === undefined || raw === "") continue;
    if (!/^[1-9]\d*$/.test(String(raw))) throw new Error("invalid_limit_configuration");
  }
  return {
    maxUserBytes: Math.min(
      positiveInteger(env.CLOUD_MAX_USER_BYTES, DEFAULT_LIMITS.maxUserBytes),
      HARD_LIMITS.userBytes,
    ),
    maxUserObjects: Math.min(
      positiveInteger(env.CLOUD_MAX_USER_OBJECTS, DEFAULT_LIMITS.maxUserObjects),
      HARD_LIMITS.userObjects,
    ),
    globalBytes: Math.min(
      positiveInteger(env.CLOUD_GLOBAL_BYTES, DEFAULT_LIMITS.globalBytes),
      HARD_LIMITS.globalBytes,
    ),
    globalObjects: Math.min(
      positiveInteger(env.CLOUD_GLOBAL_OBJECTS, DEFAULT_LIMITS.globalObjects),
      HARD_LIMITS.globalObjects,
    ),
    dailyOperations: positiveInteger(env.CLOUD_DAILY_OPERATIONS, DEFAULT_LIMITS.dailyOperations),
    monthlyOperations: positiveInteger(env.CLOUD_MONTHLY_OPERATIONS, DEFAULT_LIMITS.monthlyOperations),
    userDailyOperations: positiveInteger(
      env.CLOUD_USER_DAILY_OPERATIONS,
      DEFAULT_LIMITS.userDailyOperations,
    ),
    userMonthlyOperations: positiveInteger(
      env.CLOUD_USER_MONTHLY_OPERATIONS,
      DEFAULT_LIMITS.userMonthlyOperations,
    ),
    dailyNewAccounts: positiveInteger(env.CLOUD_DAILY_NEW_ACCOUNTS, DEFAULT_LIMITS.dailyNewAccounts),
    monthlyNewAccounts: positiveInteger(
      env.CLOUD_MONTHLY_NEW_ACCOUNTS,
      DEFAULT_LIMITS.monthlyNewAccounts,
    ),
    accountRequestsPerMinute: positiveInteger(
      env.CLOUD_ACCOUNT_RPM,
      DEFAULT_LIMITS.accountRequestsPerMinute,
    ),
    globalRequestsPerMinute: positiveInteger(
      env.CLOUD_GLOBAL_RPM,
      DEFAULT_LIMITS.globalRequestsPerMinute,
    ),
    sttUserSecondsPerDay: Math.min(
      positiveInteger(env.CLOUD_STT_USER_SECONDS, DEFAULT_LIMITS.sttUserSecondsPerDay),
      HARD_LIMITS.sttSeconds,
    ),
    sttUserRequestsPerDay: Math.min(
      positiveInteger(env.CLOUD_STT_USER_REQUESTS, DEFAULT_LIMITS.sttUserRequestsPerDay),
      HARD_LIMITS.sttRequests,
    ),
    sttGlobalSecondsPerDay: Math.min(
      positiveInteger(env.CLOUD_STT_GLOBAL_SECONDS, DEFAULT_LIMITS.sttGlobalSecondsPerDay),
      HARD_LIMITS.sttSeconds,
    ),
    sttGlobalRequestsPerDay: Math.min(
      positiveInteger(env.CLOUD_STT_GLOBAL_REQUESTS, DEFAULT_LIMITS.sttGlobalRequestsPerDay),
      HARD_LIMITS.sttRequests,
    ),
    lockTtlSeconds: positiveInteger(env.CLOUD_LOCK_TTL_SECONDS, DEFAULT_LIMITS.lockTtlSeconds),
  };
}

export function accessMode(env) {
  return env.CLOUD_ACCESS_MODE === "open" ? "open" : "pilot";
}

export function pilotAllowlist(env) {
  return new Set(
    String(env.PILOT_ALLOWLIST || "")
      .split(",")
      .map((value) => value.trim())
      .filter((value) => /^[1-9]\d{0,15}$/.test(value)),
  );
}

export async function accountPrefix(userId) {
  const digest = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`luna-r2-account-v1\n${String(userId)}`),
    ),
  );
  return Array.from(digest.subarray(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function dayKey(nowSeconds) {
  return new Date(nowSeconds * 1000).toISOString().slice(0, 10);
}

function monthKey(nowSeconds) {
  return new Date(nowSeconds * 1000).toISOString().slice(0, 7);
}

async function bumpCounter(db, table, keyColumn, key, column, limit) {
  const result = await db.prepare(
    `INSERT INTO ${table} (${keyColumn}, ${column}) VALUES (?, 1) ` +
      `ON CONFLICT(${keyColumn}) DO UPDATE SET ${column} = ${column} + 1 ` +
      `WHERE ${column} < ?`,
  ).bind(key, limit).run();
  return result.meta?.changes === 1;
}

async function refundCounter(db, table, keyColumn, key, column) {
  try {
    await db.prepare(
      `UPDATE ${table} SET ${column} = MAX(${column} - 1, 0) WHERE ${keyColumn} = ?`,
    ).bind(key).run();
  } catch {
    // Counters are abuse protection, not billing records.
  }
}

async function ensureState(db, userId, nowSeconds) {
  const existing = await db.prepare(
    "SELECT 1 AS present FROM cloud_account_state WHERE telegram_user_id = ?",
  ).bind(userId).first();
  if (existing) return;
  await db.prepare(
    "INSERT OR IGNORE INTO cloud_account_state " +
      "(telegram_user_id, generation, purge_status, purge_id, updated_at) " +
      "VALUES (?, 0, 'idle', NULL, ?)",
  ).bind(userId, nowSeconds).run();
}

export async function ensureAccount(env, userId, nowSeconds, limits = parseLimits(env), {
  allowExcluded = false,
} = {}) {
  const id = String(userId);
  const existing = await env.DB.prepare(
    "SELECT status, object_prefix FROM cloud_accounts WHERE telegram_user_id = ?",
  ).bind(id).first();
  const prefix = await accountPrefix(id);

  if (existing) {
    if (existing.status === "blocked" && !allowExcluded) {
      throw new GuardError("account_blocked", 403);
    }
    if (
      accessMode(env) === "pilot" &&
      !pilotAllowlist(env).has(id) &&
      !allowExcluded
    ) {
      throw new GuardError("pilot_not_allowed", 403);
    }
    await env.DB.prepare(
      "UPDATE cloud_accounts SET last_seen_at = ?, object_prefix = ? " +
        "WHERE telegram_user_id = ? AND (last_seen_at < ? OR object_prefix IS NULL)",
    ).bind(nowSeconds, prefix, id, nowSeconds - 300).run();
    await ensureState(env.DB, id, nowSeconds);
    return;
  }

  if (allowExcluded) {
    const hasData = await env.DB.prepare(
      "SELECT 1 AS present FROM cloud_audio WHERE telegram_user_id = ? LIMIT 1",
    ).bind(id).first() || await env.DB.prepare(
      "SELECT 1 AS present FROM cloud_profiles WHERE telegram_user_id = ? LIMIT 1",
    ).bind(id).first();
    if (hasData) {
      await env.DB.prepare(
        "INSERT OR IGNORE INTO cloud_accounts " +
          "(telegram_user_id, created_at, last_seen_at, status, object_prefix) " +
          "VALUES (?, ?, ?, 'active', ?)",
      ).bind(id, nowSeconds, nowSeconds, prefix).run();
      await ensureState(env.DB, id, nowSeconds);
      return;
    }
  }

  if (accessMode(env) === "pilot" && !pilotAllowlist(env).has(id)) {
    throw new GuardError("pilot_not_allowed", 403);
  }

  const day = dayKey(nowSeconds);
  const month = monthKey(nowSeconds);
  const inserted = await env.DB.prepare(
    "INSERT OR IGNORE INTO cloud_accounts " +
      "(telegram_user_id, created_at, last_seen_at, status, object_prefix) " +
      "VALUES (?, ?, ?, 'active', ?)",
  ).bind(id, nowSeconds, nowSeconds, prefix).run();

  if (inserted.meta?.changes !== 1) {
    await ensureState(env.DB, id, nowSeconds);
    return;
  }

  const daily = await bumpCounter(
    env.DB,
    "cloud_new_accounts_daily",
    "day",
    day,
    "accounts",
    limits.dailyNewAccounts,
  );
  if (!daily) {
    await env.DB.prepare("DELETE FROM cloud_accounts WHERE telegram_user_id = ?").bind(id).run();
    throw new GuardError("account_limit", 429, 3600);
  }
  const monthly = await bumpCounter(
    env.DB,
    "cloud_new_accounts_monthly",
    "month",
    month,
    "accounts",
    limits.monthlyNewAccounts,
  );
  if (!monthly) {
    await refundCounter(env.DB, "cloud_new_accounts_daily", "day", day, "accounts");
    await env.DB.prepare("DELETE FROM cloud_accounts WHERE telegram_user_id = ?").bind(id).run();
    throw new GuardError("account_limit", 429, 3600);
  }
  await ensureState(env.DB, id, nowSeconds);
}

export async function enforceRateLimit(env, userId, nowSeconds, limits = parseLimits(env)) {
  const minute = Math.floor(nowSeconds / 60);
  const accountKey = `acct:${userId}`;
  const accountResult = await env.DB.prepare(
    "INSERT INTO cloud_rate_limits (key, window_start, count, updated_at) VALUES (?, ?, 1, ?) " +
      "ON CONFLICT(key) DO UPDATE SET " +
      "count = CASE WHEN window_start = excluded.window_start THEN count + 1 ELSE 1 END, " +
      "window_start = excluded.window_start, updated_at = excluded.updated_at " +
      "WHERE window_start <> excluded.window_start OR count < ?",
  ).bind(accountKey, minute, nowSeconds, limits.accountRequestsPerMinute).run();
  if (accountResult.meta?.changes !== 1) throw new GuardError("rate_limited", 429, 60);

  const globalResult = await env.DB.prepare(
    "INSERT INTO cloud_rate_limits (key, window_start, count, updated_at) VALUES (?, ?, 1, ?) " +
      "ON CONFLICT(key) DO UPDATE SET " +
      "count = CASE WHEN window_start = excluded.window_start THEN count + 1 ELSE 1 END, " +
      "window_start = excluded.window_start, updated_at = excluded.updated_at " +
      "WHERE window_start <> excluded.window_start OR count < ?",
  ).bind("global", minute, nowSeconds, limits.globalRequestsPerMinute).run();
  if (globalResult.meta?.changes !== 1) throw new GuardError("rate_limited", 429, 60);
}

export async function enforceScopedRateLimit(env, key, limit, nowSeconds) {
  const minute = Math.floor(nowSeconds / 60);
  const result = await env.DB.prepare(
    "INSERT INTO cloud_rate_limits (key, window_start, count, updated_at) VALUES (?, ?, 1, ?) " +
      "ON CONFLICT(key) DO UPDATE SET " +
      "count = CASE WHEN window_start = excluded.window_start THEN count + 1 ELSE 1 END, " +
      "window_start = excluded.window_start, updated_at = excluded.updated_at " +
      "WHERE window_start <> excluded.window_start OR count < ?",
  ).bind(`auth:${key}`, minute, nowSeconds, limit).run();
  if (result.meta?.changes !== 1) throw new GuardError("rate_limited", 429, 60);
}

export async function reserveOperation(env, userId, nowSeconds, limits = parseLimits(env)) {
  const day = dayKey(nowSeconds);
  const month = monthKey(nowSeconds);
  const userDaily = await env.DB.prepare(
    "INSERT INTO cloud_usage_user_daily (telegram_user_id, day, operations) VALUES (?, ?, 1) " +
      "ON CONFLICT(telegram_user_id, day) DO UPDATE SET operations = operations + 1 " +
      "WHERE operations < ?",
  ).bind(userId, day, limits.userDailyOperations).run();
  if (userDaily.meta?.changes !== 1) {
    throw new GuardError("operation_quota_exceeded", 429, 3600);
  }
  const userMonthly = await env.DB.prepare(
    "INSERT INTO cloud_usage_user_monthly (telegram_user_id, month, operations) VALUES (?, ?, 1) " +
      "ON CONFLICT(telegram_user_id, month) DO UPDATE SET operations = operations + 1 " +
      "WHERE operations < ?",
  ).bind(userId, month, limits.userMonthlyOperations).run();
  if (userMonthly.meta?.changes !== 1) {
    await env.DB.prepare(
      "UPDATE cloud_usage_user_daily SET operations = MAX(operations - 1, 0) " +
        "WHERE telegram_user_id = ? AND day = ?",
    ).bind(userId, day).run();
    throw new GuardError("operation_quota_exceeded", 429, 3600);
  }

  const daily = await bumpCounter(
    env.DB,
    "cloud_usage_daily",
    "day",
    day,
    "operations",
    limits.dailyOperations,
  );
  if (!daily) {
    await refundUserOperations(env.DB, userId, day, month);
    throw new GuardError("operation_quota_exceeded", 429, 3600);
  }
  const monthly = await bumpCounter(
    env.DB,
    "cloud_usage_monthly",
    "month",
    month,
    "operations",
    limits.monthlyOperations,
  );
  if (!monthly) {
    await refundCounter(env.DB, "cloud_usage_daily", "day", day, "operations");
    await refundUserOperations(env.DB, userId, day, month);
    throw new GuardError("operation_quota_exceeded", 429, 3600);
  }
  return { day, month };
}

async function refundUserOperations(db, userId, day, month) {
  try {
    await db.batch([
      db.prepare(
        "UPDATE cloud_usage_user_daily SET operations = MAX(operations - 1, 0) " +
          "WHERE telegram_user_id = ? AND day = ?",
      ).bind(userId, day),
      db.prepare(
        "UPDATE cloud_usage_user_monthly SET operations = MAX(operations - 1, 0) " +
          "WHERE telegram_user_id = ? AND month = ?",
      ).bind(userId, month),
    ]);
  } catch {
    // Counters are abuse protection, not billing records.
  }
}

export async function globalUsage(env) {
  const row = await env.DB.prepare(
    "SELECT " +
      "(SELECT COALESCE(SUM(byte_size), 0) FROM cloud_audio) + " +
      "(SELECT COALESCE(SUM(byte_size), 0) FROM cloud_profiles) AS bytes, " +
      "(SELECT COUNT(*) FROM cloud_audio) AS objects",
  ).bind().first();
  return { bytes: Number(row?.bytes || 0), objects: Number(row?.objects || 0) };
}

export async function reserveStt(env, userId, day, seconds, limits = parseLimits(env)) {
  if (seconds > limits.sttUserSecondsPerDay || seconds > limits.sttGlobalSecondsPerDay) {
    return false;
  }
  const user = await env.DB.prepare(
    "INSERT INTO cloud_stt_user_daily " +
      "(telegram_user_id, day, audio_seconds, requests) VALUES (?, ?, ?, 1) " +
      "ON CONFLICT(telegram_user_id, day) DO UPDATE SET " +
      "audio_seconds = audio_seconds + excluded.audio_seconds, requests = requests + 1 " +
      "WHERE audio_seconds + excluded.audio_seconds <= ? AND requests < ?",
  ).bind(userId, day, seconds, limits.sttUserSecondsPerDay, limits.sttUserRequestsPerDay).run();
  if (user.meta?.changes !== 1) return false;

  const global = await env.DB.prepare(
    "INSERT INTO cloud_stt_daily_usage (day, audio_seconds, requests) VALUES (?, ?, 1) " +
      "ON CONFLICT(day) DO UPDATE SET " +
      "audio_seconds = audio_seconds + excluded.audio_seconds, requests = requests + 1 " +
      "WHERE audio_seconds + excluded.audio_seconds <= ? AND requests < ?",
  ).bind(day, seconds, limits.sttGlobalSecondsPerDay, limits.sttGlobalRequestsPerDay).run();
  if (global.meta?.changes !== 1) {
    await env.DB.prepare(
      "UPDATE cloud_stt_user_daily SET " +
        "audio_seconds = MAX(audio_seconds - ?, 0), requests = MAX(requests - 1, 0) " +
        "WHERE telegram_user_id = ? AND day = ?",
    ).bind(seconds, userId, day).run();
    return false;
  }
  return true;
}

export async function getAccountState(env, userId, nowSeconds) {
  await ensureState(env.DB, userId, nowSeconds);
  return env.DB.prepare(
    "SELECT generation, purge_status, purge_id FROM cloud_account_state " +
      "WHERE telegram_user_id = ?",
  ).bind(userId).first();
}

export async function ensureNotPurging(env, userId, nowSeconds) {
  const state = await getAccountState(env, userId, nowSeconds);
  if (state?.purge_status === "purging") {
    throw new GuardError("reconcile_required", 409, 5);
  }
}

export async function acquireLock(env, userId, nowSeconds, limits = parseLimits(env)) {
  const token = crypto.randomUUID();
  const expiresAt = nowSeconds + limits.lockTtlSeconds;
  const result = await env.DB.prepare(
    "INSERT INTO cloud_account_locks (telegram_user_id, token, expires_at, acquired_at) " +
      "VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(telegram_user_id) DO UPDATE SET " +
      "token = excluded.token, expires_at = excluded.expires_at, acquired_at = excluded.acquired_at " +
      "WHERE cloud_account_locks.expires_at <= ?",
  ).bind(userId, token, expiresAt, nowSeconds, nowSeconds).run();
  if (result.meta?.changes !== 1) throw new GuardError("account_busy", 409, 2);
  return token;
}

export async function releaseLock(env, userId, token) {
  try {
    await env.DB.prepare(
      "DELETE FROM cloud_account_locks WHERE telegram_user_id = ? AND token = ?",
    ).bind(userId, token).run();
  } catch {
    // The lease expires on its own; never fail a completed operation on release.
  }
}

export async function withAccountLock(env, userId, nowSeconds, fn, limits = parseLimits(env)) {
  const token = await acquireLock(env, userId, nowSeconds, limits);
  try {
    return await fn(token);
  } finally {
    await releaseLock(env, userId, token);
  }
}
