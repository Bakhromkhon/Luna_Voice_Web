# Vendored browser dependencies

These files are served from this repository so the Mini App can keep
`script-src 'self'` in its CSP and does not depend on a third-party CDN.

| File | Source | License |
|---|---|---|
| `telegram-web-app.js` | https://telegram.org/js/telegram-web-app.js, downloaded 2026-12-06 | Official Telegram Mini Apps SDK; see Telegram documentation |
| `tweetnacl.min.js` | https://unpkg.com/tweetnacl@1.0.3/nacl-fast.min.js | Public domain / Unlicense, see `TWEETNACL_LICENSE.txt` |

`tweetnacl` is used only to verify the Ed25519 `signature` field of Telegram
`initData` in the browser. The bot token is never shipped to the client.
