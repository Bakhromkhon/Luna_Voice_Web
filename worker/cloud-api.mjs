import {
  GuardError,
  accountPrefix,
  ensureAccount,
  ensureNotPurging,
  enforceRateLimit,
  getAccountState,
  globalUsage,
  parseLimits,
  reserveOperation,
  reserveStt,
  withAccountLock,
} from "./limits.mjs";

const ENCRYPTED_TYPE = "application/vnd.luna.encrypted+octet-stream";
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const MAX_PROFILE_BYTES = 8 * 1024 * 1024;
const MAX_STT_BYTES = 10 * 1024 * 1024;
const CIPHER_HEADER = new Uint8Array([0x4c, 0x55, 0x4e, 0x41, 2]);
const CONSENT_VERSIONS = Object.freeze({
  cloud_backup: "cloud-backup-v1",
  cloud_stt: "cloud-stt-v1",
});
const RESPONSE_HEADERS = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

function bytesToHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(bytes) {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

function encryptedResponse(status, body, headers = {}) {
  return new Response(body, {
    status,
    headers: { ...RESPONSE_HEADERS, ...headers },
  });
}

function bindResponseToAccount(response, userId) {
  const headers = new Headers(response.headers);
  headers.set("X-Luna-Account-ID", String(userId));
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function sameMediaType(header, expected) {
  return header?.split(";")[0].trim().toLowerCase() === expected;
}

function validCiphertext(bytes) {
  if (bytes.length < CIPHER_HEADER.length + 12 + 16) return false;
  for (let index = 0; index < CIPHER_HEADER.length; index += 1) {
    if (bytes[index] !== CIPHER_HEADER[index]) return false;
  }
  return true;
}

function validObjectId(value) {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function bodyFailure(result, errorResponse) {
  if (!result.error) return null;
  return errorResponse(result.error, result.error === 413 ? "body_too_large" : "invalid_request");
}

function requireBucket(env) {
  return env.AUDIO && typeof env.AUDIO.put === "function" &&
    typeof env.AUDIO.get === "function" &&
    typeof env.AUDIO.delete === "function";
}

function guardFailure(error, errorResponse) {
  if (!(error instanceof GuardError)) return null;
  const headers = {};
  if (error.retryAfterSeconds > 0) headers["Retry-After"] = String(error.retryAfterSeconds);
  return errorResponse(error.status, error.code, headers);
}

function idempotencyKey(request) {
  const value = request.headers.get("Idempotency-Key");
  if (value === null) return null;
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(value)) {
    throw new GuardError("invalid_idempotency_key", 400);
  }
  return value;
}

function contentDigest(request) {
  const value = request.headers.get("X-Luna-Content-SHA256");
  if (value === null) return null;
  if (!/^[0-9a-f]{64}$/i.test(value)) {
    throw new GuardError("invalid_content_digest", 400);
  }
  return value.toLowerCase();
}

async function currentConsent(db, userId, purpose) {
  return db.prepare(
    "SELECT enabled, version FROM cloud_consents " +
      "WHERE telegram_user_id = ? AND purpose = ?",
  ).bind(userId, purpose).first();
}

async function backupAllowed(db, userId) {
  const consent = await currentConsent(db, userId, "cloud_backup");
  return (
    (consent?.enabled === 1 || consent?.enabled === true) &&
    consent?.version === CONSENT_VERSIONS.cloud_backup
  );
}

async function getQuota(db, userId, limits) {
  const row = await db.prepare(
    "SELECT COALESCE(SUM(byte_size), 0) AS bytes, COUNT(*) AS objects " +
      "FROM cloud_audio WHERE telegram_user_id = ?",
  ).bind(userId).first();
  return {
    bytes: Number(row?.bytes || 0),
    objects: Number(row?.objects || 0),
    max_bytes: limits.maxUserBytes,
    max_objects: limits.maxUserObjects,
  };
}

async function listAudio(db, userId, limits) {
  const result = await db.prepare(
    "SELECT id, byte_size, sha256, created_at FROM cloud_audio " +
      "WHERE telegram_user_id = ? ORDER BY created_at DESC, id LIMIT ?",
  ).bind(userId, limits.maxUserObjects).all();
  return result.results || [];
}

function audioMetadata(row) {
  return {
    id: String(row.id),
    bytes: Number(row.byte_size),
    sha256: String(row.sha256),
    created_at: Number(row.created_at),
    encrypted: true,
  };
}

async function quotaPayload(db, userId, limits, state) {
  const [quota, global] = await Promise.all([
    getQuota(db, userId, limits),
    globalUsage({ DB: db }),
  ]);
  return {
    quota: {
      ...quota,
      global_bytes: global.bytes,
      global_objects: global.objects,
      global_max_bytes: limits.globalBytes,
      global_max_objects: limits.globalObjects,
      purge_status: state?.purge_status || "idle",
    },
  };
}

async function handleConsent(request, env, context, helpers) {
  const { errorResponse, jsonResponse, readJsonBounded, verifyMutation } = helpers;
  if (request.method === "GET") {
    const result = await env.DB.prepare(
      "SELECT purpose, enabled, version, updated_at FROM cloud_consents " +
        "WHERE telegram_user_id = ? ORDER BY purpose",
    ).bind(context.userId).all();
    return jsonResponse(200, {
      consents: (result.results || []).map((row) => ({
        purpose: String(row.purpose),
        enabled: row.enabled === 1 || row.enabled === true,
        version: String(row.version),
        updated_at: Number(row.updated_at),
      })),
      versions: CONSENT_VERSIONS,
    });
  }
  if (request.method !== "PUT") {
    return errorResponse(405, "method_not_allowed", { Allow: "GET, PUT" });
  }
  if (!verifyMutation(request, context)) return errorResponse(403, "csrf_rejected");
  if (!sameMediaType(request.headers.get("Content-Type"), "application/json")) {
    return errorResponse(415, "unsupported_media_type");
  }
  const parsed = await readJsonBounded(request);
  const failed = bodyFailure(parsed, errorResponse);
  if (failed) return failed;
  const value = parsed.value;
  if (
    !value ||
    !Object.hasOwn(CONSENT_VERSIONS, value.purpose) ||
    typeof value.enabled !== "boolean" ||
    value.version !== CONSENT_VERSIONS[value.purpose]
  ) {
    return errorResponse(400, "invalid_consent");
  }

  const now = Math.floor(Date.now() / 1000);
  const eventId = crypto.randomUUID();
  try {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO cloud_consent_events " +
          "(id, telegram_user_id, purpose, enabled, version, created_at) " +
          "VALUES (?, ?, ?, ?, ?, ?)",
      ).bind(eventId, context.userId, value.purpose, value.enabled ? 1 : 0, value.version, now),
      env.DB.prepare(
        "INSERT INTO cloud_consents " +
          "(telegram_user_id, purpose, enabled, version, updated_at) VALUES (?, ?, ?, ?, ?) " +
          "ON CONFLICT(telegram_user_id, purpose) DO UPDATE SET " +
          "enabled = excluded.enabled, version = excluded.version, updated_at = excluded.updated_at",
      ).bind(context.userId, value.purpose, value.enabled ? 1 : 0, value.version, now),
      env.DB.prepare(
        "DELETE FROM cloud_consent_events WHERE telegram_user_id = ? AND id NOT IN " +
          "(SELECT id FROM cloud_consent_events WHERE telegram_user_id = ? " +
          "ORDER BY created_at DESC, id DESC LIMIT 1000)",
      ).bind(context.userId, context.userId),
    ]);
  } catch {
    return errorResponse(503, "cloud_unavailable");
  }
  return jsonResponse(200, {
    purpose: value.purpose,
    enabled: value.enabled,
    version: value.version,
    updated_at: now,
  });
}

