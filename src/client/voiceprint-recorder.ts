export interface ArkmeVoiceprintRecording {
  wav: Uint8Array
  durationMs: number
}

export interface ArkmeVoiceprintRecorder {
  start(): Promise<void>
  stop(): Promise<ArkmeVoiceprintRecording>
  cancel(): Promise<void>
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let index = 0; index < text.length; index += 1) view.setUint8(offset + index, text.charCodeAt(index))
}

export function encodeMonoPcm16Wav(chunks: readonly Float32Array[], sampleRate: number): Uint8Array {
  if (!Number.isSafeInteger(sampleRate) || sampleRate < 8_000 || sampleRate > 192_000) {
    throw new TypeError('录音采样率无效')
  }
  const sampleCount = chunks.reduce((total, chunk) => total + chunk.length, 0)
  const buffer = new ArrayBuffer(44 + sampleCount * 2)
  const view = new DataView(buffer)
  writeAscii(view, 0, 'RIFF')
  view.setUint32(4, 36 + sampleCount * 2, true)
  writeAscii(view, 8, 'WAVE')
  writeAscii(view, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeAscii(view, 36, 'data')
  view.setUint32(40, sampleCount * 2, true)
  let offset = 44
  for (const chunk of chunks) {
    for (const raw of chunk) {
      const sample = Math.max(-1, Math.min(1, raw))
      view.setInt16(offset, sample < 0 ? Math.round(sample * 32768) : Math.round(sample * 32767), true)
      offset += 2
    }
  }
  return new Uint8Array(buffer)
}

export class BrowserPcmVoiceprintRecorder implements ArkmeVoiceprintRecorder {
  private stream: MediaStream | undefined
  private context: AudioContext | undefined
  private source: MediaStreamAudioSourceNode | undefined
  private processor: ScriptProcessorNode | undefined
  private chunks: Float32Array[] = []
  private sampleCount = 0
  private starting = false
  private startGeneration = 0

  async start(): Promise<void> {
    if (this.context !== undefined || this.starting) throw new Error('声纹录音已经开始')
    if (typeof navigator === 'undefined' || navigator.mediaDevices?.getUserMedia === undefined
      || typeof window === 'undefined' || window.AudioContext === undefined) {
      throw new Error('当前浏览器不支持麦克风录音')
    }
    const generation = ++this.startGeneration
    this.starting = true
    let localStream: MediaStream | undefined
    let localContext: AudioContext | undefined
    let localSource: MediaStreamAudioSourceNode | undefined
    let localProcessor: ScriptProcessorNode | undefined
    try {
      localStream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 }, video: false })
      if (generation !== this.startGeneration) {
        for (const track of localStream.getTracks()) track.stop()
        return
      }
      localContext = new window.AudioContext({ sampleRate: 48_000 })
      localSource = localContext.createMediaStreamSource(localStream)
      localProcessor = localContext.createScriptProcessor(4096, 1, 1)
      const processor = localProcessor
      this.chunks = []
      this.sampleCount = 0
      processor.onaudioprocess = event => {
        if (this.processor !== processor) return
        const input = event.inputBuffer.getChannelData(0)
        const copy = new Float32Array(input)
        this.chunks.push(copy)
        this.sampleCount += copy.length
      }
      localSource.connect(processor)
      processor.connect(localContext.destination)
      this.stream = localStream
      this.context = localContext
      this.source = localSource
      this.processor = processor
      await localContext.resume()
      if (generation !== this.startGeneration) {
        if (this.context === localContext) {
          await this.releaseLocal(localStream, localContext, localSource, localProcessor)
        }
      }
    } catch (error) {
      if (this.context === localContext || (this.context === undefined && generation === this.startGeneration)) {
        await this.releaseLocal(localStream, localContext, localSource, localProcessor).catch(() => undefined)
      }
      if (generation !== this.startGeneration) {
        return
      }
      this.chunks = []
      this.sampleCount = 0
      throw error
    } finally {
      if (this.startGeneration === generation) this.starting = false
    }
  }

  async stop(): Promise<ArkmeVoiceprintRecording> {
    this.startGeneration += 1
    this.starting = false
    const context = this.context
    if (context === undefined) throw new Error('声纹录音尚未开始')
    const sampleRate = context.sampleRate
    const durationMs = Math.round(this.sampleCount * 1000 / sampleRate)
    const wav = encodeMonoPcm16Wav(this.chunks, sampleRate)
    await this.release()
    return { wav, durationMs }
  }

  async cancel(): Promise<void> {
    this.startGeneration += 1
    this.starting = false
    this.chunks = []
    this.sampleCount = 0
    await this.release()
  }

  private async releaseLocal(
    stream: MediaStream | undefined,
    context: AudioContext | undefined,
    source?: MediaStreamAudioSourceNode,
    processor?: ScriptProcessorNode,
  ): Promise<void> {
    if (processor !== undefined) {
      processor.onaudioprocess = null
      processor.disconnect()
    }
    source?.disconnect()
    for (const track of stream?.getTracks() ?? []) track.stop()
    if (context !== undefined && context.state !== 'closed') await context.close()
    // Also clear instance fields only if they still point to this cancelled generation's handles.
    if (this.context === context && context !== undefined) {
      this.stream = undefined
      this.context = undefined
      this.source = undefined
      this.processor = undefined
    }
  }

  private async release(): Promise<void> {
    const processor = this.processor
    const source = this.source
    const stream = this.stream
    const context = this.context
    this.stream = undefined
    this.context = undefined
    this.source = undefined
    this.processor = undefined
    if (processor !== undefined) {
      processor.onaudioprocess = null
      processor.disconnect()
    }
    source?.disconnect()
    for (const track of stream?.getTracks() ?? []) track.stop()
    if (context !== undefined && context.state !== 'closed') await context.close()
  }
}
