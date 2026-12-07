/* Consent-gated same-origin API client. CSRF material stays in memory only. */
(function (root) {
  "use strict";

  const ENCRYPTED_TYPE = "application/vnd.luna.encrypted+octet-stream";
  const CIPHER_HEADER = new Uint8Array([0x4c, 0x55, 0x4e, 0x41, 2]);
  const CONSENT_VERSIONS = Object.freeze({
    cloud_backup: "cloud-backup-v1",
    cloud_stt: "cloud-stt-v1",
  });
  const TEXT = new TextEncoder();
  const TEXT_DECODER = new TextDecoder();
  const GENERIC_AAD = TEXT.encode("luna-cloud-generic-v2");
  const PROFILE_AAD_PREFIX = "luna-cloud-profile-v2\n";

  let csrfToken = "";
  let account = null;

  class ApiError extends Error {
    constructor(code, status) {
      super(code);
      this.name = "ApiError";
      this.code = code;
      this.status = status;
    }
  }

  function url(path) {
    if (typeof path !== "string" || !path.startsWith("/api/")) {
      throw new Error("invalid_api_path");
    }
    return path;
  }

  async function fetchWithTimeout(path, options = {}, timeoutMs = 10_000) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url(path), {
        ...options,
        signal: controller.signal,
        credentials: "same-origin",
        cache: "no-store",
      });
    } finally {
      clearTimeout(timeout);
    }
  }

  async function parseError(response) {
    try {
      const body = await response.json();
      return body?.error?.code || "request_failed";
    } catch {
      return "request_failed";
    }
  }

  function verifyCloudResponseAccount(path, response) {
    if (!path.startsWith("/api/cloud/") || response.status === 401) return;
    const header = response.headers.get("X-Luna-Account-ID");
    if (!header) {
      if (response.status === 403 || response.status === 503) return;
      csrfToken = "";
      account = null;
      throw new ApiError("account_mismatch", 409);
    }
    if (!account || header !== account.userId) {
      csrfToken = "";
      account = null;
      throw new ApiError("account_mismatch", 409);
    }
  }

  async function jsonRequest(path, { method = "GET", body, mutation = false, timeoutMs } = {}) {
    const headers = { Accept: "application/json" };
    const options = { method, headers };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
    if (mutation) {
      if (!csrfToken) throw new ApiError("unauthorized", 401);
      headers["X-Luna-CSRF"] = csrfToken;
    }
    const response = await fetchWithTimeout(path, options, timeoutMs);
    verifyCloudResponseAccount(path, response);
    if (!response.ok) throw new ApiError(await parseError(response), response.status);
    if (response.status === 204) return null;
    return response.json();
  }

  async function binaryRequest(path, {
    method = "GET",
    body,
    contentType,
    mutation = false,
    timeoutMs,
    extraHeaders = {},
  } = {}) {
    const headers = { Accept: "*/*", ...extraHeaders };
    const options = { method, headers };
    if (body !== undefined) {
      headers["Content-Type"] = contentType || ENCRYPTED_TYPE;
      options.body = body;
    }
    if (mutation) {
      if (!csrfToken) throw new ApiError("unauthorized", 401);
      headers["X-Luna-CSRF"] = csrfToken;
    }
    const response = await fetchWithTimeout(path, options, timeoutMs);
    verifyCloudResponseAccount(path, response);
    if (!response.ok) throw new ApiError(await parseError(response), response.status);
    return response;
  }

  function storeSession(body, expectedUserId) {
    const userId = String(body?.user_id ?? "");
    if (
      !body?.authenticated ||
      typeof body.csrf_token !== "string" ||
      !/^[1-9]\d{0,15}$/.test(userId) ||
      (expectedUserId !== undefined && userId !== String(expectedUserId))
    ) {
      throw new ApiError("invalid_session", 502);
    }
    csrfToken = body.csrf_token;
    account = {
      authenticated: true,
      userId,
      expiresAt: Number(body.expires_at),
    };
    return account;
  }

  async function signIn(initData, expectedUserId) {
    csrfToken = "";
    account = null;
    const expectedId = String(expectedUserId ?? "");
    if (!/^[1-9]\d{0,15}$/.test(expectedId)) {
      return { status: "signed_out", account: null };
    }
    try {
      const current = await fetchWithTimeout("/api/auth/session");
      if (current.ok) {
        const body = await current.json();
        if (String(body?.user_id ?? "") === expectedId) {
          return { status: "connected", account: storeSession(body, expectedId) };
        }
      } else if (current.status !== 401) {
        return { status: "offline", account: null };
      }
    } catch {
      return { status: "offline", account: null };
    }
    if (typeof initData !== "string" || !initData) return { status: "signed_out", account: null };
    try {
      const response = await fetchWithTimeout("/api/auth/session", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ init_data: initData }),
      });
      if (!response.ok) return { status: "offline", account: null };
      return { status: "connected", account: storeSession(await response.json(), expectedId) };
    } catch {
      return { status: "offline", account: null };
    }
  }

  async function getLocalIdentity(account = "1") {
    const response = await fetchWithTimeout(`/api/dev/identity?account=${encodeURIComponent(account)}`);
    if (!response.ok) throw new ApiError("local_identity_unavailable", response.status);
    return response.json();
  }

  async function logout() {
    await jsonRequest("/api/auth/logout", { method: "POST", mutation: true });
    csrfToken = "";
    account = null;
  }

  function session() {
    return account ? { ...account } : null;
  }

  async function getConsents() {
    return jsonRequest("/api/cloud/consent");
  }

  async function setConsent(purpose, enabled) {
    if (!Object.hasOwn(CONSENT_VERSIONS, purpose) || typeof enabled !== "boolean") {
      throw new Error("invalid_consent");
    }
    return jsonRequest("/api/cloud/consent", {
      method: "PUT",
      body: { purpose, enabled, version: CONSENT_VERSIONS[purpose] },
      mutation: true,
    });
  }

  async function listAudio() {
    return jsonRequest("/api/cloud/audio");
  }

  async function getQuota() {
    return jsonRequest("/api/cloud/quota");
  }

  function concatenate(parts) {
    const size = parts.reduce((total, part) => total + part.byteLength, 0);
    const result = new Uint8Array(size);
    let offset = 0;
    for (const part of parts) {
      result.set(part, offset);
      offset += part.byteLength;
    }
    return result;
  }

  async function sha256Hex(bytes) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  function cloudAccountId(value) {
    const userId = String(value ?? "");
    if (!/^[1-9]\d{0,15}$/.test(userId)) throw new Error("invalid_account_id");
    return userId;
  }

  function audioAad(takeId, userId) {
    if (
      typeof takeId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(takeId)
    ) {
      throw new Error("invalid_take_id");
    }
    return TEXT.encode(`luna-cloud-audio-v2\n${cloudAccountId(userId)}\n${takeId}`);
  }

  function profileAad(userId) {
    return TEXT.encode(`${PROFILE_AAD_PREFIX}${cloudAccountId(userId)}`);
  }

  async function encryptBytes(value, key, additionalData = GENERIC_AAD) {
    const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = new Uint8Array(
      await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData }, key, bytes),
    );
    return concatenate([CIPHER_HEADER, iv, encrypted]);
  }

  async function decryptBytes(envelope, key, additionalData = GENERIC_AAD) {
    const bytes = envelope instanceof Uint8Array ? envelope : new Uint8Array(envelope);
    const headerLength = CIPHER_HEADER.length;
    if (bytes.length < headerLength + 12 + 16) throw new Error("invalid_ciphertext");
    for (let index = 0; index < headerLength; index += 1) {
      if (bytes[index] !== CIPHER_HEADER[index]) throw new Error("invalid_ciphertext");
    }
    const iv = bytes.slice(headerLength, headerLength + 12);
    const encrypted = bytes.slice(headerLength + 12);
    return new Uint8Array(
      await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData }, key, encrypted),
    );
  }

  async function putAudio(value, key, takeId, userId) {
    const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
    const envelope = await encryptBytes(bytes, key, audioAad(takeId, userId));
    const digest = await sha256Hex(envelope);
    const response = await binaryRequest("/api/cloud/audio", {
      method: "POST",
      body: envelope,
      mutation: true,
      timeoutMs: 120_000,
      extraHeaders: {
        "Idempotency-Key": takeId,
        "X-Luna-Content-SHA256": digest,
      },
    });
    return response.json();
  }

  async function getAudio(id, key, takeId, userId) {
    const response = await binaryRequest(`/api/cloud/audio/${encodeURIComponent(id)}`, {
      timeoutMs: 120_000,
    });
    return decryptBytes(
      new Uint8Array(await response.arrayBuffer()),
      key,
      audioAad(takeId, userId),
    );
  }

  async function deleteAudio(id) {
    await jsonRequest(`/api/cloud/audio/${encodeURIComponent(id)}`, {
      method: "DELETE",
      mutation: true,
    });
  }

  async function putProfile(value, key, userId) {
    const bytes = TEXT.encode(JSON.stringify(value));
    const envelope = await encryptBytes(bytes, key, profileAad(userId));
    await binaryRequest("/api/cloud/profile", {
      method: "PUT",
      body: envelope,
      mutation: true,
      timeoutMs: 30_000,
    });
  }

  async function getProfile(key, userId) {
    let response;
    try {
      response = await binaryRequest("/api/cloud/profile");
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
    const plaintext = await decryptBytes(
      new Uint8Array(await response.arrayBuffer()),
      key,
      profileAad(userId),
    );
    return JSON.parse(TEXT_DECODER.decode(plaintext));
  }

  async function safeExport() {
    return jsonRequest("/api/cloud/export");
  }

  async function deleteLibrary() {
    return jsonRequest("/api/cloud/library", { method: "DELETE", mutation: true });
  }

  async function reconcile({ deep = false } = {}) {
    return jsonRequest(`/api/cloud/reconcile${deep ? "?deep=1" : ""}`, {
      method: "POST",
      mutation: true,
      timeoutMs: 120_000,
    });
  }

  async function transcribeWav(blob) {
    const response = await binaryRequest("/api/cloud/stt", {
      method: "POST",
      body: blob,
      contentType: "audio/wav",
      mutation: true,
      timeoutMs: 120_000,
    });
    return response.json();
  }

  root.LunaCloudApi = Object.freeze({
    ApiError,
    CONSENT_VERSIONS,
    ENCRYPTED_TYPE,
    signIn,
    getLocalIdentity,
    logout,
    session,
    getConsents,
    setConsent,
    listAudio,
    getQuota,
    encryptBytes,
    decryptBytes,
    putAudio,
    getAudio,
    deleteAudio,
    putProfile,
    getProfile,
    safeExport,
    deleteLibrary,
    reconcile,
    transcribeWav,
  });
})(typeof globalThis !== "undefined" ? globalThis : this);