async function handleQuota(env, context, helpers, limits) {
  try {
    const state = await getAccountState(env, context.userId, Math.floor(Date.now() / 1000));
    return helpers.jsonResponse(200, await quotaPayload(env.DB, context.userId, limits, state));
  } catch {
    return helpers.errorResponse(503, "cloud_unavailable");
  }
}

async function handleAudioCollection(request, env, context, helpers, now, limits) {
  const { errorResponse, jsonResponse, readBytesBounded, verifyMutation } = helpers;
  if (request.method === "GET") {
    try {
      await ensureNotPurging(env, context.userId, now);
      const [rows, quota] = await Promise.all([
        listAudio(env.DB, context.userId, limits),
        getQuota(env.DB, context.userId, limits),
      ]);
      return jsonResponse(200, { audio: rows.map(audioMetadata), quota });
    } catch (error) {
      const guarded = guardFailure(error, errorResponse);
      if (guarded) return guarded;
      return errorResponse(503, "cloud_unavailable");
    }
  }
  if (request.method !== "POST") {
    return errorResponse(405, "method_not_allowed", { Allow: "GET, POST" });
  }
  if (!verifyMutation(request, context)) return errorResponse(403, "csrf_rejected");
  if (!sameMediaType(request.headers.get("Content-Type"), ENCRYPTED_TYPE)) {
    return errorResponse(415, "unsupported_media_type");
  }
  if (!requireBucket(env)) return errorResponse(503, "cloud_unavailable");

  let key;
  let expectedDigest;
  try {
    key = idempotencyKey(request);
    expectedDigest = contentDigest(request);
  } catch (error) {
    const guarded = guardFailure(error, errorResponse);
    if (guarded) return guarded;
    throw error;
  }

  let ciphertext;
  let digest;
  try {
    if (!await backupAllowed(env.DB, context.userId)) {
      return errorResponse(403, "consent_required");
    }
    const parsed = await readBytesBounded(request, MAX_AUDIO_BYTES);
    const failed = bodyFailure(parsed, errorResponse);
    if (failed) return failed;
    ciphertext = parsed.bytes;
    if (!validCiphertext(ciphertext)) return errorResponse(400, "invalid_ciphertext");
    digest = await sha256Hex(ciphertext);
    if (expectedDigest && digest !== expectedDigest) {
      return errorResponse(400, "content_digest_mismatch");
    }
  } catch {
    return errorResponse(503, "cloud_unavailable");
  }

  try {
    return await withAccountLock(env, context.userId, now, async (lockToken) => {
      await ensureNotPurging(env, context.userId, now);
      if (!await backupAllowed(env.DB, context.userId)) {
        return errorResponse(403, "consent_required");
      }

      if (key) {
        const existing = await env.DB.prepare(
          "SELECT id, byte_size, sha256, created_at FROM cloud_audio " +
            "WHERE telegram_user_id = ? AND idempotency_key = ?",
        ).bind(context.userId, key).first();
        if (existing) {
          if (expectedDigest && String(existing.sha256) !== expectedDigest) {
            return errorResponse(409, "idempotency_conflict");
          }
          const quota = await getQuota(env.DB, context.userId, limits);
          return jsonResponse(200, { audio: audioMetadata(existing), quota, idempotent: true });
        }
        const stale = await env.DB.prepare(
          "SELECT id, state, object_key FROM cloud_operations " +
            "WHERE telegram_user_id = ? AND idempotency_key = ?",
        ).bind(context.userId, key).first();
        if (stale) {
          if (stale.state === "pending") {
            return errorResponse(409, "reconcile_required", { "Retry-After": "2" });
          }
          if (stale.object_key) {
            try {
              await env.AUDIO.delete(stale.object_key);
            } catch {
              // Keep the journal entry so reconciliation can retry the delete.
              return errorResponse(503, "cloud_unavailable");
            }
          }
          await env.DB.prepare("DELETE FROM cloud_operations WHERE id = ?").bind(stale.id).run();
        }
      }

      const quota = await getQuota(env.DB, context.userId, limits);
      if (
        quota.objects >= quota.max_objects ||
        quota.bytes + ciphertext.byteLength > quota.max_bytes
      ) {
        return errorResponse(413, "quota_exceeded");
      }
      const global = await globalUsage(env);
      if (
        global.objects >= limits.globalObjects ||
        global.bytes + ciphertext.byteLength > limits.globalBytes
      ) {
        return errorResponse(413, "global_quota_exceeded");
      }

      const state = await getAccountState(env, context.userId, now);
      if (state?.purge_status === "purging") {
        return errorResponse(409, "reconcile_required");
      }
      const prefix = await accountPrefix(context.userId);
      const id = crypto.randomUUID();
      const objectKey = `acct/${prefix}/${crypto.randomUUID()}`;
      const createdAt = now;
      const operationId = crypto.randomUUID();

      await env.DB.prepare(
        "INSERT INTO cloud_operations " +
          "(id, telegram_user_id, kind, state, idempotency_key, object_key, byte_size, sha256, " +
          "generation, lease_token, created_at, updated_at) " +
          "VALUES (?, ?, 'upload', 'pending', ?, ?, ?, ?, ?, ?, ?, ?)",
      ).bind(
        operationId,
        context.userId,
        key,
        objectKey,
        ciphertext.byteLength,
        digest,
        Number(state.generation || 0),
        lockToken,
        now,
        now,
      ).run();

      try {
        await env.AUDIO.put(objectKey, ciphertext, {
          httpMetadata: { contentType: ENCRYPTED_TYPE, cacheControl: "private, no-store" },
        });
        const committed = await env.DB.batch([
          env.DB.prepare(
            "INSERT OR IGNORE INTO cloud_audio " +
              "(id, telegram_user_id, object_key, byte_size, sha256, created_at, idempotency_key) " +
              "SELECT ?, ?, ?, ?, ?, ?, ? " +
              "WHERE EXISTS (SELECT 1 FROM cloud_account_state " +
              "WHERE telegram_user_id = ? AND generation = ? AND purge_status = 'idle') " +
              "AND EXISTS (SELECT 1 FROM cloud_consents " +
              "WHERE telegram_user_id = ? AND purpose = 'cloud_backup' AND enabled = 1 AND version = ?) " +
              "AND EXISTS (SELECT 1 FROM cloud_account_locks " +
              "WHERE telegram_user_id = ? AND token = ? AND expires_at > ?) " +
              "AND EXISTS (SELECT 1 FROM cloud_operations " +
              "WHERE id = ? AND state = 'pending' AND lease_token = ?)",
          ).bind(
            id,
            context.userId,
            objectKey,
            ciphertext.byteLength,
            digest,
            createdAt,
            key,
            context.userId,
            Number(state.generation || 0),
            context.userId,
            CONSENT_VERSIONS.cloud_backup,
            context.userId,
            lockToken,
            now,
            operationId,
            lockToken,
          ),
          env.DB.prepare(
            "UPDATE cloud_operations SET state = ?, updated_at = ? " +
              "WHERE id = ? AND state = 'pending'",
          ).bind(
            "committed",
            now,
            operationId,
          ),
        ]);

        if (committed[0].meta?.changes !== 1) {
          let duplicate = null;
          if (key) {
            duplicate = await env.DB.prepare(
              "SELECT id, byte_size, sha256, created_at FROM cloud_audio " +
                "WHERE telegram_user_id = ? AND idempotency_key = ?",
            ).bind(context.userId, key).first();
          }
          try {
            await env.AUDIO.delete(objectKey);
          } catch {
            // The operation journal lets reconciliation remove this object.
          }
          if (duplicate) {
            await env.DB.prepare(
              "UPDATE cloud_operations SET state = 'aborted', updated_at = ? WHERE id = ?",
            ).bind(now, operationId).run();
            const duplicateQuota = await getQuota(env.DB, context.userId, limits);
            return jsonResponse(200, {
              audio: audioMetadata(duplicate),
              quota: duplicateQuota,
              idempotent: true,
            });
          }
          throw new GuardError("reconcile_required", 409, 2);
        }

        return jsonResponse(201, {
          audio: {
            id,
            bytes: ciphertext.byteLength,
            sha256: digest,
            created_at: createdAt,
            encrypted: true,
          },
          quota: {
            ...quota,
            bytes: quota.bytes + ciphertext.byteLength,
            objects: quota.objects + 1,
          },
        });
      } catch (error) {
        try {
          await env.AUDIO.delete(objectKey);
        } catch {
          // Journal keeps the opaque key for reconciliation.
        }
        try {
          await env.DB.prepare(
            "UPDATE cloud_operations SET state = 'failed', error_code = ?, updated_at = ? WHERE id = ?",
          ).bind(String(error?.message || "storage_failed").slice(0, 120), now, operationId).run();
        } catch {
          // The pending operation remains the durable recovery record.
        }
        throw error;
      }
    });
  } catch (error) {
    const guarded = guardFailure(error, errorResponse);
    if (guarded) return guarded;
    if (String(error?.message || "").includes("global_quota_exceeded")) {
      return errorResponse(413, "global_quota_exceeded");
    }
    if (String(error?.message || "").includes("quota_exceeded")) {
      return errorResponse(413, "quota_exceeded");
    }
    return errorResponse(503, "cloud_unavailable");
  }
}

