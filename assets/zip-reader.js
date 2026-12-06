/* LUNA Voice — minimal safe ZIP reader for luna-voice-portable/v1 (STORE/DEFLATE). */
(function (root) {
  "use strict";

  const MAX_ENTRIES = 1000;
  const MAX_COMPRESSED = 200 * 1024 * 1024;
  const MAX_UNCOMPRESSED = 350 * 1024 * 1024;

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

  function findEocd(view) {
    const min = Math.max(0, view.byteLength - 65557);
    for (let offset = view.byteLength - 22; offset >= min; offset -= 1) {
      if (view.getUint32(offset, true) === 0x06054b50) return offset;
    }
    return -1;
  }

  function decodeName(bytes, flags) {
    return new TextDecoder(flags & 0x0800 ? "utf-8" : "utf-8", { fatal: false }).decode(bytes);
  }

  async function inflateRaw(bytes, expectedSize) {
    if (typeof DecompressionStream !== "function") throw new Error("Распаковка ZIP не поддерживается браузером");
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    const reader = stream.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > expectedSize) {
        try { await reader.cancel(); } catch { /* ignore */ }
        throw new Error("ZIP распаковывается больше заявленного размера");
      }
      chunks.push(value);
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
    return out;
  }

  async function read(buffer) {
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 22) throw new Error("ZIP пуст или повреждён");
    if (buffer.byteLength > MAX_COMPRESSED) throw new Error("ZIP больше 200 МБ");
    const view = new DataView(buffer);
    const eocd = findEocd(view);
    if (eocd < 0) throw new Error("Не найден конец ZIP");
    if (view.getUint16(eocd + 4, true) !== 0 || view.getUint16(eocd + 6, true) !== 0) throw new Error("Многотомный ZIP не поддерживается");
    const count = view.getUint16(eocd + 10, true);
    const centralSize = view.getUint32(eocd + 12, true);
    const centralOffset = view.getUint32(eocd + 16, true);
    if (count === 0xFFFF || centralSize === 0xFFFFFFFF || centralOffset === 0xFFFFFFFF) throw new Error("ZIP64 не поддерживается");
    if (count < 1 || count > MAX_ENTRIES) throw new Error("Слишком много файлов в ZIP");
    if (centralOffset + centralSize > buffer.byteLength) throw new Error("Повреждён ZIP");
    const out = new Map();
    let total = 0;
    let offset = centralOffset;
    for (let i = 0; i < count; i += 1) {
      if (offset + 46 > buffer.byteLength || view.getUint32(offset, true) !== 0x02014b50) throw new Error("Повреждён центральный каталог ZIP");
      const flags = view.getUint16(offset + 8, true);
      const method = view.getUint16(offset + 10, true);
      const crc = view.getUint32(offset + 16, true);
      const compressedSize = view.getUint32(offset + 20, true);
      const uncompressedSize = view.getUint32(offset + 24, true);
      const nameLen = view.getUint16(offset + 28, true);
      const extraLen = view.getUint16(offset + 30, true);
      const commentLen = view.getUint16(offset + 32, true);
      const localOffset = view.getUint32(offset + 42, true);
      if (flags & 0x1) throw new Error("Зашифрованные ZIP-файлы не поддерживаются");
      if (method !== 0 && method !== 8) throw new Error("Неподдерживаемый метод сжатия ZIP");
      if (compressedSize === 0xFFFFFFFF || uncompressedSize === 0xFFFFFFFF || localOffset === 0xFFFFFFFF) throw new Error("ZIP64 не поддерживается");
      const nameBytes = new Uint8Array(buffer, offset + 46, nameLen);
      const name = decodeName(nameBytes, flags);
      if (!name || name.startsWith("/") || name.includes("\\") || name.split("/").some((part) => part === "" || part === "." || part === "..")) throw new Error("Небезопасный путь в ZIP");
      if (out.has(name)) throw new Error("Дубликат файла в ZIP");
      if (uncompressedSize > MAX_UNCOMPRESSED) throw new Error("Файл в ZIP слишком большой");
      total += uncompressedSize;
      if (total > MAX_UNCOMPRESSED) throw new Error("Распакованный ZIP слишком большой");
      if (localOffset + 30 > buffer.byteLength || view.getUint32(localOffset, true) !== 0x04034b50) throw new Error("Повреждён локальный заголовок ZIP");
      const localNameLen = view.getUint16(localOffset + 26, true);
      const localExtraLen = view.getUint16(localOffset + 28, true);
      const dataStart = localOffset + 30 + localNameLen + localExtraLen;
      if (dataStart + compressedSize > buffer.byteLength) throw new Error("Повреждены данные ZIP");
      const compressed = new Uint8Array(buffer, dataStart, compressedSize);
      let bytes;
      if (method === 0) bytes = compressed;
      else bytes = await inflateRaw(compressed, uncompressedSize);
      if (bytes.length !== uncompressedSize) throw new Error("Размер файла в ZIP не совпал");
      if (crc32(bytes) !== crc) throw new Error("CRC файла в ZIP не совпал");
      out.set(name, bytes);
      offset += 46 + nameLen + extraLen + commentLen;
    }
    return out;
  }

  root.LunaZip = { read, crc32 };
})(typeof globalThis !== "undefined" ? globalThis : this);
