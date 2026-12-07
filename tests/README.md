# Tests

No build step or test dependency is required; the Node suites use built-ins.

```sh
node --test tests/*.test.js tests/*.test.mjs
```

The test fixture is synthetic: it is signed with a disposable Ed25519 test key and contains no real
Telegram user data. The real Mini App uses bot id `9061426626` and Telegram's production public key;
the bot token is never present in the browser.

- `r04-worker-auth.test.mjs` uses synthetic keys and an in-memory D1-shaped mock.
- `r04-local-api.test.mjs` exercises the Worker handlers through a loopback server backed by Node
  SQLite and temporary files. It covers consent/CSRF/ownership, quotas, lease serialization,
  idempotent uploads, D1/R2 failure injection, interrupted purge/reconciliation, global budgets,
  rate limits, pilot allowlist, new-account limits and deep orphan cleanup.
- `r04-cloud-client.test.mjs` verifies account-bound cloud responses, stale-tab rejection,
  idempotent upload headers and account-bound ciphertext AAD.
- `r04-vault.test.mjs` verifies device-key wrapping, recovery code/kit round-trip, wrong-key
  rejection and legacy password-config migration.

`scripts/smoke-cloudflare-local.mjs` is a manual Workerd + local D1/R2 smoke; see
`docs/R04_3_DEPLOY.md`. It is not part of the default Node test command because it needs a running
`wrangler dev`.

Neither the Node suites nor the local Workerd smoke prove production Cloudflare concurrency/limits.
The R04.3 Chromium smoke uses the local synthetic identity and device CryptoKey. See `TESTING.md`
for evidence and real-device limitations.
