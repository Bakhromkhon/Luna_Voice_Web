# R04 — Telegram authentication and voice-data boundaries

**Status:** R04.3 local release candidate with passwordless vault unlock, storage/budget hardening
and a Cloudflare-compatible deploy config; not deployed to Cloudflare, not tested with real D1/R2
bindings, and not approved for production.
**Date:** 2026-12-07

## Current R03 boundary

The published R03 remains a static GitHub Pages Mini App. Its Telegram `initData` check in browser
JavaScript is only a launch gate, not server-side authentication. The R04.3 source branch wires
the candidate Worker session and optional cloud actions into the Mini App, but GitHub Pages does not
serve that API and no candidate changes have been deployed. Existing published R03 behavior remains
unchanged.

## Proposed same-origin login flow

```text
Telegram Mini App
    │ POST /api/auth/session { init_data } — body only, never URL/log
    ▼
Same-origin Worker
    ├─ verify Telegram Ed25519 signature + expected bot ID
    ├─ enforce auth_date ≤ 5 minutes old (≤ 60 seconds future skew)
    ├─ insert unique signature hash in D1 (replay prevention)
    ├─ issue a random 256-bit opaque session; store only its SHA-256 hash
    └─ Set-Cookie: __Host-luna_session=…; Secure; HttpOnly; SameSite=Strict
             │
             ├─ GET /api/auth/session → server-derived Telegram user ID + CSRF token
             └─ POST /api/auth/logout + exact Origin + X-Luna-CSRF → revoke session
```

## Account sign-in is not vault unlock

The Telegram launch proof supports passwordless **account sign-in**. It is not an encryption key,
and a server session does not unlock or recover this device's local vault. The published R03 still
has no server account.

R04.3 adds a passwordless **local vault unlock** path that is still independent of the server:

1. **Telegram SecureStorage** (Bot API 9.0+) stores the random vault key in the OS Keychain/Keystore.
2. **Device CryptoKey**: a non-extractable AES-GCM `CryptoKey` is stored in IndexedDB and wraps the
   vault key. This is used in Chromium/local tests and on clients without SecureStorage. Telegram ID
   is only the IndexedDB namespace.
3. **Legacy password**: PBKDF2-SHA-256 (210 000) remains a fallback when the WebView cannot persist a
   CryptoKey. After a successful password unlock, the client creates the device wrapper without
   changing the vault key or re-encrypting existing records.
4. **Recovery**: a one-time code (256-bit Crockford base32) derives a PBKDF2 key that wraps the vault
   key. The wrapped blob is stored in Telegram CloudStorage when available and is also shown as a
   downloadable kit. Without the code the blob is useless. The code is never sent to the voice API.
5. **Background lock**: on `visibilitychange=hidden`, the in-memory key and decrypted state are
   dropped; resume re-opens the vault with the device/SecureStorage key. Recording/saving is not
   force-locked, to avoid losing a take; that edge still needs device testing.
6. **Session management**: a visible logout revokes the server session; local data and vault remain.
   Switching Telegram accounts uses a new Mini App launch and a separate `luna-voice-tg-<id>` DB.

`assets/tg-vault.js` contains the key wrapping/recovery primitives; `assets/tg-store.js` persists the
device key; `assets/telegram.js` implements gates, migration, lock and logout. These paths are tested
with Node WebCrypto and Chromium, but not yet in real Telegram iOS/Android/Desktop WebViews.

### WebAuthn PRF — research only, not implemented

WebAuthn's PRF extension could be a second device-bound mechanism, but support depends on the browser,
OS, authenticator and Telegram WebView. It is not used in R04.3. Do not silently downgrade encryption
or upload a key to make sign-in appear passwordless. If device-key persistence fails, the explicit
password fallback is shown.

Email/SMS magic links would add a provider, server-side delivery, and cost, and would still not
unlock the local vault by themselves; they are not selected.

The auth entry is `worker/telegram-auth.mjs`; its schema is `worker/schema.sql`. It uses Telegram's
public-key signature, not `BOT_TOKEN`, and makes no Bot API request. Auth records include a hashed
session token, hashed signed-proof identifier, Telegram numeric user ID, timestamps, and revocation
state. The proof hash is retained long enough to prevent exchanging the same still-fresh launch
proof again. Cloud consent history and object metadata also contain Telegram ID and timestamps.

The cookie is not accepted from request parameters and the worker has no CORS response. Mutating
requests require an exact configured `Origin`, reject cross-site `Sec-Fetch-Site`, and require a
session-bound CSRF token. The session expires after 30 minutes. `GET /api/auth/session` re-derives a
CSRF token so a page reload does not require reusing or replaying Telegram `initData`.

