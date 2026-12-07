import assert from "node:assert/strict";
import { before, test } from "node:test";
import { handleRequest } from "../worker/telegram-auth.mjs";

const APP_ORIGIN = "https://voice.example.test";
const BOT_ID = "9061426626";
const USER_ID = 987654321;
const NOW = 1_798_742_400_000;

let keyPair;
let publicKeyHex;
let csrfSecret;

function bytesToHex(bytes) {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function bytesToBase64Url(bytes) {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

async function makeInitData({ authDate = Math.floor(NOW / 1000), userId = USER_ID, botId = BOT_ID } = {}) {
  const fields = {
    auth_date: String(authDate),
    query_id: "AAHdF6IQAAAAAN0XohDhrOrc",
    user: JSON.stringify({ id: userId, first_name: "Тест", language_code: "ru" }),
  };
  const checkString = Object.keys(fields)
    .sort()
    .map((key) => `${key}=${fields[key]}`)
    .join("\n");
  const signed = new TextEncoder().encode(`${botId}:WebAppData\n${checkString}`);
  const signature = await crypto.subtle.sign({ name: "Ed25519" }, keyPair.privateKey, signed);
  return `${new URLSearchParams(fields).toString()}&signature=${bytesToBase64Url(signature)}`;
}

function cookieFrom(response) {
  return response.headers.get("Set-Cookie")?.split(";")[0] ?? "";
}

function request(path, { method = "GET", headers = {}, body } = {}) {
  return new Request(`${APP_ORIGIN}${path}`, {
    method,
    headers,
    body,
  });
}

function createDb() {
  const rows = new Map();
  const byProof = new Map();

  function run(sql, values) {
    if (sql.startsWith("DELETE FROM auth_sessions")) {
      const [proofCutoff, expiryCutoff] = values;
      let changes = 0;
      for (const [tokenHash, row] of rows) {
        if (
          row.proof_expires_at <= proofCutoff &&
          (row.revoked_at !== null || row.expires_at <= expiryCutoff)
        ) {
          rows.delete(tokenHash);
          byProof.delete(row.proof_hash);
          changes += 1;
        }
      }
      return { meta: { changes } };
    }

    if (sql.startsWith("INSERT OR IGNORE INTO auth_sessions")) {
      const [token_hash, proof_hash, telegram_user_id, created_at, expires_at, proof_expires_at] = values;
      if (rows.has(token_hash) || byProof.has(proof_hash)) return { meta: { changes: 0 } };
      const row = {
        token_hash,
        proof_hash,
        telegram_user_id,
        created_at,
        expires_at,
        proof_expires_at,
        revoked_at: null,
      };
      rows.set(token_hash, row);
      byProof.set(proof_hash, token_hash);
      return { meta: { changes: 1 } };
    }

    if (sql.startsWith("UPDATE auth_sessions SET revoked_at")) {
      const [revoked_at, token_hash] = values;
      const row = rows.get(token_hash);
      if (!row || row.revoked_at !== null) return { meta: { changes: 0 } };
      row.revoked_at = revoked_at;
      return { meta: { changes: 1 } };
    }

    throw new Error(`Unexpected SQL in test D1: ${sql}`);
  }

  return {
    rows,
    prepare(sql) {
      return {
        bind(...values) {
          return {
            run: async () => run(sql, values),
            first: async () => {
              if (!sql.startsWith("SELECT telegram_user_id, expires_at FROM auth_sessions")) {
                throw new Error(`Unexpected SQL in test D1: ${sql}`);
              }
              const [token_hash, now] = values;
              const row = rows.get(token_hash);
              if (!row || row.revoked_at !== null || row.expires_at <= now) return null;
              return { telegram_user_id: row.telegram_user_id, expires_at: row.expires_at };
            },
          };
        },
      };
    },
  };
}

function makeEnv(db) {
  return {
    APP_ORIGIN,
    BOT_ID,
    TELEGRAM_PUBLIC_KEY_HEX: publicKeyHex,
    CSRF_HMAC_KEY: csrfSecret,
    DB: db,
  };
}

function sameOriginHeaders(extra = {}) {
  return { Origin: APP_ORIGIN, "Sec-Fetch-Site": "same-origin", ...extra };
}

before(async () => {
  keyPair = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  publicKeyHex = bytesToHex(await crypto.subtle.exportKey("raw", keyPair.publicKey));
  csrfSecret = bytesToBase64Url(crypto.getRandomValues(new Uint8Array(32)));
});

test("valid Telegram proof exchanges for a short HttpOnly session without CORS", async () => {
  const db = createDb();
  const initData = await makeInitData();
  const response = await handleRequest(
    request("/api/auth/session", {
      method: "POST",
      headers: sameOriginHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ init_data: initData, user_id: 1 }),
    }),
    makeEnv(db),
    NOW,
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.authenticated, true);
  assert.equal(body.user_id, String(USER_ID));
  assert.match(body.csrf_token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(body.expires_at, Math.floor(NOW / 1000) + 1800);
  assert.match(response.headers.get("Set-Cookie"), /^__Host-luna_session=[A-Za-z0-9_-]{43};/);
  assert.match(response.headers.get("Set-Cookie"), /HttpOnly/);
  assert.match(response.headers.get("Set-Cookie"), /Secure/);
  assert.match(response.headers.get("Set-Cookie"), /SameSite=Strict/);
  assert.doesNotMatch(response.headers.get("Set-Cookie"), /Domain=/);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
  assert.equal(JSON.stringify(body).includes(initData), false);
  assert.equal(db.rows.size, 1);
});

test("the same signed launch proof cannot mint a second session", async () => {
  const db = createDb();
  const initData = await makeInitData();
  const send = () =>
    handleRequest(
      request("/api/auth/session", {
        method: "POST",
        headers: sameOriginHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ init_data: initData }),
      }),
      makeEnv(db),
      NOW,
    );

  assert.equal((await send()).status, 200);
  assert.equal((await send()).status, 401);
  assert.equal(db.rows.size, 1);
});