async function handleAudioObject(request, env, context, helpers, id, now) {
  const { errorResponse, verifyMutation } = helpers;
  if (!validObjectId(id)) return errorResponse(404, "not_found");
  if (!["GET", "DELETE"].includes(request.method)) {
    return errorResponse(405, "method_not_allowed", { Allow: "GET, DELETE" });
  }
  if (request.method === "DELETE" && !verifyMutation(request, context)) {
    return errorResponse(403, "csrf_rejected");
  }
  if (!requireBucket(env)) return errorResponse(503, "cloud_unavailable");

  if (request.method === "DELETE") {
    try {
      return await withAccountLock(env, context.userId, now, async () => {
        const row = await env.DB.prepare(
          "SELECT object_key FROM cloud_audio WHERE id = ? AND telegram_user_id = ?",
        ).bind(id, context.userId).first();
        if (!row) return errorResponse(404, "not_found");
        const operationId = crypto.randomUUID();
        await env.DB.prepare(
          "INSERT INTO cloud_operations " +
            "(id, telegram_user_id, kind, state, object_key, row_id, created_at, updated_at) " +
            "VALUES (?, ?, 'delete_object', 'pending', ?, ?, ?, ?)",
        ).bind(operationId, context.userId, row.object_key, id, now, now).run();
        try {
          await env.AUDIO.delete(row.object_key);
          await env.DB.prepare(
            "DELETE FROM cloud_audio WHERE id = ? AND telegram_user_id = ?",
          ).bind(id, context.userId).run();
          await env.DB.prepare(
            "UPDATE cloud_operations SET state = 'committed', updated_at = ? WHERE id = ?",
          ).bind(now, operationId).run();
          return new Response(null, { status: 204, headers: RESPONSE_HEADERS });
        } catch {
          await env.DB.prepare(
            "UPDATE cloud_operations SET state = 'failed', updated_at = ? WHERE id = ?",
          ).bind(now, operationId).run().catch(() => {});
          return errorResponse(503, "cloud_unavailable");
        }
      });
    } catch (error) {
      const guarded = guardFailure(error, errorResponse);
      if (guarded) return guarded;
      return errorResponse(503, "cloud_unavailable");
    }
  }

  try {
    await ensureNotPurging(env, context.userId, now);
    const row = await env.DB.prepare(
      "SELECT object_key, byte_size FROM cloud_audio " +
        "WHERE id = ? AND telegram_user_id = ?",
    ).bind(id, context.userId).first();
    if (!row) return errorResponse(404, "not_found");
    if (!await backupAllowed(env.DB, context.userId)) {
      return errorResponse(403, "consent_required");
    }
    const object = await env.AUDIO.get(row.object_key);
    if (!object) return errorResponse(503, "cloud_unavailable");
    if (object.size !== Number(row.byte_size)) return errorResponse(503, "cloud_unavailable");
    return encryptedResponse(200, object.body, {
      "Content-Length": String(row.byte_size),
      "Content-Type": ENCRYPTED_TYPE,
      "Content-Disposition": "attachment",
    });
  } catch (error) {
    const guarded = guardFailure(error, errorResponse);
    if (guarded) return guarded;
    return errorResponse(503, "cloud_unavailable");
  }
}