The R04.3 candidate additionally implements:

- versioned consent read/update with an append-only event table;
- encrypted profile/audio upload, list, download, quotas and deletion;
- a per-account lease, operation journal, purge generation, idempotent retries and reconciliation;
- global storage/operation/account/rate limits plus owner-only pilot allowlist;
- passwordless device/SecureStorage unlock with one-time recovery and background lock;
- an encrypted-only manifest (no audio or plaintext transcript);
- bounded cloud STT using a separately consented, explicit per-recording request;
- a Worker Static Assets + D1/R2 deploy config and a local Workerd smoke test.

Every object lookup derives ownership from the server session. The loopback harness is at
`worker/local-server.mjs`; its synthetic identity and Node SQLite/file bucket do not prove real
D1/R2/Workers AI semantics. Details and release gates are in
[`R04_3_RELEASE_CANDIDATE.md`](R04_3_RELEASE_CANDIDATE.md).

## Hosting and origin

The frontend must call the API on the same origin. Keeping the current GitHub Pages page and adding
a separate API hostname would be cross-origin and require CORS; that is deliberately not the
prototype's design. The preferred future shape is a Worker serving the static Mini App and API from
one dedicated origin. Cloudflare documents Workers Static Assets for that full-stack shape.

`voice.lunabar.app` is not currently configured/resolving, and DNS was not changed. Choosing that
origin, serving the app from a Worker, or moving away from GitHub Pages requires owner approval.
Until then, the prototype is not wired into the live Mini App.

## Local encrypted vault, backup, and cloud inference

### Local-only remains default

- Sign-in identifies the Telegram account; it does not unlock or recover the local audio key.
- Do not upload or re-encrypt existing recordings automatically.
- Do not copy the existing SecureStorage item to a server or treat Telegram SecureStorage as
  cross-device key recovery. Its account/device/restore scope still needs real-client testing.
- The existing local consent flags do not authorize any cloud purpose.

### Optional encrypted backup (future, separately approved)

The local candidate encrypts selected objects in the browser **before** upload, uses random object
IDs, and is designed to store ciphertext in R2. It uses the current local-vault key and does not
upload that key. R04.3 implements device-key wrapping, a one-time recovery code/kit and migration of
legacy password configs, but this is not yet a verified cross-device backup: restore, deletion,
account switching and recovery have not passed real Telegram-device tests. Losing both the device
key and the recovery code makes the cloud ciphertext unrecoverable. Do not describe this as verified
end-to-end backup until those tests pass.

The existing supported manual transfer path remains an explicit ZIP export from an unlocked local
vault followed by import into Studio. It moves selected audio in a separate package and does not
copy/migrate the vault key.

R2 object names must not contain profile names, filenames, Telegram IDs, or other direct identifiers.
The server must derive the user's namespace from the authenticated session. Per-object authorization,
quota limits, retention, deletion, and account-erasure semantics must be defined before creating a
bucket or enabling writes.

### Optional cloud speech processing (future, separately approved)

Cloud STT receives voice content outside the device. Client-side encryption cannot remain
end-to-end through inference: the inference service processes WAV in plaintext in its execution
environment. The candidate warns and requires a distinct consent plus a confirmation on every
recording, limits WAV size to 10 MiB and uses a global 600-second/20-request UTC daily limiter.
Current Workers AI documentation says standard Whisper inference is zero-data-retention and that
Customer Content is not used for model training; operational metadata remains, and this does not
cover content deliberately persisted by the app. Do not infer cloud consent from recording, local
synthesis, ZIP import or encrypted-backup consent.

Training is another separate purpose. It stays off unless the speaker explicitly approves the
specific dataset, model, provider, cost ceiling, and retention/deletion plan.

## Consent and recovery UX concept

1. **Sign in:** Telegram launch is exchanged for a server session. Explain that this signs into the
   account but does not restore local audio or keys.
2. **This device:** show the existing local vault separately from any cloud state; allow the user to
   continue without enabling cloud sync.
3. **Encrypted backup (off by default):** state which selected recordings/metadata are copied,
   encryption boundary, storage provider, retention, deletion, and recovery-key consequence.
4. **Cloud processing (off by default):** separate choice for each requested action, explicitly
   saying audio/reference leaves the device and is processed by the named provider.
5. **Training/publication/commercial use:** keep separate, unchecked decisions; never inherit them
   from recording, backup, or processing.
6. **Manage access:** show sessions, revoke current/all sessions, revoke each cloud consent, and
   request deletion of remote ciphertext/metadata.

