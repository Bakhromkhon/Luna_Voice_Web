# LUNA Voice Telegram Mini App

**Бот:** [@LunaFlowAssistantBot](https://t.me/LunaFlowAssistantBot)
**Mini App:** https://bakhromkhon.github.io/Luna_Voice_Web/telegram.html
**Прямая ссылка (после Main Mini App):** https://t.me/LunaFlowAssistantBot?startapp=studio
**Fallback:** https://bakhromkhon.github.io/Luna_Voice_Web/

## Что сделано

- отдельный Telegram-экран `telegram.html`, который использует тот же корпус, PCM-рекордер, шифрование и ZIP-формат `luna-voice-portable/v1`, что и веб-студия;
- полноэкранный режим, safe area, тема Telegram, BackButton, HapticFeedback, клавиатура, viewport и защита от закрытия во время записи;
- нижняя навигация: **Запись · Мой голос · Библиотека · Профиль**;
- режимы **Просто говорить**, **Читать**, **Интервью**;
- профиль создаётся из проверенного Telegram-пользователя после явного согласия;
- запись сохраняется как черновик сразу после остановки, затем прослушивается и принимается;
- ZIP-экспорт и импорт ZIP из веб-версии в текущий профиль;
- отдельная IndexedDB `luna-voice-tg-<telegram_user_id>` на каждого Telegram-пользователя; Telegram ID используется только как namespace, не как ключ шифрования.

## Вход и разблокировка

1. При первом запуске проверяется `Telegram.WebApp.initData`:
   - Ed25519 `signature` по публичному ключу Telegram;
   - `auth_date` не старше 24 часов;
   - `user.id` берётся только из проверенного initData.
2. На Bot API 9.0+ ключ шифрования (32 случайных байта) создаётся на устройстве и сохраняется в **Telegram SecureStorage** (iOS Keychain / Android Keystore). В IndexedDB попадает только AES-256-GCM шифротекст.
3. Если SecureStorage недоступен, ключ оборачивается non-extractable **CryptoKey устройства** в IndexedDB. При повторном открытии пароль не нужен; Telegram ID — только namespace, не ключ.
4. При первом создании/миграции показывается **одноразовый recovery-код**. Recovery blob (vault key, обёрнутый PBKDF2-ключом от кода) хранится в Telegram CloudStorage, если доступен, и/или скачивается файлом. Без кода blob не расшифровывается.
5. Если device key потерян, приложение предлагает recovery-код/набор; иначе — стирание. После нового входа можно импортировать заранее сделанный ZIP. Новый ключ не может открыть старый шифротекст.
6. При уходе в фон ключ и расшифрованные данные убираются из памяти; возврат открывает vault device/SecureStorage-ключом. В Профиле есть logout серверной сессии.

Вход через Telegram подтверждает личность для Mini App, но сам по себе не разблокирует и не
восстанавливает локальный vault. Для клиентов, где WebView не умеет сохранять CryptoKey, остаётся
явный парольный fallback; автоматическая разблокировка только по Telegram ID не используется.

WebAuthn passkey с опциональным PRF рассматривается как **не реализованный** вариант локальной
разблокировки: PRF мог бы помочь обернуть случайный ключ vault, но доступность зависит от браузера,
ОС, authenticator и Telegram-клиента. Нужны проверка фактического PRF-результата, независимое
восстановление и тесты на реальных iOS/Android/Desktop. Обычная успешная passkey-аутентификация не
доказывает поддержку PRF. R04.3 использует device CryptoKey/SecureStorage и recovery-код; legacy
password config мигрируется только после успешного входа, без перешифрования записей.

Ограничение: в опубликованной R03 это **клиентская** проверка initData. Она не заменяет серверную авторизацию. В R04.3 есть неразвёрнутый Worker-кандидат; BOT_TOKEN во frontend не передаётся.

Ветка R04 содержит отдельный локальный Worker-прототип серверной сессии, но он не подключён к этой
Mini App, не развёрнут и не меняет указанный R03 status. Подробности и ограничения: `R04_AUTH_STORAGE_DESIGN.md`.

## Настройки бота

Через Bot API:

- имя: **LUNA Voice**;
- имя, короткое описание и описание сверены;
- меню-кнопка: **Открыть студию** → `telegram.html`;
- старые команды LUNA Flow удалены;
- webhook не устанавливался (сейчас webhook пуст).

### Main Mini App — ручной шаг владельца

Bot API не позволяет включить Main Mini App. Сейчас `getMe.has_main_web_app` = `false`, поэтому ссылка `?startapp` ещё не открывает приложение; меню-кнопка работает. Нужно один раз сделать в @BotFather:

1. Открыть **@BotFather**.
2. Отправить `/mybots` и выбрать **@LunaFlowAssistantBot**.
3. **Bot Settings → Configure Mini App → Enable Mini App**.
4. Отправить URL: `https://bakhromkhon.github.io/Luna_Voice_Web/telegram.html`.
5. Включить **Main Mini App** для этого URL (в том же разделе).
6. При необходимости задать короткое имя `studio`; тогда заработает `https://t.me/LunaFlowAssistantBot/studio`.
7. Проверить кнопку **Открыть приложение** в профиле бота и ссылку `https://t.me/LunaFlowAssistantBot?startapp=studio`.

До этого шага меню-кнопка «Открыть студию» через `setChatMenuButton` уже работает.

### Фактическое состояние Bot API (2026-12-07)

- `getMe`: `id=9061426626`, `username=LunaFlowAssistantBot`, `first_name=LUNA Voice`;
- `can_connect_to_business=false`, `has_main_web_app=false`;
- `getMyName`, описание и короткое описание сверены; имя — **LUNA Voice**;
- `getMyDescription`: «Записывайте голос, слушайте и сохраняйте — всё остаётся на устройстве.
  Просто говорите, читайте фразы или отвечайте на вопросы. ZIP-пакет переносится в локальную
  LUNA Voice Studio. Автоматического STT и TTS нет.»;
- `getMyShortDescription`: «Голосовая студия LUNA: запись, интервью и ZIP для локальной Studio.»;
- `getChatMenuButton` — `web_app`, текст **«Открыть студию»**, URL
  `https://bakhromkhon.github.io/Luna_Voice_Web/telegram.html`;
- `deleteMyCommands` выполнен для default/private/group/admin scopes и default/ru/en; повторная
  проверка всех 12 комбинаций вернула `[]`;
- `getWebhookInfo` — webhook не настроен, `pending_update_count=0`;
- `PILOT_USER_IDS` содержал один ID; `getChat` подтвердил личный чат. В него отправлено нейтральное
  сообщение с `ReplyKeyboardRemove`; сам ID не записан в документацию.
- BOT_TOKEN не передавался во frontend и не печатался; локальный env-файл имеет режим `0600`.

### Проверка секретов

- В текущих tracked source-файлах и достижимых Git-исторических source blobs обоих репозиториев
  redacted-скан не нашёл ни Telegram-token pattern, ни точных текущих значений BOT_TOKEN/
  WEBHOOK_SECRET.
- В репозиториях нет tracked или локальных application log-файлов.
- Запросы к GitHub Secret Scanning и Actions secrets через настроенный `gh` завершились HTTP 404.
  Поэтому удалённые alerts/secrets и GitHub Actions logs **не подтверждены как чистые**; для полной
  проверки владелец должен открыть настройки репозиториев в GitHub.
- `.env`, `.env.*` и root `/env` исключены в обоих `.gitignore`; env-файл находится вне репозиториев.

### Лишние кнопки в профиле

Через Bot API уже сделано:

- `deleteMyCommands` — список команд пуст;
- единственная меню-кнопка — **«Открыть студию»**;
- имя, описание и короткое описание сверены;
- webhook не устанавливался;
- `getMe` показывает `can_connect_to_business: false`;
- reply-клавиатура удалена сообщением только для подтверждённого личного pilot-чата.

Inline-клавиатуры в старых сообщениях не удалялись: точные `chat_id`/`message_id` неизвестны, а
сообщения для их поиска не перебирались. Профиль и старые сообщения визуально не проверялись.

Если в профиле всё ещё видны кнопки **«Голосовые», «Подготовить ответ», «Улучшить текст», «Мой стиль», «Настройки»** или блок «Разрешить Cloudflare AI» — это клиентский блок **Chat Automation / AI-профиля**, а не команды бота и не Menu Button. Bot API не предоставляет метода для его удаления. Владельцу нужно один раз отключить старую автоматизацию:

1. Telegram → **Settings → Chat Automation** (в некоторых клиентах — Telegram Business → Chatbots).
2. Выбрать **LUNA Voice**.
3. **Disconnect / Delete profile** или отключить «Разрешить Cloudflare AI» и отозвать согласие.
4. Перезапустить Telegram и открыть профиль бота: должен остаться только **«Открыть студию»**.

Агент не выполняет эти действия в Telegram: по ограничению R03 взаимодействие с Telegram Desktop/Web и BotFather запрещено; настройка выполняется владельцем.

## Хостинг и границы

- используется действующий GitHub Pages, HTTPS;
- Cloudflare Workers/D1/KV/R2, платные API и Telegram Serverless **не подключены**;
- `voice.lunabar.app` **не подключён**: DNS основного домена не менялся. Для изолированного origin нужен CNAME на `bakhromkhon.github.io`, добавление домена в GitHub Pages и Enforce HTTPS; это требует отдельного согласования владельца;
- Telegram Serverless исследован только по документации: он требует отдельного хостинга/аккаунта и не проверен на лимиты/стоимость; в R03 не используется.

## Передача записей

- из Mini App: **Скачать ZIP** или системное «Поделиться» (если WebView поддерживает файлы);
- ZIP можно импортировать в локальную Studio: **Голоса → Импорт веб-пакета**;
- в Mini App: **Профиль / Мой голос → Импорт ZIP из веб-версии** — проверяет checksums/SHA-256, требует совпадения имени и owner-профиля, отклоняет guest/revoked/чужой Telegram ID (если ID есть в ZIP), импортирует как **черновики** и не применяет разрешения из ZIP. ZIP из standalone Web не содержит Telegram ID, поэтому имя — не доказательство личности; импорт требует явного подтверждения;
- автоматическая отправка аудио в Telegram-чаты или на сервер не выполняется;
- автоматической синхронизации между устройствами нет.

## Проверка

> Взаимодействие агента с Telegram Desktop/Web и BotFather запрещено. Всё ниже — локальная эмуляция и API-проверки; это не PASS реальной Telegram-приёмки.

- Chromium iPhone 13 (390×664) с синтетическим микрофоном: onboarding, SecureStorage mock, запись, review, accept, библиотека, playback, reload без пароля, ZIP, импорт как черновики, проверка запрета playback после revoke.
- Password fallback: создание, неверный пароль, повторный вход.
- Ed25519 verifier: синтетический подписанный fixture — valid; изменённые данные/чужой bot_id/истёкший auth_date — reject. Реальные данные Telegram в тест не попадают.
- ZIP: `unzip -t`, `shasum -c`, импорт в локальную Studio.
- Реальный Telegram Desktop / iPhone / Android: **не проверялся агентом**. По ограничению R03 агент не открывает Telegram Desktop/Web и BotFather; визуальную и микрофонную приёмку проводит владелец. Скриншоты в `docs/assets/telegram-*.png` — эмуляция WebApp. Синтетический микрофон не считается приёмкой.

## Ограничения

- нет реального iPhone/Android в этой среде; проверка на физическом устройстве остаётся владельцу; агент не открывает Telegram по ограничению R03;
- SecureStorage зависит от версии Telegram и платформы; на Desktop может быть недоступен, тогда используется device CryptoKey, а при невозможности его сохранить — пароль;
- Mini App не гарантирует сохранность файла при скачивании в WebView; предусмотрены «Поделиться» и браузерная версия;
- ZIP не подписан, checksums подтверждают целостность, но не личность отправителя;
- запись ограничена 5 минутами для свободной речи/интервью и 3 минутами для чтения; длинная естественная речь собирается несколькими фрагментами;
- автоматического STT нет: текст вводится вручную и подтверждается;
- client-side initData-проверка не является серверным access control.
