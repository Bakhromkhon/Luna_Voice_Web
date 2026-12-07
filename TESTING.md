# Тестирование R02.2 и R04.2 candidate

## Что проверено

| Сценарий | Среда | Результат |
|---|---|---|
| Создание зашифрованного хранилища, вход, неверный пароль | Chromium, iPhone 13 emulation | ✅ |
| Шифрование профилей/метаданных/аудио at rest | Chromium, IndexedDB inspection | ✅ |
| Ленивая расшифровка аудио (библиотека не читает все WAV) | Chromium | ✅ |
| Онбординг, создание профиля, согласия | Chromium, iPhone 13 / Pixel 7 emulation | ✅ |
| Запись, остановка, review, accept | Chromium + синтетический медиапоток | ✅ |
| Quick / Interview / Free | Chromium, Pixel 7 emulation | ✅ |
| Free: приём заблокирован без подтверждённой расшифровки | Chromium | ✅ |
| Отзыв согласия во время записи: запись отменяется, take не сохраняется | Chromium | ✅ |
| Сохранение и восстановление после reload (с повторным паролем) | Chromium | ✅ |
| Экспорт ZIP, manifest, checksums, SHA-256 | Chromium + `unzip -t` + `shasum -c` | ✅ |
| Импорт ZIP в локальную Studio | Python API, временная БД | ✅ |
| Импорт: чужой checksum, path traversal, guest `"false"` | Python API, временная БД | ✅ |
| 390×664: кнопка записи и таймер над нижней навигацией | Chromium, iPhone 13 viewport | ✅ |
| Desktop layout | Chromium 1440×1000 | ✅ |
| Telegram Mini App: onboarding, SecureStorage mock, запись, review, accept, reload без пароля | Chromium iPhone 13 + mock WebApp | ✅ |
| Telegram Mini App: password fallback, неверный пароль, повторный вход | Chromium | ✅ |
| Telegram initData Ed25519: официальный sample, tamper, expiry, wrong bot_id | Node | ✅ |
| Telegram ZIP import в текущий профиль, checksums/SHA-256 | Chromium + mock WebApp | ✅ |
| R04.2 loopback sign-in, `Secure` cookie, synthetic account and static-source denylist | Chromium + local Node/SQLite | ✅ |
| R04.2 client rejects a stale server cookie after Telegram account switch | Node client regression | ✅ |
| Consent version/CSRF/origin, per-user ownership/IDOR, ciphertext upload/download/decrypt | Node 24 + local Node/SQLite/file store | ✅ |
| Per-account object/byte quotas, consent revoke, individual/bulk deletion, safe manifest | Node 24 + local Node/SQLite/file store | ✅ |
| Cloud STT consent, invalid WAV, 10 MB limit, global daily cap, no audio persistence | Node 24 + mocked AI binding | ✅ |
| Local R04.2 UI boot, server session, password vault, separate cloud consent toggle | Chromium + local synthetic API | ✅ |
| Real Cloudflare Worker/D1/R2/Workers AI bindings and production origin | Not provisioned | ⛔ blocked: billing/quota access and owner approval |
| Telegram Mini App в реальном Telegram Desktop | физический Telegram | ⛔ не засчитано: агенту запрещено взаимодействие; проверяет владелец |
| Telegram Mini App на реальном iPhone/Android | физическое устройство | ⏳ проверяет владелец |
| WebKit (Safari engine) загрузка/UI | Playwright WebKit | ⚠️ частично |
| Реальный iPhone Safari | физическое устройство | ⏳ не проверено |
| Реальный Android Chrome | физическое устройство | ⏳ не проверено |

## Важно

- Playwright **эмулирует** iPhone/Pixel: viewport, user agent, touch. Это не физический телефон и не проверка микрофона/динамика реального устройства.
- Telegram-тесты используют mock `Telegram.WebApp` и mock SecureStorage; они проверяют логику приложения, но не подпись реального initData и не Keychain/Keystore. Ed25519 verifier отдельно проверен на официальном sample Telegram.
- Реальный Telegram Desktop/iPhone/Android проверяет только владелец через @LunaFlowAssistantBot. Агент не открывает Telegram Desktop/Web и не заходит в BotFather по ограничению R03. Скриншоты `docs/assets/telegram-*.png` — эмуляция WebApp, не реальная приёмка.
- Для записи использовался синтетический медиапоток, а не акустический микрофон. Он проверяет код записи, WAV, IndexedDB, шифрование и ZIP, но не качество реального тракта.
- В WebKit синтетический медиапоток не дал сэмплов в тестовой среде; это ограничение эмуляции. UI и IndexedDB проверялись отдельно. Реальный Safari iOS требует проверки владельцем.
- ZIP проверялся через `unzip`, manifest, `checksums.sha256` и SHA-256; импорт — через API локальной Studio, включая откат при ошибке.
- Пароль в тестах — только тестовый; реальные пароли и записи в репозиторий не попадают.
- R04.2 использует Node 24 `node:sqlite` с experimental warning. Это локальный handler/harness test,
  а не Cloudflare runtime. В тесте записи R2 имитирует файловый bucket; Workers AI — mock, поэтому
  речь не передаётся модели.

## Ручной сценарий для владельца

1. Откройте https://bakhromkhon.github.io/Luna_Voice_Web/ на телефоне по HTTPS.
2. Создайте пароль хранилища и сохраните его в менеджере паролей. Помните: восстановления нет.
3. Создайте профиль, разрешите микрофон, запишите Quick Voice.
4. Остановите, прослушайте, примите. Для свободной речи введите и подтвердите расшифровку.
5. Закройте вкладку и откройте снова — введите пароль; запись и позиция должны сохраниться.
6. Перейдите в «Экспорт», скачайте ZIP.
7. Перенесите ZIP на Mac, откройте локальную LUNA Voice Studio → «Голоса» → «Импорт веб-пакета».
8. Проверьте, что профиль, аудио, расшифровки и согласия появились. Опасные разрешения (клонирование, обучение, публикация, коммерция) Studio должна запросить заново.

### Локальный R04.2 synthetic smoke test

1. Выполните команду запуска из [README](README.md#r042--локальный-кандидат-не-production) и откройте
   `http://127.0.0.1:8768/telegram.html?local=1`.
2. Используйте синтетический профиль и тестовый пароль; это не Telegram account.
3. Проверьте автоматический серверный sign-in и отдельно разблокируйте/создайте парольный локальный vault.
4. В профиле включите и отзовите `Зашифрованная копия`; подтвердите, что серверный consent меняется,
   а локальный vault остаётся доступен.
5. Не записывайте реальный голос, не вводите реальные данные и не включайте cloud STT.
6. Остановите сервер `Ctrl+C`; данные по умолчанию остаются в Application Support и не удаляются
   автоматически. Для изолированного прогона задайте собственный временный `LUNA_LOCAL_DATA_DIR`.

Автотесты R04.2:

```sh
node --test tests/*.test.js tests/*.test.mjs
```

## Ограничения

Опубликованный R03 по-прежнему не имеет серверной синхронизации и автоматического STT/TTS. R04.2 —
неразвёрнутый кандидат: локальный harness проверяет handlers, но не реальные Cloudflare bindings,
production-origin, Telegram cookies, устройства или Workers AI качество. Облачный ключ не
переносится; потеря локального ключа/параметров может сделать копию невосстановимой. Пароль не
восстанавливается. Публикация и коммерция по умолчанию выключены.
