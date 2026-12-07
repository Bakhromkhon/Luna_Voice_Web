# Tests

No build step or test dependency is required; both test files use Node built-ins.

```sh
node --test tests/*.test.js tests/*.test.mjs
```

The test fixture is synthetic: it is signed with a disposable Ed25519 test key and contains no real Telegram user data. The real Mini App uses bot id `9061426626` and Telegram's production public key; the bot token is never present in the browser.

`r04-worker-auth.test.mjs` uses synthetic keys and an in-memory D1-shaped mock.
`r04-local-api.test.mjs` exercises the Worker handlers through a loopback server backed by Node
SQLite and temporary files, using synthetic identities/audio and a mock Workers AI binding.
`r04-cloud-client.test.mjs` verifies that the browser client replaces, rather than reuses, a valid
server cookie when the currently verified Telegram identity has changed.
Neither test suite runs inside Cloudflare Workers or proves real D1/R2 binding semantics; the
candidate is not deployed.

The R04.2 local browser smoke test uses the local synthetic identity and password-based local vault.
Earlier R03/R04.1 Mini App flows used mocked `Telegram.WebApp` and SecureStorage. See `TESTING.md`
for evidence and real-device limitations.
