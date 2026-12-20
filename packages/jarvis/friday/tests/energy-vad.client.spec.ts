import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import { EnergyVad, downsampleTo16k, encodeWave16kMono, rmsDbfs } from '../src/client/energy-vad.ts'

function toneSamples(length: number, amplitude: number): Float32Array {
  const out = new Float32Array(length)
  for (let i = 0; i < length; i++) {
    out[i] = Math.sin((2 * Math.PI * 440 * i) / 16000) * amplitude
  }
  return out
}

describe('energy-vad', () => {
  it('computes dBFS, downsamples, and encodes canonical 16 kHz PCM16 WAV headers', () => {
    expect(rmsDbfs(new Float32Array(0))).toBe(-120)
    expect(rmsDbfs(new Float32Array(160))).toBe(-120)
    const loud = toneSamples(1600, 0.25)
    expect(rmsDbfs(loud)).toBeGreaterThan(-20)

    const down = downsampleTo16k(new Float32Array(3200), 32000)
    expect(down.length).toBe(1600)

    const wav = encodeWave16kMono(loud)
    const buf = Buffer.from(wav)
    expect(buf.toString('ascii', 0, 4)).toBe('RIFF')
    expect(buf.toString('ascii', 8, 12)).toBe('WAVE')
    expect(buf.toString('ascii', 12, 16)).toBe('fmt ')
    expect(buf.readUInt32LE(24)).toBe(16000)
    expect(buf.readUInt32LE(28)).toBe(32000)
    expect(buf.toString('ascii', 36, 40)).toBe('data')
    expect(buf.readUInt32LE(40)).toBe(loud.length * 2)
    expect(buf.length).toBe(44 + loud.length * 2)
  })

  it('emits nothing on silence and segments sustained speech cleanly on hangover silence', () => {
    const vad = new EnergyVad({ sampleRate: 16000 })
    const silenceChunk = new Float32Array(1600) // 100ms silence
    const speechChunk = toneSamples(1600, 0.3) // 100ms speech

    const events: string[] = []
    let capturedLength = 0

    for (let i = 0; i < 6; i++) {
      for (const ev of vad.feed(silenceChunk)) events.push(ev.kind)
    }
    expect(events).toEqual([])

    for (let i = 0; i < 5; i++) {
      for (const ev of vad.feed(speechChunk)) events.push(ev.kind)
    }
    expect(events).toContain('start')

    for (let i = 0; i < 12; i++) {
      for (const ev of vad.feed(silenceChunk)) {
        events.push(ev.kind)
        if (ev.kind === 'end') capturedLength = ev.samples.length
      }
    }

    expect(events).toEqual(['start', 'end'])
    expect(capturedLength).toBeGreaterThan(speechChunk.length * 5)
  })

  it('keeps brief 700ms mid-sentence pauses inside a single utterance instead of splitting fragments', () => {
    const vad = new EnergyVad({ sampleRate: 16000 })
    const silenceChunk = new Float32Array(1600) // 100ms silence
    const speechChunk = toneSamples(1600, 0.3) // 100ms speech
    const events: string[] = []

    for (let i = 0; i < 4; i++) {
      for (const ev of vad.feed(silenceChunk)) events.push(ev.kind)
    }
    for (let i = 0; i < 4; i++) {
      for (const ev of vad.feed(speechChunk)) events.push(ev.kind)
    }
    // 700ms breathing pause (< 1000ms default hangover): must NOT split utterance
    for (let i = 0; i < 7; i++) {
      for (const ev of vad.feed(silenceChunk)) events.push(ev.kind)
    }
    expect(events).toEqual(['start'])

    for (let i = 0; i < 3; i++) {
      for (const ev of vad.feed(speechChunk)) events.push(ev.kind)
    }
    for (let i = 0; i < 12; i++) {
      for (const ev of vad.feed(silenceChunk)) events.push(ev.kind)
    }
    expect(events).toEqual(['start', 'end'])
  })

  it('drops brief clicks shorter than minSpeechMs', () => {
    const vad = new EnergyVad({ sampleRate: 16000, minSpeechMs: 220 })
    const silenceChunk = new Float32Array(1600) // 100ms
    const popChunk = toneSamples(1600, 0.3) // 100ms total < 220ms

    const emitted: string[] = []
    for (const ev of vad.feed(silenceChunk)) emitted.push(ev.kind)
    for (const ev of vad.feed(popChunk)) emitted.push(ev.kind)
    for (let i = 0; i < 12; i++) {
      for (const ev of vad.feed(silenceChunk)) emitted.push(ev.kind)
    }
    expect(emitted).toEqual(['start'])
  })

  it('splits two spoken clauses separated by 800ms silence under the 750ms default hangover', () => {
    const vad = new EnergyVad({ sampleRate: 16000 })
    const silenceChunk = new Float32Array(1600) // 100ms silence
    const speechChunk = toneSamples(1600, 0.3) // 100ms speech
    const events: string[] = []

    for (let i = 0; i < 3; i++) {
      for (const ev of vad.feed(silenceChunk)) events.push(ev.kind)
    }
    for (let i = 0; i < 4; i++) {
      for (const ev of vad.feed(speechChunk)) events.push(ev.kind)
    }
    // 800ms gap between speaking to GPT and addressing Friday -> splits first utterance
    for (let i = 0; i < 8; i++) {
      for (const ev of vad.feed(silenceChunk)) events.push(ev.kind)
    }
    for (let i = 0; i < 4; i++) {
      for (const ev of vad.feed(speechChunk)) events.push(ev.kind)
    }
    for (let i = 0; i < 9; i++) {
      for (const ev of vad.feed(silenceChunk)) events.push(ev.kind)
    }
    expect(events).toEqual(['start', 'end', 'start', 'end'])
  })
})
