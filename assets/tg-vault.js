/* LUNA Voice — passwordless vault key wrapping and recovery material.
 *
 * The Telegram user id is only a storage namespace. A vault key is protected by
 * either Telegram SecureStorage, a non-extractable device CryptoKey, or a
 * one-time recovery code. None of these paths treats the Telegram id as a key.
 */
(function (root, factory) {
  "use strict";
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.LunaTgVault = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const TEXT = new TextEncoder();
  const TEXT_DECODER = new TextDecoder();
  const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  const RECOVERY_VERSION = 1;

  function b64url(bytes) {
    let binary = "";
    const view = new Uint8Array(bytes);
    for (let index = 0; index < view.length; index += 1) {
      binary += String.fromCharCode(view[index]);
    }
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }

  function fromB64url(value) {
    const normalized = String(value).replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  }

  function randomBytes(length = 32) {
    return crypto.getRandomValues(new Uint8Array(length));
  }

  function bytesToBase32(bytes) {
    let bits = 0;
    let value = 0;
    let output = "";
    for (const byte of bytes) {
      value = (value << 8) | byte;
      bits += 8;
      while (bits >= 5) {
        output += ALPHABET[(value >>> (bits - 5)) & 31];
        bits -= 5;
      }
    }
    if (bits > 0) output += ALPHABET[(value << (5 - bits)) & 31];
    return output;
  }

  function base32ToBytes(value) {
    const clean = String(value).toUpperCase().replace(/[^0-9A-Z]/g, "")
      .replace(/[IL]/g, "1").replace(/O/g, "0");
    if (!/^[0-9A-HJKMNP-TV-Z]+$/.test(clean)) throw new Error("invalid_recovery_code");
    let bits = 0;
    let carry = 0;
    const output = [];
    for (const character of clean) {
      const index = ALPHABET.indexOf(character);
      if (index < 0) throw new Error("invalid_recovery_code");
      carry = (carry << 5) | index;
      bits += 5;
      if (bits >= 8) {
        output.push((carry >>> (bits - 8)) & 0xff);
        bits -= 8;
      }
    }
    return new Uint8Array(output);
  }

  function formatRecoveryCode(code) {
    const clean = String(code).toUpperCase().replace(/[^0-9A-Z]/g, "");
    return clean.match(/.{1,4}/g)?.join("-") || "";
  }

  function generateRecoveryCode() {
    return formatRecoveryCode(bytesToBase32(randomBytes(32)));
  }

  function normalizeRecoveryCode(code) {
    return String(code).toUpperCase().replace(/[^0-9A-Z]/g, "")
      .replace(/[IL]/g, "1").replace(/O/g, "0");
  }

  async function importVaultKey(raw) {
    return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, true, [
      "encrypt",
      "decrypt",
    ]);
  }

  async function generateVaultKey() {
    const raw = randomBytes(32);
    return { raw, key: await importVaultKey(raw) };
  }

  async function wrapKey(vaultKey, wrappingKey) {
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", vaultKey));
    const iv = randomBytes(12);
    const data = new Uint8Array(
      await crypto.subtle.encrypt({ name: "AES-GCM", iv }, wrappingKey, raw),
    );
    return { iv: b64url(iv), data: b64url(data) };
  }

  async function unwrapKey(wrapped, wrappingKey) {
    if (!wrapped?.iv || !wrapped?.data) throw new Error("invalid_wrapped_key");
    const raw = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromB64url(wrapped.iv) },
      wrappingKey,
      fromB64url(wrapped.data),
    );
    return importVaultKey(new Uint8Array(raw));
  }

  async function deriveRecoveryKey(code, salt) {
    const material = await crypto.subtle.importKey(
      "raw",
      TEXT.encode(normalizeRecoveryCode(code)),
      "PBKDF2",
      false,
      ["deriveKey"],
    );
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt, iterations: 310000, hash: "SHA-256" },
      material,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
  }

  async function makeRecoveryMaterial(vaultKey, existingCode = null) {
    const code = existingCode || generateRecoveryCode();
    const salt = randomBytes(16);
    const wrappingKey = await deriveRecoveryKey(code, salt);
    const wrapped = await wrapKey(vaultKey, wrappingKey);
    return {
      code,
      blob: {
        v: RECOVERY_VERSION,
        salt: b64url(salt),
        iv: wrapped.iv,
        data: wrapped.data,
      },
    };
  }

  function encodeRecoveryBlob(blob) {
    return b64url(TEXT.encode(JSON.stringify(blob)));
  }

  function decodeRecoveryBlob(value) {
    const parsed = JSON.parse(TEXT_DECODER.decode(fromB64url(value)));
    if (
      parsed?.v !== RECOVERY_VERSION ||
      typeof parsed.salt !== "string" ||
      typeof parsed.iv !== "string" ||
      typeof parsed.data !== "string"
    ) {
      throw new Error("invalid_recovery_kit");
    }
    return parsed;
  }

  async function unwrapRecoveryBlob(blob, code) {
    if (!blob || blob.v !== RECOVERY_VERSION) throw new Error("invalid_recovery_kit");
    const wrappingKey = await deriveRecoveryKey(code, fromB64url(blob.salt));
    return unwrapKey({ iv: blob.iv, data: blob.data }, wrappingKey);
  }

  function readConfig(storage, key) {
    try {
      const value = JSON.parse(storage.getItem(key) || "null");
      if (!value) return null;
      if (value.v === 1 && value.salt && value.iv && value.data) {
        return {
          ...value,
          v: 2,
          primary: "password",
          verifier: { iv: value.iv, data: value.data },
          salt: value.salt,
        };
      }
      if (value.v !== 2) return null;
      return value;
    } catch {
      return null;
    }
  }

  function writeConfig(storage, key, config) {
    storage.setItem(key, JSON.stringify({ ...config, v: 2 }));
  }

  return {
    b64url,
    fromB64url,
    randomBytes,
    generateVaultKey,
    importVaultKey,
    wrapKey,
    unwrapKey,
    deriveRecoveryKey,
    generateRecoveryCode,
    formatRecoveryCode,
    normalizeRecoveryCode,
    makeRecoveryMaterial,
    encodeRecoveryBlob,
    decodeRecoveryBlob,
    unwrapRecoveryBlob,
    readConfig,
    writeConfig,
    RECOVERY_VERSION,
  };
});
