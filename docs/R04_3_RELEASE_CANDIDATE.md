# R04.3 — release candidate: hardening, budget guard и passwordless

**Состояние:** локальный release candidate; **не production и не публичный релиз**.
**База:** R04.2 Web `f4d4ab2`, Studio `05ba40f`.
**Дата проверки:** 2026-12-07.
**Данные проверки:** только синтетические Telegram-идентичности, синтетический WAV и тестовые ключи.
**Облачные ресурсы:** не создавались; DNS, BotFather, Telegram Desktop/Web и production R03 не менялись.

## 1. Что реализовано в R04.3

> P1-исправления реализованы и покрыты локальными тестами. Formal closure — только после
> независимого review и, для production, после проверки на реальном Cloudflare/устройствах.

### P1 — storage consistency

- **Один writer на аккаунт.** `cloud_account_locks` выдаёт lease через атомарный D1 upsert; параллельная
  загрузка/удаление получает `409 account_busy`, клиент повторяет операцию. Lease истекает, поэтому
  смерть Worker не блокирует аккаунт навсегда. Commit дополнительно проверяет lease token/expiry и
  состояние journal: writer с истёкшим lease не может записать объект после нового purge/writer.
- **Поколение удаления.** Bulk delete пишет snapshot purge items до перевода аккаунта в `purging`;
  upload/commit проверяет generation и согласие в той же D1-транзакции. Final deletes ограничены
  purge items и generation, поэтому запись, начатая до/после удаления, не воскресает и не теряется
  чужим stale purge.
- **Журнал операций.** `cloud_operations` хранит upload, profile_put, delete_object и purge со
  случайным object key, row id, generation и состоянием. При сбое между R2 и D1 объект не теряется
  из виду.
- **Идемпотентность.** `Idempotency-Key` (для аудио — UUID записи) и уникальный индекс не создают
  второй объект при повторе. Если прошлая попытка упала, stale journal очищается и повтор разрешён.
- **Reconciliation.** `POST /api/cloud/reconcile` доводит прерванный purge, удаляет orphan objects,
  завершает незавершённые операции, чистит старые journal/rate-limit строки. `?deep=1` дополнительно
  сверяет R2 prefix аккаунта с D1.
- **Безопасная очистка.** Object keys имеют вид `acct/<hash-account>/<uuid>`; префикс не раскрывает
  Telegram ID. Deep sweep удаляет только неиндексированные объекты старше часа, не входящие в journal.
  Legacy bare-UUID objects R04.2 остаются в D1; если такой объект когда-то остался неиндексированным,
  для него нужен отдельный admin-аудит R2 (deep sweep видит только новый prefix).
- **Профиль.** Запись профиля идёт в новый object key; старый ключ удаляется после успешного commit и
  остаётся в journal, если удаление не удалось. Это убирает перезапись старого объекта до D1 commit.
- **Отзыв согласия во время операции.** Commit upload/profile проверяет актуальный consent version;
  при отзыве объект удаляется, ответ — `409 reconcile_required`.
- **Частичный сбой.** Локальные тесты с инъекцией отказа R2 put, R2 delete и D1 batch проверяют
  восстановление; прерванный bulk delete блокирует новые записи до reconcile.

### P1 — budget guard и abuse protection

- **Глобальные лимиты приложения:** storage bytes, audio objects, daily/monthly operations, daily/monthly
  new accounts, per-account daily/monthly operations, per-account RPM, global RPM. D1-триггеры
  дополнительно ограничивают aggregate storage и objects на уровне базы.
- **Атомарное резервирование:** D1 conditional upsert для счётчиков; при исчерпании — `429`/`413` до
  записи объекта. Дневные и месячные лимиты не сбрасываются при рестарте. Удаление, отзыв consent и
  reconcile не блокируются operation quota (они остаются под rate limit), чтобы пользователь всегда
  мог отозвать разрешение, удалить данные и восстановиться.
- **Pilot allowlist:** `CLOUD_ACCESS_MODE=pilot` + `PILOT_ALLOWLIST`; по умолчанию режим fail-closed.
  `open` используется только для локального синтетического harness.
