/** Continuous browser microphone capture with hardware AEC/NS and EnergyVAD utterance segmentation. */

import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import { EnergyVad, bytesToBase64, downsampleTo16k, encodeWave16kMono, rmsDbfs } from './energy-vad.ts'

/** Live microphone status reported by {@link VadListener}. */
export type MicState = 'off' | 'starting' | 'listening' | 'speaking' | 'muted' | 'error'

/** Categorized capture failure mapped to localized UI notices. */
export type MicErrorKind = 'unavailable' | 'permission' | 'interrupted' | 'deviceMissing'

/** Reactive snapshot exposed by {@link VadListener} to React UI components. */
export interface MicSnapshot {
  readonly state: MicState
  readonly level: number
  readonly muted: boolean
  readonly deviceId: string
  readonly label?: string | undefined
  readonly errorKind?: MicErrorKind | undefined
}

const PROCESSOR_NAME = 'urjarvis-vad-capture'
const WORKLET_SOURCE = `
class UrjarvisVadCaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (channel && channel.length > 0) {
      this.port.postMessage(new Float32Array(channel))
    }
    return true
  }
}
registerProcessor('${PROCESSOR_NAME}', UrjarvisVadCaptureProcessor)
`

/**
 * Owns one continuous `getUserMedia` stream with Chromium echo cancellation (`echoCancellation: true`),
 * resamples PCM chunks to 16 kHz, detects spoken utterances via {@link EnergyVad}, and invokes `onUtterance`
 * with canonical base64 WAV audio while emitting zero traffic during silence.
 */
export class VadListener implements ObservableSnapshot<MicSnapshot> {
  private snapshot: MicSnapshot = { state: 'off', level: 0, muted: false, deviceId: '' }
  private readonly listeners = new Set<() => void>()
  private readonly vad = new EnergyVad()
  private stream: MediaStream | undefined
  private context: AudioContext | undefined
  private sourceNode: MediaStreamAudioSourceNode | undefined
  private workletNode: AudioWorkletNode | undefined
  private silentGain: GainNode | undefined
  private workletUrl: string | undefined
  private generation = 0
  private utteranceEpoch = 0
  private pendingTail: Promise<void> = Promise.resolve()

  constructor(private readonly onUtterance: (audioBase64: string) => Promise<void>) {}

  /**
   * Read the current continuous microphone snapshot.
   * @returns live mic state, input level, mute flag, and selected device id.
   */
  getSnapshot(): MicSnapshot {
    return this.snapshot
  }

  /**
   * Subscribe to microphone state and level updates.
   * @param listener - state invalidation callback.
   * @returns unsubscribe callback.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private publish(next: Partial<MicSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...next }
    for (const listener of this.listeners) listener()
  }

  /**
   * Switch the preferred browser microphone device id (`''` means system default).
   * @param deviceId - `MediaDeviceInfo.deviceId` value or `''` for default.
   * @returns settles once any active capture stream finishes restarting on the selected device.
   */
  async selectDevice(deviceId: string): Promise<void> {
    if (this.snapshot.deviceId === deviceId) return
    const wasRunning = this.snapshot.state !== 'off' && this.snapshot.state !== 'error'
    this.publish({ deviceId })
    if (wasRunning) {
      await this.stop()
      await this.start()
    }
  }

  /**
   * Pause or resume utterance capture without ending the companion session.
   * @param muted - `true` to discard mic audio while keeping the companion dock active.
   */
  setMuted(muted: boolean): void {
    if (this.snapshot.muted === muted) return
    this.utteranceEpoch += 1
    this.vad.resetBuffers()
    if (this.snapshot.state === 'off' || this.snapshot.state === 'error' || this.snapshot.state === 'starting') {
      this.publish({ muted })
      return
    }
    this.publish({ muted, level: 0, state: muted ? 'muted' : 'listening' })
  }

