import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { startLocalServer } from "../worker/local-server.mjs";

const BACKUP_VERSION = "cloud-backup-v1";
const STT_VERSION = "cloud-stt-v1";
const ENCRYPTED_TYPE = "application/vnd.luna.encrypted+octet-stream";

let dataDir;
let app;

function makeWav(seconds = 0.4) {
  const sampleRate = 16_000;
  const channels = 1;
  const bits = 16;
  const frames = Math.floor(sampleRate * seconds);
  const dataBytes = frames * channels * (bits / 8);
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + dataBytes, 4);
  wav.write("WAVE", 8);
  wav.write("fmt ", 12);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(channels, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * channels * (bits / 8), 28);
  wav.writeUInt16LE(channels * (bits / 8), 32);
  wav.writeUInt16LE(bits, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(dataBytes, 40);
  return new Uint8Array(wav);
}

async function encryptPayload(plaintext) {
  const key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt", "decrypt"],
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext));
  const envelope = new Uint8Array(5 + iv.length + encrypted.length);
  envelope.set([0x4c, 0x55, 0x4e, 0x41, 2], 0);
  envelope.set(iv, 5);
  envelope.set(encrypted, 17);
  return { key, envelope };
}

function cookieFrom(response) {
  return response.headers.get("Set-Cookie")?.split(";")[0] || "";
}

async function login(account = 1) {
  const identityResponse = await fetch(`${app.origin}/api/dev/identity?account=${account}`);
  assert.equal(identityResponse.status, 200);
  const identity = await identityResponse.json();
  const response = await fetch(`${app.origin}/api/auth/session`, {
    method: "POST",
    headers: {
      Origin: app.origin,
      "Sec-Fetch-Site": "same-origin",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ init_data: identity.init_data }),
  });
  assert.equal(response.status, 200);
  const session = await response.json();
  return {
    identity,
    session,
    cookie: cookieFrom(response),
  };
}

function headersFor(account, extra = {}) {
  return {
    Origin: app.origin,
    "Sec-Fetch-Site": "same-origin",
    Cookie: account.cookie,
    ...extra,
  };
}

function api(account, path, options = {}) {
  const headers = headersFor(account, options.headers || {});
  if (options.csrf) headers["X-Luna-CSRF"] = account.session.csrf_token;
  return fetch(`${app.origin}${path}`, {
    ...options,
    headers,
  });
}

async function grantConsent(account, purpose, version) {
  return api(account, "/api/cloud/consent", {
    method: "PUT",
    csrf: true,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ purpose, enabled: true, version }),
  });
}

beforeEach(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "luna-r04-api-"));
  app = await startLocalServer({
    dataDir,
    port: 0,
    syntheticIdentity: true,
    logRequests: false,
  });
});

afterEach(async () => {
  if (app) await app.close();
  if (dataDir) await rm(dataDir, { recursive: true, force: true });
  app = null;
  dataDir = null;
});