async function handleProfile(request, env, context, helpers, now, limits) {
  const { errorResponse, readBytesBounded, verifyMutation } = helpers;
  if (!["GET", "PUT", "DELETE"].includes(request.method)) {
    return errorResponse(405, "method_not_allowed", { Allow: "GET, PUT, DELETE" });
  }
  if (request.method !== "GET" && !verifyMutation(request, context)) {
    return errorResponse(403, "csrf_rejected");
  }
  if (!requireBucket(env)) return errorResponse(503, "cloud_unavailable");

  if (request.method === "DELETE") {
    try {
      return await withAccountLock(env, context.userId, now, async () => {
        const row = await env.DB.prepare(
          "SELECT object_key FROM cloud_profiles WHERE telegram_user_id = ?",
        ).bind(context.userId).first();
        if (!row) return new Response(null, { status: 204, headers: RESPONSE_HEADERS });
        const operationId = crypto.randomUUID();
        await env.DB.prepare(
          "INSERT INTO cloud_operations " +
            "(id, telegram_user_id, kind, state, object_key, created_at, updated_at) " +
            "VALUES (?, ?, 'delete_object', 'pending', ?, ?, ?)",
        ).bind(operationId, context.userId, row.object_key, now, now).run();
        try {
          await env.AUDIO.delete(row.object_key);
          await env.DB.prepare(
            "DELETE FROM cloud_profiles WHERE telegram_user_id = ?",
          ).bind(context.userId).run();
          await env.DB.prepare(
            "UPDATE cloud_operations SET state = 'committed', updated_at = ? WHERE id = ?",
          ).bind(now, operationId).run();
          return new Response(null, { status: 204, headers: RESPONSE_HEADERS });
        } catch {
          await env.DB.prepare(
            "UPDATE cloud_operations SET state = 'failed', updated_at = ? WHERE id = ?",
          ).bind(now, operationId).run().catch(() => {});
          return errorResponse(503, "cloud_unavailable");
        }
      });
    } catch (error) {
      const guarded = guardFailure(error, errorResponse);
      if (guarded) return guarded;
      return errorResponse(503, "cloud_unavailable");
    }
  }

  try {
    await ensureNotPurging(env, context.userId, now);
    if (!await backupAllowed(env.DB, context.userId)) {
      return errorResponse(403, "consent_required");
    }
  } catch (error) {
    const guarded = guardFailure(error, errorResponse);
    if (guarded) return guarded;
    return errorResponse(503, "cloud_unavailable");
  }

  if (request.method === "GET") {
    try {
      const row = await env.DB.prepare(
        "SELECT object_key, byte_size FROM cloud_profiles WHERE telegram_user_id = ?",
      ).bind(context.userId).first();
      if (!row) return errorResponse(404, "not_found");
      const object = await env.AUDIO.get(row.object_key);
      if (!object || object.size !== Number(row.byte_size)) {
        return errorResponse(503, "cloud_unavailable");
      }
      return encryptedResponse(200, object.body, {
        "Content-Length": String(row.byte_size),
        "Content-Type": ENCRYPTED_TYPE,
        "Content-Disposition": "attachment",
      });
    } catch {
      return errorResponse(503, "cloud_unavailable");
    }
  }

  if (!sameMediaType(request.headers.get("Content-Type"), ENCRYPTED_TYPE)) {
    return errorResponse(415, "unsupported_media_type");
  }

  let parsed;
  try {
    parsed = await readBytesBounded(request, MAX_PROFILE_BYTES);
    const failed = bodyFailure(parsed, errorResponse);
    if (failed) return failed;
    if (!validCiphertext(parsed.bytes)) return errorResponse(400, "invalid_ciphertext");
  } catch {
    return errorResponse(503, "cloud_unavailable");
  }

  try {
    return await withAccountLock(env, context.userId, now, async (lockToken) => {
      const previous = await env.DB.prepare(
        "SELECT object_key, byte_size FROM cloud_profiles WHERE telegram_user_id = ?",
      ).bind(context.userId).first();
      const global = await globalUsage(env);
      if (
        global.bytes - Number(previous?.byte_size || 0) + parsed.bytes.byteLength >
          limits.globalBytes
      ) {
        return errorResponse(413, "global_quota_exceeded");
      }

      const state = await getAccountState(env, context.userId, now);
      if (state?.purge_status === "purging") {
        return errorResponse(409, "reconcile_required");
      }
      const prefix = await accountPrefix(context.userId);
      const objectKey = `acct/${prefix}/${crypto.randomUUID()}`;
      const operationId = crypto.randomUUID();
      await env.DB.prepare(
        "INSERT INTO cloud_operations " +
          "(id, telegram_user_id, kind, state, object_key, old_object_key, byte_size, " +
          "generation, lease_token, created_at, updated_at) " +
          "VALUES (?, ?, 'profile_put', 'pending', ?, ?, ?, ?, ?, ?, ?)",
      ).bind(
        operationId,
        context.userId,
        objectKey,
        previous?.object_key || null,
        parsed.bytes.byteLength,
        Number(state.generation || 0),
        lockToken,
        now,
        now,
      ).run();

      try {
        await env.AUDIO.put(objectKey, parsed.bytes, {
          httpMetadata: { contentType: ENCRYPTED_TYPE, cacheControl: "private, no-store" },
        });
        const condition =
          "EXISTS (SELECT 1 FROM cloud_account_state " +
          "WHERE telegram_user_id = ? AND generation = ? AND purge_status = 'idle') " +
          "AND EXISTS (SELECT 1 FROM cloud_consents " +
          "WHERE telegram_user_id = ? AND purpose = 'cloud_backup' AND enabled = 1 AND version = ?) " +
          "AND EXISTS (SELECT 1 FROM cloud_account_locks " +
          "WHERE telegram_user_id = ? AND token = ? AND expires_at > ?) " +
          "AND EXISTS (SELECT 1 FROM cloud_operations " +
          "WHERE id = ? AND state = 'pending' AND lease_token = ?)";
        const committed = await env.DB.batch([
          env.DB.prepare(
            `DELETE FROM cloud_profiles WHERE telegram_user_id = ? AND ${condition}`,
          ).bind(
            context.userId,
            context.userId,
            Number(state.generation || 0),
            context.userId,
            CONSENT_VERSIONS.cloud_backup,
            context.userId,
            lockToken,
            now,
            operationId,
            lockToken,
          ),
          env.DB.prepare(
            "INSERT INTO cloud_profiles " +
              "(telegram_user_id, object_key, byte_size, updated_at) " +
              `SELECT ?, ?, ?, ? WHERE ${condition}`,
          ).bind(
            context.userId,
            objectKey,
            parsed.bytes.byteLength,
            now,
            context.userId,
            Number(state.generation || 0),
            context.userId,
            CONSENT_VERSIONS.cloud_backup,
            context.userId,
            lockToken,
            now,
            operationId,
            lockToken,
          ),
          env.DB.prepare(
            "UPDATE cloud_operations SET state = ?, updated_at = ? " +
              "WHERE id = ? AND state = 'pending'",
          ).bind("committed", now, operationId),
        ]);

        if (committed[1].meta?.changes !== 1) {
          try {
            await env.AUDIO.delete(objectKey);
          } catch {
            // Journal is the recovery record.
          }
          throw new GuardError("reconcile_required", 409, 2);
        }

        if (previous?.object_key) {
          try {
            await env.AUDIO.delete(previous.object_key);
            await env.DB.prepare(
              "UPDATE cloud_operations SET old_object_key = NULL WHERE id = ?",
            ).bind(operationId).run();
          } catch {
            // Reconciliation deletes the old key recorded on the operation.
          }
        }
        return new Response(null, { status: 204, headers: RESPONSE_HEADERS });
      } catch (error) {
        try {
          await env.AUDIO.delete(objectKey);
        } catch {
          // Journal keeps the key.
        }
        await env.DB.prepare(
          "UPDATE cloud_operations SET state = 'failed', updated_at = ? WHERE id = ?",
        ).bind(now, operationId).run().catch(() => {});
        throw error;
      }
    });
  } catch (error) {
    const guarded = guardFailure(error, errorResponse);
    if (guarded) return guarded;
    if (String(error?.message || "").includes("global_quota_exceeded")) {
      return errorResponse(413, "global_quota_exceeded");
    }
    return errorResponse(503, "cloud_unavailable");
  }
}

