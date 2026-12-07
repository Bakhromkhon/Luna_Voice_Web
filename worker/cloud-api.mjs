const ENCRYPTED_TYPE = "application/vnd.luna.encrypted+octet-stream";
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const MAX_PROFILE_BYTES = 1024 * 1024;
const MAX_STT_BYTES = 10 * 1024 * 1024;
const MAX_USER_BYTES = 100 * 1024 * 1024;
const MAX_USER_OBJECTS = 200;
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

async function getQuota(db, userId) {
  const row = await db.prepare(
    "SELECT COALESCE(SUM(byte_size), 0) AS bytes, COUNT(*) AS objects " +
      "FROM cloud_audio WHERE telegram_user_id = ?",
  ).bind(userId).first();
  return {
    bytes: Number(row?.bytes || 0),
    objects: Number(row?.objects || 0),
    max_bytes: MAX_USER_BYTES,
    max_objects: MAX_USER_OBJECTS,
  };
}

async function listAudio(db, userId) {
  const result = await db.prepare(
    "SELECT id, byte_size, sha256, created_at FROM cloud_audio " +
      "WHERE telegram_user_id = ? ORDER BY created_at DESC, id LIMIT ?",
  ).bind(userId, MAX_USER_OBJECTS).all();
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

async function handleQuota(env, context, helpers) {
  try {
    return helpers.jsonResponse(200, { quota: await getQuota(env.DB, context.userId) });
  } catch {
    return helpers.errorResponse(503, "cloud_unavailable");
  }
}

async function handleAudioCollection(request, env, context, helpers) {
  const { errorResponse, jsonResponse, readBytesBounded, verifyMutation } = helpers;
  if (request.method === "GET") {
    try {
      const [rows, quota] = await Promise.all([
        listAudio(env.DB, context.userId),
        getQuota(env.DB, context.userId),
      ]);
      return jsonResponse(200, { audio: rows.map(audioMetadata), quota });
    } catch {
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

  let allowed;
  try {
    allowed = await backupAllowed(env.DB, context.userId);
  } catch {
    return errorResponse(503, "cloud_unavailable");
  }
  if (!allowed) return errorResponse(403, "consent_required");

  const parsed = await readBytesBounded(request, MAX_AUDIO_BYTES);
  const failed = bodyFailure(parsed, errorResponse);
  if (failed) return failed;
  const ciphertext = parsed.bytes;
  if (!validCiphertext(ciphertext)) return errorResponse(400, "invalid_ciphertext");

  let quota;
  try {
    quota = await getQuota(env.DB, context.userId);
  } catch {
    return errorResponse(503, "cloud_unavailable");
  }
  if (
    quota.objects >= quota.max_objects ||
    quota.bytes + ciphertext.byteLength > quota.max_bytes
  ) {
    return errorResponse(413, "quota_exceeded");
  }

  const id = crypto.randomUUID();
  const objectKey = crypto.randomUUID();
  const digest = await sha256Hex(ciphertext);
  const createdAt = Math.floor(Date.now() / 1000);
  try {
    await env.AUDIO.put(objectKey, ciphertext, {
      httpMetadata: { contentType: ENCRYPTED_TYPE, cacheControl: "private, no-store" },
    });
    await env.DB.prepare(
      "INSERT INTO cloud_audio " +
        "(id, telegram_user_id, object_key, byte_size, sha256, created_at) " +
        "VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(id, context.userId, objectKey, ciphertext.byteLength, digest, createdAt).run();
  } catch (error) {
    try {
      await env.AUDIO.delete(objectKey);
    } catch {
      // The opaque object key was never returned; a later account purge can clean indexed objects.
    }
    if (String(error?.message || "").includes("quota_exceeded")) {
      return errorResponse(413, "quota_exceeded");
    }
    return errorResponse(503, "cloud_unavailable");
  }

  return jsonResponse(201, {
    audio: { id, bytes: ciphertext.byteLength, sha256: digest, created_at: createdAt, encrypted: true },
    quota: {
      ...quota,
      bytes: quota.bytes + ciphertext.byteLength,
      objects: quota.objects + 1,
    },
  });
}

async function handleAudioObject(request, env, context, helpers, id) {
  const { errorResponse, readBytesBounded, verifyMutation } = helpers;
  if (!validObjectId(id)) return errorResponse(404, "not_found");
  if (!["GET", "DELETE"].includes(request.method)) {
    return errorResponse(405, "method_not_allowed", { Allow: "GET, DELETE" });
  }
  if (request.method === "DELETE" && !verifyMutation(request, context)) {
    return errorResponse(403, "csrf_rejected");
  }
  if (!requireBucket(env)) return errorResponse(503, "cloud_unavailable");

  let row;
  try {
    row = await env.DB.prepare(
      "SELECT id, object_key, byte_size, sha256, created_at FROM cloud_audio " +
        "WHERE id = ? AND telegram_user_id = ?",
    ).bind(id, context.userId).first();
  } catch {
    return errorResponse(503, "cloud_unavailable");
  }
  if (!row) return errorResponse(404, "not_found");

  if (request.method === "DELETE") {
    try {
      await env.AUDIO.delete(row.object_key);
      await env.DB.prepare(
        "DELETE FROM cloud_audio WHERE id = ? AND telegram_user_id = ?",
      ).bind(id, context.userId).run();
      return new Response(null, { status: 204, headers: RESPONSE_HEADERS });
    } catch {
      return errorResponse(503, "cloud_unavailable");
    }
  }

  let allowed;
  try {
    allowed = await backupAllowed(env.DB, context.userId);
  } catch {
    return errorResponse(503, "cloud_unavailable");
  }
  if (!allowed) return errorResponse(403, "consent_required");
  try {
    const object = await env.AUDIO.get(row.object_key);
    if (!object) return errorResponse(503, "cloud_unavailable");
    if (object.size !== Number(row.byte_size)) return errorResponse(503, "cloud_unavailable");
    return encryptedResponse(200, object.body, {
      "Content-Length": String(row.byte_size),
      "Content-Type": ENCRYPTED_TYPE,
      "Content-Disposition": "attachment",
    });
  } catch {
    return errorResponse(503, "cloud_unavailable");
  }
}

async function handleProfile(request, env, context, helpers) {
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
      const row = await env.DB.prepare(
        "SELECT object_key FROM cloud_profiles WHERE telegram_user_id = ?",
      ).bind(context.userId).first();
      if (!row) return new Response(null, { status: 204, headers: RESPONSE_HEADERS });
      await env.AUDIO.delete(row.object_key);
      await env.DB.prepare(
        "DELETE FROM cloud_profiles WHERE telegram_user_id = ?",
      ).bind(context.userId).run();
      return new Response(null, { status: 204, headers: RESPONSE_HEADERS });
    } catch {
      return errorResponse(503, "cloud_unavailable");
    }
  }

  let allowed;
  try {
    allowed = await backupAllowed(env.DB, context.userId);
  } catch {
    return errorResponse(503, "cloud_unavailable");
  }
  if (!allowed) return errorResponse(403, "consent_required");

  if (request.method === "GET") {
    try {
      const row = await env.DB.prepare(
        "SELECT object_key, byte_size FROM cloud_profiles WHERE telegram_user_id = ?",
      ).bind(context.userId).first();
      if (!row) return errorResponse(404, "not_found");
      const object = await env.AUDIO.get(row.object_key);
      if (!object || object.size !== Number(row.byte_size)) return errorResponse(503, "cloud_unavailable");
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
  const parsed = await readBytesBounded(request, MAX_PROFILE_BYTES);
  const failed = bodyFailure(parsed, errorResponse);
  if (failed) return failed;
  if (!validCiphertext(parsed.bytes)) return errorResponse(400, "invalid_ciphertext");

  const now = Math.floor(Date.now() / 1000);
  let previous;
  try {
    previous = await env.DB.prepare(
      "SELECT object_key, byte_size FROM cloud_profiles WHERE telegram_user_id = ?",
    ).bind(context.userId).first();
  } catch {
    return errorResponse(503, "cloud_unavailable");
  }
  const objectKey = previous?.object_key || crypto.randomUUID();
  let previousBytes = null;
  try {
    if (previous) {
      const oldObject = await env.AUDIO.get(objectKey);
      if (!oldObject) return errorResponse(503, "cloud_unavailable");
      previousBytes = new Uint8Array(await oldObject.arrayBuffer());
    }
    await env.AUDIO.put(objectKey, parsed.bytes, {
      httpMetadata: { contentType: ENCRYPTED_TYPE, cacheControl: "private, no-store" },
    });
    await env.DB.prepare(
      "INSERT INTO cloud_profiles " +
        "(telegram_user_id, object_key, byte_size, updated_at) VALUES (?, ?, ?, ?) " +
        "ON CONFLICT(telegram_user_id) DO UPDATE SET " +
        "object_key = excluded.object_key, byte_size = excluded.byte_size, updated_at = excluded.updated_at",
    ).bind(context.userId, objectKey, parsed.bytes.byteLength, now).run();
  } catch {
    if (previousBytes) {
      try {
        await env.AUDIO.put(objectKey, previousBytes, {
          httpMetadata: { contentType: ENCRYPTED_TYPE, cacheControl: "private, no-store" },
        });
      } catch {
        // A failed storage rollback remains visible as an unavailable encrypted profile, not plaintext.
      }
    } else {
      try {
        await env.AUDIO.delete(objectKey);
      } catch {
        // The unindexed random object key was not returned to the caller.
      }
    }
    return errorResponse(503, "cloud_unavailable");
  }
  return new Response(null, { status: 204, headers: RESPONSE_HEADERS });
}

async function handleSafeExport(env, context, helpers) {
  try {
    const [audio, profile, quota] = await Promise.all([
      listAudio(env.DB, context.userId),
      env.DB.prepare(
        "SELECT byte_size, updated_at FROM cloud_profiles WHERE telegram_user_id = ?",
      ).bind(context.userId).first(),
      getQuota(env.DB, context.userId),
    ]);
    return helpers.jsonResponse(200, {
      format: "luna-cloud-encrypted-manifest/v1",
      encrypted: true,
      plaintext_included: false,
      generated_at: Math.floor(Date.now() / 1000),
      profile: profile
        ? { present: true, bytes: Number(profile.byte_size), updated_at: Number(profile.updated_at) }
        : { present: false },
      audio: audio.map(audioMetadata),
      quota,
    });
  } catch {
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

async function handleStt(request, env, context, helpers) {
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

  const day = new Date().toISOString().slice(0, 10);
  let reservation;
  try {
    reservation = await env.DB.prepare(
      "INSERT INTO cloud_stt_daily_usage (day, audio_seconds, requests) VALUES (?, ?, 1) " +
        "ON CONFLICT(day) DO UPDATE SET " +
        "audio_seconds = audio_seconds + excluded.audio_seconds, requests = requests + 1 " +
        "WHERE audio_seconds + excluded.audio_seconds <= 600 AND requests < 20",
    ).bind(day, Math.ceil(duration)).run();
  } catch {
    return errorResponse(503, "cloud_unavailable");
  }
  if (reservation.meta?.changes !== 1) return errorResponse(429, "stt_daily_limit");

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

async function deleteLibrary(env, context, helpers) {
  if (!requireBucket(env)) return helpers.errorResponse(503, "cloud_unavailable");
  try {
    const audio = await env.DB.prepare(
      "SELECT object_key FROM cloud_audio WHERE telegram_user_id = ?",
    ).bind(context.userId).all();
    const profile = await env.DB.prepare(
      "SELECT object_key FROM cloud_profiles WHERE telegram_user_id = ?",
    ).bind(context.userId).first();
    const keys = [...(audio.results || []).map((row) => row.object_key)];
    if (profile) keys.push(profile.object_key);
    if (keys.length) await env.AUDIO.delete(keys);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM cloud_audio WHERE telegram_user_id = ?").bind(context.userId),
      env.DB.prepare("DELETE FROM cloud_profiles WHERE telegram_user_id = ?").bind(context.userId),
    ]);
    return helpers.jsonResponse(200, { deleted_objects: keys.length });
  } catch {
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
  if (mutation && !helpers.hasExpectedOrigin(request)) return errorResponse(403, "origin_rejected");

  let response;
  if (path === "/api/cloud/consent") {
    response = await handleConsent(request, env, context, helpers);
  } else if (path === "/api/cloud/quota") {
    response = request.method === "GET"
      ? await handleQuota(env, context, helpers)
      : errorResponse(405, "method_not_allowed", { Allow: "GET" });
  } else if (path === "/api/cloud/audio") {
    response = await handleAudioCollection(request, env, context, helpers);
  } else if (path === "/api/cloud/profile") {
    response = await handleProfile(request, env, context, helpers);
  } else if (path === "/api/cloud/export") {
    response = request.method === "GET"
      ? await handleSafeExport(env, context, helpers)
      : errorResponse(405, "method_not_allowed", { Allow: "GET" });
  } else if (path === "/api/cloud/library") {
    if (request.method !== "DELETE") {
      response = errorResponse(405, "method_not_allowed", { Allow: "DELETE" });
    } else if (!helpers.verifyMutation(request, context)) {
      response = errorResponse(403, "csrf_rejected");
    } else {
      response = await deleteLibrary(env, context, helpers);
    }
  } else if (path === "/api/cloud/stt") {
    response = await handleStt(request, env, context, helpers);
  } else {
    const audioMatch = path.match(/^\/api\/cloud\/audio\/([^/]+)$/);
    response = audioMatch
      ? await handleAudioObject(request, env, context, helpers, audioMatch[1])
      : jsonResponse(404, { error: { code: "not_found" } });
  }
  return bindResponseToAccount(response, context.userId);
}
