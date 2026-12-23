class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.targetRate = 16000
    this.chunkSamples = 1600
    this.buffer = new Int16Array(this.chunkSamples)
    this.offset = 0
    this.phase = 0
    this.prevSample = 0
    this.hasPrev = false
  }

  process(inputs) {
    const input = inputs[0]?.[0]
    if (!input || !input.length) return true

    const ratio = sampleRate / this.targetRate
    if (ratio === 1) {
      for (let i = 0; i < input.length; i++) {
        this.pushSample(input[i])
      }
      return true
    }

    let pos = this.phase
    while (pos < input.length) {
      const idx = Math.floor(pos)
      const frac = pos - idx
      let sample
      if (idx < 0) {
        sample = this.hasPrev
          ? this.prevSample + (input[0] - this.prevSample) * (1 + pos)
          : input[0]
      } else if (idx + 1 < input.length) {
        sample = input[idx] + (input[idx + 1] - input[idx]) * frac
      } else {
        sample = input[idx]
      }
      this.pushSample(sample)
      pos += ratio
    }
    this.phase = pos - input.length
    this.prevSample = input[input.length - 1]
    this.hasPrev = true
    return true
  }

  pushSample(v) {
    const clamped = v > 1 ? 1 : v < -1 ? -1 : v
    this.buffer[this.offset++] = clamped < 0 ? clamped * 32768 : clamped * 32767
    if (this.offset >= this.chunkSamples) {
      const out = this.buffer
      this.port.postMessage(out.buffer, [out.buffer])
      this.buffer = new Int16Array(this.chunkSamples)
      this.offset = 0
    }
  }
}

registerProcessor('pcm-capture-processor', PcmCaptureProcessor)
