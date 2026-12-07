import { handleCloudRequest } from "./cloud-api.mjs";
import { enforceScopedRateLimit } from "./limits.mjs";

const ENCODER = new TextEncoder();
const SESSION_COOKIE = "__Host-luna_session";
const MAX_BODY_BYTES = 8 * 1024;
const MAX_INIT_AGE_SECONDS = 5 * 60;
const MAX_FUTURE_SKEW_SECONDS = 60;
const SESSION_TTL_SECONDS = 30 * 60;

const JSON_HEADERS = {
  "Cache-Control": "no-store",
  "Content-Type": "application/json; charset=utf-8",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};

function jsonResponse(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...JSON_HEADERS, ...headers },
  });
}

function errorResponse(status, code, headers = {}) {
  return jsonResponse(status, { error: { code } }, headers);
}

function bytesToBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error("invalid_base64url");
  }
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function hexToBytes(value) {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/i.test(value)) {
    throw new Error("invalid_public_key");
  }
  const bytes = new Uint8Array(32);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

function bytesToHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256Hex(bytes) {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

function parseInitData(raw) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_BODY_BYTES) {
    return null;
  }

  const fields = Object.create(null);
  for (const [key, value] of new URLSearchParams(raw)) {
    if (Object.hasOwn(fields, key)) return null;
    fields[key] = value;
  }
  return fields;
}

async function verifyInitData(raw, { botId, publicKeyHex, nowSeconds }) {
  const expectedBotId = Number(botId);
  if (!Number.isSafeInteger(expectedBotId) || expectedBotId <= 0) return null;

  const fields = parseInitData(raw);
  if (!fields?.signature || !fields.user || !fields.auth_date) return null;

  const authDate = Number(fields.auth_date);
  if (!Number.isSafeInteger(authDate) || authDate <= 0) return null;
  if (authDate > nowSeconds + MAX_FUTURE_SKEW_SECONDS) return null;
  if (nowSeconds - authDate > MAX_INIT_AGE_SECONDS) return null;

  let signature;
  let publicKey;
  try {
    signature = base64UrlToBytes(fields.signature);
    if (signature.length !== 64) return null;
    publicKey = await crypto.subtle.importKey(
      "raw",
      hexToBytes(publicKeyHex),
      { name: "Ed25519" },
      false,
      ["verify"],
    );
  } catch {
    return null;
  }

  const dataCheckString = Object.keys(fields)
    .filter((key) => key !== "hash" && key !== "signature")
    .sort()
    .map((key) => `${key}=${fields[key]}`)
    .join("\n");
  const signedData = ENCODER.encode(`${expectedBotId}:WebAppData\n${dataCheckString}`);

  let valid = false;
  try {
    valid = await crypto.subtle.verify({ name: "Ed25519" }, publicKey, signature, signedData);
  } catch {
    return null;
  }
  if (!valid) return null;

  let user;
  try {
    user = JSON.parse(fields.user);
  } catch {
    return null;
  }
  if (!user || typeof user.id !== "number" || !Number.isSafeInteger(user.id) || user.id <= 0) {
    return null;
  }

  return {
    userId: String(user.id),
    authDate,
    proofHash: await sha256Hex(signature),
  };
}

function readCookie(request, name) {
  const header = request.headers.get("Cookie");
  if (!header) return null;

  let found = null;
  for (const item of header.split(";")) {
    const separator = item.indexOf("=");
    if (separator < 0 || item.slice(0, separator).trim() !== name) continue;
    if (found !== null) return null;
    found = item.slice(separator + 1).trim();
  }
  return found;
}

function constantTimeEqual(left, right) {
  const size = Math.max(left.length, right.length);
  let difference = left.length ^ right.length;
  for (let index = 0; index < size; index += 1) {
    difference |= (left[index] || 0) ^ (right[index] || 0);
  }
  return difference === 0;
}