test("local synthetic identity exchanges for a server session; API stays loopback-only", async () => {
  const account = await login();
  assert.equal(account.session.authenticated, true);
  assert.equal(account.session.user_id, String(account.identity.user.id));
  assert.match(account.session.csrf_token, /^[A-Za-z0-9_-]{43}$/);
  assert.match(account.cookie, /^__Host-luna_session=/);

  const current = await api(account, "/api/auth/session");
  assert.equal(current.status, 200);
  assert.equal((await current.json()).user_id, account.session.user_id);

  const disabledStt = await api(account, "/api/cloud/stt", {
    method: "POST",
    csrf: true,
    headers: { "Content-Type": "audio/wav" },
    body: makeWav(),
  });
  assert.equal(disabledStt.status, 503);
  assert.equal(disabledStt.headers.get("X-Luna-Account-ID"), account.session.user_id);
  assert.equal((await disabledStt.json()).error.code, "stt_unavailable");

  const replay = await fetch(`${app.origin}/api/auth/session`, {
    method: "POST",
    headers: {
      Origin: app.origin,
      "Sec-Fetch-Site": "same-origin",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ init_data: account.identity.init_data }),
  });
  assert.equal(replay.status, 401);

  const secondIdentityResponse = await fetch(`${app.origin}/api/dev/identity?account=2`);
  const secondIdentity = await secondIdentityResponse.json();
  const switched = await fetch(`${app.origin}/api/auth/session`, {
    method: "POST",
    headers: {
      Origin: app.origin,
      "Sec-Fetch-Site": "same-origin",
      Cookie: account.cookie,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ init_data: secondIdentity.init_data }),
  });
  assert.equal(switched.status, 200);
  const switchedSession = await switched.json();
  assert.equal(switchedSession.user_id, String(secondIdentity.user.id));
  const oldSession = await fetch(`${app.origin}/api/auth/session`, {
    headers: { Cookie: account.cookie },
  });
  assert.equal(oldSession.status, 401);
  const newSession = await fetch(`${app.origin}/api/auth/session`, {
    headers: { Cookie: cookieFrom(switched) },
  });
  assert.equal((await newSession.json()).user_id, String(secondIdentity.user.id));

  const page = await fetch(`${app.origin}/telegram.html?local=1`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("Content-Security-Policy"), /frame-ancestors 'none'/);
  assert.equal(page.headers.get("X-Frame-Options"), "DENY");
  assert.equal((await fetch(`${app.origin}/worker/schema.sql`)).status, 404);
  assert.equal((await fetch(`${app.origin}/tests/r04-local-api.test.mjs`)).status, 404);
});

