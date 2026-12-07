# LUNA Voice Web

**Открытая студия записи голоса в браузере.** Запись с микрофона, локальные профили, подготовленные тексты, интервью, свободная речь и ZIP-пакет для переноса в локальную LUNA Voice Studio. Локальная библиотека шифруется ключом устройства; в Telegram — SecureStorage или device key, без пароля при обычном входе.

**Live:** https://bakhromkhon.github.io/Luna_Voice_Web/
**Telegram Mini App:** https://bakhromkhon.github.io/Luna_Voice_Web/telegram.html
**Бот:** [@LunaFlowAssistantBot](https://t.me/LunaFlowAssistantBot)
**Версия:** R03 · **Лицензия кода:** Apache-2.0 · **Корпус:** CC0-1.0

> Аудио не загружается на сервер без отдельного разрешения. Запись хранится зашифрованной в IndexedDB; облачная копия — только по consent, с шифрованием в браузере. Восстановление — одноразовый код, не Telegram ID. Автоматического TTS и клонирования в веб-версии нет — они не имитируются.

---

## Что работает

- премиальный адаптивный интерфейс, светлая и тёмная темы;
- запись PCM 16-bit mono с микрофона ноутбука/телефона; AudioWorklet + резервный ScriptProcessor;
- живая звуковая волна, таймер, индикатор уровня;
- профили владельца и приглашённых совершеннолетних дикторов;
- 7 отдельных разрешений; публикация и коммерция по умолчанию выключены;
- режимы **Quick Voice** (12 фраз), **Voice Interview** (8 вопросов), **Training Dataset** (150 фраз), **Свободная речь**;
- прослушивание, перезапись, приём, библиотека, удаление, ручная расшифровка;
- шифрование профилей, расшифровок и WAV в IndexedDB (AES-256-GCM, ключ из пароля через PBKDF2);
- Telegram Mini App с SecureStorage (Keychain/Keystore), проверкой Ed25519 initData и отдельной IndexedDB на Telegram-пользователя;
- режимы Telegram: «Просто говорить», «Читать», «Интервью»; импорт ZIP из веб-версии;
- автоматическое сохранение записей и восстановление сессии;
- прогресс по каждому профилю и режиму;
- экспорт ZIP: `manifest.json`, WAV-оригиналы, `checksums.sha256`, `README.txt`, согласия;
- оценка занятого места и предупреждение о резервной копии.

## Чего нет

- серверной части, аккаунтов, аналитики и облачных API;
- автоматической расшифровки: текст вводится вручную и подтверждается;
- TTS, клонирования и обучения;
- восстановления без recovery-кода: Telegram ID не является ключом; потеря device key и recovery-кода означает потерю доступа;
- гарантии сохранности браузерного хранилища. Safari/Chrome могут очистить IndexedDB; ZIP — единственная надёжная копия;
- слияния профилей при повторном импорте: каждый ZIP создаёт новый профиль, дубли по SHA-256 пропускаются;
- потоковой сборки ZIP: пакет ограничен 100 МБ и собирается в памяти, на слабом телефоне большой экспорт может не собраться;
- отдельного журнала аудита согласий.

## Запуск локально

```sh
cd "LUNA Voice Web"
python3 -m http.server 8768 --bind 127.0.0.1
# http://127.0.0.1:8768/
```

Нужен HTTPS или localhost для `getUserMedia`, IndexedDB, `crypto.subtle`. GitHub Pages даёт HTTPS.

### R04.3 — локальный release candidate, не production

В ветке кандидата есть Worker-compatible API, локальный SQLite/file-storage harness и
Cloudflare-совместимая deploy-конфигурация. Он работает с одноразовыми синтетическими
Telegram-идентичностями; реальные Telegram, Cloudflare bindings и пользовательские данные для
основных тестов не нужны. Отдельный local Workerd smoke использует тестовые D1/R2.

В `?local=1` smoke UI микрофон, импорт/экспорт и передача аудио отключены; синтетический WAV
подаётся только API-тестам. Локальный vault создаётся без пароля на device-bound CryptoKey;
recovery-код показывается один раз.

```sh
cd "LUNA Voice Web"
LUNA_LOCAL_SYNTHETIC=1 node --experimental-sqlite worker/local-server.mjs
# http://127.0.0.1:8768/telegram.html?local=1
node --test tests/*.test.js tests/*.test.mjs
```

Для временного тестового каталога задайте `LUNA_LOCAL_DATA_DIR` вне Git-репозитория.
По умолчанию данные записываются в
`~/Library/Application Support/LUNA Voice Web Local` с правами `0700`/`0600`.
Локальный сервер привязан только к `127.0.0.1`; остановите его через `Ctrl+C`.

R04.3 не развёрнут и не включён в опубликованный Mini App. Локальный вход синтетический.
Cloud STT по умолчанию выключен; тесты используют только mock Workers AI. Cloud provisioning — только
после approval gate. См.
[release candidate](docs/R04_3_RELEASE_CANDIDATE.md),
[deploy](docs/R04_3_DEPLOY.md),
[billing access](docs/R04_3_BILLING_ACCESS.md) и
[R04 design](docs/R04_AUTH_STORAGE_DESIGN.md).

## ZIP-пакет

```
manifest.json
audio/<take-id>.wav
checksums.sha256
README.txt
```

Формат: `luna-voice-portable/v1`. Локальная Studio проверяет `checksums.sha256`, SHA-256 каждого WAV и безопасность ZIP. Checksums подтверждают целостность пакета, но не личность отправителя: ZIP не подписан. Разрешения на запись и обработку сохраняются; клонирование, обучение, локальный синтез, публикацию и коммерцию Studio заново запрашивает у владельца. Импорт: локальная LUNA Voice Studio → **Голоса** → **Импорт веб-пакета**.

## Приватность

Подробно: [PRIVACY.md](PRIVACY.md).

- Аудио остаётся на устройстве; облачная копия — только по отдельному consent. Ключ устройства не сводится к Telegram ID; recovery-код — одноразовый секрет.
- Общий origin `github.io` и активный same-origin скрипт остаются остаточным риском — см. [SECURITY.md](SECURITY.md).
- GitHub Pages отдаёт только статические файлы; GitHub видит запрос страницы, но не аудио.
- Согласие на запись не означает согласие на клонирование, обучение, публикацию или коммерцию.
- Не записывайте голос третьего лица без его участия и согласия.
- Не используйте синтетические голоса для обмана, имитации личности или авторизации.

## Тестирование и ограничения

См. [TESTING.md](TESTING.md). Проверено на Chromium с эмуляцией iPhone 13 / Pixel 7 и на desktop Chromium с синтетическим медиапотоком: passwordless-хранилище на device CryptoKey, recovery-код, reload без пароля, background lock, шифрование at rest, ленивая расшифровка аудио, запись, отзыв согласия, ZIP и импорт в локальную Studio. R04.3 дополнительно проверен 43 Node tests, fault injection для lease/journal/reconcile и локальным Workerd + D1/R2 smoke. Telegram Mini App проверен с mock SecureStorage и синтетическим микрофоном; реальный Telegram Desktop/iPhone/Android требует отдельной приёмки. Ed25519 verifier проверен на синтетическом подписанном fixture без персональных данных. Это **не** замена тесту на реальном iPhone/Android; владелец должен пройти сценарий на своих устройствах.

## Скриншоты

![Telegram Mini App — эмуляция WebApp](docs/assets/telegram-main.png)
![Telegram запись](docs/assets/telegram-review.png)
![Хранилище](docs/assets/vault.png)
![Главная](docs/assets/mobile-home.png)
![Проверка записи](docs/assets/mobile-review.png)
![Интервью](docs/assets/android-interview.png)
![Экспорт](docs/assets/android-export.png)
![Desktop](docs/assets/desktop-home.png)

## Структура

```
index.html
telegram.html
assets/telegram.css
assets/telegram.js
assets/tg-auth.js
assets/tg-store.js
assets/tg-audio.js
assets/zip-reader.js
assets/vendor/
assets/app.css
assets/app.js
assets/package.js
assets/recorder-worklet.js
assets/logo.svg
assets/manifest.webmanifest
corpus_ru.json
SECURITY.md
docs/assets/
```

Корпус — оригинальные русские фразы из LUNA Voice Studio, CC0-1.0. Он не содержит персональных данных.

## Связанные проекты

- локальная LUNA Voice Studio — приватная студия записи, TTS, качества и обучения;
- LUNA VoiceOS — приватный голосовой ассистент, интеграция только через отдельный контракт.

**LUNA Voice — Every voice is unique.**
