/** Pure-TypeScript adaptive energy VAD, 16 kHz resampler, and canonical WAV encoder for browser audio. */

/** Discrete VAD boundary emitted while feeding 16 kHz mono float samples. */
export type EnergyVadEvent =
  | { readonly kind: 'start'; readonly timeSeconds: number }
  | { readonly kind: 'end'; readonly samples: Float32Array; readonly timeSeconds: number }

/** Configuration options matching Freefall's adaptive energy VAD parameters. */
export interface EnergyVadOptions {
  readonly sampleRate?: number
  readonly marginDb?: number
  readonly minDb?: number
  readonly startMs?: number
  readonly hangoverMs?: number
  readonly noiseEscapeMs?: number
  readonly noiseEscapeDb?: number
  readonly noiseSteadyDb?: number
  readonly maxUtteranceSeconds?: number
  readonly minSpeechMs?: number
  readonly preRollMs?: number
}

/**
 * Compute RMS loudness in dBFS for mono normalized float samples in `[-1, 1]`.
 * @param samples - mono audio samples.
 * @returns loudness in dBFS, floored at `-120`.
 */
export function rmsDbfs(samples: Float32Array): number {
  if (samples.length === 0) return -120
  let sum = 0
  for (let i = 0; i < samples.length; i++) {
    const sample = samples[i] ?? 0
    sum += sample * sample
  }
  const meanSquare = sum / samples.length
  if (meanSquare <= 0) return -120
  return 20 * Math.log10(Math.sqrt(meanSquare))
}

/**
 * Downsample or pass through mono float samples to 16 kHz via linear interpolation.
 * @param input - mono audio samples at `inputRate`.
 * @param inputRate - source sample rate in Hz.
 * @returns 16 kHz mono samples.
 */
export function downsampleTo16k(input: Float32Array, inputRate: number): Float32Array {
  if (input.length === 0 || inputRate <= 0) return new Float32Array(0)
  if (inputRate === 16000) return input
  const ratio = inputRate / 16000
  const outputLength = Math.max(1, Math.floor(input.length / ratio))
  const output = new Float32Array(outputLength)
  for (let i = 0; i < outputLength; i++) {
    const pos = i * ratio
    const idx = Math.floor(pos)
    const frac = pos - idx
    const a = input[idx] ?? 0
    const b = input[Math.min(idx + 1, input.length - 1)] ?? a
    output[i] = a + (b - a) * frac
  }
  return output
}

/**
 * Encode 16 kHz mono normalized float samples into the canonical 44-byte RIFF PCM16 WAV container.
 * @param samples - 16 kHz mono float samples in `[-1, 1]`.
 * @returns complete little-endian WAV bytes accepted by Host transcription services.
 */
export function encodeWave16kMono(samples: Float32Array): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(44 + samples.length * 2)
  const view = new DataView(bytes.buffer)
  const writeAscii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i++) bytes[offset + i] = text.charCodeAt(i)
  }
  writeAscii(0, 'RIFF')
  view.setUint32(4, bytes.length - 8, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, 16000, true)
  view.setUint32(28, 32000, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeAscii(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0))
    view.setInt16(44 + i * 2, Math.round(clamped * (clamped < 0 ? 32768 : 32767)), true)
  }
  return bytes
}

/**
 * Encode binary WAV bytes as canonical unprefixed base64.
 * @param bytes - complete byte array.
 * @returns base64 payload string.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  let text = ''
  for (let i = 0; i < bytes.length; i += 8192) {
    text += String.fromCharCode(...bytes.subarray(i, i + 8192))
  }
  return btoa(text)
}

function concatChunks(chunks: readonly Float32Array[]): Float32Array {
  let total = 0
  for (const chunk of chunks) total += chunk.length
  const out = new Float32Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

/**
 * Streaming adaptive-noise-floor energy voice activity detector.
 * Keeps a rolling pre-roll buffer, triggers `'start'` after sustained speech, and closes an utterance
 * after hangover silence, steady background fan escape, or `maxUtteranceSeconds`.
 */
export class EnergyVad {
  /** Target sample rate in Hz (`16000` by default). */
  readonly sampleRate: number
  /** Margin above ambient noise floor required to treat a frame as voiced, in dB. */
  readonly marginDb: number
  /** Absolute loudness threshold below which frames are treated as non-speech, in dBFS. */
  readonly minDb: number
  /** Continuous voiced duration required to emit `'start'`, in ms. */
  readonly startMs: number
  /** Trailing silence duration required to close an active utterance, in ms. */
  readonly hangoverMs: number
  /** Steady-noise duration threshold used to escape constant background fans, in ms. */
  readonly noiseEscapeMs: number
  /** Depth below utterance peak at which steady sound counts as background noise, in dB. */
  readonly noiseEscapeDb: number
  /** Maximum variance band allowed for sound to qualify as steady noise, in dB. */
  readonly noiseSteadyDb: number
  /** Hard cap on a single segmented utterance, in seconds. */
  readonly maxUtteranceSeconds: number
  /** Minimum cumulative voiced speech duration required before emitting `'end'`, in ms. */
  readonly minSpeechMs: number
  /** Number of trailing pre-roll samples prepended when `'start'` fires. */
  readonly preRollMaxSamples: number

  /** Exponentially smoothed ambient noise floor estimate in dBFS. */
  noiseDb = -60
  private voicedSamples = 0
  private speechSamples = 0
  private silentSamples = 0
  private steadySamples = 0
  private steadyLo = 0
  private steadyHi = 0
  private peakDb = -120
  private active = false
  private activeSamples = 0
  private activeChunks: Float32Array[] = []
  private preRollChunks: Float32Array[] = []
  private preRollSamples = 0
  private totalSamples = 0