test("ciphertext backup requires its own consent, CSRF, ownership, and stays deletable after revoke", async () => {
  const owner = await login(1);
  const other = await login(2);
  const wav = makeWav();
  const { key, envelope } = await encryptPayload(wav);
  const uploadOptions = {
    method: "POST",
    headers: { "Content-Type": ENCRYPTED_TYPE },
    body: envelope,
  };

  const noConsent = await api(owner, "/api/cloud/audio", { ...uploadOptions, csrf: true });
  assert.equal(noConsent.status, 403);
  assert.equal((await noConsent.json()).error.code, "consent_required");

  const noCsrf = await api(owner, "/api/cloud/consent", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      purpose: "cloud_backup",
      enabled: true,
      version: BACKUP_VERSION,
    }),
  });
  assert.equal(noCsrf.status, 403);

  const wrongOrigin = await api(owner, "/api/cloud/consent", {
    method: "PUT",
    csrf: true,
    headers: {
      Origin: "https://attacker.example",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      purpose: "cloud_backup",
      enabled: true,
      version: BACKUP_VERSION,
    }),
  });
  assert.equal(wrongOrigin.status, 403);

  assert.equal((await grantConsent(owner, "cloud_backup", BACKUP_VERSION)).status, 200);
  const consent = await api(owner, "/api/cloud/consent");
  assert.equal((await consent.json()).consents[0].enabled, true);

  const consentDb = new DatabaseSync(join(dataDir, "local.sqlite"));
  consentDb.prepare(
    "UPDATE cloud_consents SET version = ? WHERE telegram_user_id = ? AND purpose = ?",
  ).run("cloud-backup-v0", owner.session.user_id, "cloud_backup");
  const staleConsentUpload = await api(owner, "/api/cloud/audio", {
    ...uploadOptions,
    csrf: true,
  });
  assert.equal(staleConsentUpload.status, 403);
  assert.equal((await staleConsentUpload.json()).error.code, "consent_required");
  consentDb.prepare(
    "UPDATE cloud_consents SET version = ? WHERE telegram_user_id = ? AND purpose = ?",
  ).run(BACKUP_VERSION, owner.session.user_id, "cloud_backup");
  consentDb.close();

  const profile = await encryptPayload(new TextEncoder().encode(JSON.stringify({
    v: 1,
    entries: [{ note: "synthetic-only" }],
  })));
  const putProfile = await api(owner, "/api/cloud/profile", {
    method: "PUT",
    csrf: true,
    headers: { "Content-Type": ENCRYPTED_TYPE },
    body: profile.envelope,
  });
  assert.equal(putProfile.status, 204);
  const getProfile = await api(owner, "/api/cloud/profile");
  assert.equal(getProfile.status, 200);
  assert.deepEqual(new Uint8Array(await getProfile.arrayBuffer()), profile.envelope);

  const upload = await api(owner, "/api/cloud/audio", { ...uploadOptions, csrf: true });
  assert.equal(upload.status, 201);
  const uploaded = await upload.json();
  assert.equal(uploaded.audio.encrypted, true);
  assert.ok(uploaded.audio.id);
  assert.equal(JSON.stringify(uploaded).includes(owner.session.user_id), false);

  const list = await api(owner, "/api/cloud/audio");
  const library = await list.json();
  assert.equal(library.audio.length, 1);
  assert.equal(library.audio[0].bytes, envelope.byteLength);
  assert.equal(library.quota.objects, 1);
  assert.equal(JSON.stringify(library).includes(owner.session.user_id), false);

  const safeExport = await api(owner, "/api/cloud/export");
  const exportBody = await safeExport.json();
  assert.equal(exportBody.encrypted, true);
  assert.equal(exportBody.plaintext_included, false);
  assert.equal(JSON.stringify(exportBody).includes("synthetic-only"), false);
  assert.equal(JSON.stringify(exportBody).includes(owner.session.user_id), false);

  const download = await api(owner, `/api/cloud/audio/${uploaded.audio.id}`);
  assert.equal(download.status, 200);
  const downloadedEnvelope = new Uint8Array(await download.arrayBuffer());
  assert.deepEqual(downloadedEnvelope, envelope);
  const plainBytes = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: downloadedEnvelope.slice(5, 17) },
    key,
    downloadedEnvelope.slice(17),
  );
  assert.deepEqual(new Uint8Array(plainBytes), wav);

  const otherList = await api(other, "/api/cloud/audio");
  assert.equal((await otherList.json()).audio.length, 0);
  assert.equal((await api(other, `/api/cloud/audio/${uploaded.audio.id}`)).status, 404);
  assert.equal((await api(other, `/api/cloud/audio/${uploaded.audio.id}`, {
    method: "DELETE",
    csrf: true,
  })).status, 404);

  assert.equal((await grantConsent(owner, "cloud_backup", BACKUP_VERSION)).status, 200);
  const revoked = await api(owner, "/api/cloud/consent", {
    method: "PUT",
    csrf: true,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      purpose: "cloud_backup",
      enabled: false,
      version: BACKUP_VERSION,
    }),
  });
  assert.equal(revoked.status, 200);
  assert.equal((await api(owner, `/api/cloud/audio/${uploaded.audio.id}`)).status, 403);
  assert.equal((await api(owner, "/api/cloud/audio")).status, 200);
  assert.equal((await api(owner, `/api/cloud/audio/${uploaded.audio.id}`, {
    method: "DELETE",
    csrf: true,
  })).status, 204);
  assert.equal((await api(owner, "/api/cloud/profile", {
    method: "DELETE",
    csrf: true,
  })).status, 204);

  const finalLibrary = await api(owner, "/api/cloud/audio");
  assert.equal((await finalLibrary.json()).audio.length, 0);
  const objectNames = await readdir(join(dataDir, "objects"));
  assert.deepEqual(objectNames, []);
});

