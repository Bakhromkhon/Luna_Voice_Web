/* LUNA Voice — Telegram Mini App.
 * Reuses the public web recorder, corpus and luna-voice-portable/v1 package.
 * No bot token, no upload, no automatic Telegram messages.
 */
(() => {
  "use strict";

  const tg = window.Telegram?.WebApp;
  const AUTH = window.LunaTgAuth;
  const STORE = window.LunaTgStore;
  const AUDIO = window.LunaTgAudio;
  const PACKAGE = window.LunaPackage;
  const CLOUD = window.LunaCloudApi;
  const VAULT = window.LunaTgVault;

  const BOT_ID = 9061426626;
  const BOT_USERNAME = "LunaFlowAssistantBot";
  const APP_VERSION = "1.0.0";
  const WEB_URL = new URL("./index.html", window.location.href).href;
  const SECURE_KEY = "luna_voice_key_v1";
  const MAX_PACKAGE_MB = 100;
  const MAX_TALK_SECONDS = 300;
  const MAX_READ_SECONDS = 180;

  const CONSENT_ORDER = ["record_store", "process_audio", "clone_voice", "train_models", "local_use", "publish", "commercial"];
  const CONSENT_LABELS = {
    record_store: ["Запись и хранение", "Хранить аудио на этом устройстве"],
    process_audio: ["Обработка", "Строить WAV, волну и оценку качества"],
    clone_voice: ["Клонирование", "Создать цифровую копию голоса"],
    train_models: ["Обучение", "Использовать записи для дообучения"],
    local_use: ["Локальный синтез", "Синтезировать речь на Mac"],
    publish: ["Публикация", "Публиковать синтезированные аудио"],
    commercial: ["Коммерция", "Использовать в коммерческих проектах"],
  };
  const CONSENT_SHORT = Object.fromEntries(Object.entries(CONSENT_LABELS).map(([k, v]) => [k, v[0]]));

  const MODES = {
    talk: { title: "Просто говорить", short: "Говорить", description: "Свободная речь своими словами", seconds: 90 },
    read: { title: "Читать", short: "Читать", description: "Короткие фразы с известным текстом", seconds: 3 },
    interview: { title: "Интервью", short: "Интервью", description: "Вопросы о вашем дне и взглядах", seconds: 45 },
  };

  const state = {
    user: null,
    userId: 0,
    db: null,
    store: null,
    corpus: null,
    profile: null,
    takes: [],
    route: "record",
    mode: "talk",
    cursor: 0,
    cursors: { talk: 0, read: 0, interview: 0 },
    recorder: null,
    recording: false,
    starting: false,
    saving: false,
    sheet: null,
    gate: false,
    keyMode: "",
    key: null,
    exportDrafts: false,
    exportResult: null,
    lastExport: null,
    libraryQuery: "",
    libraryStatus: "",
    playerUrls: [],
    currentAudio: null,
    liveRaf: 0,
    pendingReplace: "",
    recordTask: null,
    frozenRecorder: null,
    cancelStart: false,
    micError: "",
    session: null,
    lastRenderedRoute: "",
    cloudAccount: null,
    cloudStatus: "offline",
    cloudConsents: {},
    cloudAudio: [],
    cloudQuota: null,
    cloudProfilePresent: false,
    cloudIndex: [],
    cloudError: "",
    localDemo: false,
    cloudRevocationPending: false,
    locked: false,
    pendingLock: false,
    pendingRecovery: null,
  };

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const consentChannel = typeof BroadcastChannel === "function"
    ? new BroadcastChannel("luna-voice-consent-v1")
    : null;
  consentChannel?.addEventListener("message", (event) => {
    if (
      event.data?.type !== "local-consent-revoked" ||
      String(event.data.userId) !== String(state.userId)
    ) return;
    state.cloudRevocationPending = true;
    if (state.profile) {
      state.profile = {
        ...state.profile,
        consent: {
          ...state.profile.consent,
          record_store: false,
          process_audio: false,
        },
        revokedAt: event.data.revokedAt || new Date().toISOString(),
      };
    }
    render();
  });
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const uuid = () => crypto.randomUUID ? crypto.randomUUID() : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = Math.random() * 16 | 0;
    return (c === "x" ? r : (r & 3 | 8)).toString(16);
  });
  const fmtClock = AUDIO.fmtClock;
  const fmtMinutes = AUDIO.fmtMinutes;
  const fmtBytes = AUDIO.fmtBytes;
  const fmtDate = (iso) => {
    if (!iso) return "—";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return esc(iso);
    return date.toLocaleString("ru-RU", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  };
  const normalizeName = (value) => String(value || "").trim().toLocaleLowerCase("ru-RU");
  const plural = (n, forms) => {
    const abs = Math.abs(n) % 100, last = abs % 10;
    if (abs > 10 && abs < 20) return forms[2];
    if (last > 1 && last < 5) return forms[1];
    if (last === 1) return forms[0];
    return forms[2];
  };

  async function sha256Hex(bytes) {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  function parseWav(bytes, name = "audio.wav") {
    if (!(bytes instanceof Uint8Array) || bytes.length < 44) throw new Error(`Повреждён WAV: ${name}`);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const text = (offset, length) => String.fromCharCode(...bytes.subarray(offset, offset + length));
    if (text(0, 4) !== "RIFF" || text(8, 4) !== "WAVE") throw new Error(`Не WAV: ${name}`);
    let offset = 12;
    let format = 0, channels = 0, sampleRate = 0, bits = 0, dataSize = 0, dataOffset = 0;
    while (offset + 8 <= bytes.length) {
      const id = text(offset, 4);
      const size = view.getUint32(offset + 4, true);
      const body = offset + 8;
      if (body + size > bytes.length) throw new Error(`Повреждён WAV: ${name}`);
      if (id === "fmt ") {
        format = view.getUint16(body, true);
        channels = view.getUint16(body + 2, true);
        sampleRate = view.getUint32(body + 4, true);
        bits = view.getUint16(body + 14, true);
      } else if (id === "data") {
        dataSize = size;
        dataOffset = body;
        break;
      }
      offset = body + size + (size % 2);
    }
    if (format !== 1 || bits !== 16 || channels < 1 || channels > 2 || !sampleRate) throw new Error(`WAV должен быть PCM 16-bit: ${name}`);
    if (!dataSize) throw new Error(`В WAV нет данных: ${name}`);
    const duration = dataSize / (sampleRate * channels * 2);
    if (!Number.isFinite(duration) || duration <= 0 || duration > 1800) throw new Error(`Длительность WAV вне лимита: ${name}`);
    const frames = Math.floor(dataSize / (2 * channels));
    const buckets = 320;
    const peaks = new Array(buckets).fill(0);
    const step = Math.max(1, Math.floor(frames / buckets));
    for (let frame = 0; frame < frames; frame += step) {
      let peak = 0;
      for (let channel = 0; channel < channels; channel += 1) {
        const sample = view.getInt16(dataOffset + frame * 2 * channels + channel * 2, true) / 32768;
        if (Math.abs(sample) > peak) peak = Math.abs(sample);
      }
      const bucket = Math.min(buckets - 1, Math.floor((frame / frames) * buckets));
      if (peak > peaks[bucket]) peaks[bucket] = peak;
    }
    return { duration, sampleRate, channels, bitDepth: 16, container: "wav", codec: "pcm_s16le", peaks: peaks.map((value) => Math.round(value * 10000) / 10000) };
  }

  function parseChecksums(bytes) {
    const text = new TextDecoder().decode(bytes);
    const map = new Map();
    for (const line of text.split(/\r?\n/)) {
      const value = line.trim();
      if (!value) continue;
      const parts = value.split(/\s+/);
      if (parts.length !== 2 || !/^[0-9a-f]{64}$/i.test(parts[0]) || !parts[1].startsWith("audio/") || !parts[1].toLowerCase().endsWith(".wav")) throw new Error("Некорректный checksums.sha256");
      if (map.has(parts[1])) throw new Error("Дубликат в checksums.sha256");
      map.set(parts[1], parts[0].toLowerCase());
    }
    if (!map.size) throw new Error("checksums.sha256 пуст");
    return map;
  }

  const ICONS = {
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21"/>',
    stop: '<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none"/>',
    play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="none"/>',
    pause: '<rect x="7" y="5" width="3.4" height="14" rx="1" fill="currentColor" stroke="none"/><rect x="13.6" y="5" width="3.4" height="14" rx="1" fill="currentColor" stroke="none"/>',
    check: '<path d="m4.5 12.5 5 5 10-11"/>',
    x: '<path d="m6 6 12 12M18 6 6 18"/>',
    arrowL: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
    arrowR: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    shield: '<path d="M12 3 5 6v5.5c0 4.3 2.9 7.6 7 9.5 4.1-1.9 7-5.2 7-9.5V6l-7-3Z"/><path d="m9 12 2.2 2.2L15.5 10"/>',
    alert: '<path d="M12 3.5 2.8 20h18.4L12 3.5Z"/><path d="M12 9.5v4.5M12 17.2v.1"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.5M12 7.5v.1"/>',
    archive: '<rect x="3.5" y="4.5" width="17" height="5" rx="1.5"/><path d="M5 9.5h14v10H5zM10 13h4"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13"/><path d="M10 11v5M14 11v5"/>',
    download: '<path d="M12 3v12M7.5 10.5 12 15l4.5-4.5"/><path d="M4.5 19.5h15"/>',
    edit: '<path d="M4.5 19.5h4l10.2-10.2a2.2 2.2 0 0 0-3.1-3.1L5.4 16.4l-1 3.1Z"/>',
    lock: '<rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8.5 10V7.5a3.5 3.5 0 0 1 7 0V10"/>',
    wave: '<path d="M3 12h2l1.5-4 2.5 8 2.5-11 2.5 14 2.5-9 1.5 2H21"/>',
    user: '<circle cx="12" cy="8" r="3.4"/><path d="M5 20c.6-4 3.1-6 7-6s6.4 2 7 6"/>',
    library: '<path d="M4.5 5.5h15v13h-15zM8 5.5v13M12 5.5v13"/>',
    home: '<path d="m3.5 10.5 8.5-7 8.5 7V20h-6v-5.5h-5V20h-6z"/>',
  };
  const icon = (name) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ICONS.info}</svg>`;

  /* ---------------------------- Telegram chrome ---------------------------- */

  function haptic(method = "impactOccurred", style = "light") {
    try { tg?.HapticFeedback?.[method]?.(style); } catch { /* ignore */ }
  }

  function applyTheme() {
    const scheme = tg?.colorScheme || (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    document.documentElement.dataset.scheme = scheme;
    const bg = tg?.themeParams?.bg_color;
    const secondary = tg?.themeParams?.secondary_bg_color;
    if (bg) {
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute("content", bg);
    }
    try { if (bg) tg.setHeaderColor(bg); } catch { /* old client */ }
    try { if (bg) tg.setBackgroundColor(bg); } catch { /* old client */ }
    try { if (secondary) tg.setBottomBarColor(secondary); } catch { /* old client */ }
  }

  function applyViewport() {
    if (!tg) return;
    try {
      const height = tg.viewportStableHeight || tg.viewportHeight;
      if (height) document.documentElement.style.setProperty("--tg-viewport-stable-height", `${height}px`);
    } catch { /* ignore */ }
  }

  function initTelegramChrome() {
    if (!tg) return;
    try { tg.ready(); } catch { /* ignore */ }
    try { tg.expand(); } catch { /* ignore */ }
    applyTheme();
    applyViewport();
    try { tg.onEvent("themeChanged", applyTheme); } catch { /* ignore */ }
    try { tg.onEvent("viewportChanged", applyViewport); } catch { /* ignore */ }
    try {
      if (tg.isVersionAtLeast?.("8.0") && !tg.isFullscreen) tg.requestFullscreen();
    } catch { /* desktop/old client */ }
    try {
      tg.BackButton?.onClick?.(() => {
        if (state.sheet) { requestCloseSheet(); return; }
        if (state.route !== "record") { navigate("record"); return; }
        try { tg.close(); } catch { /* ignore */ }
      });
    } catch { /* ignore */ }
    try {
      tg.onEvent("deactivated", freezeForBackground);
      tg.onEvent("activated", finishFrozenRecording);
    } catch { /* ignore */ }
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) freezeForBackground();
      else finishFrozenRecording();
    });
    window.addEventListener("beforeunload", (event) => {
      if (state.recording || state.saving || state.frozenRecorder) { event.preventDefault(); event.returnValue = "Идёт запись или сохранение."; }
    });
  }

  function syncBackButton() {
    if (!tg?.BackButton) return;
    try {
      if (state.gate) { tg.BackButton.hide(); return; }
      if (state.sheet || state.route !== "record") tg.BackButton.show();
      else tg.BackButton.hide();
    } catch { /* ignore */ }
  }

  function protectRecording(active) {
    if (!tg) return;
    try {
      if (active) {
        tg.enableClosingConfirmation?.();
        if (tg.isVersionAtLeast?.("7.7")) tg.disableVerticalSwipes?.();
      } else {
        tg.disableClosingConfirmation?.();
        if (tg.isVersionAtLeast?.("7.7")) tg.enableVerticalSwipes?.();
      }
    } catch { /* old client */ }
  }

  /* ------------------------------- utilities ------------------------------- */

  function notify(message, type = "ok") {
    const host = $("#toast-host");
    if (!host) return;
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    el.innerHTML = `${icon(type === "err" ? "alert" : type === "warn" ? "info" : "check")}<div>${esc(message)}</div>`;
    host.appendChild(el);
    setTimeout(() => { el.style.opacity = "0"; el.style.transform = "translateY(4px)"; setTimeout(() => el.remove(), 220); }, 4300);
  }

  function setBusy(value, text = "Обрабатываю…") {
    const busy = $("#busy");
    if (!busy) return;
    busy.hidden = !value;
    const label = $("#busy-text");
    if (label) label.textContent = text;
    if (!value && state.pendingLock) {
      state.pendingLock = false;
      lockVault();
    }
  }

  function showConfirm(message) {
    return new Promise((resolve) => {
      try {
        if (tg?.showConfirm && tg.isVersionAtLeast?.("6.2")) {
          tg.showConfirm(message, (ok) => resolve(!!ok));
          return;
        }
      } catch { /* fall through */ }
      resolve(window.confirm(message));
    });
  }

  function openExternal(url) {
    try {
      if (tg?.openLink) { tg.openLink(url, { try_instant_view: false }); return; }
    } catch { /* fall through */ }
    window.location.href = url;
  }

  function displayName(user) {
    const first = String(user?.first_name || "").trim();
    const last = String(user?.last_name || "").trim();
    return [first, last].filter(Boolean).join(" ") || String(user?.username || "Друг");
  }

  function initials(name) {
    return esc((name || "?").trim().split(/\s+/).slice(0, 2).map((part) => part[0] || "").join("").toUpperCase() || "?");
  }

  function currentProfile() { return state.profile; }
  function processingAllowed() {
    return !!state.profile && !state.profile.revokedAt && !!state.profile.consent?.record_store && !!state.profile.consent?.process_audio;
  }
  function acceptedTakes() { return state.takes.filter((take) => take.status === "accepted"); }
  function totalSeconds() { return acceptedTakes().reduce((sum, take) => sum + (Number(take.duration) || 0), 0); }

  function currentTask() {
    const tasks = getTasks(state.mode);
    return tasks[Math.max(0, Math.min(state.cursor, tasks.length - 1))] || null;
  }

  function getTasks(mode) {
    if (!state.corpus) return [];
    if (mode === "talk") {
      return (state.corpus.web?.free_prompts || ["Расскажите о том, что вас сейчас занимает."]).map((text, index) => ({
        id: `talk-${index}`, text, hint: "До 5 минут, своими словами.", seconds: 90, kind: "talk", category: "free_speech",
      }));
    }
    if (mode === "interview") {
      return (state.corpus.web?.interview || []).map((q) => ({
        id: q.id, text: q.text, hint: q.hint, seconds: q.seconds || 45, kind: "interview", category: "interview",
      }));
    }
    return (state.corpus.phrases || []).filter((p) => (p.programs || []).includes("quick")).map((p) => ({
      id: p.id, text: p.text, hint: p.note || "Прочитайте спокойно, своим голосом.", seconds: p.est_seconds || 3, kind: "read", category: p.category,
    }));
  }

  function progress(mode) {
    const tasks = getTasks(mode);
    const accepted = new Set(state.takes.filter((take) => take.mode === mode && take.status === "accepted").map((take) => take.promptId));
    return { done: tasks.filter((task) => accepted.has(task.id)).length, total: tasks.length };
  }

  /* ------------------------------- key setup ------------------------------- */

  function secureCall(method, ...args) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => { if (settled) return; settled = true; clearTimeout(timer); resolve(value); };
      const timer = setTimeout(() => finish({ err: "timeout" }), 10000);
      try {
        if (!tg?.SecureStorage || !tg.isVersionAtLeast?.("9.0")) { finish({ err: "UNSUPPORTED" }); return; }
        tg.SecureStorage[method](...args, (err, result, canRestore) => finish({ err: err || "", result, canRestore: !!canRestore }));
      } catch (error) {
        finish({ err: error?.message || "unsupported" });
      }
    });
  }

  function vaultStorageKey() { return `luna-tg-vault-${state.userId}`; }
  function recoveryStorageKey() { return `luna_vault_recovery_v1_${state.userId}`; }
  function readVaultConfig() {
    if (!VAULT) return null;
    return VAULT.readConfig(localStorage, vaultStorageKey());
  }
  function saveVaultConfig(config) {
    VAULT.writeConfig(localStorage, vaultStorageKey(), config);
  }
  function secureStorageAvailable() {
    return !!(tg?.SecureStorage && tg.isVersionAtLeast?.("9.0"));
  }
  function cloudStorageAvailable() {
    return !!(tg?.CloudStorage && tg.isVersionAtLeast?.("6.9"));
  }
  function cloudStorageCall(method, ...args) {
    return new Promise((resolve) => {
      let settled = false;
      const finish = (value) => { if (settled) return; settled = true; clearTimeout(timer); resolve(value); };
      const timer = setTimeout(() => finish({ err: "timeout" }), 10000);
      try {
        if (!cloudStorageAvailable()) { finish({ err: "UNSUPPORTED" }); return; }
        tg.CloudStorage[method](...args, (err, result) => finish({ err: err || "", result }));
      } catch (error) {
        finish({ err: error?.message || "unsupported" });
      }
    });
  }
  async function saveRecoveryBlob(blob) {
    const value = JSON.stringify(blob);
    if (value.length > 4000) return false;
    const saved = await cloudStorageCall("setItem", recoveryStorageKey(), value);
    return !saved.err && saved.result === true;
  }
  async function loadRecoveryBlob() {
    const loaded = await cloudStorageCall("getItem", recoveryStorageKey());
    if (loaded.err || !loaded.result) return null;
    try {
      const parsed = JSON.parse(loaded.result);
      if (parsed?.v !== 1 || !parsed.salt || !parsed.iv || !parsed.data) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  function paintGate(html) {
    state.gate = true;
    const app = $("#app");
    app.innerHTML = html;
    syncBackButton();
  }

  function gateBrand() {
    return `<div class="brand">${brandMark()}<span>LUNA<small>Voice</small></span></div>`;
  }

  function brandMark() {
    return `<svg viewBox="0 0 40 40" width="28" height="28" aria-hidden="true"><defs><linearGradient id="tgMoon" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f7e8ca"/><stop offset=".55" stop-color="#c9dcff"/><stop offset="1" stop-color="#7ea6ff"/></linearGradient></defs><path d="M27.8 4.9a15.6 15.6 0 1 0 7.3 26.2A16.2 16.2 0 0 1 27.8 4.9Z" fill="url(#tgMoon)"/><path d="M9.5 24.8c2.1 0 2.1-4.2 4.2-4.2s2.1 4.2 4.2 4.2 2.1-4.2 4.2-4.2 2.1 4.2 4.2 4.2" fill="none" stroke="#0b0e14" stroke-linecap="round" stroke-width="1.5" opacity=".55"/></svg>`;
  }

  function renderBrowserFallback(message = "") {
    paintGate(`<div class="gate">
      ${gateBrand()}
      <span class="eyebrow">Telegram Mini App</span>
      <h1>Откройте студию в Telegram.</h1>
      <p>${esc(message || "Эта страница работает внутри Telegram. Откройте @LunaFlowAssistantBot и нажмите «Открыть студию».")}</p>
      <button class="btn primary block" data-action="open-telegram">${icon("mic")} Открыть @${BOT_USERNAME}</button>
      <a class="btn ghost block mt-8" href="./index.html">Браузерная версия</a>
      <p class="tiny mt-16">В браузере данные хранятся отдельно. Перенос — через ZIP-экспорт.</p>
    </div>`);
  }

  function renderAuthError(reason) {
    const text = {
      missing_init_data: "Telegram не передал данные запуска. Откройте приложение из бота, а не по прямой ссылке на сайт.",
      missing_signature: "Telegram не передал подпись запуска. Обновите Telegram и откройте Mini App заново.",
      expired: "Сессия запуска устарела. Закройте Mini App и откройте его снова из бота.",
      bad_signature: "Подпись Telegram не прошла проверку. Не вводите данные; откройте приложение заново.",
      crypto_unavailable: "В этом WebView недоступна проверка подписи. Откройте браузерную версию.",
      invalid_init_data: "Некорректные данные запуска Telegram.",
      bad_auth_date: "Некорректная дата запуска Telegram.",
      auth_date_in_future: "Часы устройства расходятся с Telegram. Проверьте время и откройте снова.",
      bad_user: "Telegram не передал корректного пользователя.",
    }[reason] || "Не удалось проверить запуск Telegram.";
    paintGate(`<div class="gate">
      ${gateBrand()}
      <span class="eyebrow">Запуск остановлен</span>
      <h1>Не удалось подтвердить сессию.</h1>
      <p>${esc(text)}</p>
      <div class="notice bad mt-16">${icon("alert")}<div>Это клиентская проверка подписи. Она не заменяет серверный контроль доступа.</div></div>
      <button class="btn primary block mt-16" data-action="open-telegram">Открыть бота</button>
      <a class="btn ghost block mt-8" href="./index.html">Браузерная версия</a>
    </div>`);
  }

  async function startWithKey(key, keyMode) {
    state.key = key;
    state.keyMode = keyMode;
    state.store = STORE.Store(state.db, key);
    state.corpus = await fetch("./corpus_ru.json", { cache: "no-cache" }).then((response) => {
      if (!response.ok) throw new Error("Не загрузился корпус");
      return response.json();
    });
    state.profiles = await state.store.getAll("profiles");
    state.takes = (await state.store.getAll("takes")).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    state.profile = state.profiles[0] || null;
    state.session = await state.store.metaGet("session", null);
    state.lastExport = await state.store.metaGet("lastExport", null);
    const cloudIndex = await state.store.metaGet("cloudIndex", []);
    state.cloudIndex = Array.isArray(cloudIndex) ? cloudIndex : [];
    state.cloudRevocationPending =
      (await state.store.metaGet("cloudRevocationPending", false)) === true;
    state.route = ["record", "voice", "library", "profile"].includes(state.session?.route) ? state.session.route : "record";
    state.mode = ["talk", "read", "interview"].includes(state.session?.mode) ? state.session.mode : "talk";
    state.cursors = { talk: 0, read: 0, interview: 0, ...(state.session?.cursors || {}) };
    state.cursor = Number(state.cursors[state.mode]) || 0;
    state.gate = false;
    if (!state.profile) renderOnboarding();
    else render();
    if (state.cloudAccount) {
      refreshCloudState().then(() => {
        if (state.route === "profile" && !state.sheet) render();
      }).catch(() => {});
    }
  }

  async function resolveKey() {
    const config = readVaultConfig();
    const encryptedRows = await STORE.hasEncryptedRows(state.db);

    if (config?.device && VAULT) {
      const deviceKey = await STORE.getDeviceKey(state.db);
      if (deviceKey) {
        try {
          const key = await VAULT.unwrapKey(config.device, deviceKey);
          if (!config.verifier || await STORE.checkVerifier(key, config.verifier)) {
            await startWithKey(key, "device");
            return;
          }
        } catch {
          // Fall through to SecureStorage, password, or recovery.
        }
      }
    }

    let secureAvailable = secureStorageAvailable();
    if (secureAvailable) {
      const got = await secureCall("getItem", SECURE_KEY);
      if (!got.err && got.result) {
        try {
          const raw = STORE.fromB64url(got.result);
          if (raw.length !== 32) throw new Error("bad_key");
          const key = await STORE.importKeyRaw(raw, true);
          if (config?.verifier && !await STORE.checkVerifier(key, config.verifier)) {
            throw new Error("secure_key_mismatch");
          }
          await startWithKey(key, "secure");
          return;
        } catch {
          if (config?.salt) { renderPasswordGate("unlock"); return; }
          if (config?.recovery) { renderRecoveryRestoreGate(); return; }
          if (encryptedRows) { renderLostKey("secure"); return; }
        }
      }
      if (got.err === "UNSUPPORTED" || got.err === "timeout") secureAvailable = false;
      if (secureAvailable && config?.salt) { renderPasswordGate("unlock"); return; }
      if (secureAvailable && got.canRestore) { renderRestoreGate(); return; }
      if (secureAvailable && config?.recovery) { renderRecoveryRestoreGate(); return; }
      if (secureAvailable && encryptedRows) { renderLostKey("secure"); return; }
      if (secureAvailable) {
        const raw = STORE.randomBytes(32);
        const encoded = STORE.b64url(raw);
        const saved = await secureCall("setItem", SECURE_KEY, encoded);
        const check = saved.err ? { err: saved.err } : await secureCall("getItem", SECURE_KEY);
        if (!saved.err && saved.result === true && !check.err && check.result === encoded) {
          await startWithKey(await STORE.importKeyRaw(raw, true), "secure");
          return;
        }
      }
    }
    if (config?.salt) { renderPasswordGate("unlock"); return; }
    if (config?.recovery) { renderRecoveryRestoreGate(); return; }
    if (encryptedRows) { renderLostKey("password"); return; }
    renderNewVaultGate();
  }

  function renderNewVaultGate() {
    if (!VAULT) { renderPasswordGate("create"); return; }
    paintGate(`<div class="gate">
      ${gateBrand()}
      <span class="eyebrow">Хранилище на устройстве</span>
      <h1>Без пароля при каждом входе.</h1>
      <p>Ключ создаётся на этом устройстве и защищён системным хранилищем браузера. При обычном открытии Mini App пароль не запрашивается. Для нового устройства — одноразовый код восстановления.</p>
      <div class="notice mt-16">${icon("lock")}<div>Telegram ID сам по себе не открывает аудио. Ключ не отправляется на сервер.</div></div>
      <button class="btn primary block mt-16" data-action="create-passwordless">Создать хранилище</button>
      <button class="btn ghost block mt-8" data-action="create-with-password">Создать с паролем</button>
      <a class="btn ghost block mt-8" href="./index.html">Браузерная версия</a>
    </div>`);
  }

  function renderRecoveryRestoreGate(message = "") {
    if (!VAULT) { renderLostKey("device"); return; }
    const local = readVaultConfig();
    const kit = local?.recovery ? VAULT.encodeRecoveryBlob(local.recovery) : "";
    paintGate(`<div class="gate">
      ${gateBrand()}
      <span class="eyebrow">Восстановление доступа</span>
      <h1>Введите код восстановления.</h1>
      <p>Код показывался при создании хранилища. Он не является паролем и нужен только на новом устройстве или после потери ключа.</p>
      ${message ? `<div class="notice bad mt-16">${icon("alert")}<div>${esc(message)}</div></div>` : ""}
      <form data-form="recovery" class="mt-16">
        <div class="field"><label for="recovery-code">Код восстановления</label><input class="input" id="recovery-code" autocomplete="one-time-code" spellcheck="false" placeholder="XXXX-XXXX-XXXX-…" required autofocus></div>
        <div class="field"><label for="recovery-kit">Набор восстановления (если нет Telegram CloudStorage)</label><textarea class="input" id="recovery-kit" rows="3" spellcheck="false" placeholder="Вставьте набор, сохранённый вместе с кодом">${esc(kit)}</textarea></div>
        <button class="btn primary block mt-16" type="submit">Восстановить доступ</button>
      </form>
      <button class="btn ghost block mt-8" data-action="forgot-password">Нет кода — стереть данные</button>
      <a class="btn ghost block mt-8" href="./index.html">Браузерная версия</a>
    </div>`);
  }

  async function createPasswordlessVault() {
    if (!VAULT) { renderPasswordGate("create"); return; }
    setBusy(true, "Создаю ключ устройства…");
    try {
      const { key } = await VAULT.generateVaultKey();
      const deviceKey = await crypto.subtle.generateKey(
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
      );
      await STORE.putDeviceKey(state.db, deviceKey);
      const check = await STORE.getDeviceKey(state.db);
      if (!check) throw new Error("device_key_unavailable");
      const device = await VAULT.wrapKey(key, deviceKey);
      const recovery = await VAULT.makeRecoveryMaterial(key);
      saveVaultConfig({
        v: 2,
        primary: "device",
        device,
        recovery: recovery.blob,
        recoveryCreatedAt: new Date().toISOString(),
      });
      const cloudSaved = await saveRecoveryBlob(recovery.blob);
      setBusy(false);
      showRecoverySetup(recovery, async () => startWithKey(key, "device"), cloudSaved);
    } catch {
      setBusy(false);
      renderPasswordGate(
        "create",
        "Этот WebView не сохраняет ключ устройства. Создайте пароль; данные будут защищены так же.",
      );
    }
  }

  function showRecoverySetup(material, onContinue, cloudSaved = true) {
    state.pendingRecovery = { onContinue };
    const kit = VAULT.encodeRecoveryBlob(material.blob);
    paintGate(`<div class="gate">
      ${gateBrand()}
      <span class="eyebrow">Одноразовый код</span>
      <h1>Сохраните код восстановления.</h1>
      <p>Он показывается один раз. Без него и без этого устройства зашифрованные записи не открыть. Код не заменяет пароль и не отправляется на голосовой сервер. Набор может быть сохранён в Telegram CloudStorage (если доступен), чтобы открыть копию на новом устройстве; сам код туда не входит.</p>
      ${cloudSaved ? "" : `<div class="notice warn mt-12">${icon("alert")}<div>Telegram CloudStorage недоступен. Сохраните скачанный набор вместе с кодом — без него восстановление на новом устройстве не сработает.</div></div>`}
      <div class="field mt-16"><label for="recovery-code-value">Код</label><textarea class="input" id="recovery-code-value" rows="2" readonly>${esc(material.code)}</textarea></div>
      <div class="field"><label for="recovery-kit-value">Набор восстановления</label><textarea class="input" id="recovery-kit-value" rows="3" readonly>${esc(kit)}</textarea></div>
      <div class="row mt-8"><button class="btn ghost" data-action="copy-recovery">${icon("archive")} Скопировать</button><button class="btn ghost" data-action="download-recovery">Скачать файл</button></div>
      <label class="check mt-12"><input type="checkbox" id="recovery-saved"><span><b>Я сохранил код в надёжном месте</b><small>Показывается один раз; в Профиле можно создать новый.</small></span></label>
      <button class="btn primary block mt-16" data-action="recovery-continue">Продолжить</button>
    </div>`);
  }

  async function migrateToPasswordless(key, config) {
    if (!VAULT || config?.device) return false;
    try {
      const deviceKey = await crypto.subtle.generateKey(
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
      );
      await STORE.putDeviceKey(state.db, deviceKey);
      if (!await STORE.getDeviceKey(state.db)) return false;
      const device = await VAULT.wrapKey(key, deviceKey);
      const recovery = await VAULT.makeRecoveryMaterial(key);
      saveVaultConfig({
        ...config,
        v: 2,
        primary: config?.primary || "password",
        device,
        recovery: recovery.blob,
        recoveryCreatedAt: new Date().toISOString(),
      });
      const cloudSaved = await saveRecoveryBlob(recovery.blob);
      showRecoverySetup(recovery, async () => startWithKey(key, "password"), cloudSaved);
      return true;
    } catch {
      return false;
    }
  }

  async function handleRecoverySubmit(form) {
    const code = $("#recovery-code", form)?.value || "";
    const kitText = ($("#recovery-kit", form)?.value || "").trim();
    if (!code.trim()) { notify("Введите код восстановления", "warn"); return; }
    setBusy(true, "Восстанавливаю ключ…");
    try {
      const local = readVaultConfig();
      const blob = kitText
        ? VAULT.decodeRecoveryBlob(kitText)
        : (local?.recovery || await loadRecoveryBlob());
      if (!blob) throw new Error("recovery_unavailable");
      const key = await VAULT.unwrapRecoveryBlob(blob, code);
      if (local?.verifier && !await STORE.checkVerifier(key, local.verifier)) {
        throw new Error("recovery_key_mismatch");
      }
      const deviceKey = await crypto.subtle.generateKey(
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"],
      );
      await STORE.putDeviceKey(state.db, deviceKey);
      const device = await VAULT.wrapKey(key, deviceKey);
      saveVaultConfig({
        ...(local || {}),
        v: 2,
        primary: "device",
        device,
        recovery: blob,
        recoveryCreatedAt: local?.recoveryCreatedAt || new Date().toISOString(),
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
      await startWithKey(key, "device");
      notify("Доступ восстановлен. На этом устройстве пароль больше не нужен.", "ok");
    } catch {
      renderRecoveryRestoreGate("Код или набор восстановления не подошли. Проверьте раскладку и попробуйте снова.");
    } finally {
      setBusy(false);
    }
  }

  async function rotateRecovery() {
    if (!state.key || !VAULT) return;
    setBusy(true, "Создаю новый код…");
    try {
      const material = await VAULT.makeRecoveryMaterial(state.key);
      const config = readVaultConfig() || { v: 2, primary: state.keyMode || "device" };
      const cloudSaved = await saveRecoveryBlob(material.blob);
      saveVaultConfig({
        ...config,
        recovery: material.blob,
        recoveryCreatedAt: new Date().toISOString(),
      });
      state.sheet = {
        type: "recovery",
        code: material.code,
        kit: VAULT.encodeRecoveryBlob(material.blob),
        cloudSaved,
      };
      render();
    } catch {
      notify("Не удалось создать новый код восстановления", "err");
    } finally {
      setBusy(false);
    }
  }

  function renderPasswordGate(mode, message = "") {
    const isCreate = mode === "create";
    paintGate(`<div class="gate">
      ${gateBrand()}
      <span class="eyebrow">${isCreate ? "Защищённое хранилище" : "Хранилище заблокировано"}</span>
      <h1>${isCreate ? "Придумайте пароль." : "Введите пароль."}</h1>
      <p>${isCreate ? "Пароль — резервный вариант для WebView без хранилища ключей. Он шифрует голосовые данные локально и не отправляется на сервер." : "Аудио и тексты зашифрованы. Введите пароль, чтобы открыть студию."}</p>
      ${message ? `<div class="notice bad mt-16">${icon("alert")}<div>${esc(message)}</div></div>` : ""}
      <form data-form="password" data-mode="${mode}" class="mt-16">
        <div class="field"><label for="vault-pass">Пароль${isCreate ? " (минимум 12 символов)" : ""}</label><input class="input" id="vault-pass" type="password" minlength="${isCreate ? "12" : "8"}" autocomplete="${isCreate ? "new-password" : "current-password"}" required autofocus></div>
        ${isCreate ? `<div class="field"><label for="vault-pass2">Повторите пароль</label><input class="input" id="vault-pass2" type="password" minlength="12" autocomplete="new-password" required></div><label class="check mt-8"><input type="checkbox" id="vault-understand"><span><b>Я понимаю, что пароль не восстанавливается</b><small>ZIP-экспорт — единственная переносимая копия.</small></span></label>` : ""}
        <button class="btn primary block mt-16" type="submit">${isCreate ? "Создать хранилище" : "Открыть студию"}</button>
      </form>
      ${isCreate ? "" : `<button class="btn ghost block mt-8" data-action="forgot-password">Забыли пароль? Стереть данные</button>`}
      <a class="btn ghost block mt-8" href="./index.html">Браузерная версия</a>
    </div>`);
  }

  function renderRestoreGate(message = "") {
    paintGate(`<div class="gate">
      ${gateBrand()}
      <span class="eyebrow">SecureStorage</span>
      <h1>Ключ можно восстановить.</h1>
      <p>В SecureStorage есть резервная копия ключа. Telegram может запросить подтверждение.</p>
      ${message ? `<div class="notice bad mt-16">${icon("alert")}<div>${esc(message)}</div></div>` : ""}
      <button class="btn primary block mt-16" data-action="restore-key">Восстановить ключ</button>
      <button class="btn ghost block mt-8" data-action="forgot-password">Стереть локальные данные</button>
      <a class="btn ghost block mt-8" href="./index.html">Браузерная версия</a>
    </div>`);
  }

  function renderLostKey(mode) {
    paintGate(`<div class="gate">
      ${gateBrand()}
      <span class="eyebrow">Ключ не найден</span>
      <h1>Данные зашифрованы, но ключа нет.</h1>
      <p>${mode === "secure" ? "SecureStorage не вернул ключ, а резервной копии нет." : mode === "device" ? "Ключ устройства не найден, а кода восстановления нет." : "Пароль от этого хранилища не сохранён на устройстве."} Новый ключ не сможет открыть старые записи.</p>
      <div class="notice bad mt-16">${icon("alert")}<div>Если у вас есть ZIP-копия, сохраните её. Иначе останется только стереть недоступные локальные данные.</div></div>
      <button class="btn danger block mt-16" data-action="forgot-password">Стереть локальные данные</button>
      <a class="btn ghost block mt-8" href="./index.html">Браузерная версия</a>
    </div>`);
  }

  async function handlePasswordSubmit(form) {
    const mode = form.dataset.mode;
    const pass = $("#vault-pass", form)?.value || "";
    if (mode === "create" && pass.length < 12) { notify("Пароль должен быть не короче 12 символов", "warn"); return; }
    if (mode !== "create" && pass.length < 8) { notify("Пароль должен быть не короче 8 символов", "warn"); return; }
    try {
      if (mode === "create") {
        if (pass !== $("#vault-pass2", form)?.value) { notify("Пароли не совпадают", "warn"); return; }
        if (!$("#vault-understand", form)?.checked) { notify("Подтвердите, что пароль не восстанавливается", "warn"); return; }
        const salt = STORE.randomBytes(16);
        const key = await STORE.derivePasswordKey(pass, salt);
        const verifier = await STORE.makeVerifier(key);
        saveVaultConfig({ v: 2, primary: "password", salt: STORE.b64url(salt), verifier });
        await startWithKey(key, "password");
      } else {
        const config = readVaultConfig();
        if (!config) { renderPasswordGate("create"); return; }
        const key = await STORE.derivePasswordKey(pass, STORE.fromB64url(config.salt));
        if (!await STORE.checkVerifier(key, config)) { renderPasswordGate("unlock", "Неверный пароль"); return; }
        if (!config.device && await migrateToPasswordless(key, config)) return;
        await startWithKey(key, "password");
      }
    } catch (error) {
      notify(`Не удалось открыть хранилище: ${error.message || error}`, "err");
    }
  }

  async function restoreSecureKey() {
    setBusy(true, "Запрашиваю ключ у Telegram…");
    try {
      const got = await secureCall("restoreItem", SECURE_KEY);
      if (got.err || !got.result) { renderRestoreGate("Telegram не вернул ключ. Попробуйте ещё раз или сотрите локальные данные."); return; }
      const raw = STORE.fromB64url(got.result);
      if (raw.length !== 32) throw new Error("bad_key");
      const key = await STORE.importKeyRaw(raw, true);
      const config = readVaultConfig();
      if (config?.verifier && !await STORE.checkVerifier(key, config.verifier)) {
        throw new Error("secure_key_mismatch");
      }
      await startWithKey(key, "secure");
    } catch (error) {
      renderRestoreGate(error.message || "Не удалось восстановить ключ.");
    } finally { setBusy(false); }
  }

  /* ------------------------------- onboarding ------------------------------ */

  function renderOnboarding() {
    const name = displayName(state.user);
    const secure = state.keyMode === "secure";
    const device = state.keyMode === "device";
    paintGate(`<div class="gate">
      ${gateBrand()}
      <span class="eyebrow">Первый запуск</span>
      <h1>Привет, ${esc(String(state.user.first_name || name))}.</h1>
      <p>По умолчанию записи остаются на устройстве и шифруются ${secure ? "ключом из SecureStorage Telegram" : device ? "ключом этого устройства" : "паролем"}. Публикация и коммерция по умолчанию выключены.</p>
      <form data-form="onboard" class="mt-16">
        <div class="field"><label for="onboard-name">Как вас называть в профиле</label><input class="input" id="onboard-name" value="${esc(name)}" maxlength="80" required></div>
        <div class="mt-12">
          <label class="check"><input type="checkbox" id="onboard-own" required><span><b>Я записываю свой голос</b><small>Это мой голос, не третьего лица.</small></span></label>
          <label class="check mt-8"><input type="checkbox" id="onboard-adult" required><span><b>Мне 18 лет или больше</b><small>Запись голоса — чувствительные данные.</small></span></label>
          <label class="check mt-8"><input type="checkbox" id="onboard-record" required><span><b>Разрешаю запись и хранение</b><small>Без этого студия не может работать.</small></span></label>
          <label class="check mt-8"><input type="checkbox" id="onboard-process" required><span><b>Разрешаю обработку</b><small>WAV, волна и оценка качества на устройстве.</small></span></label>
        </div>
        <div class="notice mt-12">${icon("shield")}<div>Клонирование, обучение, синтез, публикация и коммерция выключены. Их можно включить отдельно в разделе «Мой голос».</div></div>
        <div class="notice bad mt-12" id="onboard-error" role="alert" hidden></div>
        <button class="btn primary block mt-16 onboard-cta" type="submit">Начать</button>
      </form>
      <p class="tiny mt-16">Нажимая «Начать», вы подтверждаете добровольное участие. Голосовые записи не отправляются автоматически. При серверном входе Telegram ID и технические данные сессии передаются серверу; передача аудио или профиля в облако требует отдельного разрешения и действия. <a href="./PRIVACY.md" target="_blank" rel="noopener">Политика приватности</a>.</p>
    </div>`);
  }

  async function handleOnboarding(form) {
    const name = ($("#onboard-name", form)?.value || "").trim();
    const error = $("#onboard-error");
    const showError = (text) => { if (error) { error.hidden = false; error.innerHTML = `${icon("alert")}<div>${esc(text)}</div>`; } notify(text, "warn"); };
    if (!name) { showError("Укажите имя"); $("#onboard-name", form)?.focus(); return; }
    const missing = ["#onboard-own", "#onboard-adult", "#onboard-record", "#onboard-process"].find((id) => !$(`#onboard-${id.replace("#onboard-", "")}`, form)?.checked);
    if (missing) { showError("Подтвердите все обязательные пункты"); $(`${missing}`, form)?.focus(); return; }
    const now = new Date().toISOString();
    const profile = {
      id: uuid(), name, kind: "owner", language: "ru-RU", notes: "",
      createdAt: now, updatedAt: now,
      consent: {
        record_store: true, process_audio: true, clone_voice: false, train_models: false,
        local_use: false, publish: false, commercial: false,
        adult_confirmed: true, granted_by: name, relationship: "self",
      },
      consentVersion: "telegram-consent-v1", adultConfirmed: true, revokedAt: null,
      telegramUserId: state.userId, telegramUsername: state.user.username || "",
    };
    try {
      await state.store.put("profiles", profile);
      state.profile = profile;
      state.profiles = [profile];
      await saveSession();
      haptic("notificationOccurred", "success");
      render();
    } catch (error) {
      notify(`Не удалось создать профиль: ${error.message || error}`, "err");
    }
  }

  /* -------------------------------- rendering ------------------------------- */

  function shell(content, nav = true) {
    return `<div class="screen">${content}<input type="file" id="import-file" accept=".zip,application/zip" hidden></div>${nav ? navHTML() : ""}`;
  }

  function navHTML() {
    const items = [
      ["record", "Запись", "mic"],
      ["voice", "Мой голос", "wave"],
      ["library", "Библиотека", "library"],
      ["profile", "Профиль", "user"],
    ];
    return `<nav class="nav" aria-label="Основная навигация">${items.map(([route, label, iconName]) => `<button type="button" data-action="nav" data-route="${route}" class="${state.route === route ? "active" : ""}" ${state.route === route ? 'aria-current="page"' : ""}>${icon(iconName)}<span>${label}</span></button>`).join("")}</nav>`;
  }

  function topbar() {
    return `<header class="topbar"><div class="brand">${brandMark()}<span>LUNA<small>Voice</small></span></div><button class="user-chip" data-action="nav" data-route="profile"><span class="avatar">${initials(displayName(state.user))}</span><span>${esc(displayName(state.user))}</span></button></header>`;
  }

  function render() {
    if (!state.store || state.locked) return;
    clearPlayers();
    if (!state.profile) { renderOnboarding(); return; }
    const previousRoute = state.lastRenderedRoute;
    state.gate = false;
    let content = "";
    if (state.route === "voice") content = voiceScreen();
    else if (state.route === "library") content = libraryScreen();
    else if (state.route === "profile") content = profileScreen();
    else content = recordScreen();
    $("#app").innerHTML = shell(content) + (state.sheet ? sheetHTML() : "");
    const routeChanged = previousRoute !== state.route;
    state.lastRenderedRoute = state.route;
    syncBackButton();
    attachPlayers();
    if (state.sheet?.type === "review") syncReviewButton();
    if (routeChanged && !state.recording) window.scrollTo(0, 0);
    if (state.recording) startLive();
  }

  function recordScreen() {
    const profile = currentProfile();
    const task = currentTask();
    const seconds = totalSeconds();
    const recent = state.takes.slice(0, 3);
    const isRecording = state.recording;
    const orb = state.localDemo
      ? `<button class="record-orb" type="button" disabled aria-label="Запись выключена">${icon("mic")}</button>`
      : state.saving
      ? `<button class="record-orb" type="button" disabled aria-label="Сохранение">${icon("check")}</button>`
      : `<button class="record-orb ${isRecording ? "recording" : ""}" type="button" data-action="${isRecording ? "stop-record" : "start-record"}" ${state.starting ? "disabled" : ""} aria-label="${isRecording ? "Остановить запись" : "Начать запись"}">${icon(isRecording ? "stop" : "mic")}</button>`;
    const orbHint = state.localDemo
      ? "Микрофон отключён в синтетическом smoke test"
      : state.saving
        ? "Сохраняю запись…"
        : state.starting
          ? "Открываю микрофон…"
          : isRecording
            ? "Идёт запись · нажмите, чтобы остановить"
            : "Нажмите, чтобы записать";
    return `${topbar()}
      <section class="greeting">
        <span class="eyebrow">${isRecording ? "Запись" : "Голосовая студия"}</span>
        <h1>${isRecording ? "Говорите." : `Привет, ${esc(String(state.user.first_name || displayName(state.user)))}.`}</h1>
        <p>${state.localDemo ? "В локальном synthetic smoke test запись и импорт аудио отключены." : isRecording ? "Не закрывайте Mini App. Запись остановится сама на лимите." : "Записывайте голос, слушайте и сохраняйте. Всё остаётся на устройстве."}</p>
      </section>
      <section class="hero">
        <div class="mode-seg">${Object.keys(MODES).map((mode) => `<button type="button" class="mode-btn ${state.mode === mode ? "active" : ""}" data-action="set-mode" data-mode="${mode}">${MODES[mode].short}</button>`).join("")}</div>
        ${renderTask(task)}
        <div class="orb-wrap">${orb}</div>
        <div class="orb-hint">${orbHint}</div>
        <div class="timer-row"><span class="timer" id="rec-timer">${isRecording && state.recorder ? fmtClock(state.recorder.seconds) : "0:00"}</span><div class="level" aria-hidden="true"><div class="level-fill" id="live-level"></div></div></div>
        <canvas class="live-wave" id="live-wave" aria-label="Живая звуковая волна"></canvas>
      </section>
      ${state.micError ? `<div class="notice bad mt-12">${icon("alert")}<div>${esc(state.micError)} <button class="link" data-action="open-browser">Открыть браузерную версию</button></div></div>` : ""}
      <div class="stats">
        <div class="stat"><b>${fmtMinutes(seconds)}</b><span>принятой речи</span></div>
        <div class="stat"><b>${acceptedTakes().length} <small>${plural(acceptedTakes().length, ["запись", "записи", "записей"])}</small></b><span>в профиле</span></div>
      </div>
      <section class="section">
        <div class="section-head"><h2>Последние записи</h2><button class="link" data-action="nav" data-route="library">Вся библиотека</button></div>
        ${recent.length ? `<div class="recent">${recent.map((take) => `<div class="recent-row"><div class="grow"><div class="recent-title">${esc(take.transcript || take.taskText || "Свободная речь")}</div><div class="recent-sub">${esc(MODES[take.mode]?.title || take.mode)} · ${fmtClock(take.duration)} · ${fmtDate(take.createdAt)}</div></div>${statusBadge(take)}</div>`).join("")}</div>` : `<div class="empty"><div class="empty-icon">${icon("wave")}</div><h3>Пока тихо</h3><p>Первая запись появится здесь сразу после остановки.</p></div>`}
      </section>
      ${state.localDemo
        ? `<div class="notice warn mt-16">${icon("shield")}<div>Синтетический аккаунт и парольный vault; микрофон, импорт и передача аудио отключены. API работает только на loopback.</div></div>`
        : isRecording ? "" : `<div class="notice mt-16">${icon("shield")}<div>Аудио хранится зашифрованным на устройстве. Telegram не получает ZIP автоматически.</div></div>`}`;
  }

  function renderTask(task) {
    if (!task) return "";
    const mode = state.mode;
    const position = `${state.cursor + 1} из ${getTasks(mode).length}`;
    const locked = state.recording || state.starting || state.saving;
    const control = mode === "talk"
      ? `<button class="btn sm ghost" data-action="next-talk" ${locked ? "disabled" : ""}>Другая тема ${icon("arrowR")}</button>`
      : `<div class="row"><button class="icon-btn" data-action="prev-task" aria-label="Предыдущее" ${locked || state.cursor <= 0 ? "disabled" : ""}>${icon("arrowL")}</button><button class="icon-btn" data-action="next-task" aria-label="Следующее" ${locked || state.cursor >= getTasks(mode).length - 1 ? "disabled" : ""}>${icon("arrowR")}</button></div>`;
    return `<div class="task-card"><div class="task-top"><span>${mode === "talk" ? "Свободная речь" : mode === "read" ? "Фраза" : "Вопрос"}</span><span>${mode === "talk" ? "Ваша тема" : position}</span></div><p class="task-text">${esc(task.text)}</p><p class="task-note">${esc(task.hint)}</p><div class="task-foot"><span class="tag">${icon("clock")} до ${Math.max(1, Math.round(maxSecondsForMode() / 60))} мин</span>${control}</div></div>`;
  }

  function statusBadge(take) {
    if (take.status === "accepted") return '<span class="badge ok">Принята</span>';
    if (take.status === "superseded") return '<span class="badge">Заменена</span>';
    return '<span class="badge warn">Черновик</span>';
  }

  function qualityClass(take) {
    if (["excellent", "good"].includes(take.quality?.state)) return "good";
    if (["short", "clipping"].includes(take.quality?.state)) return "bad";
    return "warn";
  }

  function voiceScreen() {
    const profile = state.profile;
    const accepted = acceptedTakes();
    const seconds = totalSeconds();
    return `${topbar()}
      <section class="greeting"><span class="eyebrow">Профиль голоса</span><h1>Мой голос</h1><p>Один человек — один профиль. Разрешения и записи не смешиваются с другими людьми.</p></section>
      <div class="panel">
        <div class="between"><div class="row"><span class="avatar" style="width:44px;height:44px;font-size:15px">${initials(profile.name)}</span><div><h2>${esc(profile.name)}</h2><div class="tiny muted">Владелец · ${esc(profile.language)}</div></div></div><button class="icon-btn" data-action="open-consent" aria-label="Разрешения">${icon("shield")}</button></div>
        <div class="voice-total"><b>${fmtMinutes(seconds)}</b><span>принятой речи</span></div>
        <div class="kv"><span>Принято</span><b>${accepted.length} ${plural(accepted.length, ["запись", "записи", "записей"])}</b></div>
        <div class="kv"><span>Всего записей</span><b>${state.takes.length}</b></div>
        <div class="kv"><span>Ключ</span><b>${state.keyMode === "secure" ? "SecureStorage Telegram" : "Пароль"}</b></div>
        <div class="consent-grid">${CONSENT_ORDER.map((key) => `<span class="consent-chip ${profile.consent[key] ? "on" : ""}">${esc(CONSENT_SHORT[key])}</span>`).join("")}</div>
        ${profile.revokedAt ? `<div class="notice bad mt-12">${icon("alert")}<div>Согласие отозвано ${esc(fmtDate(profile.revokedAt))}. Запись, прослушивание, импорт и экспорт недоступны. Можно удалить записи или выдать разрешения заново.</div></div>` : ""}
      <div class="row mt-16"><button class="btn primary grow" data-action="open-export" ${processingAllowed() && !state.localDemo ? "" : "disabled"}>${icon("archive")} Скачать ZIP</button><button class="btn ghost" data-action="open-consent">${icon("shield")} Разрешения</button></div><button class="btn ghost block mt-8" data-action="import-package" ${processingAllowed() && !state.localDemo ? "" : "disabled"}>${icon("download")} Импорт ZIP из веб-версии</button>
      </div>
      <div class="panel"><h3>Что дальше</h3><div class="kv"><span>Перенос в Studio</span><b>ZIP → Голоса → Импорт</b></div><div class="kv"><span>Последний экспорт</span><b>${state.lastExport ? fmtDate(state.lastExport) : "ещё не было"}</b></div><div class="notice mt-12">${icon("info")}<div>ZIP содержит голосовые данные. Передавайте его только в защищённое место.</div></div></div>`;
  }

  function libraryScreen() {
    const query = state.libraryQuery.trim().toLowerCase();
    const filtered = state.takes.filter((take) => {
      if (state.libraryStatus && take.status !== state.libraryStatus) return false;
      if (!query) return true;
      return `${take.transcript || ""} ${take.taskText || ""} ${MODES[take.mode]?.title || ""}`.toLowerCase().includes(query);
    });
    return `${topbar()}
      <section class="greeting"><span class="eyebrow">Записи</span><h1>Библиотека</h1><p>${state.takes.length} ${plural(state.takes.length, ["фрагмент", "фрагмента", "фрагментов"])} на этом устройстве.</p></section>
      <div class="toolbar"><input class="input grow" id="library-search" type="search" placeholder="Поиск по тексту…" value="${esc(state.libraryQuery)}" aria-label="Поиск по тексту"><select class="input" id="library-status" aria-label="Статус"><option value="">Все</option><option value="accepted" ${state.libraryStatus === "accepted" ? "selected" : ""}>Принятые</option><option value="draft" ${state.libraryStatus === "draft" ? "selected" : ""}>Черновики</option></select></div>
      ${filtered.length ? `<div class="take-list">${filtered.map(takeCard).join("")}</div>` : `<div class="empty"><div class="empty-icon">${icon("library")}</div><h3>${state.takes.length ? "Ничего не найдено" : "Библиотека пуста"}</h3><p>${state.takes.length ? "Измените фильтр." : "Запишите первый фрагмент — он появится здесь сразу после остановки."}</p>${state.takes.length ? "" : '<button class="btn primary mt-12" data-action="nav" data-route="record">К записи</button>'}</div>`}`;
  }

  function takeCard(take) {
    return `<article class="take-card"><div class="between"><div class="grow"><div class="take-title">${esc(take.transcript || take.taskText || "Свободная речь")}</div><div class="take-sub"><span>${esc(MODES[take.mode]?.title || take.mode)}</span><span>·</span><span>${fmtClock(take.duration)}</span><span>·</span><span>${fmtDate(take.createdAt)}</span>${statusBadge(take)}</div></div></div><div class="player mt-8" data-player="${esc(take.id)}"></div><div class="take-actions">${take.status !== "accepted" ? `<button class="btn sm primary" data-action="accept-take" data-id="${esc(take.id)}">${icon("check")} Принять</button>` : ""}<button class="btn sm ghost" data-action="edit-transcript" data-id="${esc(take.id)}">${icon("edit")} Текст</button><button class="btn sm ghost" data-action="delete-take" data-id="${esc(take.id)}" aria-label="Удалить">${icon("trash")}</button></div></article>`;
  }

  async function refreshCloudState() {
    if (!CLOUD || !state.cloudAccount) return;
    try {
      const [consentState, library, exportManifest] = await Promise.all([
        CLOUD.getConsents(),
        CLOUD.listAudio(),
        CLOUD.safeExport(),
      ]);
      state.cloudConsents = Object.fromEntries(
        (consentState.consents || []).map((item) => [item.purpose, item]),
      );
      state.cloudAudio = Array.isArray(library.audio) ? library.audio : [];
      state.cloudQuota = library.quota || null;
      state.cloudProfilePresent = exportManifest.profile?.present === true;
      if (
        state.cloudRevocationPending &&
        !["cloud_backup", "cloud_stt"].some((purpose) => state.cloudConsents[purpose]?.enabled)
      ) {
        state.cloudRevocationPending = false;
        await state.store.metaSet("cloudRevocationPending", false);
      }
      state.cloudStatus = "connected";
      state.cloudError = "";
    } catch (error) {
      if (!clearCloudSession(error)) {
        state.cloudStatus = "connected";
        state.cloudError = error?.code || error?.message || "cloud_unavailable";
      }
    }
  }

  async function localCloudAudioAllowed() {
    if (state.localDemo || !state.store || !state.profile) return false;
    try {
      const [profile, pending] = await Promise.all([
        state.store.get("profiles", state.profile.id),
        state.store.metaGet("cloudRevocationPending", false),
      ]);
      if (!profile) return false;
      state.profile = profile;
      state.profiles = state.profiles.map((item) => item.id === profile.id ? profile : item);
      state.cloudRevocationPending = pending === true;
      return !state.cloudRevocationPending && processingAllowed();
    } catch {
      return false;
    }
  }

  function clearCloudSession(error) {
    if (error?.status === 401 || error?.code === "account_mismatch") {
      state.cloudAccount = null;
      state.cloudStatus = "signed_out";
      state.cloudConsents = {};
      state.cloudAudio = [];
      state.cloudQuota = null;
      state.cloudProfilePresent = false;
      state.cloudError = "";
      return true;
    }
    return false;
  }

  function cloudConsentEnabled(purpose) {
    return state.cloudConsents[purpose]?.enabled === true &&
      state.cloudConsents[purpose]?.version === CLOUD?.CONSENT_VERSIONS?.[purpose];
  }

  function cloudAudioActionsAllowed() {
    return processingAllowed() && !state.localDemo && !state.cloudRevocationPending;
  }

  function cloudTakeMetadata(take) {
    return {
      id: take.id,
      profileId: take.profileId,
      mode: take.mode,
      promptId: take.promptId,
      taskText: String(take.taskText || "").slice(0, 2000),
      question: String(take.question || "").slice(0, 2000),
      transcript: String(take.transcript || "").slice(0, 20_000),
      transcriptConfirmed: take.transcriptConfirmed === true,
      status: take.status,
      mime: "audio/wav",
      bytes: Number(take.bytes) || 0,
      duration: Number(take.duration) || 0,
      sampleRate: Number(take.sampleRate) || 0,
      channels: Number(take.channels) || 1,
      bitDepth: Number(take.bitDepth) || 16,
      capturePath: String(take.capturePath || ""),
      peaks: Array.isArray(take.peaks) ? take.peaks.slice(0, 400) : [],
      quality: take.quality || null,
      createdAt: String(take.createdAt || ""),
      updatedAt: String(take.updatedAt || ""),
      appVersion: APP_VERSION,
      sha256: String(take.sha256 || ""),
    };
  }

  function validCloudIndex(value) {
    if (!value || value.v !== 1 || !Array.isArray(value.entries) || value.entries.length > 200) {
      return [];
    }
    return value.entries.filter((entry) => {
      const take = entry?.take;
      return typeof entry?.cloudId === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(entry.cloudId) &&
        typeof take?.id === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(take.id) &&
        typeof take.sha256 === "string" &&
        /^[0-9a-f]{64}$/i.test(take.sha256) &&
        Object.hasOwn(MODES, take.mode) &&
        ["draft", "accepted", "superseded", "rejected"].includes(take.status) &&
        Number.isFinite(Number(take.duration)) &&
        Number(take.duration) >= 0 &&
        Number(take.duration) <= 300;
    }).map((entry) => ({ cloudId: entry.cloudId, take: cloudTakeMetadata(entry.take) }));
  }

  async function syncCloudBackup() {
    if (state.localDemo) {
      notify("В синтетическом smoke test передача аудио отключена", "warn");
      return;
    }
    if (state.cloudRevocationPending) {
      notify("Сначала подтвердите отзыв облачных разрешений при подключении к серверу", "warn");
      return;
    }
    if (!processingAllowed()) {
      notify("Локальные разрешения отозваны: облачная синхронизация заблокирована", "warn");
      return;
    }
    if (!state.cloudAccount || !cloudConsentEnabled("cloud_backup")) {
      notify("Сначала отдельно разрешите зашифрованную облачную копию", "warn");
      return;
    }
    if (!await localCloudAudioAllowed()) {
      notify("Локальное разрешение отозвано: облачная синхронизация заблокирована", "warn");
      return;
    }
    const candidates = state.takes.filter((take) => take.status === "accepted");
    if (!candidates.length && !state.cloudAudio.length) {
      notify("Нет принятых записей для синхронизации", "warn");
      return;
    }
    if (!await showConfirm(
      `Синхронизировать ${candidates.length} принятых записей? WAV, расшифровки, тексты ` +
      "заданий/вопросов и показатели качества будут " +
      "зашифрованы на устройстве ключом этого хранилища. Сервер также сохранит Telegram ID " +
      "аккаунта, размеры, случайные ID, SHA-256 и даты загрузки. Ключ не передаётся; перенос " +
      "ключа на другое устройство не настроен.",
    )) return;

    setBusy(true, "Синхронизирую зашифрованные записи…");
    try {
      let remote = null;
      try {
        remote = await CLOUD.getProfile(state.key, state.cloudAccount.userId);
      } catch (error) {
        if (!(error?.status === 404)) throw error;
      }
      const remoteIndex = validCloudIndex(remote);
      const localIndex = validCloudIndex({ v: 1, entries: state.cloudIndex });
      const currentLibrary = await CLOUD.listAudio();
      const availableIds = new Set((currentLibrary.audio || []).map((item) => item.id));
      const merged = new Map();
      for (const entry of [...remoteIndex, ...localIndex]) {
        if (availableIds.has(entry.cloudId)) merged.set(entry.take.id, entry);
      }
      state.cloudIndex = [...merged.values()];

      for (const entry of state.cloudIndex) {
        if (state.takes.some((take) => take.id === entry.take.id)) continue;
        if (!await localCloudAudioAllowed()) throw new Error("local_cloud_consent_revoked");
        const bytes = await CLOUD.getAudio(
          entry.cloudId,
          state.key,
          entry.take.id,
          state.cloudAccount.userId,
        );
        if (await sha256Hex(bytes) !== entry.take.sha256) {
          throw new Error("cloud_integrity_error");
        }
        const restored = {
          ...entry.take,
          blob: new Blob([bytes], { type: "audio/wav" }),
          bytes: bytes.byteLength,
        };
        await state.store.putTake(restored);
        const { blob, ...metadata } = restored;
        state.takes.push(metadata);
      }

      let uploaded = 0;
      for (const take of candidates) {
        if (!await localCloudAudioAllowed()) throw new Error("local_cloud_consent_revoked");
        const existing = state.cloudIndex.find((entry) => entry.take.id === take.id);
        if (existing && availableIds.has(existing.cloudId)) {
          existing.take = cloudTakeMetadata(take);
          continue;
        }
        const blob = await state.store.getAudio(take.id);
        if (!blob) continue;
        const audioBytes = new Uint8Array(await blob.arrayBuffer());
        take.sha256 = await sha256Hex(audioBytes);
        await state.store.put("takes", take);
        const result = await CLOUD.putAudio(
          audioBytes,
          state.key,
          take.id,
          state.cloudAccount.userId,
        );
        const entry = { cloudId: result.audio.id, take: cloudTakeMetadata(take) };
        state.cloudIndex = [
          ...state.cloudIndex.filter((item) => item.take.id !== take.id),
          entry,
        ].slice(0, 200);
        availableIds.add(entry.cloudId);
        uploaded += 1;
        await state.store.metaSet("cloudIndex", state.cloudIndex);
      }
      if (!await localCloudAudioAllowed()) throw new Error("local_cloud_consent_revoked");
      await CLOUD.putProfile(
        { v: 1, entries: state.cloudIndex },
        state.key,
        state.cloudAccount.userId,
      );
      await state.store.metaSet("cloudIndex", state.cloudIndex);
      await refreshCloudState();
      state.takes.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      render();
      notify(`Синхронизация завершена: ${uploaded} новых, ${state.cloudIndex.length} в облаке`);
    } catch (error) {
      if (clearCloudSession(error)) render();
      if (error?.code === "reconcile_required") {
        try {
          await CLOUD.reconcile({ deep: true });
          await refreshCloudState();
        } catch {
          // The manual reconcile button remains available.
        }
      }
      const message = error?.code === "consent_required"
        ? "Разрешение на облачную копию отозвано."
        : error?.code === "quota_exceeded"
          ? "Достигнут лимит облачной копии. Удалите часть данных."
          : error?.code === "global_quota_exceeded"
            ? "Достигнут общий лимит приложения. Новые записи временно не принимаются."
            : error?.code === "account_busy"
              ? "Другая облачная операция ещё выполняется. Повторите через несколько секунд."
              : error?.code === "reconcile_required"
                ? "Предыдущая операция была прервана и восстановлена. Повторите синхронизацию."
                : error?.code === "rate_limited" || error?.code === "operation_quota_exceeded"
                  ? "Слишком много облачных операций. Повторите позже."
                  : error?.message === "cloud_integrity_error"
                    ? "Облачная запись не прошла проверку целостности."
                    : error?.message === "local_cloud_consent_revoked"
                      ? "Локальное разрешение отозвано в другой вкладке; синхронизация остановлена."
                      : error?.name === "OperationError"
                        ? "Ключ не совпадает или связь облачной записи повреждена."
                        : "Не удалось синхронизировать. Локальные записи не изменены.";
      notify(message, "err");
    } finally {
      setBusy(false);
    }
  }

  async function downloadCloudManifest() {
    try {
      const manifest = await CLOUD.safeExport();
      const blob = new Blob([JSON.stringify(manifest, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "luna-cloud-encrypted-manifest.json";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 6000);
      notify("Скачан манифест: в нём нет аудио и расшифровок", "warn");
    } catch (error) {
      if (clearCloudSession(error)) render();
      notify("Не удалось скачать манифест. Локальные данные не затронуты.", "err");
    }
  }

  async function deleteCloudBackup() {
    const confirmed = await showConfirm(
      "Удалить все зашифрованные записи и метаданные с сервера? " +
      "Локальные записи останутся на этом устройстве.",
    );
    if (!confirmed) return;
    setBusy(true, "Удаляю облачные копии…");
    try {
      let deleted = false;
      for (let attempt = 0; attempt < 2 && !deleted; attempt += 1) {
        try {
          await CLOUD.deleteLibrary();
          deleted = true;
        } catch (error) {
          if (error?.code === "reconcile_required" && attempt === 0) {
            await CLOUD.reconcile({ deep: true });
            continue;
          }
          throw error;
        }
      }
      state.cloudIndex = [];
      await state.store.metaSet("cloudIndex", []);
      await refreshCloudState();
      render();
      notify("Зашифрованные облачные копии удалены", "warn");
    } catch (error) {
      if (clearCloudSession(error)) render();
      notify("Не удалось удалить облачные копии. Попробуйте ещё раз.", "err");
    } finally {
      setBusy(false);
    }
  }

  async function changeCloudConsent(input) {
    if (!state.cloudAccount) {
      input.checked = false;
      render();
      notify("Серверный аккаунт недоступен", "warn");
      return;
    }
    const purpose = input.dataset.cloudConsent;
    const enabled = input.checked;
    if (enabled) {
      const localConsentValid = state.localDemo
        ? processingAllowed() && !state.cloudRevocationPending
        : await localCloudAudioAllowed();
      if (!localConsentValid) {
        input.checked = false;
        render();
        notify("Сначала отдельно выдайте необходимые разрешения локальному профилю", "warn");
        return;
      }
      if (state.cloudRevocationPending) {
        input.checked = false;
        render();
        notify("Сначала подтвердите отзыв предыдущих облачных разрешений", "warn");
        return;
      }
      const explanation = purpose === "cloud_backup"
        ? "Разрешить отправку выбранных WAV, расшифровок, текстов заданий/вопросов и показателей " +
          "качества на сервер? " +
          "Содержимое шифруется в браузере ключом локального хранилища. Сервер также хранит " +
          "Telegram ID, случайные ID, размеры, SHA-256 и даты; ключ не передаётся. " +
          "Перенос ключа на другое устройство не настроен."
        : "Разрешить отдельные запросы облачной расшифровки? При каждом запросе WAV " +
          "передаётся провайдеру в открытом виде; текст вернётся как неподтверждённое предложение.";
      if (!await showConfirm(explanation)) {
        input.checked = false;
        render();
        return;
      }
      const stillAllowed = state.localDemo
        ? processingAllowed() && !state.cloudRevocationPending
        : await localCloudAudioAllowed();
      if (!stillAllowed) {
        input.checked = false;
        render();
        notify("Разрешение локального профиля отозвано в другой вкладке", "warn");
        return;
      }
    }

    setBusy(true, enabled ? "Сохраняю отдельное разрешение…" : "Отзываю разрешение…");
    try {
      await CLOUD.setConsent(purpose, enabled);
      await refreshCloudState();
      render();
      notify(enabled ? "Отдельное облачное разрешение сохранено" : "Облачное разрешение отозвано", enabled ? "ok" : "warn");
    } catch (error) {
      if (clearCloudSession(error)) render();
      input.checked = !enabled;
      render();
      notify("Не удалось сохранить разрешение на сервере", "err");
    } finally {
      setBusy(false);
    }
  }

  async function cloudSttTake(id) {
    if (state.localDemo) {
      notify("Облачная расшифровка отключена в синтетическом smoke test", "warn");
      return;
    }
    if (state.cloudRevocationPending) {
      notify("Сначала подтвердите отзыв облачных разрешений при подключении к серверу", "warn");
      return;
    }
    if (!await localCloudAudioAllowed()) {
      notify("Локальные разрешения отозваны: облачная расшифровка заблокирована", "warn");
      return;
    }
    const take = state.takes.find((item) => item.id === id);
    if (!take || !state.cloudAccount || !cloudConsentEnabled("cloud_stt")) {
      notify("Облачная расшифровка отдельно не разрешена", "warn");
      return;
    }
    if (!await showConfirm(
      "Передать этот WAV в Cloudflare Workers AI для расшифровки? " +
      "Аудио будет обработано в облаке открытым для модели; результат вернётся как черновик. " +
      "Ничего не станет принятым без вашей проверки.",
    )) return;
    setBusy(true, "Отправляю WAV на облачную расшифровку…");
    try {
      const blob = await state.store.getAudio(id);
      if (!blob) throw new Error("audio_missing");
      if (blob.size > 10 * 1024 * 1024) {
        notify("WAV больше 10 МБ. Выберите более короткую запись.", "warn");
        return;
      }
      if (!await localCloudAudioAllowed()) {
        notify("Локальное разрешение отозвано в другой вкладке; запрос отменён", "warn");
        return;
      }
      const result = await CLOUD.transcribeWav(blob);
      take.transcript = result.text;
      take.transcriptConfirmed = false;
      if (take.status === "accepted") take.status = "draft";
      take.updatedAt = new Date().toISOString();
      await state.store.put("takes", take);
      state.sheet = { type: "review", takeId: id };
      render();
      notify("Черновик расшифровки готов. Проверьте каждое слово.", "warn");
    } catch (error) {
      if (clearCloudSession(error)) render();
      const message = error?.code === "consent_required"
        ? "Разрешение на облачную обработку отозвано."
        : error?.code === "stt_unavailable"
          ? "Облачный STT не включён на сервере."
          : error?.code === "stt_daily_limit"
            ? "Достигнут дневной лимит облачной расшифровки."
            : error?.code === "body_too_large"
              ? "WAV больше 10 МБ. Выберите более короткую запись."
              : "Не удалось получить расшифровку.";
      notify(message, "err");
    } finally {
      setBusy(false);
    }
  }

  function profileScreen() {
    const secure = state.keyMode === "secure";
    const device = state.keyMode === "device";
    const keyLabel = secure
      ? "SecureStorage · Keychain/Keystore"
      : device
        ? "Ключ устройства · автозапуск"
        : "Пароль · PBKDF2";
    const connected = !!state.cloudAccount;
    const backupEnabled = cloudConsentEnabled("cloud_backup");
    const sttEnabled = cloudConsentEnabled("cloud_stt");
    const quota = state.cloudQuota;
    const cloudAudioBytes = state.cloudAudio.reduce((sum, item) => sum + (Number(item.bytes) || 0), 0);
    return `${topbar()}
      <section class="greeting"><span class="eyebrow">Аккаунт</span><h1>Профиль</h1><p>Вход в аккаунт и ключ локального хранилища — разные вещи.</p></section>
      <div class="panel"><h2>${esc(displayName(state.user))}</h2><div class="tiny muted">@${esc(state.user.username || "telegram")} · ID ${esc(state.userId)}</div><div class="kv mt-8"><span>Запуск</span><b>подпись Telegram проверена</b></div><div class="kv"><span>Серверный вход</span><b>${connected ? "подтверждён сервером" : "API не подключён"}</b></div><div class="kv"><span>Локальное хранилище</span><b>${keyLabel}</b></div><div class="kv"><span>Шифрование</span><b>AES-256-GCM</b></div>${state.localDemo ? `<div class="notice warn mt-12">${icon("info")}<div>Синтетический аккаунт и локальный ключ устройства; микрофон, импорт и передача аудио отключены. API доступен только на loopback; Telegram и Cloudflare не подключены.</div></div>` : ""}${state.cloudRevocationPending ? `<div class="notice bad mt-12">${icon("alert")}<div>Серверный отзыв облачных разрешений ещё не подтверждён. Передача аудио заблокирована, пока отзыв не будет подтверждён.</div></div>` : ""}${connected ? `<div class="notice mt-12">${icon("lock")}<div>Обычный вход в серверный аккаунт выполняется автоматически через Telegram. Он не передаёт и не восстанавливает локальный ключ${device ? "; ключ устройства открывает vault без пароля" : secure ? "" : "; пароль разблокирует только этот локальный vault"}.</div></div>` : `<div class="notice warn mt-12">${icon("info")}<div>Серверная сессия недоступна. Можно продолжать локальную запись и экспорт; серверный вход не добавляет пароль.</div></div>`}</div>
      ${connected ? `<div class="panel"><h3>Облачные разрешения</h3><div class="stack mt-12">
        <label class="check"><input type="checkbox" data-cloud-consent="cloud_backup" ${backupEnabled ? "checked" : ""}><span><b>Зашифрованная копия</b><small>Разрешить хранить выбранные WAV, расшифровки, тексты заданий/вопросов и показатели качества. Они шифруются в браузере ключом локального vault. Для владения сервер также хранит Telegram ID, случайные ID объектов, размеры, SHA-256 и даты; ключ не передаётся.</small></span></label>
        <label class="check"><input type="checkbox" data-cloud-consent="cloud_stt" ${sttEnabled ? "checked" : ""}><span><b>Облачная расшифровка</b><small>Отдельно разрешить передачу WAV размером до 10 МБ в Cloudflare Workers AI по нажатию. WAV передаётся модели открытым; результат вернётся неподтверждённым. Это не включает копирование в хранилище.</small></span></label>
      </div>
      <div class="notice warn mt-12">${icon("shield")}<div>Зашифрованная копия использует ключ этого локального хранилища. Для нового устройства есть одноразовый код восстановления; без него и без этого устройства копия не открывается. Отзыв блокирует новые запросы, но уже начатый запрос может завершиться; ранее загруженные объекты нужно удалить отдельно.</div></div>
      <div class="kv mt-12"><span>Зашифрованных файлов</span><b>${state.cloudAudio.length} · ${fmtBytes(cloudAudioBytes)}</b></div>${quota ? `<div class="kv"><span>Лимит аккаунта</span><b>${fmtBytes(quota.bytes)} / ${fmtBytes(quota.max_bytes)} · ${quota.objects} / ${quota.max_objects}</b></div>${quota.global_max_bytes ? `<div class="kv"><span>Лимит приложения</span><b>${fmtBytes(quota.global_bytes)} / ${fmtBytes(quota.global_max_bytes)} · ${quota.global_objects} / ${quota.global_max_objects}</b></div>` : ""}` : ""}
      ${state.cloudError ? `<div class="notice bad mt-12">${icon("alert")}<div>Сервер временно недоступен. Данные на устройстве не затронуты.</div></div>` : ""}
      <button class="btn primary block mt-16" data-action="sync-cloud" ${backupEnabled && cloudAudioActionsAllowed() ? "" : "disabled"}>${icon("archive")} Синхронизировать принятые записи</button>
      <button class="btn ghost block mt-8" data-action="export-cloud-manifest">${icon("download")} Скачать безопасный манифест</button>
      <button class="btn ghost block mt-8" data-action="reconcile-cloud">${icon("check")} Проверить и восстановить облако</button>
      <button class="btn danger block mt-8" data-action="delete-cloud" ${state.cloudAudio.length || state.cloudProfilePresent ? "" : "disabled"}>${icon("trash")} Удалить облачные копии</button>
      <button class="btn ghost block mt-8" data-action="logout-session">${icon("lock")} Выйти из серверной сессии</button>
      <p class="tiny muted mt-12">Манифест содержит только случайные ID, размеры, хеши и даты. Аудио и расшифровки в него не включаются. Чтобы войти другим Telegram-аккаунтом, откройте Mini App из него.</p>
      </div>` : ""}
      <div class="panel"><h3>Ключ и восстановление</h3><p class="tiny muted mt-8">Ключ не выводится из Telegram ID и не отправляется на сервер. При уходе приложения в фон студия блокируется и открывается снова автоматически на этом устройстве.</p><button class="btn ghost block mt-12" data-action="new-recovery">Создать новый код восстановления</button></div>
      <div class="panel"><h3>Действия</h3><button class="btn primary block mt-8" data-action="open-export" ${processingAllowed() && !state.localDemo ? "" : "disabled"}>${icon("archive")} Скачать ZIP</button><button class="btn ghost block mt-8" data-action="import-package" ${processingAllowed() && !state.localDemo ? "" : "disabled"}>${icon("download")} Импорт ZIP из веб-версии</button>${tg?.isVersionAtLeast?.("8.0") ? `<button class="btn ghost block mt-8" data-action="add-home">${icon("home")} Добавить на главный экран</button>` : ""}<button class="btn ghost block mt-8" data-action="open-browser">${icon("info")} Открыть браузерную версию</button><button class="btn danger block mt-8" data-action="delete-data">${icon("trash")} Удалить локальные данные</button></div>
      <div class="panel"><h3>Границы</h3><p class="tiny muted mt-8"><a href="./PRIVACY.md" target="_blank" rel="noopener">Политика приватности</a>. Серверный API доступен только на настроенном origin; сейчас это локальный кандидат, не production. Облачные функции выключены без отдельного разрешения и конфигурации. Персональный TTS и клонирование не включены. ZIP не подписан.</p><div class="notice mt-12">${icon("lock")}<div>${secure ? "Ключ хранится в защищённом хранилище Telegram на этом устройстве." : "Ключ выводится из пароля и существует только в памяти вкладки."}</div></div></div>`;
  }

  /* --------------------------------- sheets -------------------------------- */

  function sheetHTML() {
    const type = state.sheet?.type;
    if (type === "review") return reviewSheet();
    if (type === "consent") return consentSheet();
    if (type === "export") return exportSheet();
    if (type === "transcript") return transcriptSheet();
    if (type === "recovery") return recoverySheet();
    return "";
  }

  function recoverySheet() {
    const code = state.sheet?.code || "";
    const kit = state.sheet?.kit || "";
    return sheetWrap("Код восстановления", "Показывается один раз", `
      <div class="field mt-12"><label for="sheet-recovery-code">Код</label><textarea class="input" id="sheet-recovery-code" rows="2" readonly>${esc(code)}</textarea></div>
      <div class="field"><label for="sheet-recovery-kit">Набор восстановления</label><textarea class="input" id="sheet-recovery-kit" rows="3" readonly>${esc(kit)}</textarea></div>
      <div class="row mt-8"><button class="btn ghost" data-action="copy-recovery">${icon("archive")} Скопировать</button><button class="btn ghost" data-action="download-recovery">Скачать</button></div>
      ${state.sheet?.cloudSaved === false ? `<div class="notice warn mt-12">${icon("alert")}<div>Telegram CloudStorage недоступен. Набор не сохранён в облаке — скачайте файл и сохраните его вместе с кодом.</div></div>` : ""}
      <div class="notice warn mt-12">${icon("alert")}<div>Сохраните код и набор в надёжном месте. После закрытия окна код нельзя показать снова; можно создать новый в Профиле.</div></div>
      <button class="btn primary block mt-16" data-action="close-sheet">Готово</button>`);
  }

  function sheetWrap(title, subtitle, body) {
    return `<div class="sheet" id="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}"><div class="sheet-card" tabindex="-1"><div class="sheet-head"><div><h2>${esc(title)}</h2><div class="sheet-sub">${esc(subtitle)}</div></div><button class="icon-btn" data-action="close-sheet" aria-label="Закрыть">${icon("x")}</button></div>${body}</div></div>`;
  }

  function reviewSheet() {
    const take = state.takes.find((t) => t.id === state.sheet.takeId);
    if (!take) return "";
    const needsTranscript = take.mode === "talk" || take.mode === "interview";
    const cloudStt = !!state.cloudAccount &&
      cloudConsentEnabled("cloud_stt") &&
      cloudAudioActionsAllowed();
    return sheetWrap("Запись готова", `${fmtClock(take.duration)} · ${esc(take.sampleRate)} Гц · PCM 16-bit`, `
      <div class="player" data-player="${esc(take.id)}"></div>
      <div class="quality ${qualityClass(take)} mt-12"><b>${esc(take.quality?.title || "Качество не оценено")}</b><span>${esc(take.quality?.message || "Запись сохранена локально.")}</span></div>
      ${needsTranscript ? `<div class="field"><label for="review-transcript">Расшифровка вручную (необязательно)</label><textarea class="input" id="review-transcript" rows="4" placeholder="Проверьте текст вручную. Без подтверждения запись останется черновиком.">${esc(take.transcript || "")}</textarea><label class="check mt-8"><input type="checkbox" id="review-confirm" ${take.transcriptConfirmed ? "checked" : ""}><span><b>Текст подтверждён</b><small>Проверьте каждое слово вручную.</small></span></label></div>` : `<div class="notice mt-12">${icon("info")}<div>Текст задания известен. Запись можно принять.</div></div>`}
      ${cloudStt ? `<button class="btn ghost block mt-12" data-action="cloud-stt" data-id="${esc(take.id)}">Облачная расшифровка · передать WAV</button>` : ""}
      <div class="sheet-actions"><button class="btn primary" id="review-save" data-action="save-review">${icon("check")} ${!needsTranscript ? "Сохранить" : (take.transcriptConfirmed && String(take.transcript || "").trim() ? "Сохранить и принять" : "Сохранить черновик")}</button><button class="btn ghost" data-action="rerecord">${icon("mic")} Перезаписать</button></div>
      <button class="btn ghost block mt-8" data-action="delete-review">${icon("trash")} Удалить</button>`);
  }

  function consentSheet() {
    const profile = state.profile;
    return sheetWrap("Разрешения", "Изменения сохраняются на устройстве и попадут в ZIP.", `
      <div class="stack">${CONSENT_ORDER.map((key) => `<label class="check"><input type="checkbox" data-consent="${key}" ${profile.consent[key] ? "checked" : ""}><span><b>${esc(CONSENT_LABELS[key][0])}</b><small>${esc(CONSENT_LABELS[key][1])}</small></span></label>`).join("")}</div>
      <div class="notice warn mt-12">${icon("shield")}<div>Публикация и коммерция по умолчанию выключены. Отзыв не удаляет уже скачанные ZIP-копии.</div></div>
      <div class="sheet-actions"><button class="btn danger" data-action="revoke-consent">Отозвать всё</button><span class="grow"></span><button class="btn ghost" data-action="close-sheet">Отмена</button><button class="btn primary" data-action="save-consent">Сохранить</button></div>`);
  }

  function exportSheet() {
    const accepted = acceptedTakes();
    const selected = state.exportDrafts ? state.takes.filter((t) => t.status !== "rejected") : accepted;
    const bytes = selected.reduce((sum, take) => sum + (take.bytes || take.blob?.size || 0), 0);
    return sheetWrap("ZIP для Studio", "Формат luna-voice-portable/v1", `
      <div class="kv"><span>Принятых записей</span><b>${accepted.length}</b></div><div class="kv"><span>В пакете</span><b>${selected.length} · ${fmtBytes(bytes)}</b></div><div class="kv"><span>Последний экспорт</span><b>${state.lastExport ? fmtDate(state.lastExport) : "ещё не было"}</b></div>
      <label class="check mt-12"><input type="checkbox" id="export-drafts" ${state.exportDrafts ? "checked" : ""}><span><b>Включить черновики</b><small>Незавершённые записи тоже попадут в ZIP.</small></span></label>
      <div class="notice warn mt-12">${icon("alert")}<div>ZIP содержит голосовые данные. Передавайте его только в защищённое место.</div></div>
      ${state.exportResult ? `<div class="notice mt-12">${icon("check")}<div>Пакет готов: ${fmtBytes(state.exportResult.blob.size)}</div></div><div class="row mt-12"><button class="btn primary grow" data-action="download-export">${icon("download")} Скачать</button>${navigator.canShare ? `<button class="btn ghost" data-action="share-export">Поделиться</button>` : ""}</div>` : `<button class="btn primary block mt-16" data-action="run-export" ${selected.length ? "" : "disabled"}>${icon("archive")} Собрать ZIP</button>`}
      <div class="notice mt-12">${icon("info")}<div>После скачивания: локальная Studio → «Голоса» → «Импорт веб-пакета».</div></div>`);
  }

  function transcriptSheet() {
    const take = state.takes.find((t) => t.id === state.sheet.takeId);
    if (!take) return "";
    return sheetWrap("Текст записи", "Подтверждённый текст нужен для датасета.", `
      <div class="field"><label for="transcript-edit">Расшифровка</label><textarea class="input" id="transcript-edit" rows="5">${esc(take.transcript || "")}</textarea><label class="check mt-8"><input type="checkbox" id="transcript-edit-confirm" ${take.transcriptConfirmed ? "checked" : ""}><span><b>Текст подтверждён</b><small>Проверьте каждое слово.</small></span></label></div>
      <div class="notice mt-12">${icon("info")}<div>Задание: «${esc(take.taskText || "без текста")}».</div></div>
      <div class="sheet-actions"><button class="btn ghost" data-action="close-sheet">Отмена</button><button class="btn primary" data-action="save-transcript" data-id="${esc(take.id)}">Сохранить</button></div>`);
  }

  function openSheet(sheet) {
    state.sheet = sheet;
    render();
    const card = $("#sheet .sheet-card");
    if (card) card.focus({ preventScroll: true });
    haptic("selectionChanged");
  }

  async function requestCloseSheet() {
    if (state.sheet?.type === "review" || state.sheet?.type === "transcript") {
      const take = state.takes.find((item) => item.id === state.sheet.takeId);
      const input = state.sheet.type === "review" ? $("#review-transcript") : $("#transcript-edit");
      if (take && input && input.value.trim() && input.value.trim() !== String(take.transcript || "").trim()) {
        if (!await showConfirm("Текст не сохранён. Закрыть без сохранения расшифровки?")) return;
      }
    }
    closeSheet();
  }

  function closeSheet() {
    state.sheet = null;
    state.exportResult = null;
    render();
  }

  function syncReviewButton() {
    const button = $("#review-save");
    const take = state.takes.find((item) => item.id === state.sheet?.takeId);
    if (!button || !take || (take.mode !== "talk" && take.mode !== "interview")) return;
    const ready = !!$("#review-confirm")?.checked && !!$("#review-transcript")?.value.trim();
    button.innerHTML = `${icon("check")} ${ready ? "Сохранить и принять" : "Сохранить черновик"}`;
  }

  /* -------------------------------- recording ------------------------------- */

  function maxSecondsForMode() {
    return state.mode === "read" ? MAX_READ_SECONDS : MAX_TALK_SECONDS;
  }

  async function startRecording() {
    if (state.localDemo) {
      notify("Запись с микрофона выключена в синтетическом smoke test", "warn");
      return;
    }
    if (state.recording || state.starting || state.saving) return;
    if (state.frozenRecorder) {
      notify("Сохраняю запись, которая была прервана сворачиванием", "warn");
      await finishFrozenRecording();
      return;
    }
    const profile = currentProfile();
    if (!profile) { renderOnboarding(); return; }
    if (profile.revokedAt || !profile.consent.record_store || !profile.consent.process_audio) {
      notify("Нет действующего разрешения на запись", "warn");
      openSheet({ type: "consent" });
      return;
    }
    haptic("impactOccurred", "medium");
    try { tg?.hideKeyboard?.(); } catch { /* ignore */ }
    state.starting = true;
    state.cancelStart = false;
    render();
    const recorder = new AUDIO.Recorder({ maxSeconds: maxSecondsForMode(), onLimit: () => stopRecording({ auto: true }) });
    try {
      await recorder.start();
      if (document.hidden || state.cancelStart) {
        recorder.dispose();
        state.starting = false;
        state.recording = false;
        state.cancelStart = false;
        state.pendingReplace = "";
        render();
        return;
      }
      state.recorder = recorder;
      state.micError = "";
      state.recordTask = currentTask();
      state.recording = true;
      state.starting = false;
      protectRecording(true);
      render();
      startLive();
      haptic("impactOccurred", "light");
    } catch (error) {
      state.starting = false;
      state.recording = false;
      state.pendingReplace = "";
      try { recorder.dispose(); } catch { /* ignore */ }
      render();
      const message = error?.name === "NotAllowedError"
        ? "Разрешите доступ к микрофону в Telegram и повторите."
        : error?.name === "NotFoundError"
          ? "Микрофон не найден. Откройте браузерную версию."
          : error?.name === "NotSupportedError" || !navigator.mediaDevices
            ? "Этот WebView не поддерживает запись. Откройте браузерную версию."
            : `Не удалось начать запись: ${error.message || error}`;
      state.micError = message;
      render();
      notify(message, "err");
    }
  }

  async function stopRecording({ auto = false, discard = false } = {}) {
    const recorder = state.recorder;
    if (!recorder) return;
    state.recorder = null;
    state.recording = false;
    state.saving = true;
    cancelLive();
    render();
    try {
      const result = await recorder.stop();
      if (discard) {
        state.pendingReplace = "";
        state.recordTask = null;
        state.saving = false;
        state.sheet = null;
        render();
        return;
      }
      if (!result || result.duration < 0.35) {
        state.pendingReplace = "";
        state.recordTask = null;
        state.saving = false;
        render();
        if (!auto) notify("Слишком короткая запись — попробуйте ещё раз", "warn");
        return;
      }
      if (!state.profile || state.profile.revokedAt || !state.profile.consent.record_store || !state.profile.consent.process_audio) {
        throw new Error("Согласие отозвано — запись не сохранена");
      }
      const task = state.recordTask || currentTask();
      const take = {
        id: uuid(), profileId: state.profile.id, mode: state.mode,
        promptId: task?.id || "free", taskText: task?.text || "Свободная речь",
        question: state.mode === "interview" ? task?.text || "" : "",
        transcript: "", transcriptConfirmed: false, status: "draft",
        blob: result.blob, mime: "audio/wav", bytes: result.blob.size,
        duration: result.duration, sampleRate: result.sampleRate, channels: 1, bitDepth: 16,
        capturePath: result.capturePath || "telegram-webview-pcm", peaks: result.peaks,
        quality: result.quality, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        appVersion: APP_VERSION, sha256: "",
      };
      try { take.sha256 = await sha256Hex(new Uint8Array(await result.blob.arrayBuffer())); } catch { /* digest is optional */ }
      await state.store.putTake(take);
      if (state.pendingReplace && state.pendingReplace !== take.id) {
        await state.store.deleteTake(state.pendingReplace).catch(() => {});
        state.takes = state.takes.filter((t) => t.id !== state.pendingReplace);
        state.pendingReplace = "";
      }
      take.blob = null;
      state.takes = [take, ...state.takes].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      state.recordTask = null;
      state.pendingReplace = "";
      state.saving = false;
      state.sheet = { type: "review", takeId: take.id };
      await saveSession();
      render();
      haptic("notificationOccurred", "success");
      if (auto) notify("Запись остановлена и сохранена как черновик", "warn");
    } catch (error) {
      state.pendingReplace = "";
      state.recordTask = null;
      state.saving = false;
      try { recorder.dispose(); } catch { /* ignore */ }
      render();
      notify(`Не удалось сохранить: ${error.message || error}`, "err");
    } finally {
      protectRecording(false);
    }
  }

  function freezeForBackground() {
    if (state.starting) state.cancelStart = true;
    const recorder = state.recorder;
    if (!recorder) return;
    recorder.freeze();
    state.frozenRecorder = recorder;
    state.recorder = null;
    state.recording = false;
    cancelLive();
    render();
  }

  async function finishFrozenRecording() {
    const recorder = state.frozenRecorder;
    if (!recorder) return;
    state.frozenRecorder = null;
    state.recorder = recorder;
    await stopRecording({ auto: true });
  }

  function startLive() {
    cancelLive();
    const tick = () => {
      if (!state.recorder) return;
      const timer = $("#rec-timer");
      const level = $("#live-level");
      const canvas = $("#live-wave");
      if (timer) timer.textContent = fmtClock(state.recorder.seconds);
      if (level) level.style.width = `${Math.round(state.recorder.level().normalized * 100)}%`;
      if (canvas) drawLiveWave(canvas, state.recorder);
      state.liveRaf = requestAnimationFrame(tick);
    };
    state.liveRaf = requestAnimationFrame(tick);
  }

  function cancelLive() {
    if (state.liveRaf) cancelAnimationFrame(state.liveRaf);
    state.liveRaf = 0;
  }

  function drawLiveWave(canvas, recorder) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = canvas.clientWidth || 360;
    const height = canvas.clientHeight || 62;
    if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const dark = document.documentElement.dataset.scheme === "dark";
    const level = recorder?.level?.();
    const data = recorder?.waveform?.(Math.max(28, Math.floor(width / 6))) || [];
    const bars = Math.max(28, Math.floor(width / 6));
    const gap = 2;
    const barWidth = Math.max(1, (width - gap * (bars - 1)) / bars);
    ctx.fillStyle = dark ? "rgba(255,255,255,.08)" : "rgba(23,27,35,.07)";
    ctx.fillRect(0, height / 2, width, 1);
    for (let i = 0; i < bars; i += 1) {
      const value = data.length ? Math.abs(data[i] || 0) : 0.03;
      const barHeight = Math.max(2, value * height * 0.9);
      ctx.fillStyle = recorder ? (level?.clipping ? "#e14b4b" : dark ? "rgba(143,178,255,.92)" : "rgba(47,93,179,.8)") : (dark ? "rgba(255,255,255,.16)" : "rgba(23,27,35,.14)");
      const x = i * (barWidth + gap);
      ctx.beginPath();
      const radius = Math.min(1.2, barWidth / 2);
      ctx.roundRect?.(x, (height - barHeight) / 2, barWidth, barHeight, radius);
      if (!ctx.roundRect) ctx.rect(x, (height - barHeight) / 2, barWidth, barHeight);
      ctx.fill();
    }
  }

  /* -------------------------------- players -------------------------------- */

  function clearPlayers() {
    if (state.currentAudio) { try { state.currentAudio.pause(); } catch { /* ignore */ } state.currentAudio = null; }
    for (const url of state.playerUrls) URL.revokeObjectURL(url);
    state.playerUrls = [];
  }

  function attachPlayers() {
    for (const host of $$("[data-player]")) {
      const take = state.takes.find((t) => t.id === host.dataset.player);
      if (take) mountPlayer(host, take);
    }
  }

  function mountPlayer(container, take) {
    if (!processingAllowed()) { container.innerHTML = '<span class="tiny faint">Аудио закрыто после отзыва согласия</span>'; return; }
    container.innerHTML = `<button class="player-btn" type="button" aria-label="Воспроизвести">${icon("play")}</button><canvas aria-label="Волна записи"></canvas><span class="player-time">0:00</span>`;
    const button = $(".player-btn", container);
    const canvas = $("canvas", container);
    const time = $(".player-time", container);
    let audio = null;
    let blob = take.blob || null;
    const draw = (progress = 0) => drawPeaks(canvas, take.peaks || [], progress);
    draw(0);
    const ensure = async () => {
      if (audio) return audio;
      if (!blob) blob = await state.store.getAudio(take.id);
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
        time.textContent = fmtClock(audio.currentTime || 0);
      });
      audio.addEventListener("loadedmetadata", () => { time.textContent = fmtClock(audio.duration || take.duration || 0); });
      return audio;
    };
    button.addEventListener("click", async () => {
      try {
        const next = await ensure();
        if (state.currentAudio && state.currentAudio !== next) state.currentAudio.pause();
        if (next.paused) { await next.play(); state.currentAudio = next; }
        else next.pause();
      } catch { notify("Аудио недоступно", "err"); }
    });
    canvas.addEventListener("click", async (event) => {
      try {
        const next = await ensure();
        if (!next.duration) return;
        const rect = canvas.getBoundingClientRect();
        next.currentTime = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) * next.duration;
      } catch { /* ignore */ }
    });
  }

  function drawPeaks(canvas, peaks, progress) {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = canvas.clientWidth || 220;
    const height = canvas.clientHeight || 32;
    if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const dark = document.documentElement.dataset.scheme === "dark";
    const data = peaks.length ? peaks : new Array(64).fill(0.05);
    const peak = Math.max(0.02, ...data);
    const bars = Math.min(64, data.length);
    const gap = 1.4;
    const barWidth = Math.max(1, (width - gap * (bars - 1)) / bars);
    for (let i = 0; i < bars; i += 1) {
      const raw = data[Math.floor((i / bars) * data.length)] || 0.04;
      const value = Math.min(1, Math.pow(raw / peak, 0.8) * 0.92 + 0.05);
      const barHeight = Math.max(2, value * height * 0.88);
      ctx.fillStyle = i / bars <= progress
        ? (dark ? "rgba(143,178,255,.95)" : "rgba(47,93,179,.85)")
        : (dark ? "rgba(255,255,255,.17)" : "rgba(23,27,35,.16)");
      ctx.beginPath();
      ctx.roundRect?.(i * (barWidth + gap), (height - barHeight) / 2, barWidth, barHeight, 1.2);
      if (!ctx.roundRect) ctx.rect(i * (barWidth + gap), (height - barHeight) / 2, barWidth, barHeight);
      ctx.fill();
    }
  }

  async function importPackage(file) {
    if (!file) return;
    if (state.localDemo) {
      notify("Импорт аудио отключён в синтетическом smoke test", "warn");
      return;
    }
    if (!state.profile) { notify("Сначала создайте профиль", "warn"); return; }
    if (!processingAllowed()) { notify("Согласие отозвано: импорт заблокирован", "warn"); return; }
    if (file.size > 100 * 1024 * 1024) { notify("ZIP больше 100 МБ; разделите записи", "err"); return; }
    if (!file.name.toLowerCase().endsWith(".zip")) { notify("Нужен ZIP-пакет", "warn"); return; }
    setBusy(true, "Проверяю ZIP…");
    const importedIds = [];
    try {
      const entries = await window.LunaZip.read(await file.arrayBuffer());
      const manifestBytes = entries.get("manifest.json");
      const checksumsBytes = entries.get("checksums.sha256");
      if (!manifestBytes || !checksumsBytes) throw new Error("В ZIP нет manifest.json или checksums.sha256");
      if (manifestBytes.length > 4 * 1024 * 1024) throw new Error("manifest.json слишком большой");
      if (checksumsBytes.length > 2 * 1024 * 1024) throw new Error("checksums.sha256 слишком большой");
      const checksums = parseChecksums(checksumsBytes);
      const manifest = JSON.parse(new TextDecoder().decode(manifestBytes));
      if (!manifest || manifest.format !== "luna-voice-portable/v1" || !Array.isArray(manifest.takes)) throw new Error("Неизвестный формат пакета");
      if (manifest.takes.length > 200) throw new Error("Слишком много записей в пакете");
      const importedProfile = manifest.profile;
      if (!importedProfile || typeof importedProfile !== "object") throw new Error("В пакете нет профиля");
      if (importedProfile.kind && importedProfile.kind !== "owner") throw new Error("Пакет приглашённого диктора нельзя объединять с личным профилем");
      if (importedProfile.revoked_at) throw new Error("Пакет создан после отзыва согласия");
      if (importedProfile.telegram_user_id && String(importedProfile.telegram_user_id) !== String(state.userId)) throw new Error("Пакет принадлежит другому Telegram-пользователю");
      if (!importedProfile.name || normalizeName(importedProfile.name) !== normalizeName(state.profile.name)) {
        throw new Error("Имя профиля в ZIP не совпадает с текущим. Переименуйте профиль в источнике или здесь и повторите импорт.");
      }
      const declared = new Set(manifest.takes.map((take) => String(take?.file || "")));
      if (declared.size !== checksums.size || [...declared].some((name) => !checksums.has(name))) throw new Error("Список файлов не совпадает с checksums.sha256");
      const valid = manifest.takes.filter((take) => take && typeof take === "object");
      if (!valid.length) throw new Error("В пакете нет записей");
      if (!await showConfirm(`Импортировать ${valid.length} записей как черновики в профиль «${state.profile.name}»? Разрешения из ZIP не применяются.`)) { setBusy(false); return; }
      let totalDuration = 0;
      for (let index = 0; index < valid.length; index += 1) {
        const raw = valid[index];
        const name = String(raw.file || "");
        const checksum = checksums.get(name);
        const bytes = entries.get(name);
        if (!checksum || !bytes) continue;
        if (bytes.length > 250 * 1024 * 1024) continue;
        const actual = await sha256Hex(bytes);
        if (actual !== String(raw.sha256 || "").toLowerCase() || actual !== checksum) continue;
        if (state.takes.some((take) => take.sha256 === actual)) continue;
        const wav = parseWav(bytes, name);
        totalDuration += wav.duration;
        if (totalDuration > 3600) throw new Error("Суммарная длительность больше 60 минут");
        const mode = raw.mode === "interview" ? "interview" : (raw.mode === "read" || raw.mode === "quick" || raw.mode === "training") ? "read" : "talk";
        const confirmed = raw.transcript_confirmed === true;
        const take = {
          id: uuid(), profileId: state.profile.id, mode,
          promptId: String(raw.prompt_id || "import").slice(0, 120),
          taskText: String(raw.prompt_text || raw.transcript || "Импорт").slice(0, 4000),
          question: mode === "interview" ? String(raw.question || raw.prompt_text || "").slice(0, 4000) : "",
          transcript: String(raw.transcript || "").slice(0, 8000), transcriptConfirmed: confirmed,
          status: "draft",
          blob: new Blob([bytes], { type: "audio/wav" }), mime: "audio/wav", bytes: bytes.length,
          duration: wav.duration, sampleRate: wav.sampleRate, channels: wav.channels, bitDepth: 16,
          capturePath: "web-import", peaks: wav.peaks, quality: raw.quality && typeof raw.quality === "object" ? raw.quality : null,
          sha256: actual, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), appVersion: APP_VERSION,
        };
        await state.store.putTake(take);
        importedIds.push(take.id);
        take.blob = null;
        state.takes.unshift(take);
        setBusy(true, `Импортирую ${index + 1}/${valid.length}…`);
      }
      state.takes.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      if (!importedIds.length) throw new Error("Не найдено ни одной совместимой записи");
      state.sheet = null;
      render();
      haptic("notificationOccurred", "success");
      notify(`Импортировано черновиков: ${importedIds.length}. Проверьте и примите записи в библиотеке.`);
    } catch (error) {
      for (const id of importedIds) { try { await state.store.deleteTake(id); } catch { /* ignore */ } }
      state.takes = state.takes.filter((take) => !importedIds.includes(take.id));
      render();
      notify(error.message || "Не удалось импортировать ZIP", "err");
    } finally {
      setBusy(false);
    }
  }

  /* -------------------------------- actions -------------------------------- */

  function saveSession() {
    if (!state.store) return Promise.resolve();
    state.cursors[state.mode] = state.cursor;
    return state.store.metaSet("session", { route: state.route, mode: state.mode, cursors: state.cursors }).catch(() => {});
  }

  function navigate(route) {
    if (!["record", "voice", "library", "profile"].includes(route)) return;
    if (state.recording || state.starting || state.saving) { notify("Остановите запись или дождитесь сохранения", "warn"); return; }
    state.route = route;
    state.sheet = null;
    state.libraryQuery = route === "library" ? state.libraryQuery : "";
    saveSession();
    render();
    haptic("selectionChanged");
  }

  async function saveReview() {
    const take = state.takes.find((t) => t.id === state.sheet?.takeId);
    if (!take) return;
    if (!processingAllowed()) { notify("Согласие отозвано: изменение записей заблокировано", "warn"); return; }
    if (take.mode === "talk" || take.mode === "interview") {
      take.transcript = ($("#review-transcript")?.value || "").trim();
      take.transcriptConfirmed = !!$("#review-confirm")?.checked;
      if (take.transcriptConfirmed && !take.transcript) { notify("Введите текст или снимите подтверждение", "warn"); return; }
    }
    take.status = take.mode === "read" || (take.transcriptConfirmed && take.transcript) ? "accepted" : "draft";
    take.updatedAt = new Date().toISOString();
    try {
      await state.store.put("takes", take);
      state.sheet = null;
      await saveSession();
      render();
      haptic("notificationOccurred", "success");
      notify(take.status === "accepted" ? "Запись сохранена" : "Черновик сохранён. Добавьте текст в библиотеке.");
    } catch (error) {
      notify("Не удалось сохранить запись", "err");
    }
  }

  async function acceptTake(id) {
    const take = state.takes.find((t) => t.id === id);
    if (!take) return;
    if (!processingAllowed()) { notify("Согласие отозвано: принятие заблокировано", "warn"); return; }
    if ((take.mode === "talk" || take.mode === "interview") && (!take.transcriptConfirmed || !String(take.transcript || "").trim())) {
      notify("Сначала подтвердите текст", "warn");
      openSheet({ type: "transcript", takeId: id });
      return;
    }
    take.status = "accepted";
    take.updatedAt = new Date().toISOString();
    await state.store.put("takes", take);
    render();
    notify("Запись принята");
    haptic("notificationOccurred", "success");
  }

  async function deleteTake(id) {
    const take = state.takes.find((t) => t.id === id);
    if (!take) return;
    if (!await showConfirm("Удалить запись без возможности отмены?")) return;
    await state.store.deleteTake(id);
    state.takes = state.takes.filter((t) => t.id !== id);
    if (state.sheet?.type === "review" && state.sheet.takeId === id) state.sheet = null;
    render();
    notify("Запись удалена");
  }

  async function saveTranscript(id) {
    const take = state.takes.find((t) => t.id === id);
    if (!take) return;
    if (!processingAllowed()) { notify("Согласие отозвано: изменение текста заблокировано", "warn"); return; }
    const text = ($("#transcript-edit")?.value || "").trim();
    const confirmed = !!$("#transcript-edit-confirm")?.checked;
    if (confirmed && !text) { notify("Введите текст", "warn"); return; }
    take.transcript = text;
    take.transcriptConfirmed = confirmed;
    take.updatedAt = new Date().toISOString();
    await state.store.put("takes", take);
    state.sheet = null;
    render();
    notify("Текст сохранён");
  }

  async function saveConsent() {
    if (state.recording || state.saving) { notify("Остановите запись", "warn"); return; }
    const profile = state.profile;
    const next = { ...profile.consent };
    $$("[data-consent]").forEach((input) => { next[input.dataset.consent] = input.checked; });
    if (!next.record_store || !next.process_audio) { notify("Запись и обработка обязательны", "warn"); return; }
    profile.consent = next;
    profile.revokedAt = null;
    profile.updatedAt = new Date().toISOString();
    await state.store.put("profiles", profile);
    state.sheet = null;
    render();
    notify("Разрешения обновлены");
  }

  async function revokeConsent() {
    if (state.saving || state.starting) { notify("Дождитесь завершения сохранения", "warn"); return; }
    if (!await showConfirm(
      "Отозвать разрешения локального профиля и отдельно выданные cloud backup/STT? " +
      "Активная запись будет остановлена и не сохранится. Облачные копии не удаляются, а уже " +
      "начатый серверный запрос может завершиться.",
    )) return;
    if (state.recording) await stopRecording({ auto: true, discard: true });
    const profile = state.profile;
    profile.consent = { record_store: false, process_audio: false, clone_voice: false, train_models: false, local_use: false, publish: false, commercial: false, adult_confirmed: true, granted_by: profile.name, relationship: "self" };
    profile.revokedAt = new Date().toISOString();
    profile.updatedAt = new Date().toISOString();
    await state.store.put("profiles", profile);
    state.cloudRevocationPending = true;
    await state.store.metaSet("cloudRevocationPending", true);
    consentChannel?.postMessage({
      type: "local-consent-revoked",
      userId: String(state.userId),
      revokedAt: profile.revokedAt,
    });
    let cloudRevocationFailed = !state.cloudAccount || !CLOUD;
    if (!cloudRevocationFailed) {
      for (const purpose of ["cloud_backup", "cloud_stt"]) {
        try {
          await CLOUD.setConsent(purpose, false);
        } catch {
          cloudRevocationFailed = true;
        }
      }
      if (!cloudRevocationFailed) {
        state.cloudRevocationPending = false;
        await state.store.metaSet("cloudRevocationPending", false);
      }
      await refreshCloudState();
    }
    state.store.clearAudioCache?.();
    clearPlayers();
    state.sheet = null;
    render();
    notify(
      cloudRevocationFailed
        ? "Локальные разрешения отозваны; облачный отзыв не подтверждён. Повторите его в Профиле при подключении."
        : "Локальные и облачные разрешения отозваны. Облачные копии не удалены.",
      "warn",
    );
  }

  async function deleteLocalData() {
    if (!await showConfirm("Удалить профиль, записи и ключ с этого устройства? ZIP-копии останутся.")) return;
    try { if (state.recording) await stopRecording({ auto: true, discard: true }); } catch { /* ignore */ }
    setBusy(true, "Удаляю локальные данные…");
    try {
      state.db.close();
      await new Promise((resolve, reject) => {
        const request = indexedDB.deleteDatabase(`luna-voice-tg-${state.userId}`);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error || new Error("delete_failed"));
        request.onblocked = () => reject(new Error("delete_blocked"));
      });
      localStorage.removeItem(vaultStorageKey());
      if (state.keyMode === "secure") await secureCall("removeItem", SECURE_KEY);
      await cloudStorageCall("removeItem", recoveryStorageKey());
      location.reload();
    } catch (error) {
      setBusy(false);
      notify(
        error?.message === "delete_blocked"
          ? "Закройте другие вкладки студии и повторите удаление. Данные пока не удалены."
          : "Не удалось удалить данные",
        "err",
      );
    }
  }

  async function logoutSession() {
    if (!state.cloudAccount) return;
    if (!await showConfirm(
      "Выйти из серверной сессии на этом устройстве? Локальное хранилище и записи останутся. " +
      "Чтобы войти другим Telegram-аккаунтом, откройте Mini App из него.",
    )) return;
    setBusy(true, "Завершаю серверную сессию…");
    try {
      try {
        await CLOUD.logout();
      } catch (error) {
        if (error?.status !== 401) throw error;
      }
      state.cloudAccount = null;
      state.cloudStatus = "signed_out";
      state.cloudConsents = {};
      state.cloudAudio = [];
      state.cloudQuota = null;
      state.cloudProfilePresent = false;
      state.cloudError = "";
      notify("Серверная сессия завершена. Локальные записи не изменились.", "ok");
      render();
    } catch {
      notify("Не удалось завершить серверную сессию. Проверьте подключение.", "err");
    } finally {
      setBusy(false);
    }
  }

  async function reconcileCloud() {
    setBusy(true, "Проверяю облачное хранилище…");
    try {
      const result = await CLOUD.reconcile({ deep: true });
      await refreshCloudState();
      render();
      notify(
        `Облако проверено: восстановлено ${result.purged + result.repaired}, удалено orphan ${result.orphans}`,
        "ok",
      );
    } catch (error) {
      if (clearCloudSession(error)) render();
      notify("Не удалось завершить проверку. Повторите позже.", "err");
    } finally {
      setBusy(false);
    }
  }

  function recoveryValues() {
    return {
      code: $("#recovery-code-value")?.value || $("#sheet-recovery-code")?.value || "",
      kit: $("#recovery-kit-value")?.value || $("#sheet-recovery-kit")?.value || "",
    };
  }

  async function copyRecoveryMaterial() {
    const { code, kit } = recoveryValues();
    if (!code) return;
    const text = `LUNA Voice recovery\nCode: ${code}\nKit: ${kit}\n`;
    try {
      await navigator.clipboard.writeText(text);
      notify("Код и набор скопированы", "ok");
    } catch {
      notify("Буфер обмена недоступен. Выделите текст и скопируйте вручную.", "warn");
    }
  }

  function downloadRecoveryMaterial() {
    const { code, kit } = recoveryValues();
    if (!code) return;
    const blob = new Blob(
      [`LUNA Voice recovery\nCode: ${code}\nKit: ${kit}\n`],
      { type: "text/plain;charset=utf-8" },
    );
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "luna-voice-recovery.txt";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 6000);
  }

  function renderLockedGate() {
    paintGate(`<div class="gate">
      ${gateBrand()}
      <span class="eyebrow">Заблокировано</span>
      <h1>Студия на паузе.</h1>
      <p>Приложение ушло в фон. Ключ убран из памяти; на этом устройстве он откроется снова автоматически.</p>
      <button class="btn primary block mt-16" data-action="unlock-vault">Продолжить</button>
      <a class="btn ghost block mt-8" href="./index.html">Браузерная версия</a>
    </div>`);
  }

  function hideRecoveryGate() {
    state.pendingRecovery = null;
    paintGate(`<div class="gate">
      ${gateBrand()}
      <span class="eyebrow">Код скрыт</span>
      <h1>Экран заблокирован.</h1>
      <p>Одноразовый код убран с экрана при уходе в фон. Устройство уже сохранено; откройте студию снова и при необходимости создайте новый код в Профиле.</p>
      <button class="btn primary block mt-16" data-action="reload-app">Продолжить</button>
      <a class="btn ghost block mt-8" href="./index.html">Браузерная версия</a>
    </div>`);
  }

  function lockVault() {
    if (!state.key || state.locked || state.gate) return;
    if (state.recording || state.starting || state.saving) {
      state.pendingLock = true;
      return;
    }
    const busy = $("#busy");
    if (busy && !busy.hidden) {
      state.pendingLock = true;
      return;
    }
    state.pendingLock = false;
    state.locked = true;
    state.key = null;
    state.store = null;
    state.profiles = [];
    state.takes = [];
    state.profile = null;
    state.session = null;
    state.cloudIndex = [];
    state.exportResult = null;
    state.sheet = null;
    clearPlayers();
    renderLockedGate();
  }

  async function unlockVault() {
    if (!state.locked) return;
    state.locked = false;
    state.gate = false;
    try {
      await resolveKey();
    } catch {
      renderRecoveryRestoreGate("Не удалось открыть ключ устройства. Введите код восстановления.");
    }
  }

  async function runExport() {
    if (state.localDemo) {
      notify("Экспорт аудио отключён в синтетическом smoke test", "warn");
      return;
    }
    if (!processingAllowed()) { notify("Согласие отозвано: экспорт заблокирован", "warn"); return; }
    const selected = state.exportDrafts ? state.takes.filter((t) => t.status !== "rejected") : acceptedTakes();
    if (!selected.length) { notify("Нет записей для экспорта", "warn"); return; }
    const bytes = selected.reduce((sum, take) => sum + (take.bytes || take.blob?.size || 0), 0);
    if (bytes > MAX_PACKAGE_MB * 1024 * 1024) { notify(`Пакет больше ${MAX_PACKAGE_MB} МБ. Удалите лишние записи: выбор подмножества пока не реализован.`, "err"); return; }
    setBusy(true, "Собираю ZIP…");
    try {
      const result = await PACKAGE.buildPackage({
        profile: state.profile,
        takes: state.takes,
        appVersion: APP_VERSION,
        includeDrafts: state.exportDrafts,
        getAudio: async (take) => take.blob || state.store.getAudio(take.id),
        onProgress: (done, total, text) => setBusy(true, `${text} ${done}/${total}`),
      });
      state.exportResult = { blob: result.blob, filename: result.filename, totalBytes: result.totalBytes };
      state.lastExport = new Date().toISOString();
      await state.store.metaSet("lastExport", state.lastExport);
      render();
    } catch (error) {
      notify(error.message || "Не удалось собрать ZIP", "err");
    } finally { setBusy(false); }
  }

  function downloadExport() {
    if (!state.exportResult) return;
    const url = URL.createObjectURL(state.exportResult.blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = state.exportResult.filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 6000);
    notify("ZIP отправлен в загрузки. Если файл не появился — откройте браузерную версию.", "warn");
  }

  async function shareExport() {
    if (!state.exportResult) return;
    try {
      const file = new File([state.exportResult.blob], state.exportResult.filename, { type: "application/zip" });
      if (!navigator.canShare?.({ files: [file] })) throw new Error("share_unavailable");
      await navigator.share({ files: [file], title: "LUNA Voice ZIP" });
      notify("Файл передан через системное меню");
    } catch (error) {
      if (error?.name !== "AbortError") downloadExport();
    }
  }

  async function restoreSecureKeyAction() { await restoreSecureKey(); }

  async function handleAction(action, target) {
    switch (action) {
      case "nav": navigate(target.dataset.route); break;
      case "open-telegram": openExternal(`https://t.me/${BOT_USERNAME}?startapp=studio`); break;
      case "open-browser": openExternal(WEB_URL); break;
      case "start-record": await startRecording(); break;
      case "stop-record": await stopRecording(); break;
      case "sync-cloud": await syncCloudBackup(); break;
      case "export-cloud-manifest": await downloadCloudManifest(); break;
      case "delete-cloud": await deleteCloudBackup(); break;
      case "cloud-stt": await cloudSttTake(target.dataset.id); break;
      case "set-mode": {
        if (state.recording || state.starting || state.saving) { notify("Остановите запись", "warn"); break; }
        state.cursors[state.mode] = state.cursor;
        state.mode = target.dataset.mode;
        state.cursor = Number(state.cursors[state.mode]) || 0;
        state.sheet = null;
        saveSession(); render(); haptic("selectionChanged"); break;
      }
      case "prev-task":
        if (state.recording || state.starting || state.saving) { notify("Сначала остановите запись", "warn"); break; }
        state.cursor = Math.max(0, state.cursor - 1); state.cursors[state.mode] = state.cursor; saveSession(); render(); break;
      case "next-task":
        if (state.recording || state.starting || state.saving) { notify("Сначала остановите запись", "warn"); break; }
        state.cursor = Math.min(getTasks(state.mode).length - 1, state.cursor + 1); state.cursors[state.mode] = state.cursor; saveSession(); render(); break;
      case "next-talk":
        if (state.recording || state.starting || state.saving) { notify("Сначала остановите запись", "warn"); break; }
        state.cursor = (state.cursor + 1) % Math.max(1, getTasks("talk").length); state.cursors.talk = state.cursor; saveSession(); render(); break;
      case "open-consent": openSheet({ type: "consent" }); break;
      case "save-consent": await saveConsent(); break;
      case "revoke-consent": await revokeConsent(); break;
      case "close-sheet": await requestCloseSheet(); break;
      case "save-review": await saveReview(); break;
      case "rerecord": {
        const id = state.sheet?.takeId;
        if (id) { state.pendingReplace = id; state.sheet = null; }
        startRecording(); break;
      }
      case "delete-review": if (state.sheet?.takeId) await deleteTake(state.sheet.takeId); break;
      case "accept-take": await acceptTake(target.dataset.id); break;
      case "edit-transcript": openSheet({ type: "transcript", takeId: target.dataset.id }); break;
      case "save-transcript": await saveTranscript(target.dataset.id); break;
      case "delete-take": await deleteTake(target.dataset.id); break;
      case "open-export":
        if (!processingAllowed()) { notify("Согласие отозвано: экспорт заблокирован", "warn"); break; }
        state.exportResult = null; openSheet({ type: "export" }); break;
      case "import-package":
        if (!processingAllowed()) { notify("Согласие отозвано: импорт заблокирован", "warn"); break; }
        $("#import-file")?.click(); break;
      case "run-export": await runExport(); break;
      case "download-export": downloadExport(); break;
      case "share-export": await shareExport(); break;
      case "add-home": try { tg.addToHomeScreen(); } catch { notify("Добавление на главный экран недоступно", "warn"); } break;
      case "delete-data": await deleteLocalData(); break;
      case "create-passwordless": await createPasswordlessVault(); break;
      case "create-with-password": renderPasswordGate("create"); break;
      case "recovery-continue": {
        if (!$("#recovery-saved")?.checked) {
          notify("Подтвердите, что код сохранён", "warn");
          break;
        }
        const next = state.pendingRecovery?.onContinue;
        state.pendingRecovery = null;
        if (next) await next();
        break;
      }
      case "copy-recovery": await copyRecoveryMaterial(); break;
      case "download-recovery": downloadRecoveryMaterial(); break;
      case "new-recovery": await rotateRecovery(); break;
      case "logout-session": await logoutSession(); break;
      case "reconcile-cloud": await reconcileCloud(); break;
      case "unlock-vault": await unlockVault(); break;
      case "reload-app": location.reload(); break;
      case "forgot-password": {
        const ok = await showConfirm("Пароль/ключ нельзя восстановить. Стереть все локальные записи?");
        if (ok) {
          try {
            state.db?.close();
            await new Promise((resolve, reject) => {
              const request = indexedDB.deleteDatabase(`luna-voice-tg-${state.userId}`);
              request.onsuccess = () => resolve();
              request.onerror = () => reject(request.error || new Error("delete_failed"));
              request.onblocked = () => reject(new Error("delete_blocked"));
            });
            localStorage.removeItem(vaultStorageKey());
            if (state.keyMode === "secure") await secureCall("removeItem", SECURE_KEY);
            await cloudStorageCall("removeItem", recoveryStorageKey());
            location.reload();
          } catch (error) {
            notify(
              error?.message === "delete_blocked"
                ? "Закройте другие вкладки студии и повторите удаление."
                : "Не удалось удалить данные",
              "err",
            );
          }
        }
        break;
      }
      case "restore-key": await restoreSecureKeyAction(); break;
      default: break;
    }
  }

  /* -------------------------------- events --------------------------------- */

  document.addEventListener("click", async (event) => {
    const target = event.target.closest("[data-action]");
    if (!target) return;
    event.preventDefault();
    try { await handleAction(target.dataset.action, target); }
    catch (error) { console.error(error); notify(error.message || "Действие не выполнено", "err"); }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.sheet) { event.preventDefault(); requestCloseSheet(); }
  });

  document.addEventListener("submit", async (event) => {
    const form = event.target.closest("form[data-form]");
    if (!form) return;
    event.preventDefault();
    if (form.dataset.form === "password") await handlePasswordSubmit(form);
    else if (form.dataset.form === "recovery") await handleRecoverySubmit(form);
    else if (form.dataset.form === "onboard") await handleOnboarding(form);
  });

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      if (state.pendingRecovery) { hideRecoveryGate(); return; }
      lockVault();
    } else if (state.locked) {
      state.pendingLock = false;
      unlockVault().catch(() => renderRecoveryRestoreGate("Введите код восстановления."));
    } else {
      state.pendingLock = false;
    }
  });

  document.addEventListener("input", (event) => {
    if (event.target.id === "review-transcript" || event.target.id === "review-confirm") syncReviewButton();
    if (event.target.id === "library-search") {
      state.libraryQuery = event.target.value;
      const position = event.target.selectionStart;
      render();
      const input = $("#library-search");
      if (input) { input.focus(); input.setSelectionRange(position, position); }
    }
  });

  document.addEventListener("change", async (event) => {
    if (event.target.id === "import-file") {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (file) await importPackage(file);
    } else if (event.target.matches?.("[data-cloud-consent]")) {
      await changeCloudConsent(event.target);
    } else if (event.target.id === "library-status") {
      state.libraryStatus = event.target.value;
      render();
    } else if (event.target.id === "export-drafts") {
      state.exportDrafts = event.target.checked;
      state.exportResult = null;
      render();
    }
  });

  /* --------------------------------- boot ---------------------------------- */

  function renderLocalDemoError() {
    paintGate(`<div class="gate">
      ${gateBrand()}
      <span class="eyebrow">Локальный кандидат</span>
      <h1>Синтетический сервер недоступен.</h1>
      <p>Запустите локальный API из инструкции. Реальные записи и Telegram-аккаунты для этого режима не используются.</p>
      <a class="btn ghost block mt-16" href="./index.html">Открыть локальную веб-версию</a>
    </div>`);
  }

  async function boot() {
    if (window.top !== window.self && !tg?.initData) {
      document.body.innerHTML = '<div class="fallback">LUNA Voice не открывается во фрейме. Откройте Mini App через Telegram.</div>';
      return;
    }
    const localDemoRequested =
      !tg?.initData &&
      window.location.hostname === "127.0.0.1" &&
      new URLSearchParams(window.location.search).get("local") === "1";
    let initData = tg?.initData || "";
    let verifiedUser = null;
    if (localDemoRequested) {
      try {
        const localAccount = new URLSearchParams(window.location.search).get("account") || "1";
        const localIdentity = await CLOUD.getLocalIdentity(localAccount);
        initData = localIdentity.init_data;
        verifiedUser = localIdentity.user;
        state.localDemo = true;
      } catch {
        renderLocalDemoError();
        return;
      }
    } else {
      if (!tg || !tg.initData) { renderBrowserFallback(); return; }
      initTelegramChrome();
      const auth = AUTH?.verifyInitData?.(initData, { botId: BOT_ID, maxAgeSeconds: 86400 });
      if (!auth?.ok) { renderAuthError(auth?.reason || "invalid_init_data"); return; }
      verifiedUser = auth.user;
    }

    state.user = verifiedUser;
    state.userId = Number(verifiedUser.id);
    state.cloudStatus = "checking";
    const serverLogin = await CLOUD.signIn(initData, verifiedUser.id);
    state.cloudAccount =
      serverLogin.account?.userId === String(verifiedUser.id) ? serverLogin.account : null;
    state.cloudStatus = state.cloudAccount ? serverLogin.status : serverLogin.status === "offline"
      ? "offline"
      : "signed_out";
    try {
      state.db = await STORE.openDb(`luna-voice-tg-${state.userId}`);
      await resolveKey();
    } catch (error) {
      console.error(error);
      paintGate(`<div class="gate">${gateBrand()}<h1>Студия не запустилась.</h1><p>${esc(error.message || "Ошибка локального хранилища.")}</p><a class="btn ghost block mt-16" href="./index.html">Браузерная версия</a></div>`);
    }
  }

  boot();
})();
