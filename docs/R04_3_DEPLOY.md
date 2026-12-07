# R04.3 — deploy-конфигурация и approval gate

**Это план, а не разрешение.** Создание D1/R2/Worker, DNS, routes и любые production-изменения
выполняются только после отдельного письменного согласия владельца. По умолчанию ничего не создано.

## 1. Что уже лежит в репозитории

| Файл | Назначение |
|---|---|
| `wrangler.jsonc` | Worker + Static Assets, D1/R2 bindings, fail-closed vars, `STT_ENABLED=false` |
| `worker/index.mjs` | `/api/*` → Worker, остальное → `ASSETS`, security headers |
| `worker/telegram-auth.mjs` | Telegram Ed25519, HttpOnly session, CSRF, origin |
| `worker/cloud-api.mjs` | consent, encrypted profile/audio, lease/journal/reconcile, STT gate |
| `worker/limits.mjs` | lease, quotas, rate limits, pilot allowlist, counters |
| `worker/migrations/0001_auth_cloud.sql` | базовая схема R04.2 |
| `worker/migrations/0002_r043_hardening.sql` | journal, locks, counters, triggers, idempotency |
| `worker/migrations/0003_operation_lease.sql` | lease token на operation journal для fencing |
| `worker/migrations/0004_profile_limit.sql` | профиль до 8 MiB под 200 записей с расшифровками |
| `worker/migrations/0005_user_operation_quota.sql` | per-account дневные/месячные квоты операций |
| `scripts/build-static.mjs` | allowlisted `dist/` без tests/worker/docs/SQLite |
| `scripts/smoke-cloudflare-local.mjs` | local Workerd + D1 + R2 smoke |
| `.dev.vars.example` | локальные placeholder-переменные; реальные секреты не коммитить |

## 2. Предусловия

1. Владелец утвердил origin, pilot allowlist и бюджет (см. `R04_3_BILLING_ACCESS.md`).
2. Есть доступ к Cloudflare account с правом создавать D1/R2/Worker **или** владелец выполняет
   provisioning сам.
3. `npx wrangler --version` — версия, поддерживающая `compatibility_date` из конфига.
4. `node scripts/build-static.mjs` проходит; `dist/` не содержит `tests/`, `worker/`, `docs/`,
   `.sqlite`, `.env`, `*.wav`.

## 3. Локальная Cloudflare-совместимая проверка

```sh
cd "LUNA Voice Web"
node scripts/build-static.mjs
cp .dev.vars.example .dev.vars
# Замените CSRF_HMAC_KEY на: openssl rand -base64 32 | tr '+/' '-_' | tr -d '='
node scripts/make-cloudflare-test-key.mjs /tmp/luna-cf-key.json
# Вставьте TELEGRAM_PUBLIC_KEY_HEX из вывода в .dev.vars
npx wrangler d1 migrations apply luna-voice-r043 --local --persist-to .wrangler/state
npx wrangler dev --local --port 8788 --persist-to .wrangler/state
# в другом терминале:
LUNA_CF_KEY_FILE=/tmp/luna-cf-key.json node scripts/smoke-cloudflare-local.mjs
```

Ожидаемый результат: `Cloudflare-compatible smoke: ... PASS`. Это локальный Workerd + local D1/R2;
он не доказывает production-поведение Cloudflare.

## 4. Provisioning (только после approval)

```sh
# 1. Создать D1
npx wrangler d1 create luna-voice-r043
# Скопировать database_id в wrangler.jsonc (не коммитить чужой id без решения владельца).

# 2. Создать R2 bucket и preview bucket
npx wrangler r2 bucket create luna-voice-r043-audio
npx wrangler r2 bucket create luna-voice-r043-audio-preview

# 3. Применить миграции к remote D1
npx wrangler d1 migrations apply luna-voice-r043 --remote

# 4. Задать секрет CSRF (32 случайных байта, base64url)
CSRF=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')
printf '%s' "$CSRF" | npx wrangler secret put CSRF_HMAC_KEY

# 5. Проверить vars в wrangler.jsonc:
#    APP_ORIGIN=https://<approved-origin>
#    BOT_ID=<bot id>
#    TELEGRAM_PUBLIC_KEY_HEX=<Telegram public key>
#    ВАЖНО: тот же BOT_ID сейчас задан в assets/telegram.js (BOT_ID);
#    при смене бота обновите оба места, иначе клиентская проверка не совпадёт с сервером.
#    CLOUD_ACCESS_MODE=pilot
#    PILOT_ALLOWLIST=<owner telegram id[,second id]>
#    STT_ENABLED=false

# 6. Deploy
npx wrangler deploy
```

`PILOT_ALLOWLIST` пустой или без валидных ID означает fail-closed: cloud API вернёт
`403 pilot_not_allowed`. `STT_ENABLED` должен оставаться `false` до отдельного решения по
провайдеру, качеству русского STT и бюджету. В текущем `wrangler.jsonc` **нет AI binding**;
включать STT можно только после отдельного approval, добавив `ai.binding = "AI"` и проверив
модель/лицензию/стоимость на реальном runtime.

`assets.run_worker_first=true` обязателен: иначе Cloudflare отдаст `telegram.html` напрямую и
применит `_headers` с `frame-ancestors 'none'`, а Mini App не откроется в Telegram Web/Desktop.
Не отключайте его без отдельного теста реального asset routing.

## 5. Post-deploy проверки

```sh
curl -sS -D - https://<approved-origin>/ -o /dev/null | head -20
curl -sS -D - https://<approved-origin>/api/auth/session -o /dev/null | head -20
npx wrangler deployments list
npx wrangler d1 execute luna-voice-r043 --remote --command "SELECT COUNT(*) FROM cloud_accounts;"
npx wrangler r2 bucket list
```

Проверить:

- `Content-Security-Policy`, `X-Frame-Options: DENY` для обычных страниц/API; `/telegram.html`
  использует `frame-ancestors 'self' https://web.telegram.org https://*.telegram.org` и не отправляет
  `X-Frame-Options`, иначе Telegram Web не сможет открыть Mini App;
- `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store`;
- `/api/auth/session` без cookie → `401`, не HTML;
- `__Host-luna_session` имеет `Secure; HttpOnly; SameSite=Strict; Path=/`;
- `Origin`/`Sec-Fetch-Site` проверяются; CORS-заголовков нет;
- D1 migrations применены, R2 bucket доступен только Worker binding;
- логи не содержат cookie, CSRF, initData, Telegram ID в plaintext сверх необходимого.

## 6. Rollback и данные

- Откат кода: `npx wrangler rollback` (или предыдущая версия deployment).
- **Не удалять** D1/R2 при откате: ciphertext и journal нужны для reconciliation.
- Перед удалением ресурсов — отдельный backup/export и письменное решение владельца.
- Если purge прерван, вызвать `POST /api/cloud/reconcile` из UI/Профиля после восстановления Worker.
- R2 object keys новых объектов: `acct/<hash>/<uuid>`; hash не раскрывает Telegram ID. Legacy UUID
  objects остаются индексированными в D1.

## 7. Что этот конфиг не делает

- Не создаёт DNS, custom domain, route или Turnstile.
- Не включает STT, Workers AI, TTS или клонирование.
- Не гарантирует `$0` на всём Cloudflare account.
- Не заменяет независимый аудит или real-device acceptance.
