// AudioWorkletProcessor: streams 20ms mono PCM16 chunks at worklet sample rate.
class SkyDeskMicProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunk = new Int16Array(Math.max(1, Math.round(sampleRate / 50)));
    this.offset = 0;
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel) return true;
    for (let i = 0; i < channel.length; i += 1) {
      const s = Math.max(-1, Math.min(1, channel[i]));
      this.chunk[this.offset++] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
      if (this.offset >= this.chunk.length) {
        const buf = this.chunk.buffer;
        this.port.postMessage({ pcm: buf, sampleRate }, [buf]);
        this.chunk = new Int16Array(Math.max(1, Math.round(sampleRate / 50)));
        this.offset = 0;
      }
    }
    return true;
  }
}

registerProcessor("skydesk-mic", SkyDeskMicProcessor);