async function handleSafeExport(env, context, helpers, now, limits) {
  try {
    await ensureNotPurging(env, context.userId, now);
    const [audio, profile, quota, global, state] = await Promise.all([
      listAudio(env.DB, context.userId, limits),
      env.DB.prepare(
        "SELECT byte_size, updated_at FROM cloud_profiles WHERE telegram_user_id = ?",
      ).bind(context.userId).first(),
      getQuota(env.DB, context.userId, limits),
      globalUsage(env),
      getAccountState(env, context.userId, now),
    ]);
    return helpers.jsonResponse(200, {
      format: "luna-cloud-encrypted-manifest/v1",
      encrypted: true,
      plaintext_included: false,
      generated_at: now,
      profile: profile
        ? { present: true, bytes: Number(profile.byte_size), updated_at: Number(profile.updated_at) }
        : { present: false },
      audio: audio.map(audioMetadata),
      quota: {
        ...quota,
        global_bytes: global.bytes,
        global_objects: global.objects,
        global_max_bytes: limits.globalBytes,
        global_max_objects: limits.globalObjects,
        generation: Number(state?.generation || 0),
      },
    });
  } catch (error) {
    const guarded = guardFailure(error, helpers.errorResponse);
    if (guarded) return guarded;
    return helpers.errorResponse(503, "cloud_unavailable");
  }
}

