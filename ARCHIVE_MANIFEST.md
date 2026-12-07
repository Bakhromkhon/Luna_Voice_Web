# ARCHIVE MANIFEST — LUNA VOICE ECOSYSTEM

**Дата архивации:** 2026-12-07 (MSK)
**Решение владельца:** STOP DEVELOPMENT. Голосовое направление полностью остановлено.
**Статус:** репозитории переведены в GitHub Archived / read-only; локальные копии и голосовые
зависимости очищены после проверки сохранности кода и персональных данных.

## 1. Финальные репозитории и SHA

| Репозиторий | Видимость | Ветка с R04.3 | SHA R04.3 | Примечание |
|---|---|---|---|---|
| `Bakhromkhon/Luna_Voice_Web` | public | `feat/r04-cloud-passwordless` | `7b6337c` | `8787370` входит в историю; финальный manifest commit — HEAD |
| `Bakhromkhon/Luna_VoiceStudio` | private | `feat/r04-voice-engine` | `8bd2396` | `977ce0c` входит в историю; финальный manifest commit — HEAD |
| `Bakhromkhon/Luna_VoiceOS` | private | `main` | `2322afa` | теги `alpha-01`, `stage-02`, `stage-03` |
| `Bakhromkhon/Luna_Flow` | private, уже archived | — | — | не изменялся |

Дополнительно сохранены:

- Web R04.2 baseline `f4d4ab2`, R04.3 `8787370`, final `7b6337c`;
- Studio R04.2 `05ba40f`, R04.3 `977ce0c`, final `8bd2396`;
- все ветки, теги и история Git; ничего не переписано и не удалено.

> В каждом репозитории этот файл добавлен отдельным manifest-коммитом. Точный финальный SHA
> репозитория = `git log -1 -- ARCHIVE_MANIFEST.md`; SHA R04.3-кода выше остаются достижимыми.

## 2. Что сохранено вне GitHub

Персональные данные **не загружались** в GitHub, Telegram или облако.

Локальный архив:

```text
~/LUNA Voice Archive/2026-12-07/
├── Studio Data/                 # IndexedDB/SQLite-данные Studio, профили, разрешения, аудио
├── Studio Backups/              # существующие резервные копии Studio
├── Studio Data.sha256           # SHA-256 каждого файла
└── Studio Backups.sha256
```

Проверено:

- 17 файлов данных, 5 оригинальных WAV;
- SHA-256 всех файлов совпадают с источником;
- `PRAGMA integrity_check` для `db/studio.sqlite3` → `ok`;
- WAV: RIFF/WAVE, PCM 16-bit mono 48 kHz;
- архив имеет права только для владельца (проверить/восстановить при необходимости `chmod -R go-rwx`).

## 3. Восстановление кода

Публичный Web:

```sh
git clone https://github.com/Bakhromkhon/Luna_Voice_Web.git
cd Luna_Voice_Web
git checkout feat/r04-cloud-passwordless   # R04.3
node --test tests/*.test.js tests/*.test.mjs
```

Studio (private, нужен GitHub-доступ владельца):

```sh
git clone https://github.com/Bakhromkhon/Luna_VoiceStudio.git
cd Luna_VoiceStudio
git checkout feat/r04-voice-engine          # R04.3
PYTHONPATH=src python3 -m unittest discover -s tests -v
# опционально, только для локального TTS-движка:
python3 -m venv .venv && . .venv/bin/activate
pip install -r engines/requirements.lock
```

VoiceOS (private):

```sh
git clone https://github.com/Bakhromkhon/Luna_VoiceOS.git
cd Luna_VoiceOS
git checkout main
uv sync
```

Зависимости:

- Web: статические ES-модули, без сборки; Node 24 для тестов.
- Studio: Python 3.11+, stdlib-first; опциональный TTS-движок — `engines/requirements.lock`
  (MLX/MLX-Audio/Transformers; требует Apple Silicon и места).
- VoiceOS: Python 3.11–3.14, `uv`, `onnx-asr` (GigaAM), numpy, sounddevice, httpx, psutil;
  optional `piper-tts`, `vosk`.
- Секреты в Git отсутствуют. Telegram bot token хранится только в локальном env владельца и не
  входит в архив/репозитории.

## 4. Восстановление персональных данных Studio

1. Убедитесь, что Studio не запущена.
2. Восстановите каталог:

```sh
mkdir -p "$HOME/Library/Application Support/LUNA Voice Studio"
rsync -a "$HOME/LUNA Voice Archive/2026-12-07/Studio Data/" \
  "$HOME/Library/Application Support/LUNA Voice Studio/"
```

3. Проверьте checksums:

```sh
cd "$HOME/LUNA Voice Archive/2026-12-07"
shasum -a 256 -c "Studio Data.sha256"
```

4. Только после проверки запускайте Studio. Не удаляйте `Studio Data` и `Studio Backups` —
   это единственные локальные копии персональных записей.

## 5. Telegram

- Бот `@LunaFlowAssistantBot` **не удалён**; сохранён для возможного будущего проекта.
- Webhook: отсутствует (`getWebhookInfo.url` пуст, pending updates 0).
- Кнопка запуска студии: `setChatMenuButton` переведена в `commands` для default и owner chat;
  старая web_app-кнопка больше не является активной. GitHub Pages Web отключён, поэтому старый
  URL `bakhromkhon.github.io/Luna_Voice_Web/telegram.html` больше не обслуживается.
- BotFather, Telegram Desktop и Telegram Web не открывались; токен не раскрывался.
- Если в клиенте остался кэшированный label, он не ведёт на рабочий сервис; менять его через
  BotFather не требуется для остановки.

## 6. Ограничения и остаточные зависимости

- GitHub-репозитории archived/read-only; это не удаление истории.
- Персональные данные остаются только локально в `~/LUNA Voice Archive` и
  `~/Library/Application Support/LUNA Voice Studio` (+ Backups).
- Общие кэши macOS, Ollama, GigaAM/Whisper-метаданные и инструменты других проектов не удалялись.
- Qwen3-TTS-кэш и голосовые venv удалены только после проверки, что они относятся к голосовым
  проектам; см. отчёт владельцу.
- Дополнительные расходы: `$0`; облачные ресурсы не создавались.

## 7. Проверка после восстановления

- `git log` содержит R04.3 SHA из таблицы;
- Studio `doctor`/тесты проходят на чистой машине по документации;
- Telegram-бот не имеет webhook и активной Mini App-кнопки;
- персональные записи открываются только из локального архива;
- GitHub Pages Web остаётся выключенным.

**FINAL STATUS: ARCHIVED & CLEANED** — после фактического подтверждения archive/Pages/Telegram,
резервной копии и очистки, зафиксированного в отчёте владельцу.
