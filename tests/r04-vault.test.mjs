import assert from "node:assert/strict";
import { test } from "node:test";
import vaultModule from "../assets/tg-vault.js";

const VAULT = vaultModule?.generateVaultKey ? vaultModule : globalThis.LunaTgVault;

function fakeStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      values.set(key, String(value));
    },
  };
}

test("a device key wraps and unwraps the vault key; another key is rejected", async () => {
  const { key } = await VAULT.generateVaultKey();
  const device = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
  const wrapped = await VAULT.wrapKey(key, device);
  const restored = await VAULT.unwrapKey(wrapped, device);

  const probe = crypto.getRandomValues(new Uint8Array(32));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, restored, probe);
  const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, encrypted);
  assert.deepEqual(new Uint8Array(decrypted), probe);

  const other = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
  await assert.rejects(VAULT.unwrapKey(wrapped, other), { name: "OperationError" });
});

test("recovery material restores only with the matching one-time code", async () => {
  const { key } = await VAULT.generateVaultKey();
  const material = await VAULT.makeRecoveryMaterial(key);
  assert.match(material.code, /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4})+$/);
  assert.equal(material.code.replace(/-/g, "").length >= 52, true);

  const kit = VAULT.encodeRecoveryBlob(material.blob);
  const decoded = VAULT.decodeRecoveryBlob(kit);
  assert.deepEqual(decoded, material.blob);

  const restored = await VAULT.unwrapRecoveryBlob(decoded, material.code);
  const probe = crypto.getRandomValues(new Uint8Array(24));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, restored, probe);
  assert.deepEqual(
    new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, encrypted)),
    probe,
  );

  const compact = material.code.replace(/-/g, "");
  const wrongCode = compact.slice(0, 10) +
    (compact[10] === "0" ? "1" : "0") +
    compact.slice(11);
  await assert.rejects(
    VAULT.unwrapRecoveryBlob(decoded, wrongCode),
    { name: "OperationError" },
  );
});

test("recovery code normalization accepts spaces and easily confused letters", () => {
  const normalized = VAULT.normalizeRecoveryCode("ab cd-efgh ijkl mnop");
  assert.equal(normalized, "ABCDEFGH1JK1MN0P");
  assert.equal(VAULT.formatRecoveryCode("abcd efgh"), "ABCD-EFGH");
  assert.throws(() => VAULT.decodeRecoveryBlob("not-a-kit"), /InvalidCharacterError|SyntaxError/);
});

test("a legacy password config is read as v2 without losing its salt or verifier", () => {
  const storage = fakeStorage({
    "vault-key": JSON.stringify({
      v: 1,
      salt: "c2FsdA",
      iv: "aXY",
      data: "ZGF0YQ",
    }),
  });
  const config = VAULT.readConfig(storage, "vault-key");
  assert.equal(config.v, 2);
  assert.equal(config.primary, "password");
  assert.equal(config.salt, "c2FsdA");
  assert.deepEqual(config.verifier, { iv: "aXY", data: "ZGF0YQ" });

  VAULT.writeConfig(storage, "vault-key", { ...config, device: { iv: "aXY", data: "ZGF0YQ" } });
  const roundTrip = VAULT.readConfig(storage, "vault-key");
  assert.equal(roundTrip.v, 2);
  assert.equal(roundTrip.primary, "password");
  assert.deepEqual(roundTrip.device, { iv: "aXY", data: "ZGF0YQ" });
});