async function csrfTokenFor(sessionToken, csrfSecret) {
  const key = await crypto.subtle.importKey(
    "raw",
    csrfSecret,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const message = ENCODER.encode(`luna-voice-csrf-v1\n${sessionToken}`);
  return bytesToBase64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, message)));
}

function parseConfig(env) {
  try {
    const appOrigin = new URL(env.APP_ORIGIN);
    const botId = Number(env.BOT_ID);
    const publicKey = hexToBytes(env.TELEGRAM_PUBLIC_KEY_HEX);
    const csrfSecret = base64UrlToBytes(env.CSRF_HMAC_KEY);

    const localHttpOrigin =
      env.LOCAL_DEV_MODE === "1" &&
      appOrigin.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(appOrigin.hostname);
    if (
      appOrigin.origin !== env.APP_ORIGIN ||
      (appOrigin.protocol !== "https:" && !localHttpOrigin) ||
      !Number.isSafeInteger(botId) ||
      botId <= 0 ||
      csrfSecret.length !== 32 ||
      !env.DB
    ) {
      return null;
    }

    return { appOrigin: appOrigin.origin, botId, publicKeyHex: bytesToHex(publicKey), csrfSecret };
  } catch {
    return null;
  }
}

function hasExpectedOrigin(request, appOrigin) {
  if (request.headers.get("Origin") !== appOrigin) return false;
  const fetchSite = request.headers.get("Sec-Fetch-Site");
  if (fetchSite && fetchSite !== "same-origin") return false;
  return true;
}

async function readBytesBounded(request, maxBytes) {
  const contentLength = request.headers.get("Content-Length");
  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength)) return { error: 400 };
    if (Number(contentLength) > maxBytes) return { error: 413 };
  }

  if (!request.body) return { bytes: new Uint8Array() };
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { error: 413 };
      }
      chunks.push(value);
    }
  } catch {
    return { error: 400 };
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { bytes };
}

async function readJsonBounded(request) {
  const result = await readBytesBounded(request, MAX_BODY_BYTES);
  if (result.error) return result;
  try {
    return { value: JSON.parse(new TextDecoder().decode(result.bytes)) };
  } catch {
    return { error: 400 };
  }
}

function sessionCookie(value, maxAge) {
  return `${SESSION_COOKIE}=${value}; Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=Strict`;
}

async function tokenHash(tokenBytes) {
  return sha256Hex(tokenBytes);
}

async function findSession(db, tokenHashValue, nowSeconds) {
  return db
    .prepare(
      "SELECT telegram_user_id, expires_at FROM auth_sessions " +
        "WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?",
    )
    .bind(tokenHashValue, nowSeconds)
    .first();
}

