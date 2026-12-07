# Tests

No build step or test dependency is required; both test files use Node built-ins.

```sh
node --test tests/tg-auth.test.js tests/r04-worker-auth.test.mjs
```

The test fixture is synthetic: it is signed with a disposable Ed25519 test key and contains no real Telegram user data. The real Mini App uses bot id `9061426626` and Telegram's production public key; the bot token is never present in the browser.

The R04 Worker test also uses synthetic keys and an in-memory D1-shaped mock. It is not a real Cloudflare Worker/D1 integration test; the prototype is not deployed or connected to the Mini App.

The browser/Mini App flows were checked with Chromium, a mocked `Telegram.WebApp` and a mocked SecureStorage. See `TESTING.md` for the matrix and for the real-device limitation.
