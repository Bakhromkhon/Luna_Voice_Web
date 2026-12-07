# R04 — Telegram authentication and voice-data boundaries

**Status:** local Worker prototype and proposed data flow; not integrated with the Mini App, deployed,
or approved for production.
**Date:** 2026-12-07

## Current R03 boundary

R03 remains a static GitHub Pages Mini App. Telegram `initData` is checked in browser JavaScript as
a launch gate; this is not server-side authentication. The local browser vault remains encrypted
with its existing device/password key. There is no account service, cloud audio API, or automatic
sync. Existing R03 deployment and behavior are unchanged.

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

The current prototype is `worker/telegram-auth.mjs`; its D1 table is
`worker/schema.sql`. It uses Telegram's public-key signature, not `BOT_TOKEN`. No Bot API request is
made. The only persisted information is a hashed session token, hashed signed-proof identifier,
Telegram numeric user ID, timestamps, and revocation state. The proof hash is retained long enough
to prevent exchanging the same still-fresh launch proof again.

The cookie is not accepted from request parameters and the worker has no CORS response. Mutating
requests require an exact configured `Origin`, reject cross-site `Sec-Fetch-Site`, and require a
session-bound CSRF token. The session expires after 30 minutes. `GET /api/auth/session` re-derives a
CSRF token so a page reload does not require reusing or replaying Telegram `initData`.

The Worker currently implements only login, session lookup, and logout. It has **no voice, profile,
audio, backup, or consent API**. Any future data endpoint must authorize every object against the
user ID from the session, not a user ID supplied by the browser.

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

If cross-device backup is approved, encrypt each selected object in the browser **before** upload,
use random object IDs, and store ciphertext only in R2. Keep the encryption/recovery key outside
the server account database. The user must explicitly choose a recovery mechanism (for example,
an offline recovery key); loss of that key must be explained as unrecoverable. Do not claim
end-to-end encryption until backup, restore, deletion, and key rotation have been exercised on
real devices.

R2 object names must not contain profile names, filenames, Telegram IDs, or other direct identifiers.
The server must derive the user's namespace from the authenticated session. Per-object authorization,
quota limits, retention, deletion, and account-erasure semantics must be defined before creating a
bucket or enabling writes.

### Optional cloud speech processing (future, separately approved)

Cloud STT or synthesis receives voice content outside the device. Client-side encryption cannot
remain end-to-end through inference: the inference service must be able to process the audio or
reference in plaintext in its execution environment. Describe this plainly in the consent screen,
limit retention, and do not infer consent from recording, local synthesis, ZIP import, or cloud
backup consent.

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

The new Worker tests use synthetic Ed25519 keys and an in-memory D1-shaped mock. They cover valid
exchange, replay, tampering, wrong bot, duplicate fields, stale/future proof, origin rejection,
cookie attributes, logout/CSRF, expiry, request-size limits, and fail-closed configuration. They do
not prove Cloudflare D1 transaction/concurrency semantics, the production Telegram public key, the
Telegram client cookie behavior, or a deployed Worker. No Wrangler config, D1 database, Worker,
secret, route, or DNS record was created.

Before production, add real Worker/D1 integration tests, concurrent replay tests, rate limiting,
retention/cleanup validation, migration/recovery tests, UI integration, and owner-operated Telegram
iOS/Android acceptance. The production secret `CSRF_HMAC_KEY` has not been generated or stored.

## References

- [Telegram Mini App data validation](https://core.telegram.org/bots/webapps#validating-data-for-third-party-use)
- [Cloudflare Workers Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/)
- [Cloudflare D1 Worker API](https://developers.cloudflare.com/d1/worker-api/d1-database/)
- [Cloudflare Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/)
- [Cloudflare spending limits](https://developers.cloudflare.com/workers/platform/spend-management/)
- [Web repository security review summary](../SECURITY.md)