test("cloud STT is separately consented, WAV-bounded, non-persistent, and mock-tested", async () => {
  let calls = 0;
  let observedInput;
  await app.close();
  app = await startLocalServer({
    dataDir,
    port: 0,
    syntheticIdentity: true,
    logRequests: false,
    sttEnabled: true,
    aiBinding: {
      async run(model, input) {
        calls += 1;
        observedInput = { model, input };
        return { text: "Синтетическая тестовая фраза" };
      },
    },
  });

  const account = await login();
  const wav = makeWav();
  const noConsent = await api(account, "/api/cloud/stt", {
    method: "POST",
    csrf: true,
    headers: { "Content-Type": "audio/wav" },
    body: wav,
  });
  assert.equal(noConsent.status, 403);
  assert.equal(calls, 0);

  assert.equal((await grantConsent(account, "cloud_stt", STT_VERSION)).status, 200);
  const consentDb = new DatabaseSync(join(dataDir, "local.sqlite"));
  consentDb.prepare(
    "UPDATE cloud_consents SET version = ? WHERE telegram_user_id = ? AND purpose = ?",
  ).run("cloud-stt-v0", account.session.user_id, "cloud_stt");
  const staleConsent = await api(account, "/api/cloud/stt", {
    method: "POST",
    csrf: true,
    headers: { "Content-Type": "audio/wav" },
    body: wav,
  });
  assert.equal(staleConsent.status, 403);
  assert.equal(calls, 0);
  consentDb.prepare(
    "UPDATE cloud_consents SET version = ? WHERE telegram_user_id = ? AND purpose = ?",
  ).run(STT_VERSION, account.session.user_id, "cloud_stt");
  consentDb.close();

  const invalidAudio = await api(account, "/api/cloud/stt", {
    method: "POST",
    csrf: true,
    headers: { "Content-Type": "audio/wav" },
    body: new Uint8Array([1, 2, 3]),
  });
  assert.equal(invalidAudio.status, 415);
  assert.equal(calls, 0);

  const oversizedAudio = await api(account, "/api/cloud/stt", {
    method: "POST",
    csrf: true,
    headers: { "Content-Type": "audio/wav" },
    body: new Uint8Array(10 * 1024 * 1024 + 1),
  });
  assert.equal(oversizedAudio.status, 413);
  assert.equal((await oversizedAudio.json()).error.code, "body_too_large");
  assert.equal(calls, 0);

  let firstResult;
  for (let index = 0; index < 20; index += 1) {
    const response = await api(account, "/api/cloud/stt", {
      method: "POST",
      csrf: true,
      headers: { "Content-Type": "audio/wav" },
      body: wav,
    });
    assert.equal(response.status, 200);
    if (index === 0) firstResult = await response.json();
  }
  assert.equal(firstResult.text, "Синтетическая тестовая фраза");
  assert.equal(firstResult.confirmed, false);
  assert.equal(firstResult.synthetic, false);
  assert.equal(calls, 20);
  assert.equal(observedInput.model, "@cf/openai/whisper-large-v3-turbo");
  assert.equal(observedInput.input.language, "russian");
  assert.equal(observedInput.input.task, "transcribe");
  assert.deepEqual(
    Buffer.from(observedInput.input.audio, "base64"),
    Buffer.from(wav),
  );
  const overLimit = await api(account, "/api/cloud/stt", {
    method: "POST",
    csrf: true,
    headers: { "Content-Type": "audio/wav" },
    body: wav,
  });
  assert.equal(overLimit.status, 429);
  assert.equal((await overLimit.json()).error.code, "stt_daily_limit");
  assert.equal(calls, 20);
  const library = await api(account, "/api/cloud/audio");
  assert.equal((await library.json()).audio.length, 0);
});

test("per-account byte and object quotas reject writes before storing ciphertext", async () => {
  const byteOwner = await login(1);
  const countOwner = await login(2);
  assert.equal((await grantConsent(byteOwner, "cloud_backup", BACKUP_VERSION)).status, 200);
  assert.equal((await grantConsent(countOwner, "cloud_backup", BACKUP_VERSION)).status, 200);

  const database = new DatabaseSync(join(dataDir, "local.sqlite"));
  const insertAudio = database.prepare(
    "INSERT INTO cloud_audio " +
      "(id, telegram_user_id, object_key, byte_size, sha256, created_at) " +
      "VALUES (?, ?, ?, ?, ?, ?)",
  );
  for (let index = 0; index < 4; index += 1) {
    insertAudio.run(
      crypto.randomUUID(),
      byteOwner.session.user_id,
      crypto.randomUUID(),
      25 * 1024 * 1024,
      "0".repeat(64),
      index,
    );
  }
  for (let index = 0; index < 200; index += 1) {
    insertAudio.run(
      crypto.randomUUID(),
      countOwner.session.user_id,
      crypto.randomUUID(),
      33,
      "0".repeat(64),
      index,
    );
  }
  database.close();

  const { envelope } = await encryptPayload(makeWav());
  for (const owner of [byteOwner, countOwner]) {
    const response = await api(owner, "/api/cloud/audio", {
      method: "POST",
      csrf: true,
      headers: { "Content-Type": ENCRYPTED_TYPE },
      body: envelope,
    });
    assert.equal(response.status, 413);
    assert.equal((await response.json()).error.code, "quota_exceeded");
  }
  assert.deepEqual(await readdir(join(dataDir, "objects")), []);

  const byteQuota = await api(byteOwner, "/api/cloud/quota");
  assert.equal((await byteQuota.json()).quota.bytes, 100 * 1024 * 1024);
  const countQuota = await api(countOwner, "/api/cloud/quota");
  assert.equal((await countQuota.json()).quota.objects, 200);
});

