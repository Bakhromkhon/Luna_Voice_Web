/* LUNA Voice — shared PCM recorder and WAV/quality helpers for the Telegram Mini App. */
(function (root) {
  "use strict";

  class Recorder {
    constructor(options = {}) {
      this.maxSeconds = Number(options.maxSeconds) || 120;
      this.onLimit = typeof options.onLimit === "function" ? options.onLimit : null;
      this.active = false;
      this.chunks = [];
      this.samples = 0;
      this.sampleRate = 0;
      this.mode = "worklet";
      this.capturePath = "web-audio-pcm";
      this._timer = null;
      this.frozen = false;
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
      this.frozen = false;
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
        if (this.active && this.seconds >= this.maxSeconds) {
          if (this.onLimit) this.onLimit();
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

    freeze() {
      if (!this.active && !this.frozen) return;
      this.active = false;
      if (this._timer) clearInterval(this._timer);
      try { this.stream?.getTracks().forEach((track) => track.stop()); } catch { /* ignore */ }
      try {
        if (this.mode === "scriptprocessor" && this.node) this.node.onaudioprocess = null;
        this.node?.disconnect(); this.source?.disconnect();
      } catch { /* ignore */ }
      try { this.ctx?.close(); } catch { /* ignore */ }
      this.analyser = null; this.source = null; this.node = null; this.stream = null; this.ctx = null;
      this.frozen = true;
    }

    async stop() {
      if (!this.active && !this.frozen) return null;
      const capturePath = this.capturePath;
      const mode = this.mode;
      this.active = false;
      if (this._timer) clearInterval(this._timer);
      try {
        if (!this.frozen) {
          if (this.mode === "worklet" && this.node?.port) {
            this.node.port.postMessage({ command: "stop" });
            await new Promise((resolve) => setTimeout(resolve, 90));
          } else {
            await new Promise((resolve) => setTimeout(resolve, 40));
          }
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
    return `${(value / 1024 / 1024).toFixed(1)} МБ`;
  }

  root.LunaTgAudio = { Recorder, encodeWav, pcmPeaks, analyzePcm, fmtClock, fmtMinutes, fmtBytes };
})(typeof globalThis !== "undefined" ? globalThis : this);
