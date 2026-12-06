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

## Passwordless

1. При первом запуске проверяется `Telegram.WebApp.initData`:
   - Ed25519 `signature` по публичному ключу Telegram;
   - `auth_date` не старше 24 часов;
   - `user.id` берётся только из проверенного initData.
2. На Bot API 9.0+ ключ шифрования (32 случайных байта) создаётся на устройстве и сохраняется в **Telegram SecureStorage** (iOS Keychain / Android Keystore). В IndexedDB попадает только AES-256-GCM шифротекст.
3. При повторном открытии ключ читается из SecureStorage — пароль не нужен.
4. Если SecureStorage недоступен или запись ключа не удалась, используется **парольный fallback**: PBKDF2-SHA-256 + AES-256-GCM, как в веб-версии. Пароль не сохраняется.
5. Если ключ потерян, но данные остались, приложение не подставляет новый ключ: предлагает восстановление из SecureStorage (если доступно) либо стирание/импорт ZIP. Новый ключ не может открыть старый шифротекст.

Ограничение: это **клиентская** проверка initData. Она не заменяет серверную авторизацию. Сервера и базы на сервере нет; BOT_TOKEN во frontend не передаётся.

## Настройки бота

Через Bot API:

- имя: **LUNA Voice**;
- короткое описание и описание обновлены;
- меню-кнопка: **Открыть студию** → `telegram.html`;
- старые команды LUNA Flow удалены;
- webhook не устанавливался (сейчас webhook пуст).

### Main Mini App — ручной шаг владельца

Bot API не позволяет включить Main Mini App. Нужно один раз сделать в @BotFather:

1. Открыть **@BotFather**.
2. Отправить `/mybots` и выбрать **@LunaFlowAssistantBot**.
3. **Bot Settings → Configure Mini App → Enable Mini App**.
4. Отправить URL: `https://bakhromkhon.github.io/Luna_Voice_Web/telegram.html`.
5. Включить **Main Mini App** для этого URL (в том же разделе).
6. При необходимости задать короткое имя `studio`; тогда заработает `https://t.me/LunaFlowAssistantBot/studio`.
7. Проверить кнопку **Открыть приложение** в профиле бота и ссылку `https://t.me/LunaFlowAssistantBot?startapp=studio`.

До этого шага меню-кнопка «Открыть студию» через `setChatMenuButton` уже работает.

## Хостинг и границы

- используется действующий GitHub Pages, HTTPS;
- Cloudflare Workers/D1/KV/R2, платные API и Telegram Serverless **не подключены**;
- `voice.lunabar.app` **не подключён**: DNS основного домена не менялся. Для изолированного origin нужен CNAME на `bakhromkhon.github.io`, добавление домена в GitHub Pages и Enforce HTTPS; это требует отдельного согласования владельца;
- Telegram Serverless исследован только по документации: он требует отдельного хостинга/аккаунта и не проверен на лимиты/стоимость; в R03 не используется.

## Передача записей

- из Mini App: **Скачать ZIP** или системное «Поделиться» (если WebView поддерживает файлы);
- ZIP можно импортировать в локальную Studio: **Голоса → Импорт веб-пакета**;
- в Mini App: **Профиль → Импорт ZIP из веб-версии** — импортирует записи в текущий профиль, проверяет checksums и SHA-256, не применяет разрешения из ZIP;
- автоматическая отправка аудио в Telegram-чаты или на сервер не выполняется;
- автоматической синхронизации между устройствами нет.

## Проверка

- Chromium iPhone 13 (390×664) с синтетическим микрофоном: onboarding, SecureStorage mock, запись, review, accept, библиотека, playback, reload без пароля, ZIP, импорт, revoke.
- Password fallback: создание, неверный пароль, повторный вход.
- Ed25519 verifier: официальный тестовый initData из документации Telegram — valid; изменённые данные/чужой bot_id/истёкший auth_date — reject.
- ZIP: `unzip -t`, `shasum -c`, импорт в локальную Studio.
- Реальный Telegram Desktop / iPhone / Android: см. `TESTING.md`; синтетический микрофон не считается приёмкой.

## Ограничения

- нет реального iPhone/Android в этой среде; проверка на физическом устройстве остаётся владельцу;
- SecureStorage зависит от версии Telegram и платформы; на Desktop может быть недоступен, тогда используется пароль;
- Mini App не гарантирует сохранность файла при скачивании в WebView; предусмотрены «Поделиться» и браузерная версия;
- ZIP не подписан, checksums подтверждают целостность, но не личность отправителя;
- запись ограничена 5 минутами для свободной речи/интервью и 3 минутами для чтения; длинная естественная речь собирается несколькими фрагментами;
- автоматического STT нет: текст вводится вручную и подтверждается;
- client-side initData-проверка не является серверным access control.