Suggested key copy: **«Вход через Telegram подтверждает аккаунт. Он не восстанавливает записи и
ключ локального хранилища.»**

Suggested cloud-processing copy: **«Для этой операции аудио и эталон голоса будут переданы
провайдеру и обработаны в облаке. Это отдельное разрешение; локальная обработка останется
доступна.»**

## Security review findings and gates

- **High — replay:** the production R03 verifier accepts launch data up to 24 hours old. The Worker
  prototype uses a five-minute freshness window and unique proof hash in D1. Before release, test
  it against a real D1 binding and concurrent duplicate exchanges; do not rely on a Worker global
  Map or client-only verifier for replay prevention.
- **High — sessions/CSRF/IDOR:** the prototype issues an opaque, random, revocable cookie and binds
  CSRF to the session. There are no protected data endpoints yet. Every future read/write/export/
  delete must derive the account ID from the session and test cross-user isolation.
- **High — consent:** cloud backup, processing, and training are new purposes. Add versioned,
  auditable, independently revocable consent before implementing data transfer.
- **Medium — unlocked vault:** the current Mini App keeps its decryption key and cached data after
  deactivation/backgrounding. Before sensitive multi-user use, implement idle/background lock that
  stops playback and clears object URLs, decrypted state, and audio cache.
- **Medium — SecureStorage scope:** account switching, device migration, and restore semantics are
  unverified. Test Telegram iOS/Android clients; do not assume one native key is safely scoped to
  one Telegram account or portable across devices.
- **Medium — passwordless PRF candidate:** optional WebAuthn PRF support and output are not
  guaranteed by passkey sign-in. Keep password unlock until real Telegram-client and recovery tests
  pass; do not assume synchronized passkeys produce portable PRF output.
- **Medium — import memory:** ZIP decompression is bounded by documented file limits but can still
  use substantial mobile memory. Add compressed-bomb and peak-memory tests before expanding cloud
  import/sync.
- **Medium — origin:** GitHub Pages response headers cannot provide all desired framing protections,
  and the current Mini App origin is shared with sibling project pages on the same host. Test a
  dedicated origin and response headers before storing sensitive cloud state.

## Prototype verification and limitations

Run:

```sh
node --test tests/r04-worker-auth.test.mjs tests/tg-auth.test.js
```

The auth suite uses synthetic Ed25519 keys and a D1-shaped mock. The new local API suite runs
handlers through Node SQLite and a file object store with synthetic identities, WAV and mocked AI.
The browser-client regression checks that a still-valid cookie for a previous Telegram ID is
replaced instead of being reused. Cloud responses are bound to that account ID to reject stale-tab
reads; ciphertext v2 authenticates object type and take ID and checks restored WAV SHA-256. Together
the tests cover session/replay, CSRF/Origin, account mismatch, consent version, IDOR, ciphertext
upload/download, per-account quota, revoke, single/bulk delete, safe export, STT limits and private
local file modes.
The Chromium smoke test checked synthetic sign-in, a password-based vault, loopback `Secure` cookie,
and consent toggle/revoke.

They do **not** prove Cloudflare D1 transaction/concurrency semantics, R2 behavior, production
Telegram public key/session-cookie behavior, real Workers AI, Russian speech quality or a deployed
Worker. No Wrangler config, D1 database, R2 bucket, Worker deployment, production secret, route or
DNS record was created. Cloudflare billing usage remained unavailable (`403 Forbidden`).

Before production, obtain billing/usage and owner approval; add real Worker/D1/R2 integration and
concurrency/failure tests, abuse/rate controls, global R2 cost ceilings, retention and complete
account-erasure semantics; review the production origin and recovery model; complete independent
security review and owner-operated Telegram iOS/Android/Desktop acceptance. The production
`CSRF_HMAC_KEY` has not been generated or stored. See the candidate release gates for the full list.

## References

- [Telegram Mini App data validation](https://core.telegram.org/bots/webapps#validating-data-for-third-party-use)
- [Telegram Mini Apps SecureStorage](https://core.telegram.org/bots/webapps#securestorage)
- [Web Authentication Level 3 — PRF extension](https://www.w3.org/TR/webauthn-3/#prf-extension)
- [MDN — WebAuthn extensions / PRF](https://developer.mozilla.org/en-US/docs/Web/API/Web_Authentication_API/WebAuthn_extensions)
- [Cloudflare Workers Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/)
- [Cloudflare D1 Worker API](https://developers.cloudflare.com/d1/worker-api/d1-database/)
- [Cloudflare Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/)
- [Cloudflare spending limits](https://developers.cloudflare.com/workers/platform/spend-management/)
- [Web repository security review summary](../SECURITY.md)
