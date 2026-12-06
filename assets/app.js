/* LUNA Voice Web — browser-only recording studio. No uploads, no models, no build. */
(() => {
  "use strict";

  const APP_VERSION = "1.0.0";
  const DB_NAME = "luna-voice-web";
  const DB_VERSION = 2;
  const MAX_RECORD_SECONDS = 120;
  const MAX_PACKAGE_MB = 100;

  const CONSENT_ORDER = ["record_store", "process_audio", "clone_voice", "train_models", "local_use", "publish", "commercial"];
  const CONSENT_LABELS = {
    record_store: ["Запись и хранение", "Хранить аудио в браузере на этом устройстве"],
    process_audio: ["Обработка", "Строить волну, считать качество, создавать WAV"],
    clone_voice: ["Клонирование", "Создать цифровую копию голоса по эталону"],
    train_models: ["Обучение", "Использовать записи для дообучения моделей"],
    local_use: ["Локальный синтез", "Синтезировать речь этим голосом на Mac"],
    publish: ["Публикация", "Публиковать сгенерированные аудио"],
    commercial: ["Коммерция", "Использовать в коммерческих проектах"],
  };
  const CONSENT_SHORT = Object.fromEntries(Object.entries(CONSENT_LABELS).map(([k, v]) => [k, v[0]]));

  const MODES = {
    quick: { title: "Quick Voice", short: "Быстро", desc: "12 коротких фраз. Первое знакомство и данные для датасета.", icon: "⚡" },
    interview: { title: "Voice Interview", short: "Интервью", desc: "8 вопросов своими словами. Живая речь, интонации, паузы.", icon: "◉" },
    training: { title: "Training Dataset", short: "Датасет", desc: "150 фраз с фонетическим покрытием. Систематический сбор.", icon: "▦" },
    free: { title: "Свободная речь", short: "Свободно", desc: "Расскажите историю своими словами и подтвердите текст.", icon: "≋" },
  };

  const CATEGORY_RU = {
    natural_talk: "Разговорная речь", daily_question: "Бытовой вопрос", greeting: "Приветствие", emotion: "Эмоции",
    long_sentence: "Длинное предложение", short_answer: "Короткий ответ", request: "Просьба", numbers: "Числа",
    dates: "Даты", time: "Время", money: "Деньги", names: "Имена", places: "География",
    hard_consonants: "Твёрдые согласные", soft_consonants: "Мягкие согласные", stress: "Ударения",
    abbreviations: "Аббревиатуры", foreign_names: "Иностранные названия", mixed_ru_en: "Русский + английский",
    assistant_commands: "Команды ассистенту", smart_home: "Умный дом", tv_control: "Управление ТВ",
    filler_pauses: "Паузы и связки", corrected_speech: "Исправления", minimal_pairs: "Минимальные пары",
    tongue_twisters: "Скороговорки", interview: "Интервью", free_speech: "Свободная речь",
  };

  const ICONS = {
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
    play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="none"/>',
    pause: '<rect x="7" y="5" width="3.4" height="14" rx="1" fill="currentColor" stroke="none"/><rect x="13.6" y="5" width="3.4" height="14" rx="1" fill="currentColor" stroke="none"/>',
    check: '<path d="m4.5 12.5 5 5 10-11"/>',
    x: '<path d="m6 6 12 12M18 6 6 18"/>',
    download: '<path d="M12 3v12M7.5 10.5 12 15l4.5-4.5"/><path d="M4.5 19.5h15"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13"/><path d="M10 11v5M14 11v5"/>',
    arrowL: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
    arrowR: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    shield: '<path d="M12 3 5 6v5.5c0 4.3 2.9 7.6 7 9.5 4.1-1.9 7-5.2 7-9.5V6l-7-3Z"/><path d="m9 12 2.2 2.2L15.5 10"/>',
    alert: '<path d="M12 3.5 2.8 20h18.4L12 3.5Z"/><path d="M12 9.5v4.5M12 17.2v.1"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.5v.1"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8 12 2.5 2.5L16.5 9"/>',
    folder: '<path d="M3.5 6.5h6l2 2h9v11h-17z"/>',
    wave: '<path d="M3 12h2l1.5-4 2.5 8 2.5-11 2.5 14 2.5-9 1.5 2H21"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z"/>',
    archive: '<rect x="3.5" y="4.5" width="17" height="5" rx="1.5"/><path d="M5 9.5h14v10H5zM10 13h4"/>',
    edit: '<path d="M4.5 19.5h4l10.2-10.2a2.2 2.2 0 0 0-3.1-3.1L5.4 16.4l-1 3.1Z"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5.5l3.5 2"/>',
    upload: '<path d="M12 16V4M7.5 8.5 12 4l4.5 4.5"/><path d="M4.5 19.5h15"/>',
  };

  const state = {
    corpus: null,
    db: null,
    profiles: [],
    profileId: "",
    mode: "quick",
    cursor: 0,
    take: null,
    takes: [],
    recording: null,
    saving: false,
    busy: false,
    route: "home",
    mics: [],
    micId: localStorage.getItem("lunaweb.mic") || "",
    micTest: null,
    playerUrls: [],
    settings: {
      autoNext: localStorage.getItem("lunaweb.autonext") !== "0",
      theme: localStorage.getItem("lunaweb.theme") || "",
    },
    storage: { usage: 0, quota: 0 },
    storageWarned: false,
    exportDrafts: false,
    freeTask: null,
    key: null,
    vault: null,
    audioCache: new Map(),
  };

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function icon(name) {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ICONS.info}</svg>`;
  }
  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
      const r = Math.random() * 16 | 0; return (c === "x" ? r : (r & 3 | 8)).toString(16);
    });
  }
  function fmtClock(seconds) {
    const value = Math.max(0, Number(seconds) || 0);
    return `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, "0")}`;
  }
  function fmtMinutes(seconds) {
    const value = (Number(seconds) || 0) / 60;
    if (value < 1) return `${Math.max(0, Math.round(Number(seconds) || 0))} с`;
    return `${value.toFixed(1).replace(".", ",")} мин`;
  }
  function fmtBytes(bytes) {
    const value = Number(bytes) || 0;
    if (value < 1024) return `${value} Б`;
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} КБ`;
    if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} МБ`;
    return `${(value / 1024 / 1024 / 1024).toFixed(2)} ГБ`;
  }
  function fmtDate(iso) {
    if (!iso) return "—";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return esc(iso);
    return date.toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  }
  function plural(n, forms) {
    const abs = Math.abs(n) % 100, last = abs % 10;
    if (abs > 10 && abs < 20) return forms[2];
    if (last > 1 && last < 5) return forms[1];
    if (last === 1) return forms[0];
    return forms[2];
  }
  function categoryRu(category) { return CATEGORY_RU[category] || category || "Речь"; }
  function initials(name) { return esc((name || "?").trim().slice(0, 1).toUpperCase()); }
  function currentProfile() { return state.profiles.find((p) => p.id === state.profileId) || null; }

  /* --------------------------- encrypted IndexedDB --------------------------- */

  const VAULT_STORAGE = "lunaweb.vault";
  const VAULT_CHECK = "luna-voice-web-vault-v1";
  const TEXT_ENCODER = new TextEncoder();
  const TEXT_DECODER = new TextDecoder();

  function b64(bytes) {
    let binary = "";
    const view = new Uint8Array(bytes);
    for (let i = 0; i < view.length; i += 1) binary += String.fromCharCode(view[i]);
    return btoa(binary);
  }
  function unb64(value) {
    const binary = atob(value);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  }
  function vaultConfig() {
    try {
      const value = JSON.parse(localStorage.getItem(VAULT_STORAGE) || "null");
      return value && value.v === 1 && value.salt && value.check ? value : null;
    } catch { return null; }
  }
  async function deriveKey(passphrase, salt) {
    const material = await crypto.subtle.importKey("raw", TEXT_ENCODER.encode(passphrase), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt, iterations: 210000, hash: "SHA-256" },
      material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"],
    );
  }
  async function encryptBytes(bytes, key = state.key) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes);
    return { iv, data: cipher };
  }
  async function decryptBytes(iv, data, key = state.key) {
    return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(iv) }, key, data));
  }
  async function encryptJson(value) {
    return encryptBytes(TEXT_ENCODER.encode(JSON.stringify(value)));
  }
  async function decryptJson(record) {
    const bytes = await decryptBytes(record.iv, record.data);
    return JSON.parse(TEXT_DECODER.decode(bytes));
  }
  async function createVault(passphrase) {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const key = await deriveKey(passphrase, salt);
    const check = await encryptBytes(TEXT_ENCODER.encode(VAULT_CHECK), key);
    const config = { v: 1, salt: b64(salt), check: { iv: b64(check.iv), data: b64(check.data) }, created_at: new Date().toISOString() };
    localStorage.setItem(VAULT_STORAGE, JSON.stringify(config));
    state.vault = config;
    state.key = key;
  }
  async function openVault(passphrase, config) {
    const key = await deriveKey(passphrase, unb64(config.salt));
    let plain;
    try { plain = await decryptBytes(unb64(config.check.iv), unb64(config.check.data), key); }
    catch { throw new Error("Неверный пароль"); }
    if (TEXT_DECODER.decode(plain) !== VAULT_CHECK) throw new Error("Неверный пароль");
    state.vault = config;
    state.key = key;
  }

  function openDb() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains("profiles")) db.createObjectStore("profiles", { keyPath: "id" });
        if (!db.objectStoreNames.contains("takes")) {
          const takes = db.createObjectStore("takes", { keyPath: "id" });
          takes.createIndex("profileId", "profileId", { unique: false });
          takes.createIndex("createdAt", "createdAt", { unique: false });
        }
        if (!db.objectStoreNames.contains("audio")) db.createObjectStore("audio", { keyPath: "id" });
        if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "key" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  function requestToPromise(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  function txMany(stores, mode, fn) {
    return new Promise((resolve, reject) => {
      const transaction = state.db.transaction(stores, mode);
      const handles = Object.fromEntries(stores.map((name) => [name, transaction.objectStore(name)]));
      let result;
      try { result = fn(handles); } catch (error) { reject(error); return; }
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error("Транзакция отменена"));
    });
  }
  function tx(store, mode, fn) { return txMany([store], mode, (stores) => fn(stores[store])); }

  async function encryptRecord(store, value) {
    if (store === "profiles") {
      const encrypted = await encryptJson(value);
      return { id: value.id, enc: 1, iv: encrypted.iv, data: encrypted.data };
    }
    if (store === "takes") {
      const { blob, ...meta } = value;
      const encrypted = await encryptJson(meta);
      return { id: value.id, enc: 1, iv: encrypted.iv, data: encrypted.data };
    }
    const encrypted = await encryptJson(value.value);
    return { key: value.key, enc: 1, iv: encrypted.iv, data: encrypted.data };
  }

  async function decryptRecord(store, record) {
    if (!record || record.enc !== 1) return record;
    if (store === "meta") return { key: record.key, value: await decryptJson(record) };
    return { ...(await decryptJson(record)), id: record.id };
  }

  async function dbGetAll(store) {
    const rows = await tx(store, "readonly", (s) => requestToPromise(s.getAll()));
    return Promise.all(rows.map((row) => decryptRecord(store, row)));
  }
  async function rawGetAll(store) {
    return tx(store, "readonly", (s) => requestToPromise(s.getAll()));
  }
  async function dbGet(store, key) {
    const row = await tx(store, "readonly", (s) => requestToPromise(s.get(key)));
    return row ? decryptRecord(store, row) : undefined;
  }
  async function dbPut(store, value) {
    if (!state.key) throw new Error("Хранилище заблокировано");
    const record = await encryptRecord(store, value);
    return tx(store, "readwrite", (s) => requestToPromise(s.put(record)));
  }
  function dbDelete(store, key) { return tx(store, "readwrite", (s) => requestToPromise(s.delete(key))); }

  async function dbPutTake(take) {
    if (!state.key) throw new Error("Хранилище заблокировано");
    const { blob, ...meta } = take;
    if (!blob) return dbPut("takes", meta);
    const metaRecord = await encryptRecord("takes", meta);
    const audio = await encryptBytes(await blob.arrayBuffer());
    await txMany(["takes", "audio"], "readwrite", (stores) => {
      stores.takes.put(metaRecord);
      stores.audio.put({ id: take.id, enc: 1, iv: audio.iv, data: audio.data });
    });
    state.audioCache.set(take.id, blob);
  }

  async function dbGetAudio(takeId) {
    if (state.audioCache.has(takeId)) return state.audioCache.get(takeId);
    const row = await tx("audio", "readonly", (s) => requestToPromise(s.get(takeId)));
    if (!row) return null;
    const bytes = await decryptBytes(row.iv, row.data);
    const blob = new Blob([bytes], { type: "audio/wav" });
    state.audioCache.set(takeId, blob);
    if (state.audioCache.size > 8) state.audioCache.delete(state.audioCache.keys().next().value);
    return blob;
  }

  function dbDeleteTake(id) {
    state.audioCache.delete(id);
    return txMany(["takes", "audio"], "readwrite", (stores) => {
      stores.takes.delete(id);
      stores.audio.delete(id);
    });
  }

  async function dbTakesFor(profileId) {
    return (await dbGetAll("takes")).filter((take) => take.profileId === profileId);
  }
  async function metaGet(key, fallback = null) {
    try {
      const row = await dbGet("meta", key);
      return row ? row.value : fallback;
    } catch { return fallback; }
  }
  async function metaSet(key, value) {
    try { await dbPut("meta", { key, value }); } catch (error) { console.warn("meta save failed", error); }
  }
  async function hasEncryptedRows() {
    for (const store of ["profiles", "takes", "meta"]) {
      const rows = await rawGetAll(store);
      if (rows.some((row) => row.enc === 1)) return true;
    }
    return false;
  }
  async function migrateLegacy() {
    for (const store of ["profiles", "meta"]) {
      const rows = await rawGetAll(store);
      for (const row of rows) {
        if (row.enc !== 1) await dbPut(store, row);
      }
    }
    const rows = await rawGetAll("takes");
    for (const row of rows) {
      if (row.enc === 1) {
        if (!row.blobData) continue;
        const meta = await decryptJson(row);
        const bytes = await decryptBytes(row.blobIv, row.blobData);
        await dbPutTake({ ...meta, id: row.id, bytes: meta.bytes || bytes.length, blob: new Blob([bytes], { type: "audio/wav" }) });
      } else {
        const { blob, ...meta } = row;
        await dbPutTake({ ...meta, bytes: meta.bytes || blob?.size || 0, blob: blob || new Blob([]) });
      }
    }
  }

  async function resetLocalVault() {
    try { state.db?.close(); } catch { /* ignore */ }
    await new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(DB_NAME);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
      request.onblocked = () => resolve();
    });
    localStorage.removeItem(VAULT_STORAGE);
    location.reload();
  }

  function showVaultGate({ orphaned = false } = {}) {
    return new Promise((resolve) => {
      const app = $("#app");
      const config = vaultConfig();
      const isNew = !config;
      if (orphaned) {
        app.innerHTML = `
          <section class="card pad" style="max-width:620px;margin:20px auto">
            <span class="eyebrow">Ключ утерян</span>
            <h1 style="font-size:clamp(28px,5vw,40px);margin-top:8px">Данные зашифрованы, но ключа нет.</h1>
            <p class="lead" style="margin-top:10px">В этом браузере остались зашифрованные записи, а конфигурация хранилища удалена. Новый пароль не сможет их открыть.</p>
            <div class="notice bad mt-16">${icon("alert")}<div>Если у вас есть ZIP-копия, сначала сохраните её. Дальше можно только стереть недоступные данные и начать заново.</div></div>
            <button class="btn btn-danger mt-16" id="vault-reset">Стереть локальные данные</button>
          </section>`;
        $("#vault-reset").addEventListener("click", async () => {
          if (confirm("Удалить все локальные профили и записи без возможности восстановления?")) await resetLocalVault();
        });
        return;
      }
      app.innerHTML = `
        <section class="card pad" style="max-width:620px;margin:20px auto">
          <span class="eyebrow">${isNew ? "Новое защищённое хранилище" : "Хранилище заблокировано"}</span>
          <h1 style="font-size:clamp(28px,5vw,40px);margin-top:8px">${isNew ? "Защитите свою голосовую библиотеку." : "Введите пароль."}</h1>
          <p class="lead" style="margin-top:10px">${isNew ? "Данные шифруются в браузере ключом из вашего пароля. Пароль не сохраняется и не отправляется на сервер." : "Аудио и метаданные зашифрованы. Ключ существует только в памяти этой вкладки."}</p>
          <div class="notice warn mt-16">${icon("alert")}<div>${isNew ? "Пароль нельзя восстановить. Если забыть его, записи в этом браузере останутся зашифрованными навсегда. Делайте ZIP-экспорт." : "Пароль не хранится. Без него данные расшифровать невозможно."}</div></div>
          <form id="vault-form" class="stack mt-16" style="gap:0">
            <div class="field" style="margin-top:4px"><label for="vault-pass">Пароль${isNew ? " (минимум 8 символов)" : ""}</label><input class="input" id="vault-pass" type="password" minlength="8" required autocomplete="${isNew ? "new-password" : "current-password"}" autofocus></div>
            ${isNew ? `<div class="field"><label for="vault-pass2">Повторите пароль</label><input class="input" id="vault-pass2" type="password" minlength="8" required autocomplete="new-password"></div><label class="checkbox mt-8"><input type="checkbox" id="vault-understand"><span><b>Я понимаю, что пароль не восстанавливается</b><small>ZIP-экспорт — единственная резервная копия.</small></span></label>` : ""}
            <div class="notice bad mt-16" id="vault-error" hidden>${icon("alert")}<div></div></div>
            <div class="modal-actions" style="justify-content:flex-start"><button class="btn btn-primary btn-lg" type="submit">${isNew ? "Создать защищённое хранилище" : "Открыть студию"}</button></div>
          </form>
          ${!isNew ? `<button type="button" class="btn btn-sm btn-ghost mt-16" id="vault-forgot">Забыли пароль? Стереть локальные данные</button>` : ""}
          <p class="tiny faint mt-16">Шифрование AES-256-GCM, ключ из PBKDF2-SHA-256. Это защищает данные at rest: без пароля содержимое IndexedDB не прочитать. Активная вредоносная страница на том же origin всё ещё может перехватить ввод, пока вкладка открыта.</p>
        </section>`;
      const form = $("#vault-form");
      const error = $("#vault-error");
      const showError = (message) => { error.hidden = false; $("div", error).textContent = message; };
      $("#vault-forgot")?.addEventListener("click", async () => {
        if (confirm("Пароль нельзя восстановить. Стереть все локальные профили и записи?")) await resetLocalVault();
      });
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const pass = $("#vault-pass").value;
        if (pass.length < 8) { showError("Пароль должен быть не короче 8 символов"); return; }
        try {
          if (isNew) {
            if (pass !== $("#vault-pass2").value) { showError("Пароли не совпадают"); return; }
            if (!$("#vault-understand").checked) { showError("Подтвердите, что пароль нельзя восстановить"); return; }
            await createVault(pass);
          } else {
            await openVault(pass, config);
          }
          $("input", form).value = "";
          resolve(true);
        } catch (err) {
          showError(err?.message === "Неверный пароль" ? "Неверный пароль" : "Не удалось открыть хранилище. Проверьте браузер.");
        }
      });
    });
  }

  /* -------------------------------- audio -------------------------------- */

  class Recorder {
    constructor() {
      this.active = false;
      this.chunks = [];
      this.samples = 0;
      this.sampleRate = 0;
      this.mode = "worklet";
      this.capturePath = "web-audio-pcm";
      this._timer = null;
    }

    async start(deviceId) {
      const audio = {
        channelCount: 1,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      };
      if (deviceId) audio.deviceId = { exact: deviceId };
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({ audio, video: false });
      } catch (error) {
        if (error?.name === "OverconstrainedError" || error?.name === "NotFoundError") {
          this.stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        } else {
          throw error;
        }
      }
      this.ctx = new (window.AudioContext || window.webkitAudioContext)();
      if (this.ctx.state === "suspended") {
        await Promise.race([
          this.ctx.resume(),
          new Promise((_, reject) => setTimeout(() => reject(new Error("AudioContext заблокирован браузером")), 2500)),
        ]);
      }
      this.source = this.ctx.createMediaStreamSource(this.stream);
      this.chunks = [];
      this.samples = 0;
      this.mode = "worklet";
      this.capturePath = "web-audio-pcm";
      let workletReady = false;
      try {
        const moduleUrl = new URL("./assets/recorder-worklet.js", window.location.href).href;
        await Promise.race([
          this.ctx.audioWorklet.addModule(moduleUrl),
          new Promise((_, reject) => setTimeout(() => reject(new Error("AudioWorklet timeout")), 1500)),
        ]);
        this.node = new AudioWorkletNode(this.ctx, "luna-pcm-recorder", { channelCount: 1, channelCountMode: "explicit" });
        this.node.port.onmessage = (event) => {
          if (event.data instanceof Float32Array) {
            this.chunks.push(event.data);
            this.samples += event.data.length;
          }
        };
        workletReady = true;
      } catch (error) {
        console.warn("AudioWorklet unavailable, fallback to ScriptProcessor", error);
      }
      if (!workletReady) {
        this.mode = "scriptprocessor";
        this.capturePath = "web-audio-scriptprocessor";
        this.node = this.ctx.createScriptProcessor(4096, 1, 1);
        this.node.onaudioprocess = (event) => {
          if (!this.active) return;
          const input = event.inputBuffer.getChannelData(0);
          const copy = new Float32Array(input.length);
          copy.set(input);
          this.chunks.push(copy);
          this.samples += copy.length;
        };
      }
      const mute = this.ctx.createGain();
      mute.gain.value = 0;
      this.source.connect(this.node);
      this.node.connect(mute);
      mute.connect(this.ctx.destination);
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0.4;
      this.source.connect(this.analyser);
      this.sampleRate = this.ctx.sampleRate;
      this.active = true;
      this._time = new Float32Array(this.analyser.fftSize);
      this._timer = setInterval(() => {
        if (this.active && this.seconds >= MAX_RECORD_SECONDS) {
          notify("Достигнут лимит 2 минуты — запись остановлена", "warn");
          stopRecording();
        }
      }, 500);
      return this;
    }

    get seconds() { return this.sampleRate ? this.samples / this.sampleRate : 0; }

    level() {
      if (!this.analyser) return { rms: 0, db: -120, normalized: 0, clipping: false };
      this.analyser.getFloatTimeDomainData(this._time);
      let sum = 0, peak = 0;
      for (let i = 0; i < this._time.length; i += 1) {
        const v = this._time[i];
        sum += v * v;
        if (Math.abs(v) > peak) peak = Math.abs(v);
      }
      const rms = Math.sqrt(sum / this._time.length);
      const db = 20 * Math.log10(Math.max(rms, 1e-6));
      return { rms, db, normalized: Math.max(0, Math.min(1, (db + 60) / 60)), clipping: peak >= 0.999 };
    }

    waveform(bars) {
      if (!this.analyser) return null;
      this.analyser.getFloatTimeDomainData(this._time);
      const out = new Float32Array(bars);
      const step = Math.max(1, Math.floor(this._time.length / bars));
      for (let i = 0; i < bars; i += 1) {
        let peak = 0;
        for (let j = 0; j < step; j += 1) {
          const value = Math.abs(this._time[i * step + j] || 0);
          if (value > peak) peak = value;
        }
        out[i] = peak;
      }
      return out;
    }

    async stop() {
      if (!this.active) return null;
      const capturePath = this.capturePath;
      const mode = this.mode;
      this.active = false;
      if (this._timer) clearInterval(this._timer);
      try {
        if (this.mode === "worklet" && this.node?.port) {
          this.node.port.postMessage({ command: "stop" });
          await new Promise((resolve) => setTimeout(resolve, 90));
        } else {
          await new Promise((resolve) => setTimeout(resolve, 40));
        }
        const sampleRate = this.sampleRate;
        const duration = this.seconds;
        const peaks = pcmPeaks(this.chunks, 320);
        const quality = analyzePcm(this.chunks, sampleRate);
        const blob = encodeWav(this.chunks, sampleRate);
        return { blob, duration, sampleRate, peaks, quality, capturePath, mode };
      } finally {
        this.dispose();
      }
    }

    dispose() {
      if (this._timer) clearInterval(this._timer);
      try { this.stream?.getTracks().forEach((track) => track.stop()); } catch { /* ignore */ }
      try {
        if (this.mode === "scriptprocessor" && this.node) this.node.onaudioprocess = null;
        this.node?.disconnect(); this.source?.disconnect();
      } catch { /* ignore */ }
      try { this.ctx?.close(); } catch { /* ignore */ }
      this.analyser = null; this.source = null; this.node = null; this.stream = null; this.ctx = null;
    }
  }

  function encodeWav(chunks, sampleRate) {
    const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const buffer = new ArrayBuffer(44 + total * 2);
    const view = new DataView(buffer);
    const write = (offset, text) => { for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i)); };
    write(0, "RIFF"); view.setUint32(4, 36 + total * 2, true); write(8, "WAVE");
    write(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true);
    view.setUint16(32, 2, true); view.setUint16(34, 16, true); write(36, "data");
    view.setUint32(40, total * 2, true);
    let offset = 44;
    for (const chunk of chunks) {
      for (let i = 0; i < chunk.length; i += 1) {
        const s = Math.max(-1, Math.min(1, chunk[i]));
        view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
        offset += 2;
      }
    }
    return new Blob([buffer], { type: "audio/wav" });
  }

  function pcmPeaks(chunks, buckets) {
    const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    if (!total) return new Array(buckets).fill(0);
    const peaks = new Array(buckets).fill(0);
    let index = 0;
    for (const chunk of chunks) {
      for (let i = 0; i < chunk.length; i += 1) {
        const bucket = Math.min(buckets - 1, Math.floor((index / total) * buckets));
        const value = Math.abs(chunk[i]);
        if (value > peaks[bucket]) peaks[bucket] = value;
        index += 1;
      }
    }
    return peaks.map((v) => Math.round(Math.min(1, v) * 10000) / 10000);
  }

  function analyzePcm(chunks, sampleRate) {
    const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    if (!total) return { state: "error", title: "Пустая запись", message: "Нет аудиосэмплов." };
    const stride = Math.max(1, Math.floor(total / 400000));
    let index = 0, sum = 0, peak = 0, clipped = 0, count = 0;
    const windows = [];
    const winTarget = Math.max(24, Math.floor(sampleRate * 0.03 / stride));
    let winSum = 0, winCount = 0;
    for (const chunk of chunks) {
      for (let i = 0; i < chunk.length; i += stride) {
        const v = chunk[i];
        sum += v * v;
        const abs = Math.abs(v);
        if (abs > peak) peak = abs;
        if (abs >= 0.995) clipped += 1;
        count += 1;
        winSum += v * v; winCount += 1;
        if (winCount >= winTarget) {
          windows.push(20 * Math.log10(Math.max(Math.sqrt(winSum / winCount), 1e-7)));
          winSum = 0; winCount = 0;
        }
        index += 1;
      }
    }
    if (winCount > winTarget / 2) windows.push(20 * Math.log10(Math.max(Math.sqrt(winSum / winCount), 1e-7)));
    const rms = 20 * Math.log10(Math.max(Math.sqrt(sum / count), 1e-7));
    const peakDb = 20 * Math.log10(Math.max(peak, 1e-7));
    const ordered = windows.slice().sort((a, b) => a - b);
    const p10 = ordered[Math.max(0, Math.floor(ordered.length * 0.1))] ?? -120;
    const p90 = ordered[Math.min(ordered.length - 1, Math.floor(ordered.length * 0.9))] ?? -120;
    const snr = Math.max(0, p90 - p10);
    const clipping = (clipped / count) * 100;
    const duration = total / sampleRate;
    let stateName = "good", title = "Хорошая запись", message = "Запись пригодна. Прослушайте её перед сохранением.", advice = [];
    if (duration < 0.8) {
      stateName = "short"; title = "Слишком коротко"; message = "Запись почти пустая — перезапишите фрагмент.";
    } else if (clipping > 0.02 || peakDb >= -0.1) {
      stateName = "clipping"; title = "Перегрузка микрофона"; message = "Сигнал упирается в максимум — будут искажения.";
      advice = ["Отодвиньте микрофон или говорите тише", "Перезапишите фрагмент"];
    } else if (rms < -42) {
      stateName = "too_quiet"; title = "Слишком тихо"; message = "Подойдите ближе к микрофону и проверьте уровень входа.";
      advice = ["Проверьте разрешение микрофона", "Перезапишите фрагмент"];
    } else if (p10 > -34 || snr < 12) {
      stateName = "noisy"; title = "Слышен посторонний шум"; message = "Фон мешает чистоте записи.";
      advice = ["Выключите вентилятор и уведомления", "Перезапишите в тихом месте"];
    } else if (snr >= 30 && duration <= 60 && peakDb <= -3) {
      stateName = "excellent"; title = "Отличная запись"; message = "Чистый сигнал с хорошим запасом по уровню.";
    }
    return {
      state: stateName, title, message, advice,
      metrics: { duration_s: duration, sample_rate: sampleRate, peak_dbfs: Number(peakDb.toFixed(1)), rms_dbfs: Number(rms.toFixed(1)), noise_floor_dbfs: Number(p10.toFixed(1)), snr_db: Number(snr.toFixed(1)), clipping_pct: Number(clipping.toFixed(4)) },
    };
  }

  function qualityBadge(take) {
    const map = {
      excellent: ["ok", "Отлично"], good: ["accent", "Хорошо"], too_quiet: ["warn", "Тихо"],
      noisy: ["warn", "Шум"], clipping: ["bad", "Перегрузка"], short: ["bad", "Коротко"], error: ["bad", "Ошибка"],
    };
    const [cls, label] = map[take.quality?.state] || ["", take.quality?.title || "Без оценки"];
    return `<span class="badge ${cls}">${esc(take.quality?.title || label)}</span>`;
  }

  function statusBadge(take) {
    if (take.status === "accepted") return '<span class="badge ok">Принята</span>';
    if (take.status === "superseded") return '<span class="badge">Заменена</span>';
    return '<span class="badge warn">Черновик</span>';
  }

  /* -------------------------------- ZIP/export -------------------------------- */

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  async function exportPackage(profile, takes, includeDrafts) {
    if (!window.LunaPackage) throw new Error("Модуль экспорта не загрузился");
    const selected = takes.filter((t) => includeDrafts ? t.status !== "rejected" : t.status === "accepted");
    const bytes = selected.reduce((sum, t) => sum + (t.bytes || t.blob?.size || 0), 0);
    if (bytes > MAX_PACKAGE_MB * 1024 * 1024) throw new Error(`Пакет больше ${MAX_PACKAGE_MB} МБ. Удалите лишние записи или экспортируйте частями.`);
    setBusy(true, "Собираю пакет…");
    try {
      const result = await window.LunaPackage.buildPackage({
        profile, takes, appVersion: APP_VERSION, includeDrafts,
        getAudio: async (take) => take.blob || dbGetAudio(take.id),
        onProgress: (done, total, text) => setBusy(true, `${text} ${done}/${total}`),
      });
      downloadBlob(result.blob, result.filename);
      state.lastExport = new Date().toISOString();
      await metaSet(`lastExport:${profile.id}`, state.lastExport);
      notify(`Пакет готов: ${fmtBytes(result.totalBytes)}`, "ok");
      return result;
    } finally {
      setBusy(false);
    }
  }

  /* ------------------------------- recording ------------------------------- */

  function getTasks(mode) {
    if (!state.corpus) return [];
    if (mode === "interview") {
      return (state.corpus.web?.interview || []).map((q) => ({
        id: q.id, text: q.text, prompt: q.text, hint: q.hint, category: "interview",
        seconds: q.seconds || 45, kind: "interview",
      }));
    }
    if (mode === "free") {
      if (!state.freeTask) {
        const prompts = state.corpus.web?.free_prompts || [];
        const text = prompts.length ? prompts[0] : "Расскажите о том, что вас сейчас занимает.";
        state.freeTask = { id: "free", text, prompt: text, hint: "Говорите своими словами 20–60 секунд. После записи введите и подтвердите расшифровку.", category: "free_speech", seconds: 45, kind: "free" };
      }
      return [state.freeTask];
    }
    return (state.corpus.phrases || [])
      .filter((p) => (p.programs || []).includes(mode))
      .map((p) => ({
        id: p.id, text: p.text, prompt: p.text, hint: p.note || "", category: p.category,
        seconds: p.est_seconds || 5, kind: "read", difficulty: p.difficulty,
      }));
  }

  function acceptedTaskIds(profileId, mode) {
    return new Set(state.takes
      .filter((t) => t.profileId === profileId && t.mode === mode && t.status === "accepted")
      .map((t) => t.promptId));
  }

  function progressInfo(profileId, mode) {
    const tasks = getTasks(mode);
    const accepted = acceptedTaskIds(profileId, mode);
    return { total: tasks.length, done: tasks.filter((t) => accepted.has(t.id)).length };
  }

  function currentTask() {
    const tasks = getTasks(state.mode);
    return tasks[Math.max(0, Math.min(state.cursor, tasks.length - 1))] || null;
  }

  function currentTake() {
    const task = currentTask();
    if (!task) return null;
    const candidates = state.takes
      .filter((t) => t.profileId === state.profileId && t.mode === state.mode && t.promptId === task.id && t.status !== "superseded")
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return candidates[0] || null;
  }

  async function loadTakes(profileId = state.profileId) {
    state.takes = profileId ? await dbTakesFor(profileId) : [];
    state.take = currentTake();
  }

  function saveSession() {
    metaSet("session", { profileId: state.profileId, mode: state.mode, cursor: state.cursor });
    metaSet(`progress:${state.profileId}:${state.mode}`, state.cursor);
  }

  async function startRecording() {
    if (state.saving || state.recording) return;
    const profile = currentProfile();
    if (!profile) { notify("Сначала создайте профиль", "warn"); return; }
    if (state.micTest) stopMicCheck("Проверка микрофона остановлена.");
    if (profile.revokedAt || !profile.consent.record_store || !profile.consent.process_audio) {
      notify("Нет действующего разрешения на запись", "warn");
      openConsent(profile.id);
      return;
    }
    const recorder = new Recorder();
    try {
      await recorder.start(state.micId);
    } catch (error) {
      recorder.dispose();
      const msg = error?.name === "NotAllowedError"
        ? "Разрешите доступ к микрофону в настройках браузера и повторите."
        : error?.name === "NotFoundError"
          ? "Микрофон не найден. Подключите его и обновите страницу."
          : `Не удалось начать запись: ${error.message || error}`;
      notify(msg, "err");
      return;
    }
    state.recording = recorder;
    await refreshMics(true);
    render();
    startWaveLoop();
  }

  async function stopRecording() {
    const recorder = state.recording;
    if (!recorder) return;
    state.recording = null;
    state.saving = true;
    render();
    let result;
    try { result = await recorder.stop(); }
    catch (error) { state.saving = false; render(); notify("Не удалось завершить запись", "err"); return; }
    if (!result || result.duration < 0.35) {
      state.saving = false; render(); notify("Слишком короткая запись — попробуйте ещё раз", "warn"); return;
    }
    try {
      await persistTake(result);
    } catch (error) {
      state.saving = false; render(); notify(error.message, "err");
    }
  }

  function cancelRecording(message = "") {
    const recorder = state.recording;
    state.recording = null;
    if (recorder) recorder.dispose();
    state.saving = false;
    if (message) notify(message, "warn");
    render();
  }

  async function persistTake(result) {
    const task = currentTask();
    const profile = currentProfile();
    if (!task || !profile) throw new Error("Не выбрано задание");
    if (profile.revokedAt || !profile.consent.record_store || !profile.consent.process_audio) {
      throw new Error("Согласие отозвано — запись не сохранена");
    }
    const id = uuid();
    const take = {
      id, profileId: profile.id, mode: state.mode, promptId: task.id, taskText: task.text,
      question: task.kind === "interview" ? task.text : "",
      transcript: "", transcriptConfirmed: false, status: "draft",
      blob: result.blob, mime: "audio/wav", bytes: result.blob.size,
      duration: result.duration, sampleRate: result.sampleRate,
      channels: 1, bitDepth: 16, capturePath: result.capturePath || "web-audio-pcm",
      peaks: result.peaks, quality: result.quality, createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(), appVersion: APP_VERSION,
    };
    try {
      const existingDraft = state.takes.find((t) => t.profileId === profile.id && t.mode === state.mode && t.promptId === task.id && t.status === "draft");
      if (existingDraft) await dbDeleteTake(existingDraft.id);
      if (profile.revokedAt || !profile.consent.record_store || !profile.consent.process_audio) {
        throw new Error("Согласие отозвано — запись не сохранена");
      }
      await dbPutTake(take);
    } catch (error) {
      if (error?.name === "QuotaExceededError") {
        throw new Error("Хранилище браузера заполнено. Экспортируйте пакет и удалите старые записи.");
      }
      throw new Error(`Не удалось сохранить запись в браузере: ${error.message || error}`);
    }
    state.takes = state.takes.filter((t) => t.id !== take.id).concat(take);
    state.takes.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    state.take = take;
    state.saving = false;
    saveSession();
    await estimateStorage();
    render();
    notify("Запись сохранена в браузере. Прослушайте и примите.", "ok");
  }

  async function acceptTake() {
    const take = state.take;
    if (!take) return;
    if (take.status === "accepted") { goNext(); return; }
    if (take.mode === "free" || take.mode === "interview") {
      const textarea = $("#transcript-input");
      const confirmed = $("#transcript-confirm");
      if (textarea) {
        take.transcript = textarea.value.trim();
        take.transcriptConfirmed = !!confirmed?.checked;
      }
      if (!take.transcriptConfirmed || !take.transcript) {
        notify("Для свободной речи и интервью нужна подтверждённая расшифровка", "warn");
        return;
      }
    }
    take.status = "accepted";
    take.updatedAt = new Date().toISOString();
    const previous = state.takes.filter((t) => t.id !== take.id && t.profileId === take.profileId && t.mode === take.mode && t.promptId === take.promptId && t.status === "accepted");
    for (const old of previous) { old.status = "superseded"; old.updatedAt = new Date().toISOString(); await dbPut("takes", old); }
    await dbPut("takes", take);
    state.take = take;
    saveSession();
    await estimateStorage();
    notify("Фрагмент принят");
    if (state.settings.autoNext) goNext();
    else render();
  }

  function goNext(skipAccepted = true) {
    const tasks = getTasks(state.mode);
    if (!tasks.length) return;
    const accepted = acceptedTaskIds(state.profileId, state.mode);
    let next = state.cursor + 1;
    if (skipAccepted) while (next < tasks.length && accepted.has(tasks[next].id)) next += 1;
    if (next >= tasks.length) {
      notify("Это последнее задание программы. Можно перейти в библиотеку или экспорт.", "warn");
      state.cursor = tasks.length - 1;
    } else {
      state.cursor = next;
    }
    state.take = currentTake();
    saveSession();
    render();
  }

  function goPrev() {
    const tasks = getTasks(state.mode);
    if (!tasks.length) return;
    state.cursor = Math.max(0, state.cursor - 1);
    state.take = currentTake();
    saveSession();
    render();
  }

  async function deleteTake(id) {
    const take = state.takes.find((t) => t.id === id);
    if (!take) return;
    const ok = await confirmDialog({ title: "Удалить запись?", message: "Аудио и метаданные будут удалены из этого браузера без возможности отмены.", confirmLabel: "Удалить", danger: true });
    if (!ok) return;
    await dbDeleteTake(id);
    state.takes = state.takes.filter((t) => t.id !== id);
    if (state.take?.id === id) state.take = currentTake();
    await estimateStorage();
    render();
    notify("Запись удалена");
  }

  async function reRecord() {
    await startRecording();
  }

  async function saveTranscript(takeId) {
    const take = state.takes.find((t) => t.id === takeId);
    if (!take) return;
    const text = ($("#transcript-input")?.value || "").trim();
    const confirmed = !!$("#transcript-confirm")?.checked;
    if (confirmed && !text) { notify("Введите текст перед подтверждением", "warn"); return; }
    take.transcript = text;
    take.transcriptConfirmed = confirmed;
    take.updatedAt = new Date().toISOString();
    await dbPut("takes", take);
    if (state.take?.id === take.id) state.take = take;
    closeModal();
    render();
    notify("Текст сохранён");
  }

  /* -------------------------------- profiles -------------------------------- */

  function consentDefaults(extra = {}) {
    return {
      record_store: false, process_audio: false, clone_voice: false, train_models: false,
      local_use: false, publish: false, commercial: false, ...extra,
    };
  }

  function openCreateProfile() {
    openModal(`
      <div class="modal-head"><div><h2>Голосовой профиль</h2><p class="modal-sub">Каждый человек — отдельный профиль и отдельное согласие.</p></div><button class="icon-btn" data-action="close-modal" aria-label="Закрыть">${icon("x")}</button></div>
      <form id="profile-form">
        <div class="field-row">
          <div class="field"><label for="pf-name">Имя или псевдоним</label><input class="input" id="pf-name" required maxlength="80" placeholder="Например, Анна"></div>
          <div class="field"><label for="pf-kind">Кто это</label><select class="select" id="pf-kind"><option value="owner">Владелец устройства</option><option value="guest">Приглашённый диктор</option></select></div>
        </div>
        <div class="field"><label for="pf-lang">Язык</label><select class="select" id="pf-lang"><option value="ru-RU">Русский</option><option value="en-US">Английский</option><option value="mixed">Смешанный русско-английский</option></select></div>
        <div class="field"><label for="pf-notes">Заметка (необязательно)</label><input class="input" id="pf-notes" maxlength="240" placeholder="Микрофон, комната, цель записи"></div>
        <div class="sep mt-16"></div>
        <p class="tiny muted mt-16">Я подтверждаю, что записываю свой голос добровольно и понимаю: аудио хранится только в этом браузере. Клонирование, обучение, публикация и коммерция — отдельные разрешения.</p>
        <div class="stack mt-16" style="gap:6px">
          ${CONSENT_ORDER.map((key) => `<label class="checkbox"><input type="checkbox" name="consent" value="${key}"><span><b>${esc(CONSENT_LABELS[key][0])}${key === "record_store" || key === "process_audio" ? " · обязательно" : ""}</b><small>${esc(CONSENT_LABELS[key][1])}</small></span></label>`).join("")}
        </div>
        <label class="checkbox mt-8" id="adult-row" style="display:none"><input type="checkbox" id="pf-adult"><span><b>Диктор совершеннолетний</b><small>Для приглашённых дикторов обязательно.</small></span></label>
        <label class="checkbox mt-8"><input type="checkbox" id="pf-third"><span><b>Это не голос третьего лица</b><small>Я не создаю профиль другого человека без его участия.</small></span></label>
        <p class="tiny faint">Чтобы создать профиль, отметьте «Запись и хранение», «Обработка» и подтверждение выше.</p>
        <div class="notice warn mt-16">${icon("alert")}<div>Публикация и коммерческое использование по умолчанию выключены. Разрешение на запись не означает согласие на клонирование или обучение.</div></div>
        <div class="modal-actions"><button type="button" class="btn btn-ghost" data-action="close-modal">Отмена</button><button class="btn btn-primary" type="submit" id="pf-submit" disabled>${icon("plus")} Создать профиль</button></div>
      </form>`);
    const host = $("#modal-body");
    const kind = $("#pf-kind", host);
    const adultRow = $("#adult-row", host);
    const submit = $("#pf-submit", host);
    const validate = () => {
      const checked = new Set($$('input[name="consent"]:checked', host).map((i) => i.value));
      const adultOk = kind.value !== "guest" || $("#pf-adult", host).checked;
      submit.disabled = !(checked.has("record_store") && checked.has("process_audio") && adultOk && $("#pf-third", host).checked);
    };
    kind.addEventListener("change", () => { adultRow.style.display = kind.value === "guest" ? "flex" : "none"; validate(); });
    host.addEventListener("change", validate);
    $("#profile-form", host).addEventListener("submit", async (event) => {
      event.preventDefault();
      const name = $("#pf-name", host).value.trim();
      if (!name) { notify("Укажите имя", "warn"); return; }
      const consent = consentDefaults();
      $$('input[name="consent"]').forEach((input) => { consent[input.value] = input.checked; });
      const profile = {
        id: uuid(), name, kind: kind.value, language: $("#pf-lang", host).value,
        notes: $("#pf-notes", host).value.trim(), createdAt: new Date().toISOString(),
        consent, consentVersion: "web-consent-v1",
        adultConfirmed: kind.value === "guest" ? $("#pf-adult", host).checked : true,
        revokedAt: null,
      };
      await dbPut("profiles", profile);
      state.profiles.push(profile);
      state.profileId = profile.id;
      localStorage.setItem("lunaweb.profile", profile.id);
      state.cursor = 0;
      await loadTakes(profile.id);
      saveSession();
      await requestPersistStorage();
      closeModal();
      const wasRecord = location.hash === "#/record";
      location.hash = "#/record";
      if (wasRecord) await render();
      notify("Профиль создан. Начинайте с микрофона и коротких фраз.", "ok");
    });
  }

  function openConsent(profileId) {
    const profile = state.profiles.find((p) => p.id === profileId);
    if (!profile) return;
    const c = profile.consent || {};
    openModal(`
      <div class="modal-head"><div><h2>Разрешения · ${esc(profile.name)}</h2><p class="modal-sub">Изменения сохраняются локально и попадут в ZIP-пакет.</p></div><button class="icon-btn" data-action="close-modal" aria-label="Закрыть">${icon("x")}</button></div>
      <div class="stack" style="gap:7px">
        ${CONSENT_ORDER.map((key) => `<label class="checkbox"><input type="checkbox" data-consent="${key}" ${c[key] ? "checked" : ""}><span><b>${esc(CONSENT_LABELS[key][0])}</b><small>${esc(CONSENT_LABELS[key][1])}</small></span></label>`).join("")}
      </div>
      ${profile.revokedAt ? `<div class="notice bad mt-16">${icon("alert")}<div>Согласие отозвано ${esc(fmtDate(profile.revokedAt))}. Чтобы снова записывать, включите запись и обработку.</div></div>` : ""}
      <div class="notice warn mt-16">${icon("shield")}<div>Публикация и коммерция по умолчанию выключены. Отзыв не удаляет уже скачанные ZIP-копии.</div></div>
      <div class="modal-actions"><button class="btn btn-danger" data-action="revoke-profile" data-profile="${profile.id}">Отозвать всё</button><span class="grow"></span><button class="btn btn-ghost" data-action="close-modal">Отмена</button><button class="btn btn-primary" data-action="save-consent" data-profile="${profile.id}">Сохранить</button></div>`);
  }

  async function saveConsent(profileId) {
    if (state.recording || state.saving) { notify("Остановите запись перед изменением разрешений", "warn"); return; }
    const profile = state.profiles.find((p) => p.id === profileId);
    if (!profile) return;
    const next = { ...profile.consent };
    $$("[data-consent]", $("#modal-body")).forEach((input) => { next[input.dataset.consent] = input.checked; });
    if (!next.record_store || !next.process_audio) {
      notify("Запись и обработка обязательны для активного профиля", "warn"); return;
    }
    profile.consent = next;
    profile.revokedAt = null;
    profile.updatedAt = new Date().toISOString();
    await dbPut("profiles", profile);
    closeModal(); render(); notify("Разрешения обновлены");
  }

  async function revokeProfile(profileId) {
    const profile = state.profiles.find((p) => p.id === profileId);
    if (!profile) return;
    const ok = await confirmDialog({ title: "Отозвать согласие?", message: "Все разрешения будут выключены, запись остановится. Записи останутся в библиотеке, пока вы их не удалите.", confirmLabel: "Отозвать", danger: true });
    if (!ok) return;
    if (state.recording) cancelRecording("Запись отменена: согласие отзывается");
    profile.consent = consentDefaults();
    profile.revokedAt = new Date().toISOString();
    await dbPut("profiles", profile);
    closeModal(); render(); notify("Согласие отозвано. Запись и синтез недоступны.", "warn");
  }

  async function deleteProfile(profileId) {
    const profile = state.profiles.find((p) => p.id === profileId);
    if (!profile) return;
    const ok = await confirmDialog({ title: `Удалить профиль «${profile.name}»?`, message: "Будут удалены все записи профиля из этого браузера. Скачанные ZIP-копии невозможно отозвать.", confirmLabel: "Удалить навсегда", danger: true });
    if (!ok) return;
    const takes = await dbTakesFor(profileId);
    for (const take of takes) await dbDeleteTake(take.id);
    await dbDelete("profiles", profileId);
    state.profiles = state.profiles.filter((p) => p.id !== profileId);
    if (state.profileId === profileId) {
      state.profileId = state.profiles[0]?.id || "";
      localStorage.setItem("lunaweb.profile", state.profileId);
      state.takes = []; state.take = null;
    }
    closeModal();
    await estimateStorage();
    if (!state.profiles.length) location.hash = "#/";
    render();
    notify("Профиль и записи удалены");
  }

  /* -------------------------------- storage -------------------------------- */

  async function estimateStorage() {
    if (!navigator.storage?.estimate) return;
    try {
      const estimate = await navigator.storage.estimate();
      state.storage = { usage: estimate.usage || 0, quota: estimate.quota || 0 };
      updateStoragePill();
      if (state.storage.quota && state.storage.usage / state.storage.quota > 0.8 && !state.storageWarned) {
        state.storageWarned = true;
        notify("Браузерное хранилище заполнено на 80%. Скачайте ZIP-копию.", "warn");
      }
    } catch { /* ignore */ }
  }

  async function requestPersistStorage() {
    try { await navigator.storage?.persist?.(); } catch { /* ignore */ }
  }

  function updateStoragePill() {
    const pill = $("#storage-pill");
    const label = $("#storage-label");
    if (!pill || !label) return;
    const usage = state.storage.usage, quota = state.storage.quota;
    const ratio = quota ? usage / quota : 0;
    pill.classList.toggle("warn", ratio > 0.8);
    pill.classList.toggle("danger", ratio > 0.95);
    label.textContent = quota ? `${fmtBytes(usage)} / ${fmtBytes(quota)}` : "Локально";
  }

  /* -------------------------------- players -------------------------------- */

  let currentAudio = null;
  function clearPlayerUrls() {
    if (currentAudio) { try { currentAudio.pause(); } catch { /* ignore */ } currentAudio = null; }
    for (const url of state.playerUrls) URL.revokeObjectURL(url);
    state.playerUrls = [];
  }

  async function mountPlayer(container, take) {
    if (!take) { container.innerHTML = '<span class="tiny faint">Аудио недоступно</span>'; return; }
    container.innerHTML = `<div class="player">
      <button class="player-btn" type="button" aria-label="Воспроизвести">${icon("play")}</button>
      <div class="player-track" tabindex="0" role="slider" aria-label="Позиция воспроизведения" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><canvas></canvas></div>
      <span class="player-time">0:00</span>
    </div>`;
    const player = $(".player", container);
    const button = $(".player-btn", player);
    const track = $(".player-track", player);
    const canvas = $("canvas", player);
    const time = $(".player-time", player);
    const peaks = take.peaks || [];
    let audio = null;
    let blob = take.blob || null;
    let usingFallback = false;
    const draw = (progress = 0) => drawPeaks(canvas, peaks, progress);
    draw(0);
    const ensureAudio = async () => {
      if (audio) return audio;
      if (!blob) blob = await dbGetAudio(take.id);
      if (!blob) throw new Error("Аудио недоступно");
      const url = URL.createObjectURL(blob);
      state.playerUrls.push(url);
      audio = new Audio(url);
      audio.preload = "metadata";
      audio.addEventListener("play", () => { button.innerHTML = icon("pause"); button.setAttribute("aria-label", "Пауза"); });
      audio.addEventListener("pause", () => { button.innerHTML = icon("play"); button.setAttribute("aria-label", "Воспроизвести"); });
      audio.addEventListener("ended", () => { button.innerHTML = icon("play"); button.setAttribute("aria-label", "Воспроизвести"); });
      audio.addEventListener("timeupdate", () => {
        const ratio = audio.duration ? audio.currentTime / audio.duration : 0;
        draw(ratio);
        track.setAttribute("aria-valuenow", String(Math.round(ratio * 100)));
        time.textContent = fmtClock(audio.currentTime || 0);
      });
      audio.addEventListener("loadedmetadata", () => { draw(0); time.textContent = fmtClock(audio.duration || take.duration || 0); });
      audio.addEventListener("error", () => {
        if (usingFallback) { notify("Браузер не воспроизводит этот WAV", "err"); return; }
        usingFallback = true;
        notify("Не удалось воспроизвести; попробуйте скачать файл", "warn");
      });
      return audio;
    };
    const playPause = async () => {
      try {
        const next = await ensureAudio();
        if (currentAudio && currentAudio !== next) currentAudio.pause();
        if (next.paused) { await next.play(); currentAudio = next; }
        else next.pause();
      } catch (error) {
        notify(error?.message === "Аудио недоступно" ? "Аудио недоступно" : "Не удалось воспроизвести аудио", "err");
      }
    };
    const seek = async (ratio) => {
      try {
        const next = await ensureAudio();
        if (!next.duration) return;
        next.currentTime = Math.max(0, Math.min(1, ratio)) * next.duration;
        track.setAttribute("aria-valuenow", String(Math.round(Math.max(0, Math.min(1, ratio)) * 100)));
      } catch { /* handled by play */ }
    };
    button.addEventListener("click", playPause);
    track.addEventListener("click", (event) => {
      const rect = track.getBoundingClientRect();
      seek((event.clientX - rect.left) / rect.width);
    });
    track.addEventListener("keydown", async (event) => {
      if (event.key === "ArrowRight" || event.key === "ArrowUp") { event.preventDefault(); const next = await ensureAudio().catch(() => null); if (next?.duration) seek(next.currentTime / next.duration + 0.05); }
      if (event.key === "ArrowLeft" || event.key === "ArrowDown") { event.preventDefault(); const next = await ensureAudio().catch(() => null); if (next?.duration) seek(next.currentTime / next.duration - 0.05); }
      if (event.key === " " || event.key === "Enter") { event.preventDefault(); playPause(); }
    });
  }

  function roundedRect(ctx, x, y, width, height, radius) {
    if (typeof ctx.roundRect === "function") ctx.roundRect(x, y, width, height, radius);
    else ctx.rect(x, y, width, height);
  }

  function drawPeaks(canvas, peaks, progress) {
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = canvas.clientWidth || 220;
    const height = canvas.clientHeight || 34;
    if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
      canvas.width = Math.floor(width * dpr); canvas.height = Math.floor(height * dpr);
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const dark = document.documentElement.dataset.theme === "dark";
    const data = peaks.length ? peaks : new Array(64).fill(0.05);
    const peak = Math.max(0.02, ...data);
    const bars = Math.min(72, data.length);
    const gap = 1.4;
    const barWidth = Math.max(1, (width - gap * (bars - 1)) / bars);
    for (let i = 0; i < bars; i += 1) {
      const raw = data[Math.floor((i / bars) * data.length)] || 0.04;
      const value = Math.min(1, Math.pow(raw / peak, 0.8) * 0.92 + 0.05);
      const barHeight = Math.max(2, value * height * 0.88);
      ctx.fillStyle = i / bars <= progress
        ? (dark ? "rgba(169,199,255,.95)" : "rgba(47,86,176,.85)")
        : (dark ? "rgba(255,255,255,.16)" : "rgba(23,27,35,.18)");
      ctx.beginPath();
      roundedRect(ctx, i * (barWidth + gap), (height - barHeight) / 2, barWidth, barHeight, 1.2);
      ctx.fill();
    }
  }

  let waveLoop = 0;
  function startWaveLoop() {
    if (waveLoop) return;
    const loop = () => {
      const canvas = $("#live-wave");
      if (canvas) {
        drawLiveWave(canvas, state.recording);
        if (state.recording) {
          const timer = $("#rec-timer");
          if (timer) timer.textContent = fmtClock(state.recording.seconds);
          const level = $("#live-level");
          if (level) level.style.width = `${Math.round(state.recording.level().normalized * 100)}%`;
        }
      }
      waveLoop = requestAnimationFrame(loop);
    };
    waveLoop = requestAnimationFrame(loop);
  }

  function drawLiveWave(canvas, recorder) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = canvas.clientWidth || 500, height = canvas.clientHeight || 90;
    if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
      canvas.width = Math.floor(width * dpr); canvas.height = Math.floor(height * dpr);
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const mid = height / 2, now = performance.now() / 1000;
    ctx.strokeStyle = recorder ? "rgba(255,155,155,.22)" : "rgba(169,199,255,.18)";
    ctx.beginPath(); ctx.moveTo(0, mid); ctx.lineTo(width, mid); ctx.stroke();
    const level = recorder ? recorder.level() : null;
    const data = recorder ? recorder.waveform(Math.max(32, Math.floor(width / 5))) : null;
    const bars = Math.max(32, Math.floor(width / 5));
    const gap = 2, barWidth = Math.max(1, (width - gap * (bars - 1)) / bars);
    for (let i = 0; i < bars; i += 1) {
      const value = data ? Math.abs(data[i] || 0) : (Math.sin(i * .23 + now * 1.1) * .5 + .5) * .2 + .03;
      const barHeight = Math.max(2, value * height * 0.86);
      ctx.fillStyle = recorder ? (i % 9 === 0 ? "rgba(255,209,140,.85)" : (level?.clipping ? "#ff9b9b" : "#ffb9b0")) : "rgba(169,199,255,.45)";
      ctx.globalAlpha = recorder ? .85 : .7;
      ctx.beginPath(); roundedRect(ctx, i * (barWidth + gap), mid - barHeight / 2, barWidth, barHeight, 1.2); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  /* -------------------------------- mic UI -------------------------------- */

  async function refreshMics(quiet = false) {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const mics = devices.filter((d) => d.kind === "audioinput").slice(0, 12);
      state.mics = mics;
      if (state.micId && !mics.some((m) => m.deviceId === state.micId)) { state.micId = ""; localStorage.removeItem("lunaweb.mic"); }
      if (!state.micId && mics[0]) { state.micId = mics[0].deviceId; localStorage.setItem("lunaweb.mic", state.micId); }
      if (!quiet) render();
    } catch { /* ignore */ }
  }

  async function toggleMicCheck() {
    if (state.recording || state.saving) return;
    if (state.micTest) { stopMicCheck("Проверка остановлена."); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: state.micId ? { deviceId: { exact: state.micId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false } : true });
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      if (ctx.state === "suspended") { try { await ctx.resume(); } catch { /* ignore */ } }
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser(); analyser.fftSize = 2048; source.connect(analyser);
      const data = new Float32Array(analyser.fftSize);
      const started = performance.now(); let peak = 0; let raf = 0;
      const loop = () => {
        if (!state.micTest) return;
        analyser.getFloatTimeDomainData(data);
        let sum = 0;
        for (const v of data) { sum += v * v; peak = Math.max(peak, Math.abs(v)); }
        const db = 20 * Math.log10(Math.max(Math.sqrt(sum / data.length), 1e-6));
        const meter = $("#mic-meter"); if (meter) meter.style.width = `${Math.max(0, Math.min(100, ((db + 60) / 60) * 100))}%`;
        const status = $("#mic-status");
        if (status) status.textContent = peak < .01 && performance.now() - started > 2200 ? "Сигнала почти нет. Проверьте микрофон." : db > -14 ? "Громко — отойдите чуть дальше." : db > -30 ? "Хороший уровень." : "Говорите — уровень показывается здесь.";
        if (performance.now() - started > 10000) { stopMicCheck("Проверка завершена."); return; }
        raf = requestAnimationFrame(loop);
      };
      state.micTest = { stream, ctx, raf };
      loop();
      const btn = $("#mic-check"); if (btn) btn.innerHTML = `Остановить проверку`;
      await refreshMics(true);
    } catch (error) {
      notify(error?.name === "NotAllowedError" ? "Браузер не дал доступ к микрофону" : "Не удалось проверить микрофон", "err");
    }
  }

  function stopMicCheck(message = "") {
    const test = state.micTest;
    if (!test) return;
    cancelAnimationFrame(test.raf);
    try { test.stream.getTracks().forEach((t) => t.stop()); } catch { /* ignore */ }
    try { test.ctx.close(); } catch { /* ignore */ }
    state.micTest = null;
    const meter = $("#mic-meter"); if (meter) meter.style.width = "0%";
    const status = $("#mic-status"); if (status && message) status.textContent = message;
    const btn = $("#mic-check"); if (btn) btn.innerHTML = `${icon("wave")} Проверить сигнал`;
  }

  /* -------------------------------- rendering -------------------------------- */

  function updateNav(route) {
    $$("[data-nav]").forEach((el) => {
      const active = el.dataset.nav === route;
      el.classList.toggle("active", active);
      if (active) el.setAttribute("aria-current", "page"); else el.removeAttribute("aria-current");
    });
  }

  function renderShell() {
    updateNav(state.route);
    const toggle = $("#theme-btn");
    if (toggle) toggle.innerHTML = icon(document.documentElement.dataset.theme === "dark" ? "sun" : "moon");
    updateStoragePill();
  }

  function homeView() {
    const profile = currentProfile();
    const allAccepted = state.takes.filter((t) => t.status === "accepted");
    const seconds = allAccepted.reduce((sum, t) => sum + (t.duration || 0), 0);
    const last = state.takes.slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 3);
    const modes = Object.keys(MODES);
    return `
      <section class="hero">
        <span class="eyebrow">Открытая студия · R02.2</span>
        <h1 class="balance">${profile ? `Голос, который звучит <em style="font-style:normal;color:var(--accent)">как вы</em>.` : "Ваш голос. Ваша тишина. Ваш браузер."}</h1>
        <p class="lead">${profile ? `Продолжайте собирать голосовой материал для профиля «${esc(profile.name)}». Всё хранится в этом браузере.` : "Записывайте речь без установки приложения. Аудио остаётся на устройстве, пока вы сами не скачаете ZIP-пакет."}</p>
        <div class="hero-actions">
          ${profile ? `<a class="btn btn-primary btn-lg" href="#/record">${icon("mic")} Продолжить запись</a>` : `<button class="btn btn-primary btn-lg" data-action="create-profile">${icon("plus")} Создать профиль</button>`}
          ${profile ? `<a class="btn btn-lg" href="#/export">${icon("archive")} Скачать ZIP</a>` : `<a class="btn btn-lg btn-ghost" href="#/privacy">Как это работает</a>`}
        </div>
        <div class="hero-meta">
          <span class="tag good"><span class="dot"></span> Зашифровано в браузере</span>
          <span class="tag">Без STT и TTS — без вымысла</span>
          <span class="tag">${profile ? `${fmtMinutes(seconds)} принятой речи` : "Публикация и коммерция по умолчанию выключены"}</span>
        </div>
        <div class="mode-grid">
          ${modes.map((m, i) => `<button class="mode-card" data-action="pick-mode" data-mode="${m}"><span class="mode-num">0${i + 1}</span><b>${html(MODES[m].title)}</b><span>${html(MODES[m].desc)}</span><span class="mode-meta">${profile ? `${progressInfo(profile.id, m).done}/${progressInfo(profile.id, m).total} · ${MODES[m].short}` : MODES[m].short}</span></button>`).join("")}
        </div>
      </section>

      <div class="stats">
        <div class="stat"><div class="stat-value">${state.profiles.length}</div><div class="stat-label">Профилей</div><div class="stat-foot">только этот браузер</div></div>
        <div class="stat"><div class="stat-value">${allAccepted.length}<small>${plural(allAccepted.length, ["запись", "записи", "записей"])}</small></div><div class="stat-label">Принято</div><div class="stat-foot">${fmtMinutes(seconds)} речи</div></div>
        <div class="stat"><div class="stat-value">${state.storage.quota ? Math.round(state.storage.usage / state.storage.quota * 100) : "—"}<small>${state.storage.quota ? "%" : ""}</small></div><div class="stat-label">Хранилище</div><div class="stat-foot">${fmtBytes(state.storage.usage)} занято</div></div>
        <div class="stat"><div class="stat-value">${state.mics.length || "—"}</div><div class="stat-label">Микрофонов</div><div class="stat-foot">${state.mics.length ? "можно выбрать в записи" : "нужно разрешение"}</div></div>
      </div>

      ${last.length ? `<div class="section"><div class="section-head"><h2>Последние записи</h2><a href="#/library" class="tiny muted">Вся библиотека →</a></div><div class="card pad"><div class="stack" style="gap:0">${last.map((t) => `<div class="between" style="padding:10px 0;border-top:1px solid var(--line);gap:10px"><div class="grow"><div class="take-title">${esc(t.transcript || t.taskText || "Свободная речь")}</div><div class="take-sub">${esc(MODES[t.mode]?.title || t.mode)} · ${fmtClock(t.duration)} · ${fmtDate(t.createdAt)}</div></div>${statusBadge(t)}</div>`).join("")}</div></div></div>` : ""}

      <div class="section">
        <div class="notice warn">${icon("archive")}<div><b>Браузер — не архив.</b> Safari и Chrome могут очистить IndexedDB при нехватке места или очистке данных. Скачайте ZIP-пакет после важной сессии. <a class="link" href="#/export">Перейти к экспорту</a></div></div>
      </div>
      <div class="notice mt-16">${icon("info")}<div>Веб-студия записывает PCM и хранит аудио локально. Автоматическая расшифровка и синтез речи здесь <b>не подключены</b> — мы не показываем неработающие кнопки. Для TTS используйте локальную LUNA Voice Studio на Mac.</div></div>`;
  }

  function recordView() {
    const profile = currentProfile();
    if (!profile) return emptyProfiles();
    if (profile.revokedAt || !profile.consent.record_store || !profile.consent.process_audio) {
      return `<div class="card pad"><div class="notice bad">${icon("alert")}<div>Нет действующего разрешения на запись и обработку. <button class="link" data-action="open-consent" data-profile="${profile.id}">Открыть разрешения</button></div></div></div>`;
    }
    const tasks = getTasks(state.mode);
    const progress = progressInfo(profile.id, state.mode);
    const task = currentTask();
    const mode = MODES[state.mode];
    const take = state.take;
    return `
      <div class="between wrap" style="margin-bottom:14px"><div><span class="eyebrow">Студия записи</span><h2 style="margin-top:4px">${esc(mode.title)}</h2></div><div class="row wrap"><button class="btn btn-sm btn-ghost" data-action="open-consent" data-profile="${profile.id}">${icon("shield")} Разрешения</button><a class="btn btn-sm btn-ghost" href="#/export">${icon("archive")} ZIP</a></div></div>
      <div class="mode-tabs">${Object.keys(MODES).map((m) => `<button class="mode-tab ${m === state.mode ? "active" : ""}" data-action="set-mode" data-mode="${m}"><span class="tab-long">${html(MODES[m].title)}</span><span class="tab-short">${html(MODES[m].short)}</span></button>`).join("")}</div>
      <div class="record-layout">
        <aside class="record-side">
          <div class="side-card"><div class="side-title">Профиль</div>
            <select class="select" id="profile-select" aria-label="Голосовой профиль">${state.profiles.map((p) => `<option value="${p.id}" ${p.id === profile.id ? "selected" : ""}>${esc(p.name)}${p.kind === "guest" ? " · гость" : ""}</option>`).join("")}</select>
            <div class="between tiny mt-8"><span class="faint">${esc(profile.language)}</span><span>${profile.consent.publish ? "публикация разрешена" : "публикация off"}</span></div>
            <div class="mt-16"><div class="side-title">Прогресс</div><div class="progress-bar"><div class="progress-fill" style="width:${progress.total ? Math.round(progress.done / progress.total * 100) : 0}%"></div></div><div class="between tiny mt-8"><span class="muted">${progress.done} из ${progress.total}</span><span class="faint">${Math.round(progress.total ? progress.done / progress.total * 100 : 0)}%</span></div></div>
            <div class="tiny faint mt-8">${html(mode.desc)}</div>
          </div>
          <div class="side-card"><div class="side-title">Микрофон</div>
            <select class="select" id="mic-select" aria-label="Микрофон">${state.mics.length ? state.mics.map((m, i) => `<option value="${m.deviceId}" ${m.deviceId === state.micId ? "selected" : ""}>${esc(m.label || `Микрофон ${i + 1}`)}</option>`).join("") : `<option value="">Микрофон по умолчанию</option>`}</select>
            <button class="btn btn-sm btn-ghost w-100 mt-8" id="mic-check" data-action="mic-check">${icon("wave")} Проверить сигнал</button>
            <div class="meter mt-8"><div class="meter-fill" id="mic-meter"></div></div>
            <div class="mic-status" id="mic-status">Обработка браузера выключена: без AGC/шумодава.</div>
          </div>
          <div class="side-card"><div class="side-title">Сессия</div>
            <label class="checkbox" style="padding:8px 9px"><input type="checkbox" id="auto-next" ${state.settings.autoNext ? "checked" : ""}><span><b>Следующее задание</b><small>Автоматически после принятия</small></span></label>
            <a class="btn btn-sm btn-ghost w-100 mt-8" href="#/library">${icon("folder")} Библиотека</a>
            <button class="btn btn-sm btn-ghost w-100 mt-8" data-action="open-consent" data-profile="${profile.id}">${icon("shield")} Разрешения</button>
          </div>
        </aside>
        <div class="stack">
          ${task ? renderTask(task, progress) : ""}
          <div id="record-stage">${take && !state.recording ? renderTake(take) : renderCapture()}</div>
          <div class="between tiny faint"><span>${esc(profile.name)}</span><span>${state.recording ? "Идёт запись · не закрывайте вкладку" : "Черновик сохраняется в браузере после остановки"}</span></div>
        </div>
      </div>`;
  }

  function renderTask(task, progress) {
    if (state.mode === "free") return `<section class="task-card"><div class="task-top"><span class="task-cat">Свободная речь</span><span class="task-pos">${task.id === "free" ? "Ваш рассказ" : "задание"}</span></div><p class="task-text">${esc(task.text)}</p><p class="task-note">${esc(task.hint)} Не читайте с листа. После записи введите и подтвердите расшифровку — без неё фрагмент не попадёт в обучающий датасет.</p><div class="task-foot"><div class="tag-row"><span class="tag">${icon("clock")} ${fmtMinutes(task.seconds)}</span><span class="tag">Текст вручную</span></div><span class="tiny faint">${state.takes.filter((t) => t.mode === state.mode && t.promptId === task.id && t.status === "accepted").length ? "принято" : "черновик"}</span></div></section>`;
    if (state.mode === "interview") return `<section class="task-card"><div class="task-top"><span class="task-cat">Интервью · вопрос</span><span class="task-pos">${state.cursor + 1} из ${progress.total}</span></div><p class="task-text">${esc(task.text)}</p><p class="task-note">${esc(task.hint)} Отвечайте своими словами, не спешите. Ориентир — ${fmtMinutes(task.seconds)}.</p><div class="task-foot"><div class="tag-row"><span class="tag">${icon("clock")} ${fmtMinutes(task.seconds)}</span><span class="tag">Расшифровка вручную</span></div><div class="task-nav"><button class="btn btn-sm btn-ghost" data-action="prev" aria-label="Предыдущий">${icon("arrowL")}</button><button class="btn btn-sm btn-ghost" data-action="next" aria-label="Следующий">${icon("arrowR")}</button></div></div></section>`;
    return `<section class="task-card"><div class="task-top"><span class="task-cat">${esc(categoryRu(task.category))}</span><span class="task-pos">${state.cursor + 1} из ${progress.total}</span></div><p class="task-text">${esc(task.text)}</p><p class="task-note">Прочитайте спокойно, своим голосом. Не изображайте диктора — нужна ваша естественная интонация.</p><div class="task-foot"><div class="tag-row"><span class="tag">${icon("clock")} ${fmtMinutes(task.seconds)}</span><span class="tag">${html(MODES[state.mode].short)}</span>${state.mode === "training" ? `<span class="tag">${task.difficulty === 3 ? "сложная" : task.difficulty === 2 ? "средняя" : "простая"}</span>` : ""}</div><div class="task-nav"><button class="btn btn-sm btn-ghost" data-action="prev" aria-label="Предыдущая">${icon("arrowL")}</button><button class="btn btn-sm btn-ghost" data-action="next" aria-label="Следующая">${icon("arrowR")}</button></div></div>${state.mode === "training" ? `<details class="mt-16" style="border-top:1px solid var(--line);padding-top:12px"><summary class="tiny muted">Перейти к фразе</summary><select class="select mt-8" id="task-jump" aria-label="Перейти к фразе">${getTasks(state.mode).map((t, i) => `<option value="${i}" ${i === state.cursor ? "selected" : ""}>${i + 1}. ${esc(t.text.slice(0, 56))}</option>`).join("")}</select></details>` : ""}</section>`;
  }

  function renderCapture() {
    if (state.saving) return `<div class="capture"><div class="row"><span class="spinner"></span><span class="muted">Сохраняю и анализирую запись…</span></div><div class="hint">WAV создаётся в браузере; оригинал не покидает устройство.</div></div>`;
    const recording = !!state.recording;
    return `<div class="capture ${recording ? "recording" : ""}">
      <div class="capture-stage"><div class="wave-wrap"><canvas class="wave" id="live-wave" aria-label="Звуковая волна"></canvas></div><div class="readout"><span class="timer" id="rec-timer">${recording ? fmtClock(state.recording.seconds) : "0:00"}</span><span class="rec-state" id="rec-state">${recording ? "Идёт запись" : "Нажмите, чтобы записать"}</span><div class="meter" style="width:74px"><div class="meter-fill" id="live-level"></div></div></div></div>
      <div class="record-controls"><button class="record-btn ${recording ? "recording" : ""}" data-action="${recording ? "stop-record" : "start-record"}" aria-label="${recording ? "Остановить запись" : "Начать запись"}"></button></div>
      <div class="hint">${recording ? "Нажмите, чтобы остановить. Лимит — 2 минуты." : "Нажмите кнопку. Можно нажать <kbd>Space</kbd>. Говорите в 20–30 см от микрофона."}</div>
    </div>`;
  }

  function renderTake(take) {
    const cls = take.quality?.state === "excellent" || take.quality?.state === "good" ? "good" : take.quality?.state === "short" || take.quality?.state === "clipping" ? "bad" : "warn";
    const hasTranscript = take.mode === "free" || take.mode === "interview";
    const accepted = take.status === "accepted";
    const canAccept = !hasTranscript || (take.transcriptConfirmed && String(take.transcript || "").trim());
    return `<section class="review">
      <div class="review-head"><div><div class="row wrap" style="gap:6px"><h3>${accepted ? "Фрагмент принят" : "Фрагмент записан"}</h3>${statusBadge(take)}${qualityBadge(take)}</div><div class="tiny faint mt-8">${fmtClock(take.duration)} · ${take.sampleRate} Гц · PCM 16-bit · ${esc(take.capturePath === "web-audio-scriptprocessor" ? "ScriptProcessor" : "AudioWorklet")}</div></div><div class="row">${take.status !== "accepted" ? `<button class="btn btn-sm btn-ghost" data-action="delete-current" aria-label="Удалить">${icon("trash")}</button>` : ""}<button class="btn btn-sm btn-ghost" data-action="download-current">${icon("download")} WAV</button></div></div>
      <div class="review-body">
        <div id="take-player"></div>
        <div class="quality ${cls}"><span class="quality-dot"></span><div><b>${esc(take.quality?.title || "Качество не оценено")}</b><p>${esc(take.quality?.message || "Запись сохранена.")}</p>${take.quality?.advice?.length ? `<ul>${take.quality.advice.map((a) => `<li>${esc(a)}</li>`).join("")}</ul>` : ""}</div></div>
        ${hasTranscript ? `<div class="field" style="margin-top:0"><label for="transcript-input">Расшифровка</label><textarea class="input" id="transcript-input" rows="4" placeholder="Введите текст того, что вы сказали. Автоматического STT здесь нет.">${esc(take.transcript || "")}</textarea><label class="checkbox"><input type="checkbox" id="transcript-confirm" ${take.transcriptConfirmed ? "checked" : ""}><span><b>Текст подтверждён</b><small>Без подтверждения запись не попадёт в обучающий датасет.</small></span></label><div class="row wrap"><button class="btn btn-sm" data-action="save-transcript">Сохранить текст</button><span class="tiny faint">Проверьте каждое слово вручную.</span></div></div>` : `<div class="notice">${icon("info")}<div>Текст задания уже известен. Если вы отклонились от него, добавьте подтверждённую расшифровку в библиотеке.</div></div>`}
        <div class="row wrap between"><div class="row wrap"><button class="btn btn-primary" data-action="accept-take" data-accepted="${accepted ? "1" : "0"}" ${accepted || !canAccept ? "disabled" : ""}>${icon("check")} ${accepted ? "Принято" : "Принять и продолжить"}</button><button class="btn" data-action="rerecord">${icon("mic")} Перезаписать</button></div><button class="btn btn-sm btn-ghost" data-action="next">Дальше ${icon("arrowR")}</button></div>
      </div>
    </section>`;
  }

  function emptyProfiles() {
    return `<div class="card pad"><div class="empty"><div class="empty-icon">◉</div><h2>Сначала голосовой профиль</h2><p>Профиль отделяет записи разных людей, хранит согласия и прогресс. Создайте свой — данные останутся в браузере.</p><button class="btn btn-primary btn-lg" data-action="create-profile">${icon("plus")} Создать профиль</button><span class="tiny faint">Понадобится разрешение на запись и обработку</span></div></div>`;
  }

  function voicesView() {
    return `<div class="between wrap"><div><span class="eyebrow">Локальные профили</span><h2 style="margin-top:4px">Голоса</h2><p class="tiny muted">Каждый человек — отдельный профиль. Разрешения и записи не смешиваются.</p></div><button class="btn btn-primary" data-action="create-profile">${icon("plus")} Новый профиль</button></div>
      <div class="notice warn mt-16">${icon("shield")}<div>Публикация и коммерческое использование по умолчанию выключены. Согласие на запись не означает согласие на клонирование, обучение или публикацию.</div></div>
      ${state.profiles.length ? `<div class="profile-grid mt-16">${state.profiles.map((p) => {
        const takes = state.takes.filter((t) => t.profileId === p.id);
        const accepted = takes.filter((t) => t.status === "accepted");
        const seconds = accepted.reduce((s, t) => s + t.duration, 0);
        return `<article class="profile-card"><div class="profile-head"><div class="avatar ${p.kind === "guest" ? "guest" : ""}">${initials(p.name)}</div><div class="grow"><div class="profile-name">${esc(p.name)}</div><div class="profile-sub">${p.kind === "owner" ? "Владелец" : "Приглашённый диктор"} · ${esc(p.language)} · ${fmtDate(p.createdAt)}</div></div><button class="icon-btn" data-action="open-consent" data-profile="${p.id}" aria-label="Разрешения">${icon("shield")}</button></div><div class="chips">${p.revokedAt ? '<span class="chip revoked">согласие отозвано</span>' : CONSENT_ORDER.map((k) => `<span class="chip ${p.consent[k] ? "on" : ""}">${esc(CONSENT_SHORT[k])}</span>`).join("")}</div><div class="profile-stats"><div class="profile-stat"><b>${accepted.length}</b><span>принято</span></div><div class="profile-stat"><b>${fmtMinutes(seconds)}</b><span>речи</span></div><div class="profile-stat"><b>${takes.length}</b><span>всего</span></div></div><div class="row wrap"><button class="btn btn-sm" data-action="open-consent" data-profile="${p.id}">${icon("shield")} Разрешения</button><button class="btn btn-sm btn-ghost" data-action="export-profile" data-profile="${p.id}">${icon("archive")} ZIP</button><button class="btn btn-sm btn-ghost" data-action="delete-profile" data-profile="${p.id}" aria-label="Удалить профиль">${icon("trash")}</button></div></article>`;
      }).join("")}</div>` : emptyProfiles()}`;
  }

  function libraryView() {
    const all = state.takes.slice().sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const profile = currentProfile();
    const library = state.library || (state.library = { profile: "", status: "", q: "" });
    const filtered = all.filter((t) => {
      if (library.profile && t.profileId !== library.profile) return false;
      if (library.status && t.status !== library.status) return false;
      if (library.q) {
        const haystack = `${t.taskText} ${t.transcript} ${state.profiles.find((p) => p.id === t.profileId)?.name || ""}`.toLowerCase();
        if (!haystack.includes(library.q.toLowerCase())) return false;
      }
      return true;
    });
    return `<div class="between wrap"><div><span class="eyebrow">Аудиоматериалы</span><h2 style="margin-top:4px">Библиотека</h2><p class="tiny muted">${all.length} ${plural(all.length, ["фрагмент", "фрагмента", "фрагментов"])} в этом браузере${profile ? ` · ${esc(profile.name)}` : ""}</p></div><a class="btn" href="#/record">${icon("plus")} Добавить запись</a></div>
      <div class="toolbar"><select class="select" id="lib-profile" aria-label="Фильтр по профилю"><option value="">Все профили</option>${state.profiles.map((p) => `<option value="${p.id}" ${library.profile === p.id ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select><select class="select" id="lib-status" aria-label="Фильтр по статусу"><option value="">Все статусы</option><option value="accepted" ${library.status === "accepted" ? "selected" : ""}>Принятые</option><option value="draft" ${library.status === "draft" ? "selected" : ""}>Черновики</option><option value="superseded" ${library.status === "superseded" ? "selected" : ""}>Заменённые</option></select><input class="search" id="lib-search" type="search" aria-label="Поиск по тексту" placeholder="Поиск по тексту…" value="${esc(library.q)}"><span class="grow"></span><a class="btn btn-sm btn-ghost" href="#/export">${icon("archive")} Экспорт</a></div>
      ${filtered.length ? filtered.map((t) => `<article class="take-row"><div class="take-row-main"><div class="between wrap" style="gap:6px"><div class="take-title">${esc(t.transcript || t.taskText || "Свободная речь")}</div><div class="row">${statusBadge(t)}${qualityBadge(t)}</div></div><div class="take-sub"><span>${esc(state.profiles.find((p) => p.id === t.profileId)?.name || "—")}</span><span>·</span><span>${esc(MODES[t.mode]?.title || t.mode)}</span><span>·</span><span>${fmtClock(t.duration)}</span><span>·</span><span>${fmtDate(t.createdAt)}</span>${t.transcriptConfirmed ? '<span class="tag good">текст подтверждён</span>' : ""}</div><div class="take-player" data-player-id="${t.id}"></div></div><div class="take-side"><div class="take-actions">${t.status !== "accepted" ? `<button class="btn btn-sm" data-action="accept-library" data-id="${t.id}">${icon("check")} Принять</button>` : ""}<button class="btn btn-sm btn-ghost" data-action="edit-transcript" data-id="${t.id}">${icon("edit")} Текст</button><button class="btn btn-sm btn-ghost" data-action="download-take" data-id="${t.id}" aria-label="Скачать">${icon("download")}</button><button class="btn btn-sm btn-ghost" data-action="delete-take" data-id="${t.id}" aria-label="Удалить">${icon("trash")}</button></div><div class="tag-row" style="justify-content:flex-end"><span class="tag">${t.sampleRate} Гц</span><span class="tag">${fmtBytes(t.bytes || 0)}</span></div></div></article>`).join("") : `<div class="card pad"><div class="empty"><div class="empty-icon">≋</div><h3>${all.length ? "Ничего не найдено" : "Библиотека пуста"}</h3><p>${all.length ? "Измените фильтры." : "Запишите первый фрагмент — он появится здесь сразу после остановки."}</p>${all.length ? "" : '<a class="btn btn-primary" href="#/record">К записи</a>'}</div></div>`}`;
  }

  function exportView() {
    const profile = currentProfile();
    const takes = state.takes.filter((t) => t.profileId === state.profileId);
    const accepted = takes.filter((t) => t.status === "accepted");
    const seconds = accepted.reduce((s, t) => s + t.duration, 0);
    const includeDrafts = !!state.exportDrafts;
    const selectedForExport = takes.filter((t) => includeDrafts ? t.status !== "rejected" : t.status === "accepted");
    const bytes = selectedForExport.reduce((s, t) => s + (t.bytes || t.blob?.size || 0), 0);
    const lastExport = state.lastExport || null;
    return `<div class="between wrap"><div><span class="eyebrow">Пакет переноса</span><h2 style="margin-top:4px">Экспорт</h2><p class="tiny muted">ZIP с WAV, расшифровками, метаданными и согласиями. Импортируется в локальную LUNA Voice Studio.</p></div><a class="btn btn-sm btn-ghost" href="#/privacy">${icon("shield")} Приватность</a></div>
      <div class="export-grid mt-16">
        <div class="card pad stack">
          <div class="between wrap export-head"><h3>Резервная копия</h3><span class="badge accent">${state.profiles.length ? esc(profile?.name || "") : "профиль не создан"}</span></div>
          ${profile ? `<div class="package-list"><div class="package-item"><span>Принятых записей</span><b>${accepted.length}</b></div><div class="package-item"><span>Речь</span><b>${fmtMinutes(seconds)}</b></div><div class="package-item"><span>Аудио</span><b>${fmtBytes(bytes)}</b></div><div class="package-item"><span>Согласия</span><b>${CONSENT_ORDER.filter((k) => profile.consent[k]).map((k) => CONSENT_SHORT[k]).join(" · ") || "нет"}</b></div><div class="package-item"><span>Последний экспорт</span><b>${lastExport ? fmtDate(lastExport) : "ещё не было"}</b></div></div>
          <label class="checkbox"><input type="checkbox" id="include-drafts" ${state.exportDrafts ? "checked" : ""}><span><b>Включить черновики</b><small>Незавершённые записи тоже попадут в ZIP. По умолчанию только принятые.</small></span></label>
          <div class="notice warn">${icon("alert")}<div>ZIP содержит голосовые данные. Храните его в защищённом месте. Публикация и коммерция — только при явных разрешениях диктора.</div></div>
          <div class="row wrap export-cta"><button class="btn btn-primary btn-lg" data-action="export-package" ${selectedForExport.length ? "" : "disabled"}>${icon("archive")} Скачать ZIP</button><span class="tiny faint">${selectedForExport.length ? `${selectedForExport.length} ${plural(selectedForExport.length, ["запись", "записи", "записей"])} · ${fmtBytes(bytes)}` : "Нет записей для экспорта"}</span></div>
          <div class="notice">${icon("info")}<div>После скачивания перенесите ZIP на Mac → откройте локальную LUNA Voice Studio → «Голоса» → «Импорт веб-пакета».</div></div>` : emptyProfiles()}
        </div>
        <aside class="stack">
          <div class="card pad"><h3>Где хранится</h3><div class="stack mt-16" style="gap:8px"><div class="between tiny"><span class="faint">Браузер</span><span>IndexedDB</span></div><div class="between tiny"><span class="faint">Сервер</span><span>нет</span></div><div class="between tiny"><span class="faint">Облако</span><span>нет</span></div><div class="between tiny"><span class="faint">Оценка</span><span>${state.storage.quota ? `${Math.round(state.storage.usage / state.storage.quota * 100)}% квоты` : "недоступна"}</span></div></div><div class="storage-bar mt-16"><div class="storage-fill" style="width:${state.storage.quota ? Math.min(100, state.storage.usage / state.storage.quota * 100) : 2}%"></div></div><p class="tiny faint mt-8">Safari может очистить данные при нехватке места. ZIP — единственная гарантированная копия.</p></div>
          <div class="card pad"><h3>Что внутри</h3><div class="package-list mt-16"><div class="package-item"><span>manifest.json</span><span>метаданные</span></div><div class="package-item"><span>audio/*.wav</span><span>оригиналы PCM</span></div><div class="package-item"><span>checksums.sha256</span><span>проверка</span></div><div class="package-item"><span>README.txt</span><span>инструкция</span></div></div></div>
        </aside>
      </div>`;
  }

  function privacyView() {
    return `<div class="card pad stack"><span class="eyebrow">Приватность</span><h2>Запись не уходит в сеть</h2><p class="lead">Веб-студия — статическое приложение на GitHub Pages. Микрофон открывается только после вашего нажатия и разрешения браузера. Аудио хранится зашифрованным в IndexedDB на устройстве; ключ выводится из пароля и существует только в памяти вкладки. Серверной части, аналитики и загрузки на сервер нет.</p>
      <div class="notice">${icon("shield")}<div>Единственная сетевая активность — загрузка статических файлов студии с GitHub Pages. GitHub может видеть запрос страницы, но не ваше аудио.</div></div>
      <div class="notice warn">${icon("alert")}<div>Пароль не восстанавливается. Браузерное хранилище не является вечным архивом — Safari/Chrome могут очистить его. Скачивайте ZIP после важной сессии.</div></div>
      <h3>Согласие</h3><p class="muted">Публикация и коммерческое использование по умолчанию выключены. Разрешение на запись не означает согласие на клонирование или обучение. Не записывайте голос третьего лица без его участия.</p>
      <h3>Чего здесь нет</h3><p class="muted">Автоматического STT, TTS, клонирования и обучения. Эти функции не имитируются; для них используйте локальную LUNA Voice Studio на Mac.</p>
      <h3>Удаление</h3><p class="muted">Удаление профиля удаляет его записи из IndexedDB. Ранее скачанные ZIP-копии невозможно отозвать. Для полной очистки также очистите данные сайта в настройках браузера.</p>
      <a class="btn" href="#/">Вернуться в студию</a></div>`;
  }

  function html(value) { return esc(value); }

  /* -------------------------------- modal -------------------------------- */

  function openModal(content) {
    const modal = $("#modal");
    $("#modal-body").innerHTML = content;
    modal.setAttribute("aria-label", $("#modal-body h2")?.textContent || "Диалог");
    if (!modal.open) modal.showModal();
    modal.onclick = (event) => { if (event.target === modal) closeModal(); };
  }
  function closeModal() {
    const modal = $("#modal");
    if (modal?.open) modal.close();
    const body = $("#modal-body");
    if (body) body.innerHTML = "";
  }

  function confirmDialog({ title, message, confirmLabel = "Подтвердить", danger = false }) {
    return new Promise((resolve) => {
      const modal = $("#modal");
      let settled = false;
      const finish = (value) => {
        if (settled) return; settled = true;
        modal.removeEventListener("close", onClose);
        if (modal.open) closeModal();
        resolve(value);
      };
      const onClose = () => finish(false);
      openModal(`<div class="modal-head"><div><h2>${esc(title)}</h2><p class="modal-sub">${esc(message)}</p></div><button class="icon-btn" data-action="close-modal" aria-label="Закрыть">${icon("x")}</button></div><div class="modal-actions"><button class="btn btn-ghost" data-action="cancel-dialog">Отмена</button><button class="btn ${danger ? "btn-danger" : "btn-primary"}" data-action="confirm-dialog">${esc(confirmLabel)}</button></div>`);
      modal.addEventListener("close", onClose);
      $("[data-action=confirm-dialog]").addEventListener("click", () => finish(true));
      $("[data-action=cancel-dialog]").addEventListener("click", () => finish(false));
      $("[data-action=close-modal]").addEventListener("click", () => finish(false));
    });
  }

  function editTranscript(takeId) {
    const take = state.takes.find((t) => t.id === takeId);
    if (!take) return;
    openModal(`<div class="modal-head"><div><h2>Текст записи</h2><p class="modal-sub">Подтверждённый текст используется только при явном экспорте в датасет.</p></div><button class="icon-btn" data-action="close-modal" aria-label="Закрыть">${icon("x")}</button></div><div class="field" style="margin-top:0"><label for="transcript-modal-input">Расшифровка</label><textarea class="input" id="transcript-modal-input" rows="5">${esc(take.transcript || "")}</textarea></div><label class="checkbox mt-8"><input type="checkbox" id="transcript-modal-confirm" ${take.transcriptConfirmed ? "checked" : ""}><span><b>Текст подтверждён</b><small>Проверьте каждое слово вручную.</small></span></label><div class="notice mt-16">${icon("info")}<div>Задание: «${esc(take.taskText || "без текста")}».</div></div><div class="modal-actions"><button class="btn btn-ghost" data-action="close-modal">Отмена</button><button class="btn btn-primary" data-action="save-modal-transcript" data-id="${take.id}">Сохранить</button></div>`);
  }

  function editProfileName(profileId) {
    const profile = state.profiles.find((p) => p.id === profileId);
    if (!profile) return;
    openModal(`<div class="modal-head"><div><h2>Имя профиля</h2></div><button class="icon-btn" data-action="close-modal" aria-label="Закрыть">${icon("x")}</button></div><div class="field" style="margin-top:0"><label for="profile-name-edit">Название</label><input class="input" id="profile-name-edit" value="${esc(profile.name)}" maxlength="80"></div><div class="modal-actions"><button class="btn btn-ghost" data-action="close-modal">Отмена</button><button class="btn btn-primary" data-action="save-profile-name" data-profile="${profile.id}">Сохранить</button></div>`);
  }

  async function saveProfileName(profileId) {
    const profile = state.profiles.find((p) => p.id === profileId);
    if (!profile) return;
    const value = ($("#profile-name-edit")?.value || "").trim();
    if (!value) { notify("Имя не может быть пустым", "warn"); return; }
    profile.name = value;
    await dbPut("profiles", profile);
    closeModal(); render(); notify("Имя обновлено");
  }

  /* -------------------------------- actions -------------------------------- */

  async function handleAction(action, target) {
    switch (action) {
      case "create-profile": openCreateProfile(); break;
      case "close-modal": closeModal(); break;
      case "pick-mode": {
        state.mode = target.dataset.mode;
        state.cursor = Number(await metaGet(`progress:${state.profileId}:${state.mode}`, 0)) || 0;
        state.take = currentTake();
        saveSession();
        const wasRecord = location.hash === "#/record";
        location.hash = "#/record";
        if (wasRecord) await render();
        break;
      }
      case "set-mode": await setMode(target.dataset.mode); break;
      case "start-record": await startRecording(); break;
      case "stop-record": await stopRecording(); break;
      case "accept-take": await acceptTake(); break;
      case "rerecord": await reRecord(); break;
      case "next": goNext(false); break;
      case "prev": goPrev(); break;
      case "delete-current": if (state.take) await deleteTake(state.take.id); break;
      case "download-current": {
        if (!state.take) break;
        const blob = state.take.blob || await dbGetAudio(state.take.id);
        if (blob) downloadBlob(blob, `luna-${state.take.id}.wav`); else notify("Аудио недоступно", "err");
        break;
      }
      case "save-transcript": if (state.take) await saveTranscript(state.take.id); break;
      case "open-consent": openConsent(target.dataset.profile || state.profileId); break;
      case "save-consent": await saveConsent(target.dataset.profile); break;
      case "revoke-profile": await revokeProfile(target.dataset.profile); break;
      case "delete-profile": await deleteProfile(target.dataset.profile); break;
      case "save-profile-name": await saveProfileName(target.dataset.profile); break;
      case "export-profile": {
        state.profileId = target.dataset.profile;
        localStorage.setItem("lunaweb.profile", state.profileId);
        state.takes = await dbTakesFor(state.profileId);
        state.take = currentTake();
        const wasExport = location.hash === "#/export";
        location.hash = "#/export";
        if (wasExport) await render();
        break;
      }
      case "export-package": await doExport(); break;
      case "mic-check": await toggleMicCheck(); break;
      case "delete-take": await deleteTake(target.dataset.id); break;
      case "accept-library": await acceptLibrary(target.dataset.id); break;
      case "edit-transcript": editTranscript(target.dataset.id); break;
      case "save-modal-transcript": await saveModalTranscript(target.dataset.id); break;
      case "download-take": {
        const take = state.takes.find((t) => t.id === target.dataset.id);
        if (!take) break;
        const blob = take.blob || await dbGetAudio(take.id);
        if (blob) downloadBlob(blob, `luna-${take.id}.wav`); else notify("Аудио недоступно", "err");
        break;
      }
      case "cancel-dialog": closeModal(); break;
      case "confirm-dialog": break;
      case "toggle-theme": toggleTheme(); break;
      default: break;
    }
  }

  async function setMode(mode) {
    if (state.recording || state.saving) { notify("Дождитесь завершения записи", "warn"); return; }
    saveSession();
    state.mode = mode;
    state.cursor = Number(await metaGet(`progress:${state.profileId}:${mode}`, 0)) || 0;
    state.take = currentTake();
    saveSession();
    render();
  }

  async function acceptLibrary(id) {
    const take = state.takes.find((t) => t.id === id);
    if (!take) return;
    if ((take.mode === "free" || take.mode === "interview") && (!take.transcriptConfirmed || !String(take.transcript || "").trim())) {
      notify("Сначала подтвердите непустую расшифровку", "warn"); editTranscript(id); return;
    }
    take.status = "accepted"; take.updatedAt = new Date().toISOString();
    const old = state.takes.filter((t) => t.id !== id && t.profileId === take.profileId && t.mode === take.mode && t.promptId === take.promptId && t.status === "accepted");
    for (const t of old) { t.status = "superseded"; await dbPut("takes", t); }
    await dbPut("takes", take);
    render(); notify("Запись принята");
  }

  async function saveModalTranscript(id) {
    const take = state.takes.find((t) => t.id === id);
    if (!take) return;
    const text = ($("#transcript-modal-input")?.value || "").trim();
    const confirmed = !!$("#transcript-modal-confirm")?.checked;
    if (confirmed && !text) { notify("Введите текст", "warn"); return; }
    take.transcript = text; take.transcriptConfirmed = confirmed; take.updatedAt = new Date().toISOString();
    await dbPut("takes", take);
    closeModal(); render(); notify("Текст сохранён");
  }

  async function doExport() {
    const profile = currentProfile();
    if (!profile) return;
    const includeDrafts = !!state.exportDrafts;
    const takes = state.takes.filter((t) => t.profileId === profile.id);
    try {
      await exportPackage(profile, takes, includeDrafts);
      await estimateStorage();
      render();
    } catch (error) {
      notify(error.message || "Не удалось собрать пакет", "err");
    }
  }

  function setBusy(value, text = "Обрабатываю…") {
    state.busy = value;
    const busy = $("#busy");
    if (!busy) return;
    busy.hidden = !value;
    const label = $("#busy-text");
    if (label) label.textContent = text;
  }

  function syncAcceptButton() {
    const button = $('[data-action="accept-take"]');
    if (!button) return;
    if (button.dataset.accepted === "1") return;
    const text = $("#transcript-input");
    const confirm = $("#transcript-confirm");
    if (!text) return;
    button.disabled = !(confirm?.checked && text.value.trim());
  }

  const persistTranscriptDraft = (() => {
    let timer = 0;
    return () => {
      clearTimeout(timer);
      timer = setTimeout(async () => {
        if (!state.take) return;
        const text = $("#transcript-input");
        const confirm = $("#transcript-confirm");
        if (!text) return;
        state.take.transcript = text.value.trim();
        state.take.transcriptConfirmed = !!confirm?.checked;
        state.take.updatedAt = new Date().toISOString();
        try { await dbPut("takes", state.take); } catch { /* storage warning already handled on save */ }
      }, 350);
    };
  })();

  function notify(message, type = "ok") {
    const host = $("#toast-host");
    if (!host) return;
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.innerHTML = `${icon(type === "err" ? "alert" : type === "warn" ? "info" : "check")}<div>${esc(message)}</div>`;
    host.appendChild(el);
    setTimeout(() => { el.style.opacity = "0"; el.style.transform = "translateY(4px)"; setTimeout(() => el.remove(), 220); }, 5000);
  }

  function toggleTheme() {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    localStorage.setItem("lunaweb.theme", next);
    renderShell();
    render();
  }

  /* -------------------------------- router -------------------------------- */

  function route() {
    const raw = (location.hash || "#/").replace(/^#\/?/, "").split("?")[0];
    if (["record", "voices", "library", "export", "privacy"].includes(raw)) return raw;
    return "home";
  }

  async function render() {
    if (!state.corpus) return;
    const previousRoute = state.route;
    state.route = route();
    if (state.micTest && state.route !== "record") stopMicCheck("Проверка остановлена.");
    clearPlayerUrls();
    const app = $("#app");
    if (["record", "home", "export"].includes(state.route) && state.profileId) await loadTakes();
    if (["library", "voices"].includes(state.route)) state.takes = await dbGetAll("takes");
    state.lastExport = state.profileId ? await metaGet(`lastExport:${state.profileId}`, null) : null;
    const tasks = getTasks(state.mode);
    if (tasks.length) state.cursor = Math.max(0, Math.min(state.cursor, tasks.length - 1));
    let content;
    switch (state.route) {
      case "record": content = recordView(); break;
      case "voices": content = voicesView(); break;
      case "library": content = libraryView(); break;
      case "export": content = exportView(); break;
      case "privacy": content = privacyView(); break;
      default: content = homeView();
    }
    app.innerHTML = content;
    renderShell();
    if (previousRoute !== state.route) {
      window.scrollTo(0, 0);
      if (!state.recording) app.focus({ preventScroll: true });
    }
    await attachPlayers();
    if (state.recording) startWaveLoop();
  }

  async function attachPlayers() {
    if (state.route === "record" && state.take) {
      const host = $("#take-player");
      if (host) await mountPlayer(host, state.take);
    }
    if (state.route === "library") {
      for (const el of $$("[data-player-id]")) {
        const take = state.takes.find((t) => t.id === el.dataset.playerId);
        if (take) await mountPlayer(el, take);
      }
    }
  }

  function setupEvents() {
    document.addEventListener("click", async (event) => {
      const target = event.target.closest("[data-action]");
      if (!target) {
        const link = event.target.closest('a[href^="#/"]');
        if (link && (state.recording || state.saving)) {
          event.preventDefault();
          notify("Остановите запись или дождитесь сохранения", "warn");
        }
        return;
      }
      event.preventDefault();
      try { await handleAction(target.dataset.action, target); }
      catch (error) { console.error(error); notify(error.message || "Действие не выполнено", "err"); }
    });
    document.addEventListener("change", async (event) => {
      const target = event.target;
      if (target.id === "profile-select") {
        saveSession();
        state.profileId = target.value;
        localStorage.setItem("lunaweb.profile", state.profileId);
        state.mode = "quick";
        state.cursor = Number(await metaGet(`progress:${state.profileId}:quick`, 0)) || 0;
        await loadTakes(); saveSession(); await render();
      } else if (target.id === "mic-select") {
        state.micId = target.value; localStorage.setItem("lunaweb.mic", state.micId);
        notify("Микрофон выбран");
      } else if (target.id === "auto-next") {
        state.settings.autoNext = target.checked; localStorage.setItem("lunaweb.autonext", target.checked ? "1" : "0");
      } else if (target.id === "include-drafts") {
        state.library = state.library || { profile: "", status: "", q: "" };
        state.exportDrafts = target.checked;
        render();
      } else if (target.id === "task-jump") {
        state.cursor = Number(target.value) || 0; state.take = currentTake(); saveSession(); render();
      } else if (target.id === "lib-profile") {
        state.library.profile = target.value; render();
      } else if (target.id === "lib-status") {
        state.library.status = target.value; render();
      }
    });
    document.addEventListener("input", (event) => {
      if (event.target.id === "transcript-input" || event.target.id === "transcript-confirm") { syncAcceptButton(); persistTranscriptDraft(); }
      if (event.target.id === "lib-search") {
        const value = event.target.value;
        state.library.q = value;
        render();
        const input = $("#lib-search");
        if (input) { input.value = value; input.focus(); input.setSelectionRange(value.length, value.length); }
      }
    });
    document.addEventListener("keydown", (event) => {
      if (event.code !== "Space" || state.route !== "record") return;
      if (event.target.closest("input, textarea, select, button, a, [contenteditable]")) return;
      if ($("#modal")?.open) return;
      event.preventDefault();
      if (state.recording) stopRecording(); else startRecording();
    });
    window.addEventListener("hashchange", () => {
      if (state.recording || state.saving) {
        history.replaceState(null, "", "#/" + state.route);
        notify("Дождитесь завершения записи или сохранения", "warn");
        return;
      }
      render();
    });
    window.addEventListener("beforeunload", (event) => {
      if (state.recording || state.saving) { event.preventDefault(); event.returnValue = "Идёт запись или сохранение."; }
    });
    document.addEventListener("visibilitychange", () => { if (document.hidden && state.micTest) stopMicCheck("Проверка остановлена."); });
    $("#theme-btn")?.addEventListener("click", toggleTheme);
    window.addEventListener("resize", () => { if (state.route === "record") { /* canvas redraws on next frame */ } });
  }

  /* -------------------------------- init -------------------------------- */

  async function init() {
    if (window.top !== window.self) {
      document.body.innerHTML = '<div style="padding:24px;font-family:system-ui">LUNA Voice Web не открывается во фрейме. Откройте сайт напрямую.</div>';
      return;
    }
    const stored = localStorage.getItem("lunaweb.theme");
    const preferred = window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
    document.documentElement.dataset.theme = stored || preferred;
    if (!window.indexedDB || !window.crypto?.subtle) {
      $("#app").innerHTML = `<div class="card pad"><div class="notice bad">${icon("alert")}<div>Для защищённого хранилища нужен HTTPS или localhost и современный браузер с Web Crypto. Откройте сайт по HTTPS.</div></div></div>`;
      return;
    }
    try {
      const response = await fetch("./corpus_ru.json", { cache: "no-cache" });
      if (!response.ok) throw new Error("корпус не загрузился");
      state.corpus = await response.json();
    } catch (error) {
      $("#app").innerHTML = `<div class="card pad"><div class="notice bad">${icon("alert")}<div>Не удалось загрузить тексты. Проверьте соединение и обновите страницу.</div></div></div>`;
      return;
    }
    state.db = await openDb();
    if (!vaultConfig() && await hasEncryptedRows()) { await showVaultGate({ orphaned: true }); return; }
    if (!await showVaultGate()) return;
    await migrateLegacy();
    state.profiles = await dbGetAll("profiles");
    const session = await metaGet("session", null);
    if (session?.profileId && state.profiles.some((p) => p.id === session.profileId)) state.profileId = session.profileId;
    if (!state.profileId) state.profileId = state.profiles[0]?.id || "";
    if (state.profileId) localStorage.setItem("lunaweb.profile", state.profileId);
    state.mode = session?.mode && MODES[session.mode] ? session.mode : "quick";
    state.cursor = Number(session?.cursor) || 0;
    state.lastExport = await metaGet("lastExport", null);
    await loadTakes();
    await estimateStorage();
    await refreshMics(true);
    setupEvents();
    await render();
    startWaveLoop();
  }

  init().catch((error) => {
    console.error(error);
    $("#app").innerHTML = `<div class="card pad"><div class="notice bad">${icon("alert")}<div>Студия не запустилась: ${esc(error.message || error)}</div></div><a class="btn mt-16" href="./">Повторить</a></div>`;
  });
})();
