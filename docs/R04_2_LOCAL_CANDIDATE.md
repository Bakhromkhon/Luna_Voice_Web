# R04.2 — локальный кандидат и ворота выпуска

> **Обновление R04.3:** этот документ описывает состояние R04.2. Актуальный hardening,
> passwordless, budget guard и deploy-конфигурация — в
> [R04_3_RELEASE_CANDIDATE.md](R04_3_RELEASE_CANDIDATE.md).

**Состояние:** функциональный локальный кандидат; не production и не публичный релиз.
**Дата проверки:** 2026-12-07
**Данные проверки:** только синтетические идентичности и WAV; реальный голос не отправлялся.

## Что реализовано

- Серверная Telegram Ed25519-проверка, одноразовый proof, короткая HttpOnly-сессия, CSRF и
  same-origin проверки.
- Cloud API для версионных независимых разрешений, зашифрованного профиля и аудио, владения
  объектами, per-account quotas, списка/выгрузки безопасного манифеста и удаления.
- Browser client: AES-256-GCM до отправки; ключ локального vault не передаётся.
- Cloud ciphertext v2 привязан AES-GCM AAD к типу объекта, Telegram ID и UUID записи;
  восстановление дополнительно проверяет SHA-256 WAV из зашифрованных метаданных.
- Ответы cloud API связаны с серверным Telegram ID; вкладка отбрасывает ответы другой аккаунтной
  сессии, в том числе после смены cookie в соседней вкладке.
- Отдельное разрешение и подтверждение для каждого cloud STT запроса. WAV свыше 10 MiB отклоняется
  до отправки в UI; Worker также ограничивает размер, RIFF/WAV формат, длительность и дневной лимит.
- `STT_ENABLED` выключен без явной серверной настройки. Локальный harness требует
  `LUNA_LOCAL_SYNTHETIC=1`, слушает только `127.0.0.1`, использует SQLite и файловые объекты вне
  любого Git worktree. В локальном synthetic UI режиме отключены микрофон, импорт/экспорт и
  передача аудио; синтетический WAV используется только в API-тестах.
- Mini App boot/action wiring: серверная сессия не используется для открытия локального vault.

## Запуск и проверка

Нужен Node 24 с экспериментальным `node:sqlite`:

```sh
LUNA_LOCAL_SYNTHETIC=1 node --experimental-sqlite worker/local-server.mjs
# http://127.0.0.1:8768/telegram.html?local=1
node --test tests/*.test.js tests/*.test.mjs
```

Для отдельного тестового каталога задайте `LUNA_LOCAL_DATA_DIR` вне обоих репозиториев. Значение по
умолчанию — `~/Library/Application Support/LUNA Voice Web Local` (каталог `0700`, SQLite/object
files `0600`). Это реальные файлы локального harness; после smoke test остановите сервер. Тесты
используют временные каталоги и очищают их.

**Результат:** 20 Node test cases passed, включая login/replay, CSRF/Origin, consent version,
ownership/IDOR, ciphertext round-trip/AAD substitution, quotas, revoke, single/bulk deletion, safe
export, mocked STT, STT caps, filesystem permissions, denylist статических путей, отказ от
повторного использования старой серверной сессии и stale-tab cloud response после смены Telegram
ID, а также запрет data path в соседний Git worktree. Node сообщает предупреждение, что `node:sqlite`
experimental. Local server cookie/session/password-vault/consent UI прошли Chromium smoke test.
Это не Cloudflare runtime test: R2 имитирует локальная файловая система, D1 — Node SQLite adapter,
Workers AI — mock.

Studio regression:

```sh
PYTHONPATH=src python3 -m unittest discover -s tests -v
```

Результат полного повторного прогона: **36 тестов passed за 4.5 s**. Изменения Studio ограничены
документацией; кода Studio в этой задаче не менялось.

## Данные, шифрование и восстановление

- Telegram ID, подпись запуска и сессия отвечают только за серверную идентификацию. Пароль или
  существующий SecureStorage ключ независимо открывает локальный vault; серверный вход не меняет
  PBKDF2/AES-256-GCM, SecureStorage или существующие локальные данные.
- При разрешённой зашифрованной копии браузер шифрует WAV, расшифровки, тексты заданий/вопросов,
  показатели качества и прочие поля записи текущим ключом vault. Сервер хранит ciphertext, а для
  владения и управления также Telegram ID, случайные object IDs, размеры, SHA-256, timestamps и
  consent events. Ключ не загружается; AES-GCM AAD связывает профиль/запись с типом и Telegram ID.
- Это **не проверенное межустройственное восстановление**. В кандидате нет recovery key, key
  wrapping/export/import или миграции SecureStorage/PBKDF2 параметров. Потеря исходного ключа или
  необходимых локальных параметров может сделать облачный ciphertext невосстановимым. Не обещать
  полноценную резервную копию до отдельного recovery design и real-device test.