- **Ограничение новых аккаунтов:** счётчики новых аккаунтов за день/месяц; отказ — `429 account_limit`.
- **Ограничение параллельных операций:** per-account lease; rate limit; лимит STT на аккаунт и глобально.
- **STT выключен по умолчанию:** `STT_ENABLED=false`; при включении — отдельное consent, WAV-проверки,
  user/global дневные лимиты.
- **Честная граница:** application quotas **не являются** гарантией нулевого счёта Cloudflare. Они
  ограничивают только этот сервис и не отменяют shared allowances, другие продукты или billing.

### Passwordless

- **Обычное открытие Mini App не спрашивает пароль.** Vault key оборачивается non-extractable
  `CryptoKey`, который хранится в IndexedDB устройства. Telegram ID — только namespace, не ключ.
- **SecureStorage** остаётся основным путём для поддерживаемых клиентов Telegram 9.0+.
- **Fallback для остальных клиентов:** device-bound CryptoKey; если WebView не умеет хранить CryptoKey,
  остаётся явный парольный fallback, а не небезопасный автозапуск по Telegram ID.
- **Восстановление:** одноразовый код + recovery blob (vault key, обёрнутый PBKDF2-ключом от кода).
  Blob хранится в Telegram CloudStorage (если доступен) и/или показывается как файл-набор. Код
  показывается один раз; в Профиле можно выпустить новый.
- **Миграция:** старый `v1` password config читается как v2; после успешного ввода пароля создаётся
  device wrapper и recovery kit. Существующий ключ и записи не перешифровываются и не удаляются.
- **Блокировка в фоне:** `visibilitychange=hidden` убирает ключ и расшифрованные данные из памяти,
  показывает lock screen; возврат автоматически открывает device/SecureStorage key. Экран с
  recovery-кодом при уходе в фон скрывается, чтобы код не остался на экране. Запись во время
  фонового перехода не блокируется принудительно, чтобы не потерять take.
- **Сессии:** серверная сессия 30 минут, HttpOnly `__Host` cookie, CSRF; в Профиле есть logout.
  Смена Telegram-аккаунта — через повторное открытие Mini App; локальная БД и ключ разделены по ID.
- **Stale tabs:** ответы cloud API привязаны к Telegram ID; вкладка с чужим ответом очищает сессию.

### Cloudflare deploy-конфигурация

- `wrangler.jsonc`: Worker Static Assets + API на одном origin, `run_worker_first=true` (иначе
  asset-first обойдёт Telegram headers), `html_handling=none`, D1/R2 bindings, `STT_ENABLED=false`,
  fail-closed placeholder origin/bot id.
- `worker/index.mjs`: `/api/*` → Worker, остальное → `ASSETS`; CSP, `X-Frame-Options: DENY` для
  обычных страниц/API; `/telegram.html` разрешает только Telegram frame-ancestors, иначе Telegram Web
  не откроет Mini App. `Permissions-Policy`, nosniff, no-referrer.
- `worker/migrations/0001_auth_cloud.sql`, `0002_r043_hardening.sql`, `0003_operation_lease.sql`,
  `0004_profile_limit.sql`, `0005_user_operation_quota.sql`: схема, journal, locks, lease fencing,
  counters, triggers, idempotency, профиль до 8 MiB, per-account operation quotas.
- `scripts/build-static.mjs`: allowlisted `dist/` без tests/worker/docs/SQLite.
- `scripts/smoke-cloudflare-local.mjs`: реальный local Workerd + D1 + R2 smoke.

## 2. Доказательства

