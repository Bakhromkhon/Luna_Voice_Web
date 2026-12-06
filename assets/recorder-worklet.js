/* PCM capture at the AudioContext rate. No gain, AGC, or noise suppression. */
class LunaPcmRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = new Float32Array(4096);
    this._offset = 0;
    this._stopped = false;
    this.port.onmessage = (event) => {
      const data = event.data || {};
      if (data.command === "flush" || data.command === "stop") {
        this._flush();
        if (data.command === "stop") this._stopped = true;
      }
    };
  }
  _flush() {
    if (this._offset > 0) {
      const tail = this._buffer.slice(0, this._offset);
      this.port.postMessage(tail, [tail.buffer]);
      this._buffer = new Float32Array(4096);
      this._offset = 0;
    }
  }
  process(inputs) {
    if (this._stopped) return false;
    const input = inputs[0];
    if (!input || !input.length) return true;
    const channel = input[0];
    if (!channel) return true;
    for (let i = 0; i < channel.length; i += 1) {
      this._buffer[this._offset] = channel[i];
      this._offset += 1;
      if (this._offset === this._buffer.length) {
        const chunk = this._buffer;
        this.port.postMessage(chunk, [chunk.buffer]);
        this._buffer = new Float32Array(4096);
        this._offset = 0;
      }
    }
    return true;
  }
}
registerProcessor("luna-pcm-recorder", LunaPcmRecorder);