- Существующий безопасный перенос остаётся явным локальным экспортом ZIP из разблокированного
  vault и импортом в Studio. Это создаёт отдельный переносимый пакет с аудио; ZIP не заменяет и не
  переносит encryption key. Автоматической миграции существующего vault нет.
- Отзыв «всех разрешений» пытается отозвать оба cloud consent, сохраняет локальный pending marker
  и блокирует новые cloud audio действия до подтверждения. Отзыв блокирует новые запросы, но уже
  начатый запрос может завершиться; строгой отмены in-flight работы между D1/R2/Workers AI нет.
  Сам отзыв не удаляет объекты.
  Отдельное удаление удаляет cloud audio/profile; consent history и session history удалением
  библиотеки не очищаются. Политика хранения, account erasure и lifecycle events ещё не утверждены.

## Cloud STT

Используется `@cf/openai/whisper-large-v3-turbo`; запрос ограничен WAV до 10 MiB, PCM 16-bit mono
или stereo, 8–96 kHz, длительностью 0.35–300 s. Общий D1 limiter на приложение — 600 audio seconds
и 20 requests за UTC day. Это ограничитель прототипа, не гарантия account-wide стоимости. Audio
передаётся модели открытым и не сохраняется в приложении; ответ всегда неподтверждённый текстовый
черновик.

Cloudflare описывает стандартный inference для этой модели как zero data retention и no training
на Customer Content. Это не делает обработку локальной: звук уходит провайдеру. Operational
metadata сохраняются; отдельно записанные приложением consent/account data не покрываются
обещанием об inference retention. До включения нужны проверка условий провайдера, версии модели,
лицензии и качества русского STT на разрешённом representative corpus. Такие качество/WER/
latency сравнения ещё не проводились.

## Стоимость и ограничения

Проверены актуальные Cloudflare страницы 2026-12-07:

- Workers AI для Whisper large-v3-turbo: `$0.000513/audio minute`, `46.63 Neurons/min`; общий
  daily allowance — 10,000 Neurons. Максимум лимита данного кода — 10 минут/день = около 466
  Neurons/день. При полностью доступной free allocation это укладывается в неё. Если shared
  allowance уже исчерпана, эквивалентный overage при текущей цене — до `$0.00513/day`
  (около `$0.154/30 days`) для AI этого приложения.
- R2 Standard: `$0.015/GB-month`, 10 GB-month, 1M Class A и 10M Class B операций включены в
  опубликованную free allocation; egress бесплатен. Это shared account quotas, а не гарантированно
  свободный остаток.
- D1: usage-based; актуальные опубликованные allowances различаются по Workers Free/Paid плану.
  Общий Workers spending limit не ограничивает R2/D1 charges и не является точным максимумом счёта.
- В аккаунте ранее виден существующий Workers Paid subscription `$5/month`; это не согласие на
  дополнительные расходы. Billing usage endpoint вернул `403 Forbidden`, поэтому остаток
  allowances/фактический расход не подтверждён.

**Стоимость не гарантирована как `$0`.** Per-user лимит R2 в 100 MiB/200 объектов не задаёт
глобального storage cap; account creation и частота чтения не ограничены этим per-user квотированием.
Не настроены production rate-limits, account allowlist, global R2 ceiling, usage alerts или
утверждённый hard budget. Даже малая расчётная AI сумма не покрывает неизвестный shared usage и
другие продукты.

## Развёртывание: план, не действие

Предпочтительная topology — один новый одобренный origin с Cloudflare Worker Static Assets и API
на том же origin (`/api/*` проходит через Worker); текущий GitHub Pages origin не обслуживает этот
API. Static assets нужно собирать в отдельный allowlisted deploy directory, не публикуя local
harness, tests, SQLite или server-only файлы. Нужны D1/R2 bindings, точный `APP_ORIGIN`,
`BOT_ID`, публичный Telegram key и secret `CSRF_HMAC_KEY`. Начальный production STT должен быть
`STT_ENABLED=false`.

Ничего из этого не создано: нет Wrangler config, D1, bucket, Worker deployment, DNS change,
production route или real inference. Следующие действия нельзя выполнять без согласия владельца.

## Выпуск заблокирован до

1. Доступа владельца к фактическому billing/usage для Workers, D1, R2 и Workers AI и письменного
   ежемесячного/переменного budget ceiling.
2. Одобрения origin, hosting topology, D1/R2 resource creation и любого DNS/deploy изменения.
3. Global storage/operation safeguards, rate limiting, account abuse controls, retention policy,
   consent/session cleanup, поведение при отзыве разрешения во время выполняющегося запроса и
   полная семантика удаления аккаунта.
4. Реальных D1/R2/Worker runtime tests: миграции, транзакции, конкурентный replay/quota/revoke,
   object cleanup, failure injection, same-origin cookies и CORS-free routing.