| Проверка | Команда/среда | Результат |
|---|---|---|
| Web unit/integration | `node --test tests/*.test.js tests/*.test.mjs` | **45 passed** |
| Storage races/faults | `tests/r04-local-api.test.mjs` | lease, idempotency, D1/R2 failure, interrupted purge, consent race, deep sweep |
| Vault crypto | `tests/r04-vault.test.mjs` | wrap/unwrap, wrong device key, recovery code, kit, legacy config |
| Passwordless UI | Chromium + local API | new vault without password, reload auto-unlock, recovery sheet, logout, background lock/unlock |
| Cloudflare-compatible | `wrangler dev --local` + Workerd + D1 + R2 | sign-in, consent, encrypted upload/download, idempotent retry, reconcile, purge, logout — PASS |
| Header routing | local Workerd, `run_worker_first=true`, `html_handling=none` | `/telegram.html` 200 без `X-Frame-Options`, `frame-ancestors` только Telegram; `/` и API — `DENY` |
| Studio regression | `PYTHONPATH=src python3 -m unittest discover -s tests -v` | **36 passed** |
| Real Cloudflare/DNS/deploy | not performed | ⛔ owner approval + billing access required |
| Real Telegram device/cookie/SecureStorage | not performed | ⏳ owner acceptance required |

Последний локальный Chromium smoke использовал синтетический аккаунт и device CryptoKey; реальный
голос не записывался. Cloudflare smoke использовал сгенерированную тестовую Ed25519-пару; её приватный
ключ хранился вне репозитория и не коммитился.

## 3. Независимое review и исправления

Проведён независимый read-only code review (не формальный аудит). Первый проход нашёл, среди
прочего, обход Worker при asset-first routing, неатомарный purge snapshot, удаление живого старого
профиля при reconcile, отсутствие per-account operation budget, проблему с размером profile index и
ряд edge cases. После исправлений выполнены повторные проходы и регрессионные тесты.

| Finding | Статус после исправления |
|---|---|
| P0: asset-first отдаёт `telegram.html` с `frame-ancestors 'none'` | исправлено: `run_worker_first: true`, path-specific `_headers`, Worker header test |
| P1: purge snapshot неатомарен и может оставить R2 ciphertext | исправлено: items/operation пишутся до `purging`; final deletes условны по purge items/generation; fault test |
| P1: stale purge finalizer удаляет новые строки | исправлено: deletes ограничены purge items, state update — `purge_id + generation` |
| P1: reconcile после failed profile PUT удаляет живой старый object | исправлено: old key удаляется только если новый profile row жив; тест с предыдущим профилем |
| P1: operation quota блокирует revoke/delete/reconcile и глобально исчерпываема | исправлено: DELETE/consent/reconcile освобождены, добавлены per-account daily/monthly quotas |
| P2: profile index может превысить 1 MiB | исправлено: лимит 8 MiB + migration 0004 + тест 2 MiB |
| P2: idempotency key не привязан к ciphertext | исправлено: `X-Luna-Content-SHA256`, 409 при конфликте |
| P2: failed operations ретраятся вечно | исправлено: upload/profile terminal `aborted`, cleanup по `created_at` |
| P2: deep reconcile не листает R2 | исправлено: cursor loop до 10 страниц |
| P2: blocked/de-allowlisted аккаунт не может стереть данные | исправлено: erasure/consent/reconcile разрешены, остальные cloud routes — 403 |
| P2: локальное удаление сообщает успех при blocked IndexedDB | исправлено: `onblocked` = ошибка, config/keys не удаляются до успеха |
| P2: cloud STT оставляет accepted status | исправлено: accepted → draft, требуется подтверждение |
| P2: invalid limit env silently falls back | исправлено: parseLimits fail-closed |
| P2: upload body читается под lease | исправлено: body читается до lease; lease 300 s + fencing token |
| P2: bulk erase не включал journaled object keys | исправлено: purge snapshot включает pending/failed operation keys; тест |
| P2: profile body читается под lease | исправлено: profile body читается/валидируется до lease |
| P2: данные без `cloud_accounts` row нельзя стереть в pilot | исправлено: erasure path создаёт минимальную запись только при наличии cloud audio/profile; тест |

**Статус prior P1:** storage consistency закрыт для локального candidate (lease/journal/generation/
snapshot/finalizer + fault-injection tests); production D1/R2 concurrency остаётся gate. Cost/abuse
закрыт на уровне application controls (global + per-account quotas, triggers, rate limits), но
billing/egress ceiling и реальные Cloudflare usage остаются owner gate. Это не заявление о
формальном аудите.