test("bulk deletion removes encrypted profile and audio even after backup consent is revoked", async () => {
  const owner = await login();
  assert.equal((await grantConsent(owner, "cloud_backup", BACKUP_VERSION)).status, 200);
  const { envelope } = await encryptPayload(makeWav());
  const upload = await api(owner, "/api/cloud/audio", {
    method: "POST",
    csrf: true,
    headers: { "Content-Type": ENCRYPTED_TYPE },
    body: envelope,
  });
  assert.equal(upload.status, 201);
  const profile = await encryptPayload(new TextEncoder().encode(JSON.stringify({ v: 1, entries: [] })));
  assert.equal((await api(owner, "/api/cloud/profile", {
    method: "PUT",
    csrf: true,
    headers: { "Content-Type": ENCRYPTED_TYPE },
    body: profile.envelope,
  })).status, 204);

  assert.equal((await api(owner, "/api/cloud/consent", {
    method: "PUT",
    csrf: true,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      purpose: "cloud_backup",
      enabled: false,
      version: BACKUP_VERSION,
    }),
  })).status, 200);

  const deletion = await api(owner, "/api/cloud/library", { method: "DELETE", csrf: true });
  assert.equal(deletion.status, 200);
  assert.equal((await deletion.json()).deleted_objects, 2);
  assert.equal((await api(owner, "/api/cloud/audio")).status, 200);
  assert.equal((await api(owner, "/api/cloud/profile")).status, 403);
  assert.deepEqual(await readdir(join(dataDir, "objects")), []);
});

test("SQLite data and local object files are private and no local data is written into the repo", async () => {
  const account = await login();
  assert.equal((await grantConsent(account, "cloud_backup", BACKUP_VERSION)).status, 200);
  const { envelope } = await encryptPayload(makeWav());
  const response = await api(account, "/api/cloud/audio", {
    method: "POST",
    csrf: true,
    headers: { "Content-Type": ENCRYPTED_TYPE },
    body: envelope,
  });
  assert.equal(response.status, 201);

  const directoryInfo = await stat(dataDir);
  assert.equal(directoryInfo.mode & 0o777, 0o700);
  const dbInfo = await stat(join(dataDir, "local.sqlite"));
  assert.equal(dbInfo.mode & 0o777, 0o600);
  const objectNames = await readdir(join(dataDir, "objects"));
  assert.equal(objectNames.length, 1);
  assert.match(objectNames[0], /^[0-9a-f-]{36}$/i);
  assert.equal(objectNames[0].includes(account.session.user_id), false);
  const objectInfo = await stat(join(dataDir, "objects", objectNames[0]));
  assert.equal(objectInfo.mode & 0o777, 0o600);

  const database = new DatabaseSync(join(dataDir, "local.sqlite"), { readOnly: true });
  const eventCount = database.prepare(
    "SELECT COUNT(*) AS count FROM cloud_consent_events WHERE telegram_user_id = ?",
  ).get(account.session.user_id).count;
  assert.equal(Number(eventCount), 1);
  database.close();
});

test("local harness rejects a data path inside a sibling Git worktree", async (t) => {
  const developerRoot = fileURLToPath(new URL("../..", import.meta.url));
  const siblingRepo = resolve(developerRoot, "LUNA Voice Studio");
  try {
    await stat(join(siblingRepo, ".git"));
  } catch {
    t.skip("sibling Studio repository is not present in this checkout");
    return;
  }
  await assert.rejects(
    startLocalServer({ dataDir: siblingRepo, port: 0, syntheticIdentity: true }),
    /outside all Git worktrees/,
  );
});
