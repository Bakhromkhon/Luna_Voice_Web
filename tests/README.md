# Tests

No build step or test dependency is required for the Telegram auth verifier.

```sh
node tests/tg-auth.test.js
```

The test fixture is synthetic: it is signed with a disposable Ed25519 test key and contains no real Telegram user data. The real Mini App uses bot id `9061426626` and Telegram's production public key; the bot token is never present in the browser.

The browser/Mini App flows were checked with Chromium, a mocked `Telegram.WebApp` and a mocked SecureStorage. See `TESTING.md` for the matrix and for the real-device limitation.