Остаются **production gates**, а не скрытые P1:
- реальные D1 concurrent upserts/batch semantics, R2 list/delete behavior и deployed headers;- Telegram Web/Desktop iframe cookies (`SameSite=Strict` может не отправляться в third-party iframe) и
  SecureStorage/CloudStorage scope на iOS/Android/Desktop;
- global configured cap ниже 1 GiB неатомарен между аккаунтами; hard trigger 1 GiB является
  фактическим пределом;
- account-creation race и новые-account counters;
- retention/erasure policy: consent events ограничены 1000 последними на пользователя, но формальная
  policy, полное удаление аккаунта и audit trail ещё не утверждены; billing/egress ceiling открыт;
- recovery rotation UX: старый код становится недействительным после выпуска нового, даже если
  пользователь ещё не сохранил новый; нужен двухшаговый confirm или старый blob до подтверждения;
- SecureStorage scope/namespacing на реальных Telegram-аккаунтах не проверен; device/config namespace
  уже per-user, но SecureStorage item требует real-device проверки;
- background lock во время recording/busy имеет осознанный компромисс, чтобы не потерять take;
- GET downloads не учитываются отдельным egress budget; application quotas не гарантируют `$0`.

## 4. Что остаётся до реального запуска

1. **Billing/usage владельца.** Нужен доступ на чтение к Billing, Workers, Workers AI, D1 и R2, а также
   письменный месячный/переменный budget ceiling. Инструкция:
   [R04_3_BILLING_ACCESS.md](R04_3_BILLING_ACCESS.md).
2. **Owner approval gate.** Создание D1/R2/Worker, origin, DNS и любые production изменения — только
   после отдельного письменного согласия. Пошаговый план:
   [R04_3_DEPLOY.md](R04_3_DEPLOY.md).
3. **Real Cloudflare concurrency.** Локальный Workerd не доказывает поведение D1 при конкурентных
   запросах из нескольких изолятов, R2 eventual consistency и реальные лимиты. Нужны race/failure
   tests на отдельном approval-gated стенде.
4. **Real Telegram acceptance.** iOS/Android/Desktop: SecureStorage, device CryptoKey, recovery kit,
   cookies, background lock, account switch, microphone. Агент не открывает Telegram Desktop/Web и
   BotFather.
5. **Retention/erasure.** Политика хранения consent/session/operation journal, полное удаление аккаунта
   и подтверждение удаления R2/D1 ещё не утверждены.
6. **Independent review remediation.** Повторное read-only review должно подтвердить P1; это не
   формальный аудит. Остаточные findings фиксируются ниже после ревью.
7. **Off-Mac voice engine.** Публичное приложение не должно зависеть от MacBook. Исследование и
   провайдеры: [Studio R04_3_OFF_MAC_VOICE.md](https://github.com/Bakhromkh/Luna_VoiceStudio/blob/feat/r04-voice-engine/research/OFF_MAC_VOICE_ENGINE_R04_3.md).

## 5. Действия владельца

- Разрешить read-only доступ к billing/usage или прислать скриншоты/CSV разделов Billing, Workers,
  Workers AI, D1 и R2. Не повторять API-запросы при `403`.
- Утвердить pilot allowlist (свой Telegram ID), origin и бюджет.
- После отдельного «да» на provisioning выполнить шаги из deploy-документа; до этого не создавать
  ресурсы.
- Пройти реальную приёмку на своих Telegram-устройствах и сохранить recovery-код в надёжном месте.
- Решить, нужен ли платный GPU для TTS. Без согласованного бюджета публичный TTS остаётся выключенным.

## 6. Ограничения

- R03 production не менялся; R04.3 не развёрнут.
- Cloud STT не включался; Workers AI в тестах — mock. Реальный звук провайдеру не передавался.
- Application quotas не гарантируют `$0` на всём аккаунте Cloudflare.
- Passwordless не отменяет компрометацию устройства/браузера: активный same-origin скрипт, вредоносное
  расширение или кейлоггер остаются в модели угроз. Recovery-код и набор — чувствительные секреты.
- Это не formal security audit и не гарантия отсутствия уязвимостей.