async function handleLogin(request, env, config, nowSeconds) {
  if (!hasExpectedOrigin(request, config.appOrigin)) return errorResponse(403, "origin_rejected");
  if (request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return errorResponse(415, "unsupported_media_type");
  }
  try {
    await enforceScopedRateLimit(env, "login", 300, nowSeconds);
  } catch (error) {
    if (error?.code === "rate_limited") {
      return errorResponse(429, "rate_limited", { "Retry-After": "60" });
    }
    // Auth proof verification remains the primary gate; storage errors are handled below.
  }

  const parsed = await readJsonBounded(request);
  if (parsed.error) return errorResponse(parsed.error, parsed.error === 413 ? "body_too_large" : "invalid_request");
  if (!parsed.value || typeof parsed.value.init_data !== "string") {
    return errorResponse(400, "invalid_request");
  }

  const proof = await verifyInitData(parsed.value.init_data, {
    botId: config.botId,
    publicKeyHex: config.publicKeyHex,
    nowSeconds,
  });
  if (!proof) return errorResponse(401, "unauthorized");

  const createdAt = nowSeconds;
  const expiresAt = createdAt + SESSION_TTL_SECONDS;
  const proofExpiresAt = proof.authDate + MAX_INIT_AGE_SECONDS + MAX_FUTURE_SKEW_SECONDS;
  const sessionBytes = crypto.getRandomValues(new Uint8Array(32));
  const sessionToken = bytesToBase64Url(sessionBytes);
  const sessionTokenHash = await tokenHash(sessionBytes);
  const csrfToken = await csrfTokenFor(sessionToken, config.csrfSecret);

  try {
    await env.DB.prepare(
      "DELETE FROM auth_sessions WHERE proof_expires_at <= ? " +
        "AND (revoked_at IS NOT NULL OR expires_at <= ?)",
    )
      .bind(nowSeconds, nowSeconds)
      .run();

    const inserted = await env.DB.prepare(
      "INSERT OR IGNORE INTO auth_sessions " +
        "(token_hash, proof_hash, telegram_user_id, created_at, expires_at, proof_expires_at) " +
        "VALUES (?, ?, ?, ?, ?, ?)",
    )
      .bind(
        sessionTokenHash,
        proof.proofHash,
        proof.userId,
        createdAt,
        expiresAt,
        proofExpiresAt,
      )
      .run();

    if (inserted.meta?.changes !== 1) return errorResponse(401, "unauthorized");

    const oldCookie = readCookie(request, SESSION_COOKIE);
    if (oldCookie) {
      let oldTokenBytes = null;
      try {
        oldTokenBytes = base64UrlToBytes(oldCookie);
      } catch {
        // A malformed or unrelated old cookie must not block a verified login.
      }
      if (oldTokenBytes?.length === 32) {
        try {
          await env.DB.prepare(
            "UPDATE auth_sessions SET revoked_at = ? " +
              "WHERE token_hash = ? AND revoked_at IS NULL",
          )
            .bind(nowSeconds, await tokenHash(oldTokenBytes))
            .run();
        } catch {
          // The new session is already valid; the old one still expires on its own.
        }
      }
    }
  } catch {
    return errorResponse(503, "auth_unavailable");
  }

  return jsonResponse(
    200,
    { authenticated: true, user_id: proof.userId, csrf_token: csrfToken, expires_at: expiresAt },
    { "Set-Cookie": sessionCookie(sessionToken, SESSION_TTL_SECONDS) },
  );
}

async function handleSession(request, env, config, nowSeconds) {
  const sessionToken = readCookie(request, SESSION_COOKIE);
  if (!sessionToken) return errorResponse(401, "unauthorized");

  let sessionBytes;
  try {
    sessionBytes = base64UrlToBytes(sessionToken);
  } catch {
    return errorResponse(401, "unauthorized");
  }
  if (sessionBytes.length !== 32) return errorResponse(401, "unauthorized");

  try {
    await enforceScopedRateLimit(env, "session", 1200, nowSeconds);
  } catch (error) {
    if (error?.code === "rate_limited") {
      return errorResponse(429, "rate_limited", { "Retry-After": "60" });
    }
    // Auth proof/cookie verification remains the primary gate; storage errors are handled below.
  }

  try {
    const row = await findSession(env.DB, await tokenHash(sessionBytes), nowSeconds);
    if (!row) return errorResponse(401, "unauthorized");
    const csrfToken = await csrfTokenFor(sessionToken, config.csrfSecret);
    return jsonResponse(200, {
      authenticated: true,
      user_id: String(row.telegram_user_id),
      csrf_token: csrfToken,
      expires_at: Number(row.expires_at),
    });
  } catch {
    return errorResponse(503, "auth_unavailable");
  }
}