test("tampered, wrong-bot, duplicate-field, stale, and future proofs are rejected", async () => {
  const db = createDb();
  const valid = await makeInitData();
  const stale = await makeInitData({ authDate: Math.floor(NOW / 1000) - 301 });
  const future = await makeInitData({ authDate: Math.floor(NOW / 1000) + 61 });
  const wrongBot = await makeInitData({ botId: "123456789" });
  const duplicate = `${valid}&auth_date=${Math.floor(NOW / 1000)}`;
  const tampered = valid.replace(/auth_date=\d+/, `auth_date=${Math.floor(NOW / 1000) - 1}`);

  for (const initData of [tampered, stale, future, wrongBot, duplicate]) {
    const response = await handleRequest(
      request("/api/auth/session", {
        method: "POST",
        headers: sameOriginHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ init_data: initData }),
      }),
      makeEnv(db),
      NOW,
    );
    assert.equal(response.status, 401);
  }
  assert.equal(db.rows.size, 0);
});

test("login rejects unexpected or missing Origin and cross-site fetch metadata", async () => {
  const db = createDb();
  const initData = await makeInitData();
  const body = JSON.stringify({ init_data: initData });

  for (const headers of [
    { "Content-Type": "application/json" },
    { Origin: "https://attacker.example", "Content-Type": "application/json" },
    {
      ...sameOriginHeaders({ "Content-Type": "application/json" }),
      "Sec-Fetch-Site": "cross-site",
    },
  ]) {
    const response = await handleRequest(
      request("/api/auth/session", { method: "POST", headers, body }),
      makeEnv(db),
      NOW,
    );
    assert.equal(response.status, 403);
  }
  assert.equal(db.rows.size, 0);
});

test("session lookup derives user identity from D1 and logout enforces Origin plus CSRF", async () => {
  const db = createDb();
  const login = await handleRequest(
    request("/api/auth/session", {
      method: "POST",
      headers: sameOriginHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ init_data: await makeInitData() }),
    }),
    makeEnv(db),
    NOW,
  );
  const loginBody = await login.json();
  const cookie = cookieFrom(login);
  assert.ok(cookie);

  const me = await handleRequest(
    request("/api/auth/session", { headers: { Cookie: cookie } }),
    makeEnv(db),
    NOW,
  );
  const meBody = await me.json();
  assert.equal(me.status, 200);
  assert.equal(meBody.user_id, String(USER_ID));
  assert.equal(meBody.csrf_token, loginBody.csrf_token);

  const noCsrf = await handleRequest(
    request("/api/auth/logout", { method: "POST", headers: sameOriginHeaders({ Cookie: cookie }) }),
    makeEnv(db),
    NOW,
  );
  assert.equal(noCsrf.status, 403);

  const wrongOrigin = await handleRequest(
    request("/api/auth/logout", {
      method: "POST",
      headers: {
        Cookie: cookie,
        Origin: "https://attacker.example",
        "X-Luna-CSRF": loginBody.csrf_token,
      },
    }),
    makeEnv(db),
    NOW,
  );
  assert.equal(wrongOrigin.status, 403);

  const logout = await handleRequest(
    request("/api/auth/logout", {
      method: "POST",
      headers: sameOriginHeaders({ Cookie: cookie, "X-Luna-CSRF": loginBody.csrf_token }),
    }),
    makeEnv(db),
    NOW,
  );
  assert.equal(logout.status, 204);
  assert.match(logout.headers.get("Set-Cookie"), /Max-Age=0/);

  const afterLogout = await handleRequest(
    request("/api/auth/session", { headers: { Cookie: cookie } }),
    makeEnv(db),
    NOW,
  );
  assert.equal(afterLogout.status, 401);
});

test("untrusted, duplicate, and expired cookies do not authorize a session", async () => {
  const db = createDb();
  const login = await handleRequest(
    request("/api/auth/session", {
      method: "POST",
      headers: sameOriginHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ init_data: await makeInitData() }),
    }),
    makeEnv(db),
    NOW,
  );
  const cookie = cookieFrom(login);

  for (const value of [
    "__Host-luna_session=not-a-session",
    `${cookie}; ${cookie}`,
  ]) {
    const response = await handleRequest(
      request("/api/auth/session", { headers: { Cookie: value } }),
      makeEnv(db),
      NOW,
    );
    assert.equal(response.status, 401);
  }

  const expired = await handleRequest(
    request("/api/auth/session", { headers: { Cookie: cookie } }),
    makeEnv(db),
    NOW + 1800 * 1000,
  );
  assert.equal(expired.status, 401);
});

test("oversized login payloads are rejected before JSON parsing", async () => {
  const db = createDb();
  const response = await handleRequest(
    request("/api/auth/session", {
      method: "POST",
      headers: sameOriginHeaders({
        "Content-Type": "application/json",
      }),
      body: JSON.stringify({ init_data: "x".repeat(9000) }),
    }),
    makeEnv(db),
    NOW,
  );
  assert.equal(response.status, 413);
  assert.equal(db.rows.size, 0);
});

test("unconfigured backend fails closed", async () => {
  const response = await handleRequest(request("/api/auth/session"), {}, NOW);
  assert.equal(response.status, 503);
});