  /** Acquire the microphone and begin continuous VAD listening. */
  async start(): Promise<void> {
    if (this.stream !== undefined) return
    const run = ++this.generation
    const devices = (navigator as Partial<Navigator>).mediaDevices
    if (!devices || typeof AudioContext === 'undefined') {
      this.publish({ state: 'error', level: 0, errorKind: 'unavailable' })
      return
    }

    this.publish({ state: 'starting', level: 0, errorKind: undefined })
    let stream: MediaStream
    try {
      stream = await devices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          ...this.snapshot.deviceId === '' ? {} : { deviceId: { exact: this.snapshot.deviceId } },
        },
        video: false,
      })
    } catch (error) {
      if (run !== this.generation) return
      const kind: MicErrorKind = error instanceof DOMException && error.name === 'NotAllowedError'
        ? 'permission'
        : error instanceof DOMException && (error.name === 'NotFoundError' || error.name === 'OverconstrainedError')
          ? 'deviceMissing'
          : 'unavailable'
      this.publish({ state: 'error', level: 0, errorKind: kind })
      return
    }

    if (run !== this.generation) {
      for (const track of stream.getTracks()) track.stop()
      return
    }

    this.stream = stream
    const track = stream.getAudioTracks()[0]
    if (track !== undefined) {
      track.addEventListener('ended', () => {
        if (run !== this.generation) return
        void this.teardownAudio().then(() => {
          this.publish({ state: 'error', level: 0, errorKind: 'interrupted' })
        })
      }, { once: true })
    }

    try {
      const context = new AudioContext()
      this.context = context
      const source = context.createMediaStreamSource(stream)
      this.sourceNode = source
      const silentGain = context.createGain()
      silentGain.gain.value = 0
      this.silentGain = silentGain
      silentGain.connect(context.destination)

      const sampleRate = context.sampleRate
      if (typeof AudioWorkletNode === 'undefined') {
        throw new Error('AudioWorkletNode unavailable')
      }
      const blob = new Blob([WORKLET_SOURCE], { type: 'application/javascript' })
      const url = URL.createObjectURL(blob)
      this.workletUrl = url
      await context.audioWorklet.addModule(url)
      if (run !== this.generation) {
        await this.teardownAudio()
        return
      }
      const worklet = new AudioWorkletNode(context, PROCESSOR_NAME)
      this.workletNode = worklet
      worklet.port.onmessage = (event: MessageEvent<Float32Array>) => {
        if (event.data instanceof Float32Array) {
          this.handlePcmFrame(event.data, sampleRate)
        }
      }
      source.connect(worklet)
      worklet.connect(silentGain)

      if (context.state === 'suspended') {
        await context.resume()
      }
      this.publish({
        state: this.snapshot.muted ? 'muted' : 'listening',
        level: 0,
        errorKind: undefined,
        ...track?.label ? { label: track.label } : {},
      })
    } catch (error) {
      void error
      await this.teardownAudio()
      if (run === this.generation) {
        this.publish({ state: 'error', level: 0, errorKind: 'unavailable' })
      }
    }
  }

  /** Stop microphone capture and release all Web Audio resources. */
  async stop(): Promise<void> {
    this.generation += 1
    this.utteranceEpoch += 1
    await this.teardownAudio()
    this.vad.resetBuffers()
    this.publish({ state: 'off', level: 0, errorKind: undefined })
  }

  private handlePcmFrame(input: Float32Array, inputRate: number): void {
    if (this.snapshot.muted) return
    const pcm16k = downsampleTo16k(input, inputRate)
    if (pcm16k.length === 0) return

    const db = rmsDbfs(pcm16k)
    const normalizedLevel = Math.max(0, Math.min(1, (db + 60) / 45))
    const events = this.vad.feed(pcm16k)

    for (const ev of events) {
      if (ev.kind === 'end') {
        const wav = encodeWave16kMono(ev.samples)
        const base64 = bytesToBase64(wav)
        this.enqueueUtterance(base64)
      }
    }

    const nextState: MicState = this.vad.isSpeaking ? 'speaking' : 'listening'

    if (nextState !== this.snapshot.state || Math.abs(normalizedLevel - this.snapshot.level) >= 0.04) {
      this.publish({ state: nextState, level: normalizedLevel })
    }
  }

  private enqueueUtterance(audioBase64: string): void {
    const epoch = this.utteranceEpoch
    this.pendingTail = this.pendingTail.then(async () => {
      if (epoch !== this.utteranceEpoch) return
      try {
        await this.onUtterance(audioBase64)
      } catch (error) {
        // Keep the continuous microphone active if one upload or transcription fails.
        void error
      }
    })
  }

  private async teardownAudio(): Promise<void> {
    this.workletNode?.port.close()
    this.workletNode?.disconnect()
    this.workletNode = undefined
    this.sourceNode?.disconnect()
    this.sourceNode = undefined
    this.silentGain?.disconnect()
    this.silentGain = undefined
    if (this.workletUrl !== undefined) {
      URL.revokeObjectURL(this.workletUrl)
      this.workletUrl = undefined
    }
    if (this.stream !== undefined) {
      for (const track of this.stream.getTracks()) track.stop()
      this.stream = undefined
    }
    const context = this.context
    this.context = undefined
    if (context !== undefined && context.state !== 'closed') {
      try {
        await context.close()
      } catch (error) {
        // Ignore already-closed AudioContext errors on page teardown.
        void error
      }
    }
  }
}