  constructor(options: EnergyVadOptions = {}) {
    this.sampleRate = options.sampleRate ?? 16000
    this.marginDb = options.marginDb ?? 12
    this.minDb = options.minDb ?? -42
    this.startMs = options.startMs ?? 90
    this.hangoverMs = options.hangoverMs ?? 1000
    this.noiseEscapeMs = options.noiseEscapeMs ?? 1100
    this.noiseEscapeDb = options.noiseEscapeDb ?? 10
    this.noiseSteadyDb = options.noiseSteadyDb ?? 6
    this.maxUtteranceSeconds = options.maxUtteranceSeconds ?? 18
    this.minSpeechMs = options.minSpeechMs ?? 220
    this.preRollMaxSamples = Math.round(((options.preRollMs ?? 300) * this.sampleRate) / 1000)
  }

  /** Whether an utterance is currently open. */
  get isSpeaking(): boolean {
    return this.active
  }

  /**
   * Feed one mono PCM chunk and return any `start` or `end` boundaries detected.
   * @param samples - mono 16 kHz normalized audio chunk.
   * @returns zero or more VAD start/end boundary events.
   */
  feed(samples: Float32Array): EnergyVadEvent[] {
    if (samples.length === 0) return []
    const copy = new Float32Array(samples)
    this.totalSamples += copy.length
    const timeSeconds = this.totalSamples / this.sampleRate
    const db = rmsDbfs(copy)
    const voiced = db > Math.max(this.minDb, this.noiseDb + this.marginDb)

    if (!voiced && !this.active) {
      this.noiseDb = 0.95 * this.noiseDb + 0.05 * db
    }

    const out: EnergyVadEvent[] = []
    if (!this.active) {
      this.pushPreRoll(copy)
      if (voiced) {
        this.voicedSamples += copy.length
        this.peakDb = Math.max(this.peakDb, db)
      } else {
        this.voicedSamples = 0
        this.peakDb = -120
      }

      if (this.voicedSamples * 1000 >= this.startMs * this.sampleRate) {
        this.active = true
        this.speechSamples = this.voicedSamples
        this.silentSamples = 0
        this.steadySamples = 0
        this.activeChunks = [...this.preRollChunks]
        this.activeSamples = this.preRollSamples
        this.preRollChunks = []
        this.preRollSamples = 0
        out.push({ kind: 'start', timeSeconds })
      }
      return out
    }

    this.activeChunks.push(copy)
    this.activeSamples += copy.length
    if (voiced) {
      this.peakDb = Math.max(this.peakDb, db)
      this.speechSamples += copy.length
      this.silentSamples = 0
    } else {
      this.silentSamples += copy.length
    }
    this.trackSteadyNoise(db, voiced, copy.length)

    const escaped = this.noiseEscapeMs > 0 && this.steadySamples * 1000 >= this.noiseEscapeMs * this.sampleRate
    if (escaped) {
      this.noiseDb = Math.max(this.noiseDb, this.steadyHi)
    }

    if (
      this.silentSamples * 1000 >= this.hangoverMs * this.sampleRate
      || escaped
      || this.activeSamples / this.sampleRate >= this.maxUtteranceSeconds
    ) {
      const merged = this.closeUtterance()
      if (merged !== undefined) {
        out.push({ kind: 'end', samples: merged, timeSeconds })
      }
    }
    return out
  }

  /**
   * Flush any active utterance when closing the microphone.
   * @returns trailing `'end'` event when accumulated speech satisfies `minSpeechMs`.
   */
  flush(): EnergyVadEvent[] {
    if (!this.active) return []
    const timeSeconds = this.totalSamples / this.sampleRate
    const merged = this.closeUtterance()
    return merged === undefined ? [] : [{ kind: 'end', samples: merged, timeSeconds }]
  }

  /** Reset buffered samples while keeping the learned ambient noise floor. */
  resetBuffers(): void {
    this.active = false
    this.voicedSamples = 0
    this.speechSamples = 0
    this.silentSamples = 0
    this.steadySamples = 0
    this.peakDb = -120
    this.activeChunks = []
    this.activeSamples = 0
    this.preRollChunks = []
    this.preRollSamples = 0
  }

  private pushPreRoll(chunk: Float32Array): void {
    this.preRollChunks.push(chunk)
    this.preRollSamples += chunk.length
    while (this.preRollSamples > this.preRollMaxSamples && this.preRollChunks.length > 1) {
      const dropped = this.preRollChunks.shift()
      if (dropped !== undefined) this.preRollSamples -= dropped.length
    }
  }

  private trackSteadyNoise(db: number, voiced: boolean, samples: number): void {
    if (!voiced) return
    if (db > this.peakDb - this.noiseEscapeDb) {
      this.steadySamples = 0
      return
    }
    const lo = Math.min(this.steadyLo, db)
    const hi = Math.max(this.steadyHi, db)
    if (this.steadySamples > 0 && hi - lo <= this.noiseSteadyDb) {
      this.steadyLo = lo
      this.steadyHi = hi
      this.steadySamples += samples
    } else {
      this.steadyLo = db
      this.steadyHi = db
      this.steadySamples = samples
    }
  }

  private closeUtterance(): Float32Array | undefined {
    const hadEnoughSpeech = this.speechSamples * 1000 >= this.minSpeechMs * this.sampleRate
    const merged = hadEnoughSpeech ? concatChunks(this.activeChunks) : undefined
    this.resetBuffers()
    return merged
  }
}
