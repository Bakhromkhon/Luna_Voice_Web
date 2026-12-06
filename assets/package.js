/* LUNA Voice Web — portable ZIP package writer (STORE, no dependencies) */
(function () {
  "use strict";

  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i += 1) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  async function digest(bytes) {
    if (!crypto?.subtle) throw new Error("Для контрольных сумм нужен HTTPS или localhost");
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, "0")).join("");
  }

  const TRANSLIT = { а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya" };
  function slug(value) {
    const transliterated = String(value || "").toLowerCase().split("").map((ch) => TRANSLIT[ch] ?? ch).join("");
    return transliterated.replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "profile";
  }

  function dosDateTime(date = new Date()) {
    const year = Math.max(1980, date.getFullYear());
    return {
      time: ((date.getHours() & 31) << 11) | ((date.getMinutes() & 63) << 5) | (Math.floor(date.getSeconds() / 2) & 31),
      date: (((year - 1980) & 127) << 9) | (((date.getMonth() + 1) & 15) << 5) | (date.getDate() & 31),
    };
  }

  function u16(value) {
    const out = new Uint8Array(2);
    new DataView(out.buffer).setUint16(0, value, true);
    return out;
  }
  function u32(value) {
    const out = new Uint8Array(4);
    new DataView(out.buffer).setUint32(0, value >>> 0, true);
    return out;
  }
  function concat(parts) {
    const total = parts.reduce((sum, part) => sum + part.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) { out.set(part, offset); offset += part.length; }
    return out;
  }

  function localHeader(nameBytes, crc, size, dateTime) {
    return concat([
      u32(0x04034b50), u16(20), u16(0x0800), u16(0), u16(dateTime.time), u16(dateTime.date),
      u32(crc), u32(size), u32(size), u16(nameBytes.length), u16(0), nameBytes,
    ]);
  }

  function centralHeader(nameBytes, crc, size, offset, dateTime) {
    return concat([
      u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(0), u16(dateTime.time), u16(dateTime.date),
      u32(crc), u32(size), u32(size), u16(nameBytes.length), u16(0), u16(0), u16(0), u16(0),
      u32(0), u32(offset), nameBytes,
    ]);
  }

  async function buildPackage({ profile, takes, appVersion = "1.0.0", includeDrafts = false, getAudio = async (take) => take.blob, onProgress = () => {} }) {
    if (!profile) throw new Error("Не выбран профиль");
    const selected = takes.filter((take) => includeDrafts ? take.status !== "rejected" : take.status === "accepted");
    if (!selected.length) throw new Error("Нет записей для экспорта");

    const dateTime = dosDateTime(new Date());
    const parts = [];
    const central = [];
    let offset = 0;
    const append = (name, bytes) => {
      const nameBytes = new TextEncoder().encode(name);
      const crc = crc32(bytes);
      const header = localHeader(nameBytes, crc, bytes.length, dateTime);
      parts.push(header, bytes);
      central.push(centralHeader(nameBytes, crc, bytes.length, offset, dateTime));
      offset += header.length + bytes.length;
    };

    const manifestTakes = [];
    let index = 0;
    for (const take of selected) {
      onProgress(index, selected.length, "Готовлю аудио…");
      const blob = await getAudio(take);
      if (!blob) throw new Error(`Аудио записи ${take.id} недоступно`);
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const sha256 = await digest(bytes);
      const file = `audio/${take.id}.wav`;
      append(file, bytes);
      manifestTakes.push({
        id: take.id,
        profile_id: profile.id,
        mode: take.mode,
        prompt_id: take.promptId || "",
        prompt_text: take.taskText || "",
        question: take.question || "",
        transcript: take.transcript || "",
        transcript_confirmed: !!take.transcriptConfirmed,
        status: take.status === "accepted" ? "accepted" : "draft",
        duration_s: Math.round(Number(take.duration || 0) * 1000) / 1000,
        sample_rate: take.sampleRate || 0,
        channels: take.channels || 1,
        bit_depth: 16,
        container: "wav",
        codec: "pcm_s16le",
        is_lossy: false,
        bytes: bytes.length,
        sha256,
        file,
        capture_path: take.capturePath || "web-audio-pcm",
        quality: take.quality || null,
        created_at: take.createdAt || new Date().toISOString(),
      });
      index += 1;
    }

    const exportedAt = new Date().toISOString();
    const manifest = {
      format: "luna-voice-portable/v1",
      app: "LUNA Voice Web",
      app_version: appVersion,
      exported_at: exportedAt,
      locale: profile.language || "ru-RU",
      profile: {
        id: profile.id,
        name: profile.name,
        kind: profile.kind || "owner",
        language: profile.language || "ru-RU",
        notes: profile.notes || "",
        created_at: profile.createdAt || exportedAt,
        consent_version: profile.consentVersion || "web-consent-v1",
        consent: { ...profile.consent, granted_by: profile.name, relationship: profile.kind },
        adult_confirmed: !!profile.adultConfirmed,
        telegram_user_id: profile.telegramUserId ? String(profile.telegramUserId) : null,
        revoked_at: profile.revokedAt || null,
      },
      takes: manifestTakes,
      notes: "Synthetic TTS is not included. This package contains original browser PCM recordings and metadata only.",
    };

    const manifestBytes = new TextEncoder().encode(JSON.stringify(manifest, null, 2));
    const checksums = manifestTakes.map((take) => `${take.sha256}  ${take.file}`).join("\n") + "\n";
    const checksumsBytes = new TextEncoder().encode(checksums);
    const readme = new TextEncoder().encode(
`LUNA Voice Web — voice package
================================

Profile: ${profile.name}
Exported: ${exportedAt}
Takes: ${manifestTakes.length}
Format: ${manifest.format}

1. Перенесите этот ZIP на Mac с установленной LUNA Voice Studio.
2. Откройте «Голоса» → «Импорт веб-пакета» и выберите файл.
3. Студия проверит SHA-256, создаст отдельный профиль и импортирует аудио.
4. Разрешения на запись и обработку сохраняются. Клонирование, обучение,
   публикацию и коммерцию Studio попросит подтвердить заново: ZIP не является
   подписанным документом согласия.

Audio never left the browser while recording. This ZIP is a manual backup/transfer.
TTS и автоматическая расшифровка в веб-студии не подключены.
`
    );

    append("manifest.json", manifestBytes);
    append("checksums.sha256", checksumsBytes);
    append("README.txt", readme);
    onProgress(selected.length, selected.length, "Собираю ZIP…");
    const centralBytes = concat(central);
    const fileCount = selected.length + 3;
    const eocd = concat([
      u32(0x06054b50), u16(0), u16(0), u16(fileCount), u16(fileCount),
      u32(centralBytes.length), u32(offset), u16(0),
    ]);
    parts.push(centralBytes, eocd);
    return {
      blob: new Blob(parts, { type: "application/zip" }),
      manifest,
      filename: `luna-voice-${slug(profile.name)}-${exportedAt.slice(0, 10)}.zip`,
      totalBytes: offset + centralBytes.length + eocd.length,
    };
  }

  window.LunaPackage = { buildPackage, crc32, format: "luna-voice-portable/v1" };
})();