async function handleLogout(request, env, config, nowSeconds) {
  if (!hasExpectedOrigin(request, config.appOrigin)) return errorResponse(403, "origin_rejected");

  const sessionToken = readCookie(request, SESSION_COOKIE);
  const providedCsrf = request.headers.get("X-Luna-CSRF");
  if (!sessionToken || !providedCsrf) return errorResponse(403, "csrf_rejected");

  let sessionBytes;
  let providedCsrfBytes;
  try {
    sessionBytes = base64UrlToBytes(sessionToken);
    providedCsrfBytes = base64UrlToBytes(providedCsrf);
  } catch {
    return errorResponse(403, "csrf_rejected");
  }
  if (sessionBytes.length !== 32 || providedCsrfBytes.length !== 32) {
    return errorResponse(403, "csrf_rejected");
  }

  const expectedCsrf = base64UrlToBytes(await csrfTokenFor(sessionToken, config.csrfSecret));
  if (!constantTimeEqual(providedCsrfBytes, expectedCsrf)) {
    return errorResponse(403, "csrf_rejected");
  }

  try {
    const hash = await tokenHash(sessionBytes);
    const session = await findSession(env.DB, hash, nowSeconds);
    if (!session) return errorResponse(401, "unauthorized");
    await env.DB.prepare(
      "UPDATE auth_sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL",
    )
      .bind(nowSeconds, hash)
      .run();
  } catch {
    return errorResponse(503, "auth_unavailable");
  }

  return new Response(null, {
    status: 204,
    headers: {
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Set-Cookie": sessionCookie("", 0),
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
    },
  });
}

async function getSessionContext(request, env, config, nowSeconds) {
  const sessionToken = readCookie(request, SESSION_COOKIE);
  if (!sessionToken) return null;

  let sessionBytes;
  try {
    sessionBytes = base64UrlToBytes(sessionToken);
  } catch {
    return null;
  }
  if (sessionBytes.length !== 32) return null;

  const row = await findSession(env.DB, await tokenHash(sessionBytes), nowSeconds);
  if (!row) return null;
  return {
    userId: String(row.telegram_user_id),
    csrfToken: await csrfTokenFor(sessionToken, config.csrfSecret),
  };
}

function verifyMutation(request, config, context) {
  if (!hasExpectedOrigin(request, config.appOrigin)) return false;
  const provided = request.headers.get("X-Luna-CSRF");
  if (!provided) return false;

  try {
    const providedBytes = base64UrlToBytes(provided);
    const expectedBytes = base64UrlToBytes(context.csrfToken);
    return (
      providedBytes.length === 32 &&
      expectedBytes.length === 32 &&
      constantTimeEqual(providedBytes, expectedBytes)
    );
  } catch {
    return false;
  }
}

export async function handleRequest(request, env, nowMilliseconds = Date.now()) {
  const config = parseConfig(env);
  if (!config) return errorResponse(503, "auth_unavailable");

  const url = new URL(request.url);
  if (url.origin !== config.appOrigin) return errorResponse(421, "host_rejected");
  const nowSeconds = Math.floor(nowMilliseconds / 1000);

  if (url.pathname.startsWith("/api/cloud/")) {
    return handleCloudRequest(request, env, config, nowSeconds, {
      errorResponse,
      jsonResponse,
      readJsonBounded,
      readBytesBounded,
      authenticate: (incoming) => getSessionContext(incoming, env, config, nowSeconds),
      verifyMutation: (incoming, context) => verifyMutation(incoming, config, context),
      hasExpectedOrigin: (incoming) => hasExpectedOrigin(incoming, config.appOrigin),
    });
  }

  if (url.pathname === "/api/auth/session" && request.method === "POST") {
    return handleLogin(request, env, config, nowSeconds);
  }
  if (url.pathname === "/api/auth/session" && request.method === "GET") {
    return handleSession(request, env, config, nowSeconds);
  }
  if (url.pathname === "/api/auth/logout" && request.method === "POST") {
    return handleLogout(request, env, config, nowSeconds);
  }
  if (url.pathname === "/api/auth/session" || url.pathname === "/api/auth/logout") {
    return errorResponse(405, "method_not_allowed");
  }
  return errorResponse(404, "not_found");
}

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  },
};
