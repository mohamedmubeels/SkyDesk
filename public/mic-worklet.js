// AudioWorkletProcessor: streams 20ms mono PCM16 chunks at worklet sample rate with clean stop & buffer reuse.
class SkyDeskMicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunkLen = Math.max(1, Math.round(sampleRate / 50));
    this.pool = [];
    this.chunk = new Int16Array(this.chunkLen);
    this.offset = 0;
    this.stopped = false;
    this.port.onmessage = (ev) => {
      const msg = ev.data;
      if (msg && msg.type === "stop") {
        this.stopped = true;
        if (this.offset > 0) {
          const tail = this.chunk.slice(0, this.offset);
          this.port.postMessage({ pcm: tail.buffer, sampleRate }, [tail.buffer]);
          this.offset = 0;
        }
      } else if (msg && msg.type === "recycle" && msg.pcm instanceof ArrayBuffer) {
        if (msg.pcm.byteLength === this.chunkLen * 2 && this.pool.length < 4) {
          this.pool.push(new Int16Array(msg.pcm));
        }
      }
    };
  }

  process(inputs) {
    if (this.stopped) return false;
    const channel = inputs[0] && inputs[0][0];
    if (!channel) return true;
    for (let i = 0; i < channel.length; i += 1) {
      const s = Math.max(-1, Math.min(1, channel[i]));
      this.chunk[this.offset++] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
      if (this.offset >= this.chunkLen) {
        const buf = this.chunk.buffer;
        this.port.postMessage({ pcm: buf, sampleRate }, [buf]);
        this.chunk = this.pool.length > 0 ? this.pool.pop() : new Int16Array(this.chunkLen);
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor("skydesk-mic", SkyDeskMicProcessor);
