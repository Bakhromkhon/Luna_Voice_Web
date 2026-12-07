import assert from "node:assert/strict";
import { test } from "node:test";
import "../assets/tg-cloud.js";

const originalFetch = globalThis.fetch;
const CLOUD = globalThis.LunaCloudApi;

test("a server cookie for another Telegram account is replaced, never reused", async () => {
  const calls = [];
  globalThis.fetch = async (path, options = {}) => {
    calls.push({ path, options });
    if (!options.method) {
      return Response.json({
        authenticated: true,
        user_id: "42424241",
        csrf_token: "old-account-token",
        expires_at: 1_900_000_000,
      });
    }
    assert.equal(options.method, "POST");
    assert.deepEqual(JSON.parse(options.body), { init_data: "signed-proof-for-account-2" });
    return Response.json({
      authenticated: true,
      user_id: "42424242",
      csrf_token: "new-account-token",
      expires_at: 1_900_000_000,
    });
  };

  try {
    const result = await CLOUD.signIn("signed-proof-for-account-2", 42424242);
    assert.equal(calls.length, 2);
    assert.equal(result.status, "connected");
    assert.equal(result.account.userId, "42424242");
    assert.equal(CLOUD.session().userId, "42424242");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a matching server session is reused without minting another session", async () => {
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json({
      authenticated: true,
      user_id: "42424241",
      csrf_token: "matching-account-token",
      expires_at: 1_900_000_000,
    });
  };

  try {
    const result = await CLOUD.signIn("unused-proof", "42424241");
    assert.equal(calls, 1);
    assert.equal(result.status, "connected");
    assert.equal(result.account.userId, "42424241");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a stale tab rejects cloud reads after another tab switches the shared cookie", async () => {
  let sessionEstablished = false;
  globalThis.fetch = async (path) => {
    if (path === "/api/auth/session") {
      sessionEstablished = true;
      return Response.json({
        authenticated: true,
        user_id: "42424241",
        csrf_token: "account-a-token",
        expires_at: 1_900_000_000,
      });
    }
    assert.equal(sessionEstablished, true);
    return Response.json(
      { audio: [{ id: "metadata-owned-by-account-b" }] },
      { headers: { "X-Luna-Account-ID": "42424242" } },
    );
  };

  try {
    await CLOUD.signIn("proof-for-account-a", "42424241");
    await assert.rejects(CLOUD.listAudio(), (error) => error.code === "account_mismatch");
    assert.equal(CLOUD.session(), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("cloud ciphertext authentication binds audio/profile to type, account, and take identity", async () => {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
  const plaintext = new TextEncoder().encode("synthetic-audio-payload");
  const accountId = "42424241";
  const takeId = "11111111-1111-4111-8111-111111111111";
  let audioEnvelope;
  let profileEnvelope;
  globalThis.fetch = async (path, options = {}) => {
    if (path === "/api/auth/session") {
      return Response.json({
        authenticated: true,
        user_id: accountId,
        csrf_token: "account-a-token",
        expires_at: 1_900_000_000,
      });
    }
    if (path === "/api/cloud/audio" && options.method === "POST") {
      audioEnvelope = new Uint8Array(options.body);
      assert.match(options.headers["X-Luna-Content-SHA256"], /^[0-9a-f]{64}$/);
      assert.equal(options.headers["Idempotency-Key"], takeId);
      return Response.json(
        { audio: { id: "33333333-3333-4333-8333-333333333333" } },
        { status: 201, headers: { "X-Luna-Account-ID": accountId } },
      );
    }
    if (path === "/api/cloud/audio/33333333-3333-4333-8333-333333333333") {
      return new Response(audioEnvelope, {
        headers: { "X-Luna-Account-ID": accountId },
      });
    }
    if (path === "/api/cloud/profile" && options.method === "PUT") {
      profileEnvelope = new Uint8Array(options.body);
      return new Response(null, {
        status: 204,
        headers: { "X-Luna-Account-ID": accountId },
      });
    }
    if (path === "/api/cloud/profile") {
      return new Response(profileEnvelope, {
        headers: { "X-Luna-Account-ID": accountId },
      });
    }
    throw new Error(`unexpected request: ${path}`);
  };

  try {
    await CLOUD.signIn("synthetic-proof", accountId);
    await CLOUD.putAudio(plaintext, key, takeId, accountId);
    assert.deepEqual(
      await CLOUD.getAudio("33333333-3333-4333-8333-333333333333", key, takeId, accountId),
      plaintext,
    );
    await assert.rejects(
      CLOUD.getAudio(
        "33333333-3333-4333-8333-333333333333",
        key,
        "22222222-2222-4222-8222-222222222222",
        accountId,
      ),
      { name: "OperationError" },
    );
    await assert.rejects(
      CLOUD.getAudio(
        "33333333-3333-4333-8333-333333333333",
        key,
        takeId,
        "42424242",
      ),
      { name: "OperationError" },
    );

    await CLOUD.putProfile({ v: 1, entries: [] }, key, accountId);
    assert.deepEqual(await CLOUD.getProfile(key, accountId), { v: 1, entries: [] });
    await assert.rejects(CLOUD.getProfile(key, "42424242"), { name: "OperationError" });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