5. Формальной security audit и повторной проверки после реализации всех remaining mitigations.
   Независимый read-only code review выполнен; это не formal audit, а его findings перечислены
   ниже.
6. Проверки лицензии и условий inference, русского STT WER/latency/cost на отдельно разрешённой
   тестовой выборке.
7. Восстановления/миграции ключа, пройденных на Telegram iOS/Android/Desktop владельцем; реальная
   cloud backup функция пока не должна позиционироваться как recovery.
8. Проверки реальной Telegram cookie/session, microphone, account switching и vault unlock на
   телефоне владельца. Тесты использовали synthetic identity/browser, не настоящий Telegram.
9. Off-Mac personal TTS решения: текущая оценка не нашла подтверждённый `$0` удалённый Qwen3-TTS
   path. Workers AI Whisper — только STT; Workers AI LoRA не является клонированием голоса. Browser
   WASM/WebGPU не измерен на Telegram iOS/Android. До отдельного одобрения остаётся local Mac
   engine + явный ZIP-перенос, без tunnel/публикации local service.

## Действия владельца (ничего не выполняется автоматически)

До любого provisioning/deployment владелец должен отдельно:

- предоставить доступ только на чтение к billing и фактическому account usage для Workers, D1 и R2;
- письменно задать максимальный месячный бюджет и согласовать глобальные storage/request ceilings;
- выбрать и одобрить production origin/hosting topology, включая DNS только если он потребуется;
- утвердить retention, consent-event cleanup и полное удаление аккаунта;
- решить, нужен ли межустройственный recovery key; пока он не спроектирован и не проверен,
  относиться к облачной копии как к невосстановимой без исходного локального ключа;
- после отдельного готового runtime build лично пройти Telegram iOS/Android/Desktop acceptance.
  Реальный голос использовать только после отдельного информированного согласия.

Доступ к BotFather, DNS, production account или любым голосовым данным для текущих локальных
проверок не нужен. Работы с внешними сервисами, real Telegram и реальным голосом не выполнялись.

## Независимый review — неформальный

Read-only review подтвердил исправления boot-time/account-switch mismatch, stale-tab cloud response,
подмены ciphertext между объектами, local data path под соседним Git worktree и synthetic UI,
который ранее мог запустить аудио-действия. Дополнительно реализованы account-bound AES-GCM AAD,
проверка SHA-256 восстановленного WAV, отзыв обоих cloud consents и локальный pending marker.
Открытые вкладки уведомляются через `BroadcastChannel`; перед cloud audio actions локальные consent
и pending marker перечитываются из IndexedDB. Cross-tab revocation проверен кодовым проходом, но не
автоматизирован браузерным multi-tab regression; уже начатая операция может завершиться.

Оставшиеся release blockers:

1. **P1 — конкурентные sync/write и bulk delete могут оставить orphan ciphertext в R2** либо
   удалить D1 индекс при оставшемся объекте. Нужны per-account purge generation/serialization,
   reconciliation и failure/race tests на реальных D1/R2.
2. **P1 — нет global storage/operation ceiling и production abuse/rate controls.** Квоты сейчас
   per-account; до выкладки нужны aggregate caps, account controls и проверенные billing alerts/
   hard stops. Cloudflare provisioning/deployment остаётся запрещён без письменного одобрения.
3. **P2 — SecureStorage scope, cookie sharing и revoke behavior не проверены на настоящих Telegram
   iOS/Android/Desktop клиентах.** Виден account-bound ciphertext AAD в локальном кандидате, но
   устройство/Telegram acceptance всё ещё требуется.
4. **P2 — серверная сессия истекает через 30 минут, но отдельного UI logout пока нет.** Добавить
   явный logout/session-management UX до расширения доступа.

Это независимый code review, не формальный аудит или гарантия отсутствия уязвимостей.

Ссылки на основные источники и R04 architecture comparison находятся в
[R04_AUTH_STORAGE_DESIGN.md](R04_AUTH_STORAGE_DESIGN.md) и
[проектном решении Studio](https://github.com/Bakhromkh/Luna_VoiceStudio/blob/feat/r04-voice-engine/docs/R04_ARCHITECTURE_DECISION.md).

## Проверенные Cloudflare источники

- [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/)
- [Whisper large-v3-turbo model page](https://developers.cloudflare.com/workers-ai/models/whisper-large-v3-turbo/)
- [Workers AI data usage and retention](https://developers.cloudflare.com/workers-ai/platform/data-usage/)
- [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/)
- [R2 pricing](https://developers.cloudflare.com/r2/pricing/)
- [Workers spending limits](https://developers.cloudflare.com/workers/platform/spend-management/)
- [D1 batch semantics](https://developers.cloudflare.com/d1/worker-api/d1-database/)
- [R2 Workers API](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/)
- [Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/binding/)