function wavDuration(bytes) {
  if (bytes.length < 44 || bytes[0] !== 0x52 || bytes[1] !== 0x49 ||
      bytes[2] !== 0x46 || bytes[3] !== 0x46 ||
      bytes[8] !== 0x57 || bytes[9] !== 0x41 ||
      bytes[10] !== 0x56 || bytes[11] !== 0x45) return null;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  let format = 0;
  let channels = 0;
  let sampleRate = 0;
  let bits = 0;
  let blockAlign = 0;
  let dataSize = 0;
  while (offset + 8 <= bytes.length) {
    const id = String.fromCharCode(...bytes.subarray(offset, offset + 4));
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (size > bytes.length - body) return null;
    if (id === "fmt ") {
      if (size < 16) return null;
      format = view.getUint16(body, true);
      channels = view.getUint16(body + 2, true);
      sampleRate = view.getUint32(body + 4, true);
      blockAlign = view.getUint16(body + 12, true);
      bits = view.getUint16(body + 14, true);
    } else if (id === "data") {
      dataSize = size;
      break;
    }
    offset = body + size + (size % 2);
  }
  if (
    format !== 1 || bits !== 16 || channels < 1 || channels > 2 ||
    sampleRate < 8000 || sampleRate > 96000 || blockAlign !== channels * 2 ||
    dataSize < blockAlign
  ) return null;
  const seconds = dataSize / (sampleRate * blockAlign);
  return Number.isFinite(seconds) && seconds >= 0.35 && seconds <= 300 ? seconds : null;
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

async function handleStt(request, env, context, helpers, now, limits) {
  const { errorResponse, jsonResponse, readBytesBounded, verifyMutation } = helpers;
  if (request.method !== "POST") return errorResponse(405, "method_not_allowed", { Allow: "POST" });
  if (!verifyMutation(request, context)) return errorResponse(403, "csrf_rejected");
  if (!sameMediaType(request.headers.get("Content-Type"), "audio/wav")) {
    return errorResponse(415, "unsupported_media_type");
  }
  if (env.STT_ENABLED !== "true" || !env.AI || typeof env.AI.run !== "function") {
    return errorResponse(503, "stt_unavailable");
  }

  let consent;
  try {
    consent = await currentConsent(env.DB, context.userId, "cloud_stt");
  } catch {
    return errorResponse(503, "cloud_unavailable");
  }
  if (
    (consent?.enabled !== 1 && consent?.enabled !== true) ||
    consent?.version !== CONSENT_VERSIONS.cloud_stt
  ) {
    return errorResponse(403, "consent_required");
  }

  const parsed = await readBytesBounded(request, MAX_STT_BYTES);
  const failed = bodyFailure(parsed, errorResponse);
  if (failed) return failed;
  const duration = wavDuration(parsed.bytes);
  if (duration === null) return errorResponse(415, "invalid_audio");

  const day = new Date(now * 1000).toISOString().slice(0, 10);
  let reserved;
  try {
    reserved = await reserveStt(env, context.userId, day, Math.ceil(duration), limits);
  } catch {
    return errorResponse(503, "cloud_unavailable");
  }
  if (!reserved) return errorResponse(429, "stt_daily_limit");

  try {
    const result = await env.AI.run("@cf/openai/whisper-large-v3-turbo", {
      audio: bytesToBase64(parsed.bytes),
      task: "transcribe",
      language: "russian",
      vad_filter: true,
      condition_on_previous_text: false,
    });
    if (!result || typeof result.text !== "string") {
      return errorResponse(502, "stt_invalid_response");
    }
    return jsonResponse(200, {
      text: result.text.slice(0, 20_000),
      audio_duration_seconds: Math.round(duration * 100) / 100,
      synthetic: false,
      confirmed: false,
    });
  } catch {
    return errorResponse(502, "stt_failed");
  }
}

async function listAllObjects(bucket, prefix) {
  const objects = [];
  let cursor;
  for (let pageIndex = 0; pageIndex < 10; pageIndex += 1) {
    const page = await bucket.list({ prefix, ...(cursor ? { cursor } : {}) });
    objects.push(...(page.objects || []));
    if (!page.truncated || !page.cursor) break;
    cursor = page.cursor;
  }
  return objects;
}

async function reconcileAccount(env, userId, now, limits, { deep = false } = {}) {
  let state = await getAccountState(env, userId, now);
  let purged = 0;
  let repaired = 0;
  let orphans = 0;

  if (state?.purge_status === "purging" && state.purge_id) {
    const items = await env.DB.prepare(
      "SELECT object_key FROM cloud_purge_items " +
        "WHERE purge_id = ? AND telegram_user_id = ? AND state = 'pending'",
    ).bind(state.purge_id, userId).all();
    const itemKeys = (items.results || []).map((item) => item.object_key);
    if (itemKeys.length) {
      await env.AUDIO.delete(itemKeys);
      await env.DB.prepare(
        "UPDATE cloud_purge_items SET state = 'deleted' " +
          "WHERE purge_id = ? AND telegram_user_id = ? AND state = 'pending'",
      ).bind(state.purge_id, userId).run();
      purged += itemKeys.length;
    }
    await env.DB.batch([
      env.DB.prepare(
        "DELETE FROM cloud_audio WHERE telegram_user_id = ? AND id IN " +
          "(SELECT row_id FROM cloud_purge_items " +
          "WHERE purge_id = ? AND kind = 'audio')",
      ).bind(userId, state.purge_id),
      env.DB.prepare(
        "DELETE FROM cloud_profiles WHERE telegram_user_id = ? AND object_key IN " +
          "(SELECT object_key FROM cloud_purge_items " +
          "WHERE purge_id = ? AND kind = 'profile')",
      ).bind(userId, state.purge_id),
      env.DB.prepare(
        "UPDATE cloud_account_state SET purge_status = 'idle', purge_id = NULL, updated_at = ? " +
          "WHERE telegram_user_id = ? AND purge_id = ? AND generation = ?",
      ).bind(now, userId, state.purge_id, Number(state.generation || 0)),
      env.DB.prepare(
        "UPDATE cloud_operations SET state = 'committed', updated_at = ? " +
          "WHERE telegram_user_id = ? AND kind = 'purge' AND state = 'pending' AND row_id = ?",
      ).bind(now, userId, state.purge_id),
      env.DB.prepare("DELETE FROM cloud_purge_items WHERE purge_id = ?").bind(state.purge_id),
    ]);
    state = await getAccountState(env, userId, now);
  }

  const operations = await env.DB.prepare(
    "SELECT id, kind, state, object_key, old_object_key, row_id FROM cloud_operations " +
      "WHERE telegram_user_id = ? AND state IN ('pending', 'failed') " +
      "AND created_at < ? ORDER BY created_at LIMIT 50",
  ).bind(userId, now - Math.max(limits.lockTtlSeconds * 2, 120)).all();

  for (const operation of operations.results || []) {
    try {
      if (operation.kind === "upload") {
        const row = await env.DB.prepare(
          "SELECT id, byte_size FROM cloud_audio WHERE telegram_user_id = ? AND object_key = ?",
        ).bind(userId, operation.object_key).first();
        let healthy = !!row;
        if (row && typeof env.AUDIO.head === "function") {
          const head = await env.AUDIO.head(operation.object_key);
          healthy = !!head && Number(head.size) === Number(row.byte_size);
          if (!healthy) {
            await env.DB.prepare("DELETE FROM cloud_audio WHERE id = ? AND telegram_user_id = ?")
              .bind(row.id, userId).run();
          }
        }
        if (healthy) {
          await env.DB.prepare(
            "UPDATE cloud_operations SET state = 'committed', updated_at = ? WHERE id = ?",
          ).bind(now, operation.id).run();
        } else {
          if (operation.object_key) await env.AUDIO.delete(operation.object_key);
          await env.DB.prepare(
            "UPDATE cloud_operations SET state = 'aborted', updated_at = ? WHERE id = ?",
          ).bind(now, operation.id).run();
        }
      } else if (operation.kind === "profile_put") {
        const row = await env.DB.prepare(
          "SELECT byte_size FROM cloud_profiles WHERE telegram_user_id = ? AND object_key = ?",
        ).bind(userId, operation.object_key).first();
        let healthy = !!row;
        if (row && typeof env.AUDIO.head === "function") {
          const head = await env.AUDIO.head(operation.object_key);
          healthy = !!head && Number(head.size) === Number(row.byte_size);
          if (!healthy) {
            await env.DB.prepare(
              "DELETE FROM cloud_profiles WHERE telegram_user_id = ? AND object_key = ?",
            ).bind(userId, operation.object_key).run();
          }
        }
        if (healthy) {
          await env.DB.prepare(
            "UPDATE cloud_operations SET state = 'committed', updated_at = ? WHERE id = ?",
          ).bind(now, operation.id).run();
        } else {
          if (operation.object_key) await env.AUDIO.delete(operation.object_key);
          await env.DB.prepare(
            "UPDATE cloud_operations SET state = 'aborted', updated_at = ? WHERE id = ?",
          ).bind(now, operation.id).run();
        }
        if (healthy && operation.old_object_key) {
          await env.AUDIO.delete(operation.old_object_key);
          await env.DB.prepare(
            "UPDATE cloud_operations SET old_object_key = NULL WHERE id = ?",
          ).bind(operation.id).run();
        }
      } else if (operation.kind === "delete_object") {
        if (operation.object_key) await env.AUDIO.delete(operation.object_key);
        if (operation.row_id) {
          await env.DB.prepare(
            "DELETE FROM cloud_audio WHERE id = ? AND telegram_user_id = ?",
          ).bind(operation.row_id, userId).run();
        }
        if (operation.object_key) {
          await env.DB.prepare(
            "DELETE FROM cloud_profiles WHERE telegram_user_id = ? AND object_key = ?",
          ).bind(userId, operation.object_key).run();
        }
        await env.DB.prepare(
          "UPDATE cloud_operations SET state = 'committed', updated_at = ? WHERE id = ?",
        ).bind(now, operation.id).run();
      } else if (operation.kind === "purge" && state?.purge_status === "idle") {
        await env.DB.prepare(
          "UPDATE cloud_operations SET state = 'committed', updated_at = ? WHERE id = ?",
        ).bind(now, operation.id).run();
      }
      repaired += 1;
    } catch {
      // A later reconcile retries the same durable operation.
    }
  }

  const profileCleanup = await env.DB.prepare(
    "SELECT o.id, o.old_object_key FROM cloud_operations o " +
      "JOIN cloud_profiles p ON p.telegram_user_id = o.telegram_user_id " +
      "AND p.object_key = o.object_key " +
      "WHERE o.telegram_user_id = ? AND o.kind = 'profile_put' " +
      "AND o.state = 'committed' AND o.old_object_key IS NOT NULL LIMIT 20",
  ).bind(userId).all();
  for (const operation of profileCleanup.results || []) {
    try {
      await env.AUDIO.delete(operation.old_object_key);
      await env.DB.prepare(
        "UPDATE cloud_operations SET old_object_key = NULL WHERE id = ?",
      ).bind(operation.id).run();
    } catch {
      // Retried on the next reconcile.
    }
  }

  if (deep && typeof env.AUDIO.list === "function") {
    const prefix = await accountPrefix(userId);
    const [listed, indexedAudio, indexedProfile, pending] = await Promise.all([
      listAllObjects(env.AUDIO, `acct/${prefix}/`),
      env.DB.prepare("SELECT object_key FROM cloud_audio WHERE telegram_user_id = ?")
        .bind(userId).all(),
      env.DB.prepare("SELECT object_key FROM cloud_profiles WHERE telegram_user_id = ?")
        .bind(userId).all(),
      env.DB.prepare(
        "SELECT object_key, old_object_key FROM cloud_operations " +
          "WHERE telegram_user_id = ? AND state IN ('pending', 'failed')",
      ).bind(userId).all(),
    ]);
    const indexed = new Set([
      ...(indexedAudio.results || []).map((row) => row.object_key),
      ...(indexedProfile.results || []).map((row) => row.object_key),
    ]);
    const journaled = new Set();
    for (const row of pending.results || []) {
      if (row.object_key) journaled.add(row.object_key);
      if (row.old_object_key) journaled.add(row.old_object_key);
    }
    for (const object of listed || []) {
      const uploaded = object.uploaded instanceof Date
        ? Math.floor(object.uploaded.getTime() / 1000)
        : Number(object.uploaded || 0);
      if (
        indexed.has(object.key) ||
        journaled.has(object.key) ||
        (uploaded > 0 && uploaded > now - 3600)
      ) continue;
      try {
        await env.AUDIO.delete(object.key);
        orphans += 1;
      } catch {
        // A later deep reconcile retries.
      }
    }
  }

  try {
    await env.DB.prepare(
      "DELETE FROM cloud_operations WHERE state IN ('committed', 'failed', 'aborted') " +
        "AND created_at < ?",
    ).bind(now - 7 * 86400).run();
    await env.DB.prepare(
      "DELETE FROM cloud_purge_items WHERE created_at < ?",
    ).bind(now - 7 * 86400).run();
    await env.DB.prepare(
      "DELETE FROM cloud_rate_limits WHERE window_start < ?",
    ).bind(Math.floor(now / 60) - 60).run();
    await env.DB.prepare(
      "DELETE FROM cloud_usage_user_daily WHERE day < ?",
    ).bind(new Date((now - 90 * 86400) * 1000).toISOString().slice(0, 10)).run();
    await env.DB.prepare(
      "DELETE FROM cloud_usage_user_monthly WHERE month < ?",
    ).bind(new Date((now - 400 * 86400) * 1000).toISOString().slice(0, 7)).run();
  } catch {
    // Cleanup is best effort; retained rows are bounded by the quotas above.
  }

  return {
    purged,
    repaired,
    orphans,
    purge_status: state?.purge_status || "idle",
    generation: Number(state?.generation || 0),
  };
}

async function deleteLibrary(env, context, helpers, now, limits) {
  if (!requireBucket(env)) return helpers.errorResponse(503, "cloud_unavailable");
  try {
    return await withAccountLock(env, context.userId, now, async (lockToken) => {
      const state = await getAccountState(env, context.userId, now);
      if (state?.purge_status === "purging") {
        return helpers.errorResponse(409, "reconcile_required", { "Retry-After": "5" });
      }
      const purgeId = crypto.randomUUID();
      const operationId = crypto.randomUUID();
      const nextGeneration = Number(state?.generation || 0) + 1;
      await env.DB.batch([
        env.DB.prepare(
          "INSERT INTO cloud_purge_items " +
            "(purge_id, telegram_user_id, object_key, kind, row_id, state, created_at) " +
            "SELECT ?, telegram_user_id, object_key, 'audio', id, 'pending', ? " +
            "FROM cloud_audio WHERE telegram_user_id = ?",
        ).bind(purgeId, now, context.userId),
        env.DB.prepare(
          "INSERT INTO cloud_purge_items " +
            "(purge_id, telegram_user_id, object_key, kind, row_id, state, created_at) " +
            "SELECT ?, telegram_user_id, object_key, 'profile', telegram_user_id, 'pending', ? " +
            "FROM cloud_profiles WHERE telegram_user_id = ?",
        ).bind(purgeId, now, context.userId),
        env.DB.prepare(
          "INSERT OR IGNORE INTO cloud_purge_items " +
            "(purge_id, telegram_user_id, object_key, kind, row_id, state, created_at) " +
            "SELECT ?, telegram_user_id, object_key, 'audio', NULL, 'pending', ? " +
            "FROM cloud_operations WHERE telegram_user_id = ? " +
            "AND state IN ('pending', 'failed') AND object_key IS NOT NULL",
        ).bind(purgeId, now, context.userId),
        env.DB.prepare(
          "INSERT OR IGNORE INTO cloud_purge_items " +
            "(purge_id, telegram_user_id, object_key, kind, row_id, state, created_at) " +
            "SELECT ?, telegram_user_id, old_object_key, 'audio', NULL, 'pending', ? " +
            "FROM cloud_operations WHERE telegram_user_id = ? " +
            "AND state IN ('pending', 'failed') AND old_object_key IS NOT NULL",
        ).bind(purgeId, now, context.userId),
        env.DB.prepare(
          "INSERT INTO cloud_operations " +
            "(id, telegram_user_id, kind, state, row_id, generation, created_at, updated_at) " +
            "VALUES (?, ?, 'purge', 'pending', ?, ?, ?, ?)",
        ).bind(operationId, context.userId, purgeId, nextGeneration, now, now),
      ]);

      const stateUpdate = await env.DB.prepare(
        "UPDATE cloud_account_state SET generation = generation + 1, " +
          "purge_status = 'purging', purge_id = ?, updated_at = ? " +
          "WHERE telegram_user_id = ? AND generation = ? AND EXISTS " +
          "(SELECT 1 FROM cloud_account_locks " +
          "WHERE telegram_user_id = ? AND token = ?)",
      ).bind(
        purgeId,
        now,
        context.userId,
        Number(state?.generation || 0),
        context.userId,
        lockToken,
      ).run();
      if (stateUpdate.meta?.changes !== 1) {
        try {
          await env.DB.batch([
            env.DB.prepare("DELETE FROM cloud_purge_items WHERE purge_id = ?").bind(purgeId),
            env.DB.prepare("DELETE FROM cloud_operations WHERE id = ?").bind(operationId),
          ]);
        } catch {
          // Orphaned snapshot rows contain no plaintext and are pruned by reconcile.
        }
        throw new GuardError("account_busy", 409, 2);
      }

      const items = await env.DB.prepare(
        "SELECT object_key FROM cloud_purge_items " +
          "WHERE purge_id = ? AND state = 'pending'",
      ).bind(purgeId).all();
      const itemKeys = (items.results || []).map((item) => item.object_key);
      if (itemKeys.length) {
        await env.AUDIO.delete(itemKeys);
        await env.DB.prepare(
          "UPDATE cloud_purge_items SET state = 'deleted' " +
            "WHERE purge_id = ? AND state = 'pending'",
        ).bind(purgeId).run();
      }
      await env.DB.batch([
        env.DB.prepare(
          "DELETE FROM cloud_audio WHERE telegram_user_id = ? AND id IN " +
            "(SELECT row_id FROM cloud_purge_items " +
            "WHERE purge_id = ? AND kind = 'audio')",
        ).bind(context.userId, purgeId),
        env.DB.prepare(
          "DELETE FROM cloud_profiles WHERE telegram_user_id = ? AND object_key IN " +
            "(SELECT object_key FROM cloud_purge_items " +
            "WHERE purge_id = ? AND kind = 'profile')",
        ).bind(context.userId, purgeId),
        env.DB.prepare(
          "UPDATE cloud_account_state SET purge_status = 'idle', purge_id = NULL, updated_at = ? " +
            "WHERE telegram_user_id = ? AND purge_id = ? AND generation = ?",
        ).bind(now, context.userId, purgeId, nextGeneration),
        env.DB.prepare(
          "UPDATE cloud_operations SET state = 'committed', updated_at = ? " +
            "WHERE id = ? AND state = 'pending'",
        ).bind(now, operationId),
        env.DB.prepare("DELETE FROM cloud_purge_items WHERE purge_id = ?").bind(purgeId),
      ]);
      return helpers.jsonResponse(200, {
        deleted_objects: items.results?.length || 0,
        purge_id: purgeId,
      });
    });
  } catch (error) {
    const guarded = guardFailure(error, helpers.errorResponse);
    if (guarded) return guarded;
    return helpers.errorResponse(503, "cloud_unavailable");
  }
}

async function handleReconcile(request, env, context, helpers, now, limits) {
  if (request.method !== "POST") {
    return helpers.errorResponse(405, "method_not_allowed", { Allow: "POST" });
  }
  if (!helpers.verifyMutation(request, context)) {
    return helpers.errorResponse(403, "csrf_rejected");
  }
  if (!requireBucket(env)) return helpers.errorResponse(503, "cloud_unavailable");
  const deep = new URL(request.url).searchParams.get("deep") === "1";
  try {
    return await withAccountLock(env, context.userId, now, async () => {
      const result = await reconcileAccount(env, context.userId, now, limits, { deep });
      return helpers.jsonResponse(200, { reconciled: true, ...result });
    });
  } catch (error) {
    const guarded = guardFailure(error, helpers.errorResponse);
    if (guarded) return guarded;
    return helpers.errorResponse(503, "cloud_unavailable");
  }
}

export async function handleCloudRequest(request, env, config, nowSeconds, helpers) {
  const { errorResponse, jsonResponse } = helpers;
  const path = new URL(request.url).pathname;
  let context;
  try {
    context = await helpers.authenticate(request);
  } catch {
    return errorResponse(503, "auth_unavailable");
  }
  if (!context) return errorResponse(401, "unauthorized");

  const mutation = request.method !== "GET" && request.method !== "HEAD";
  if (mutation && !helpers.hasExpectedOrigin(request)) {
    return bindResponseToAccount(errorResponse(403, "origin_rejected"), context.userId);
  }

  let limits;
  try {
    limits = parseLimits(env);
    const erasureRequest =
      request.method === "DELETE" ||
      path === "/api/cloud/consent" ||
      path === "/api/cloud/reconcile";
    await ensureAccount(env, context.userId, nowSeconds, limits, {
      allowExcluded: erasureRequest,
    });
    await enforceRateLimit(env, context.userId, nowSeconds, limits);
    const quotaExempt =
      path === "/api/cloud/consent" ||
      path === "/api/cloud/reconcile" ||
      request.method === "DELETE";
    if (mutation && !quotaExempt) await reserveOperation(env, context.userId, nowSeconds, limits);
  } catch (error) {
    const guarded = guardFailure(error, errorResponse);
    if (guarded) return bindResponseToAccount(guarded, context.userId);
    return bindResponseToAccount(errorResponse(503, "cloud_unavailable"), context.userId);
  }

  let response;
  if (path === "/api/cloud/consent") {
    response = await handleConsent(request, env, context, helpers);
  } else if (path === "/api/cloud/quota") {
    response = request.method === "GET"
      ? await handleQuota(env, context, helpers, limits)
      : errorResponse(405, "method_not_allowed", { Allow: "GET" });
  } else if (path === "/api/cloud/audio") {
    response = await handleAudioCollection(request, env, context, helpers, nowSeconds, limits);
  } else if (path === "/api/cloud/profile") {
    response = await handleProfile(request, env, context, helpers, nowSeconds, limits);
  } else if (path === "/api/cloud/export") {
    response = request.method === "GET"
      ? await handleSafeExport(env, context, helpers, nowSeconds, limits)
      : errorResponse(405, "method_not_allowed", { Allow: "GET" });
  } else if (path === "/api/cloud/library") {
    if (request.method !== "DELETE") {
      response = errorResponse(405, "method_not_allowed", { Allow: "DELETE" });
    } else if (!helpers.verifyMutation(request, context)) {
      response = errorResponse(403, "csrf_rejected");
    } else {
      response = await deleteLibrary(env, context, helpers, nowSeconds, limits);
    }
  } else if (path === "/api/cloud/reconcile") {
    response = await handleReconcile(request, env, context, helpers, nowSeconds, limits);
  } else if (path === "/api/cloud/stt") {
    response = await handleStt(request, env, context, helpers, nowSeconds, limits);
  } else {
    const audioMatch = path.match(/^\/api\/cloud\/audio\/([^/]+)$/);
    response = audioMatch
      ? await handleAudioObject(request, env, context, helpers, audioMatch[1], nowSeconds)
      : jsonResponse(404, { error: { code: "not_found" } });
  }
  return bindResponseToAccount(response, context.userId);
}
