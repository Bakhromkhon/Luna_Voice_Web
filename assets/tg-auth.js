/* LUNA Voice — Telegram initData third-party verification (Ed25519).
 * The bot token never reaches the browser. This is a client-side launch gate,
 * not a replacement for server-side access control if a backend is added.
 */
(function (root, factory) {
  "use strict";
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./vendor/tweetnacl.min.js"));
  } else {
    root.LunaTgAuth = factory(root.nacl);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (nacl) {
  "use strict";

  const PRODUCTION_PUBLIC_KEY = "e7bf03a2fa4602af4580703d88dda5bb59f32ed8b02a56c187fe7d34caed242d";
  const TEST_PUBLIC_KEY = "40055058a4ee38156a06562e52eece92a771bcd8346a8c4615cb7376eddf72ec";

  function base64UrlToBytes(value) {
    const normalized = String(value).replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  }

  function hexToBytes(value) {
    const clean = String(value).trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(clean)) throw new Error("invalid_public_key");
    const out = new Uint8Array(32);
    for (let i = 0; i < 32; i += 1) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    return out;
  }

  function parseFields(raw) {
    const params = new URLSearchParams(raw);
    const fields = {};
    const seen = new Set();
    for (const [key, value] of params) {
      if (seen.has(key)) throw new Error("duplicate_field");
      seen.add(key);
      fields[key] = value;
    }
    return fields;
  }

  function verifyInitData(raw, options = {}) {
    const botId = Number(options.botId);
    const publicKeyHex = options.publicKeyHex || PRODUCTION_PUBLIC_KEY;
    const maxAgeSeconds = Number(options.maxAgeSeconds ?? 86400);
    const now = Number(options.now ?? Date.now());
    if (!raw || typeof raw !== "string") return { ok: false, reason: "missing_init_data" };
    if (!Number.isSafeInteger(botId) || botId <= 0) return { ok: false, reason: "bad_bot_id" };
    if (!nacl || !nacl.sign || !nacl.sign.detached) return { ok: false, reason: "crypto_unavailable" };

    let fields;
    try { fields = parseFields(raw); } catch { return { ok: false, reason: "invalid_init_data" }; }
    const signature = fields.signature;
    if (!signature) return { ok: false, reason: "missing_signature" };

    const authDate = Number(fields.auth_date);
    if (!Number.isSafeInteger(authDate) || authDate <= 0) return { ok: false, reason: "bad_auth_date" };
    const nowSeconds = Math.floor(now / 1000);
    if (authDate > nowSeconds + 300) return { ok: false, reason: "auth_date_in_future" };
    if (maxAgeSeconds > 0 && nowSeconds - authDate > maxAgeSeconds) return { ok: false, reason: "expired" };

    const pairs = Object.keys(fields)
      .filter((key) => key !== "hash" && key !== "signature")
      .sort()
      .map((key) => `${key}=${fields[key]}`);
    const message = `${botId}:WebAppData\n${pairs.join("\n")}`;

    let valid = false;
    try {
      valid = nacl.sign.detached.verify(
        new TextEncoder().encode(message),
        base64UrlToBytes(signature),
        hexToBytes(publicKeyHex),
      );
    } catch {
      return { ok: false, reason: "signature_error" };
    }
    if (!valid) return { ok: false, reason: "bad_signature" };

    let user;
    try { user = JSON.parse(fields.user || "null"); } catch { return { ok: false, reason: "bad_user" }; }
    const userId = Number(user?.id);
    if (!user || !Number.isSafeInteger(userId) || userId <= 0) return { ok: false, reason: "bad_user" };

    return { ok: true, user, authDate, fields };
  }

  return {
    verifyInitData,
    parseFields,
    PRODUCTION_PUBLIC_KEY,
    TEST_PUBLIC_KEY,
  };
});
