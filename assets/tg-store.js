/* LUNA Voice — encrypted, per-Telegram-user local storage.
 * Telegram user id is used only as a database namespace, never as a key.
 */
(function (root) {
  "use strict";

  const TEXT = new TextEncoder();
  const TEXT_DECODER = new TextDecoder();
  const DB_VERSION = 2;
  const CACHE_LIMIT = 2;

  function b64url(bytes) {
    let binary = "";
    const view = new Uint8Array(bytes);
    for (let i = 0; i < view.length; i += 1) binary += String.fromCharCode(view[i]);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  }

  function fromB64url(value) {
    const normalized = String(value).replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  }

  function randomBytes(length = 32) {
    return crypto.getRandomValues(new Uint8Array(length));
  }

  async function importKeyRaw(raw, extractable = false) {
    return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, extractable, ["encrypt", "decrypt"]);
  }

  async function derivePasswordKey(passphrase, salt) {
    const material = await crypto.subtle.importKey("raw", TEXT.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt, iterations: 210000, hash: "SHA-256" },
      material,
      { name: "AES-GCM", length: 256 },
      true,
      ["encrypt", "decrypt"],
    );
  }

  async function encryptBytes(bytes, key) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes);
    return { iv, data };
  }

  async function decryptBytes(iv, data, key) {
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(iv) }, key, data));
  }

  async function encryptJson(value, key) {
    return encryptBytes(TEXT.encode(JSON.stringify(value)), key);
  }

  async function decryptJson(record, key) {
    const bytes = await decryptBytes(record.iv, record.data, key);
    return JSON.parse(TEXT_DECODER.decode(bytes));
  }

  async function makeVerifier(key) {
    const encrypted = await encryptBytes(TEXT.encode("luna-telegram-vault-v1"), key);
    return { iv: b64url(encrypted.iv), data: b64url(encrypted.data) };
  }

  async function checkVerifier(key, verifier) {
    try {
      const plain = await decryptBytes(fromB64url(verifier.iv), fromB64url(verifier.data), key);
      return TEXT_DECODER.decode(plain) === "luna-telegram-vault-v1";
    } catch {
      return false;
    }
  }

  function openDb(name) {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(name, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("profiles")) db.createObjectStore("profiles", { keyPath: "id" });
        if (!db.objectStoreNames.contains("takes")) {
          const takes = db.createObjectStore("takes", { keyPath: "id" });
          takes.createIndex("createdAt", "createdAt", { unique: false });
        }
        if (!db.objectStoreNames.contains("audio")) db.createObjectStore("audio", { keyPath: "id" });
        if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "key" });
        if (!db.objectStoreNames.contains("vaultKeys")) {
          db.createObjectStore("vaultKeys", { keyPath: "id" });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  function requestToPromise(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  function txMany(db, stores, mode, fn) {
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(stores, mode);
      const handles = Object.fromEntries(stores.map((name) => [name, transaction.objectStore(name)]));
      let result;
      try { result = fn(handles); } catch (error) { reject(error); return; }
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error("Транзакция отменена"));
    });
  }

  function Store(db, key) {
    const audioCache = new Map();

    async function encryptRecord(store, value) {
      const { blob, ...meta } = value;
      if (store === "takes") {
        const enc = await encryptJson(meta, key);
        return { id: value.id, enc: 1, iv: enc.iv, data: enc.data };
      }
      if (store === "profiles") {
        const enc = await encryptJson(value, key);
        return { id: value.id, enc: 1, iv: enc.iv, data: enc.data };
      }
      const enc = await encryptJson(value.value, key);
      return { key: value.key, enc: 1, iv: enc.iv, data: enc.data };
    }

    async function decryptRecord(store, record) {
      if (!record || record.enc !== 1) throw new Error("Незашифрованная запись отклонена");
      if (store === "meta") return { key: record.key, value: await decryptJson(record, key) };
      return { ...(await decryptJson(record, key)), id: record.id };
    }

    async function getAll(store) {
      const rows = await txMany(db, [store], "readonly", (s) => requestToPromise(s[store].getAll()));
      return Promise.all(rows.map((row) => decryptRecord(store, row)));
    }

    async function rawGetAll(store) {
      return txMany(db, [store], "readonly", (s) => requestToPromise(s[store].getAll()));
    }

    async function get(store, id) {
      const row = await txMany(db, [store], "readonly", (s) => requestToPromise(s[store].get(id)));
      return row ? decryptRecord(store, row) : undefined;
    }

    async function put(store, value) {
      const record = await encryptRecord(store, value);
      return txMany(db, [store], "readwrite", (s) => requestToPromise(s[store].put(record)));
    }

    function remove(store, id) {
      return txMany(db, [store], "readwrite", (s) => requestToPromise(s[store].delete(id)));
    }

    function cacheAudio(id, blob) {
      audioCache.set(id, blob);
      while (audioCache.size > CACHE_LIMIT) audioCache.delete(audioCache.keys().next().value);
    }

    async function putTake(take) {
      const { blob, ...meta } = take;
      if (!blob) return put("takes", meta);
      const metaRecord = await encryptRecord("takes", meta);
      const audio = await encryptBytes(await blob.arrayBuffer(), key);
      await txMany(db, ["takes", "audio"], "readwrite", (stores) => {
        stores.takes.put(metaRecord);
        stores.audio.put({ id: take.id, enc: 1, iv: audio.iv, data: audio.data });
      });
      cacheAudio(take.id, blob);
    }

    async function getAudio(id) {
      if (audioCache.has(id)) return audioCache.get(id);
      const row = await txMany(db, ["audio"], "readonly", (s) => requestToPromise(s.audio.get(id)));
      if (!row) return null;
      const bytes = await decryptBytes(row.iv, row.data, key);
      const blob = new Blob([bytes], { type: "audio/wav" });
      cacheAudio(id, blob);
      return blob;
    }

    function deleteTake(id) {
      audioCache.delete(id);
      return txMany(db, ["takes", "audio"], "readwrite", (stores) => {
        stores.takes.delete(id);
        stores.audio.delete(id);
      });
    }

    async function metaGet(name, fallback = null) {
      const row = await get("meta", name);
      return row ? row.value : fallback;
    }

    async function metaSet(name, value) {
      await put("meta", { key: name, value });
    }

    async function hasEncryptedRows() {
      for (const store of ["profiles", "takes", "audio", "meta"]) {
        const rows = await rawGetAll(store);
        if (rows.some((row) => row.enc === 1)) return true;
      }
      return false;
    }

    function clearAudioCache() { audioCache.clear(); }

    async function clearAll() {
      audioCache.clear();
      for (const store of ["profiles", "takes", "audio", "meta"]) {
        await txMany(db, [store], "readwrite", (s) => s[store].clear());
      }
    }

    return {
      db,
      key,
      getAll,
      get,
      put,
      remove,
      putTake,
      getAudio,
      deleteTake,
      metaGet,
      metaSet,
      hasEncryptedRows,
      clearAll,
      clearAudioCache,
    };
  }

  async function hasEncryptedRows(db) {
    for (const store of ["profiles", "takes", "audio", "meta"]) {
      const rows = await txMany(db, [store], "readonly", (s) => requestToPromise(s[store].getAll()));
      if (rows.some((row) => row.enc === 1)) return true;
    }
    return false;
  }

  async function getDeviceKey(db) {
    try {
      const row = await txMany(
        db,
        ["vaultKeys"],
        "readonly",
        (s) => requestToPromise(s.vaultKeys.get("device-key")),
      );
      return row?.key || null;
    } catch {
      return null;
    }
  }

  async function putDeviceKey(db, key) {
    await txMany(
      db,
      ["vaultKeys"],
      "readwrite",
      (s) => requestToPromise(s.vaultKeys.put({ id: "device-key", key })),
    );
  }

  async function deleteDeviceKey(db) {
    await txMany(db, ["vaultKeys"], "readwrite", (s) => s.vaultKeys.delete("device-key"));
  }

  root.LunaTgStore = {
    hasEncryptedRows,
    openDb,
    importKeyRaw,
    derivePasswordKey,
    randomBytes,
    b64url,
    fromB64url,
    makeVerifier,
    checkVerifier,
    getDeviceKey,
    putDeviceKey,
    deleteDeviceKey,
    Store,
    DB_VERSION,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
