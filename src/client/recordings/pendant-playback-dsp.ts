// PARITY_SPEC: docs/feature-parity/pendant-playback-loudness.md (跨端对齐必读：吊坠回放自然均衡档参数、origin_kind 白名单与 Web Audio 降级护栏)
export {
  parseOptionalRecordingOriginKind,
  requiresPendantPlaybackLoudnessBoost,
  type ArkmeRecordingOriginKind,
} from '../../recording-origin-shared.js'

/**
 * Natural-balanced playback loudness profile.
 * Matches `PendantPlaybackLoudnessProfile.naturalBalanced` in `jotmo-frontend-ios` bit-for-bit.
 */
export interface PendantPlaybackLoudnessProfile {
  readonly highpassCutoffHz: number
  readonly frameMillis: number
  readonly targetDBFS: number
  readonly maxGainDB: number
  readonly noiseCapDBFS: number
  readonly noiseMarginDB: number
  readonly absoluteFloorDBFS: number
  readonly ceilingDBFS: number
  readonly kneeRatio: number
  readonly limiterReleaseMillis: number
  readonly initialGainDB: number
}

export const PENDANT_PLAYBACK_NATURAL_BALANCED: PendantPlaybackLoudnessProfile = Object.freeze({
  highpassCutoffHz: 85.0,
  frameMillis: 10.0,
  targetDBFS: -19.0,
  maxGainDB: 26.0,
  noiseCapDBFS: -34.0,
  noiseMarginDB: 5.0,
  absoluteFloorDBFS: -62.0,
  ceilingDBFS: -2.0,
  kneeRatio: 0.75,
  limiterReleaseMillis: 80.0,
  initialGainDB: 18.0,
})

export const PENDANT_PLAYBACK_WORKLET_PROCESSOR_NAME = 'arkme-pendant-playback-loudness-v1'
export const PENDANT_PLAYBACK_STARTUP_NOISE_FRAMES = 8
/** Frames <= -90 dBFS (mean-square <= 1e-9) represent digital silence / paused streams / digital gaps. */
export const PENDANT_PLAYBACK_DIGITAL_SILENCE_MS_THRESHOLD = 1e-9

/**
 * Sample-rate-adaptive, allocation-free streaming voice loudness enhancer.
 *
 * Signal chain:
 *   1. Per-channel 2nd-order Butterworth high-pass filter (85 Hz) to reject chest/clothing rumble.
 *   2. 10 ms frame-based noise-floor-tracking speech AGC (linked across channels) with noise ceiling cap.
 *   3. 0 ms instant-attack / 80 ms smooth-release soft-knee peak limiter (-2.0 dBFS ceiling).
 */
export class PendantPlaybackDsp {
  readonly sampleRate: number
  readonly channelCount: number
  readonly profile: PendantPlaybackLoudnessProfile

  private readonly b0: number
  private readonly b1: number
  private readonly b2: number
  private readonly a1: number
  private readonly a2: number

  private readonly frameSamples: number
  private readonly ceilingLin: number
  private readonly kneeStart: number
  private readonly kneeSpan: number
  private readonly limiterReleaseCoeff: number
  private readonly gainSmoothCoeff: number

  private readonly z1: Float64Array
  private readonly z2: Float64Array
  private readonly hpScratch: Float64Array

  private noiseDB = -62.0
  private currentGainDB = 14.0
  private speechRMSDB = -33.0
  private currentGainLin = 1.0
  private targetGainLin = 1.0
  private limiterEnv = 1.0

  private frameSumSquares = 0.0
  private frameCount = 0
  private startupNoiseFramesRemaining = 0

  constructor(
    sampleRate: number,
    channelCount = 1,
    profile: PendantPlaybackLoudnessProfile = PENDANT_PLAYBACK_NATURAL_BALANCED,
  ) {
    const safeRate = Number.isFinite(sampleRate) && sampleRate >= 8000 ? sampleRate : 16000
    const safeChannels = Math.max(1, Math.min(16, Math.trunc(channelCount) || 1))
    this.sampleRate = safeRate
    this.channelCount = safeChannels
    this.profile = profile

    const cutoff = Math.min(profile.highpassCutoffHz, safeRate * 0.4)
    const w0 = (2.0 * Math.PI * cutoff) / safeRate
    const cosW0 = Math.cos(w0)
    const sinW0 = Math.sin(w0)
    const alpha = sinW0 / Math.SQRT2
    const a0 = 1.0 + alpha
    this.b0 = ((1.0 + cosW0) * 0.5) / a0
    this.b1 = -(1.0 + cosW0) / a0
    this.b2 = ((1.0 + cosW0) * 0.5) / a0
    this.a1 = (-2.0 * cosW0) / a0
    this.a2 = (1.0 - alpha) / a0

    const frameLen = Math.max(1, Math.round((safeRate * profile.frameMillis) / 1000.0))
    this.frameSamples = frameLen
    this.ceilingLin = Math.pow(10.0, profile.ceilingDBFS / 20.0)
    this.kneeStart = this.ceilingLin * profile.kneeRatio
    this.kneeSpan = Math.max(1e-6, this.ceilingLin - this.kneeStart)
    const releaseSamples = Math.max(1.0, (safeRate * profile.limiterReleaseMillis) / 1000.0)
    this.limiterReleaseCoeff = Math.exp(-1.0 / releaseSamples)
    this.gainSmoothCoeff = Math.exp(-1.0 / frameLen)

    this.z1 = new Float64Array(safeChannels)
    this.z2 = new Float64Array(safeChannels)
    this.hpScratch = new Float64Array(safeChannels)

    this.reset()
  }

  /**
   * Resets filter memory, noise-floor tracker, AGC gain and limiter state (e.g., on seek).
   * Automatically anchors the initial noise floor from the first 8 non-silent 10 ms frames (80 ms),
   * matching Swift `PendantPlaybackLoudnessEnhancer.reset()` bit-for-bit.
   */
  reset(): void {
    this.z1.fill(0.0)
    this.z2.fill(0.0)
    this.hpScratch.fill(0.0)
    this.noiseDB = -62.0
    this.startupNoiseFramesRemaining = PENDANT_PLAYBACK_STARTUP_NOISE_FRAMES
    this.currentGainDB = Math.min(12.0, this.profile.initialGainDB, this.profile.maxGainDB)
    this.speechRMSDB = this.profile.targetDBFS - this.currentGainDB
    const initialLin = Math.pow(10.0, this.currentGainDB / 20.0)
    this.currentGainLin = initialLin
    this.targetGainLin = initialLin
    this.limiterEnv = 1.0
    this.frameSumSquares = 0.0
    this.frameCount = 0
  }

  /** Processes non-interleaved channel arrays (input -> output; supports in-place when input === output). */
  processChannels(inputs: readonly Float32Array[], outputs: readonly Float32Array[]): void {
    const outCount = outputs.length
    if (outCount === 0) return
    const frames = outputs[0]!.length
    if (frames === 0) return
    const activeChannels = Math.min(inputs.length, this.channelCount)
    if (activeChannels === 0) {
      for (let ch = 0; ch < outCount; ch++) outputs[ch]!.fill(0)
      return
    }
    const invChannels = 1.0 / activeChannels
    for (let i = 0; i < frames; i++) {
      let sumSq = 0.0
      for (let ch = 0; ch < activeChannels; ch++) {
        const raw = inputs[ch]![i]!
        const x = Number.isFinite(raw) ? raw : 0.0
        const y = this.b0 * x + this.z1[ch]!
        this.z1[ch] = this.b1 * x - this.a1 * y + this.z2[ch]!
        this.z2[ch] = this.b2 * x - this.a2 * y
        this.hpScratch[ch] = y
        sumSq += y * y
      }
      const sampleMeanSq = sumSq * invChannels
      if (this.frameCount > 0 || sampleMeanSq > PENDANT_PLAYBACK_DIGITAL_SILENCE_MS_THRESHOLD) {
        this.frameSumSquares += sampleMeanSq
        this.frameCount += 1
        if (this.frameCount >= this.frameSamples) {
          this.updateFrameGain(this.frameSumSquares / this.frameCount)
          this.frameSumSquares = 0.0
          this.frameCount = 0
        }
      }
      this.currentGainLin = this.gainSmoothCoeff * this.currentGainLin + (1.0 - this.gainSmoothCoeff) * this.targetGainLin

      let maxAbs = 0.0
      for (let ch = 0; ch < activeChannels; ch++) {
        const amplified = this.hpScratch[ch]! * this.currentGainLin
        this.hpScratch[ch] = amplified
        const absVal = Math.abs(amplified)
        if (absVal > maxAbs) maxAbs = absVal
      }
      const limGain = this.stepLimiter(maxAbs)
      for (let ch = 0; ch < outCount; ch++) {
        if (ch < activeChannels) {
          outputs[ch]![i] = this.softClip(this.hpScratch[ch]! * limGain)
        } else if (activeChannels === 1) {
          // Mirror mono pendant audio to stereo output channels instead of playing left-ear only.
          outputs[ch]![i] = outputs[0]![i]!
        } else {
          outputs[ch]![i] = 0.0
        }
      }
    }
  }

  private updateFrameGain(meanSquare: number): void {
    if (meanSquare <= PENDANT_PLAYBACK_DIGITAL_SILENCE_MS_THRESHOLD) {
      return
    }
    const frameDB = 10.0 * Math.log10(meanSquare + 1e-12)
    if (this.startupNoiseFramesRemaining > 0) {
      if (this.startupNoiseFramesRemaining === PENDANT_PLAYBACK_STARTUP_NOISE_FRAMES) {
        this.noiseDB = Math.max(-75.0, Math.min(-32.0, frameDB))
      } else if (frameDB < this.noiseDB) {
        this.noiseDB = Math.max(-75.0, Math.min(-32.0, frameDB))
      } else {
        this.noiseDB = 0.996 * this.noiseDB + 0.004 * frameDB
      }
      this.startupNoiseFramesRemaining -= 1
    } else if (frameDB < this.noiseDB) {
      this.noiseDB = 0.85 * this.noiseDB + 0.15 * frameDB
    } else {
      this.noiseDB = 0.996 * this.noiseDB + 0.004 * frameDB
    }
    this.noiseDB = Math.max(-75.0, Math.min(-32.0, this.noiseDB))

    const isSpeech = frameDB > this.profile.absoluteFloorDBFS && frameDB > this.noiseDB + this.profile.noiseMarginDB
    const noiseCapGain = Math.max(8.0, this.profile.noiseCapDBFS - this.noiseDB)
    let desiredGainDB: number
    if (isSpeech) {
      if (frameDB > this.speechRMSDB) {
        this.speechRMSDB = 0.72 * this.speechRMSDB + 0.28 * frameDB
      } else {
        this.speechRMSDB = 0.93 * this.speechRMSDB + 0.07 * frameDB
      }
      desiredGainDB = Math.max(
        0.0,
        Math.min(this.profile.maxGainDB, Math.min(this.profile.targetDBFS - this.speechRMSDB, noiseCapGain)),
      )
    } else {
      const safeIdle = Math.max(0.0, Math.min(this.currentGainDB, noiseCapGain))
      desiredGainDB = 0.985 * this.currentGainDB + 0.015 * safeIdle
    }

    if (desiredGainDB < this.currentGainDB) {
      this.currentGainDB = 0.65 * this.currentGainDB + 0.35 * desiredGainDB
    } else {
      this.currentGainDB = 0.88 * this.currentGainDB + 0.12 * desiredGainDB
    }
    this.targetGainLin = Math.pow(10.0, this.currentGainDB / 20.0)
  }

  private stepLimiter(peakAbs: number): number {
    const required = peakAbs > this.ceilingLin ? this.ceilingLin / peakAbs : 1.0
    if (required < this.limiterEnv) {
      this.limiterEnv = required
    } else {
      this.limiterEnv = this.limiterReleaseCoeff * this.limiterEnv + (1.0 - this.limiterReleaseCoeff) * required
    }
    return this.limiterEnv
  }

  private softClip(value: number): number {
    const absVal = Math.abs(value)
    if (absVal <= this.kneeStart) return value
    const sign = value >= 0.0 ? 1.0 : -1.0
    const excess = (absVal - this.kneeStart) / this.kneeSpan
    const shaped = sign * (this.kneeStart + this.kneeSpan * Math.tanh(excess))
    return Math.max(-this.ceilingLin, Math.min(this.ceilingLin, shaped))
  }
}

/**
 * Self-contained AudioWorkletProcessor script executing the exact same Natural Balanced DSP
 * on the browser/Electron audio rendering thread with zero per-quantum heap allocations.
 */
export const pendantPlaybackWorkletSource = `
class ArkmePendantPlaybackLoudnessProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const p = (options && options.processorOptions && options.processorOptions.profile) || {};
    this.highpassCutoffHz = typeof p.highpassCutoffHz === 'number' ? p.highpassCutoffHz : ${PENDANT_PLAYBACK_NATURAL_BALANCED.highpassCutoffHz};
    this.frameMillis = typeof p.frameMillis === 'number' ? p.frameMillis : ${PENDANT_PLAYBACK_NATURAL_BALANCED.frameMillis};
    this.targetDBFS = typeof p.targetDBFS === 'number' ? p.targetDBFS : ${PENDANT_PLAYBACK_NATURAL_BALANCED.targetDBFS};
    this.maxGainDB = typeof p.maxGainDB === 'number' ? p.maxGainDB : ${PENDANT_PLAYBACK_NATURAL_BALANCED.maxGainDB};
    this.noiseCapDBFS = typeof p.noiseCapDBFS === 'number' ? p.noiseCapDBFS : ${PENDANT_PLAYBACK_NATURAL_BALANCED.noiseCapDBFS};
    this.noiseMarginDB = typeof p.noiseMarginDB === 'number' ? p.noiseMarginDB : ${PENDANT_PLAYBACK_NATURAL_BALANCED.noiseMarginDB};
    this.absoluteFloorDBFS = typeof p.absoluteFloorDBFS === 'number' ? p.absoluteFloorDBFS : ${PENDANT_PLAYBACK_NATURAL_BALANCED.absoluteFloorDBFS};
    this.ceilingDBFS = typeof p.ceilingDBFS === 'number' ? p.ceilingDBFS : ${PENDANT_PLAYBACK_NATURAL_BALANCED.ceilingDBFS};
    this.kneeRatio = typeof p.kneeRatio === 'number' ? p.kneeRatio : ${PENDANT_PLAYBACK_NATURAL_BALANCED.kneeRatio};
    this.limiterReleaseMillis = typeof p.limiterReleaseMillis === 'number' ? p.limiterReleaseMillis : ${PENDANT_PLAYBACK_NATURAL_BALANCED.limiterReleaseMillis};
    this.initialGainDB = typeof p.initialGainDB === 'number' ? p.initialGainDB : ${PENDANT_PLAYBACK_NATURAL_BALANCED.initialGainDB};

    const safeRate = Number.isFinite(sampleRate) && sampleRate >= 8000 ? sampleRate : 16000;
    const cutoff = Math.min(this.highpassCutoffHz, safeRate * 0.4);
    const w0 = (2.0 * Math.PI * cutoff) / safeRate;
    const cosW0 = Math.cos(w0);
    const sinW0 = Math.sin(w0);
    const alpha = sinW0 / Math.SQRT2;
    const a0 = 1.0 + alpha;
    this.b0 = ((1.0 + cosW0) * 0.5) / a0;
    this.b1 = -(1.0 + cosW0) / a0;
    this.b2 = ((1.0 + cosW0) * 0.5) / a0;
    this.a1 = (-2.0 * cosW0) / a0;
    this.a2 = (1.0 - alpha) / a0;

    const frameLen = Math.max(1, Math.round((safeRate * this.frameMillis) / 1000.0));
    this.frameSamples = frameLen;
    this.ceilingLin = Math.pow(10.0, this.ceilingDBFS / 20.0);
    this.kneeStart = this.ceilingLin * this.kneeRatio;
    this.kneeSpan = Math.max(1e-6, this.ceilingLin - this.kneeStart);
    const releaseSamples = Math.max(1.0, (safeRate * this.limiterReleaseMillis) / 1000.0);
    this.limiterReleaseCoeff = Math.exp(-1.0 / releaseSamples);
    this.gainSmoothCoeff = Math.exp(-1.0 / frameLen);

    this.maxChannels = 16;
    this.z1 = new Float64Array(this.maxChannels);
    this.z2 = new Float64Array(this.maxChannels);
    this.hpScratch = new Float64Array(this.maxChannels);

    this.startupNoiseFrameCount = ${PENDANT_PLAYBACK_STARTUP_NOISE_FRAMES};
    this.digitalSilenceThreshold = ${PENDANT_PLAYBACK_DIGITAL_SILENCE_MS_THRESHOLD};
    this.disposed = false;

    this.resetState();
    this.port.onmessage = (event) => {
      if (!event || !event.data) return;
      if (event.data.type === 'reset') {
        this.resetState();
      } else if (event.data.type === 'dispose') {
        this.disposed = true;
      }
    };
  }

  resetState() {
    this.z1.fill(0.0);
    this.z2.fill(0.0);
    this.hpScratch.fill(0.0);
    this.noiseDB = -62.0;
    this.startupNoiseFramesRemaining = this.startupNoiseFrameCount;
    this.currentGainDB = Math.min(12.0, this.initialGainDB, this.maxGainDB);
    this.speechRMSDB = this.targetDBFS - this.currentGainDB;
    const initialLin = Math.pow(10.0, this.currentGainDB / 20.0);
    this.currentGainLin = initialLin;
    this.targetGainLin = initialLin;
    this.limiterEnv = 1.0;
    this.frameSumSquares = 0.0;
    this.frameCount = 0;
  }

  updateFrameGain(meanSquare) {
    if (meanSquare <= this.digitalSilenceThreshold) {
      return;
    }
    const frameDB = 10.0 * Math.log10(meanSquare + 1e-12);
    if (this.startupNoiseFramesRemaining > 0) {
      if (this.startupNoiseFramesRemaining === this.startupNoiseFrameCount) {
        this.noiseDB = Math.max(-75.0, Math.min(-32.0, frameDB));
      } else if (frameDB < this.noiseDB) {
        this.noiseDB = Math.max(-75.0, Math.min(-32.0, frameDB));
      } else {
        this.noiseDB = 0.996 * this.noiseDB + 0.004 * frameDB;
      }
      this.startupNoiseFramesRemaining -= 1;
    } else if (frameDB < this.noiseDB) {
      this.noiseDB = 0.85 * this.noiseDB + 0.15 * frameDB;
    } else {
      this.noiseDB = 0.996 * this.noiseDB + 0.004 * frameDB;
    }
    this.noiseDB = Math.max(-75.0, Math.min(-32.0, this.noiseDB));

    const isSpeech = frameDB > this.absoluteFloorDBFS && frameDB > this.noiseDB + this.noiseMarginDB;
    const noiseCapGain = Math.max(8.0, this.noiseCapDBFS - this.noiseDB);
    let desiredGainDB;
    if (isSpeech) {
      if (frameDB > this.speechRMSDB) {
        this.speechRMSDB = 0.72 * this.speechRMSDB + 0.28 * frameDB;
      } else {
        this.speechRMSDB = 0.93 * this.speechRMSDB + 0.07 * frameDB;
      }
      desiredGainDB = Math.max(0.0, Math.min(this.maxGainDB, Math.min(this.targetDBFS - this.speechRMSDB, noiseCapGain)));
    } else {
      const safeIdle = Math.max(0.0, Math.min(this.currentGainDB, noiseCapGain));
      desiredGainDB = 0.985 * this.currentGainDB + 0.015 * safeIdle;
    }

    if (desiredGainDB < this.currentGainDB) {
      this.currentGainDB = 0.65 * this.currentGainDB + 0.35 * desiredGainDB;
    } else {
      this.currentGainDB = 0.88 * this.currentGainDB + 0.12 * desiredGainDB;
    }
    this.targetGainLin = Math.pow(10.0, this.currentGainDB / 20.0);
  }

  process(inputs, outputs) {
    if (this.disposed) return false;
    const input = inputs[0];
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const outCount = output.length;
    const frames = output[0].length;
    if (!input || input.length === 0) {
      for (let ch = 0; ch < outCount; ch++) output[ch].fill(0);
      return true;
    }
    const activeChannels = Math.min(input.length, this.maxChannels);
    const invChannels = 1.0 / activeChannels;
    for (let i = 0; i < frames; i++) {
      let sumSq = 0.0;
      for (let ch = 0; ch < activeChannels; ch++) {
        const raw = input[ch][i];
        const x = Number.isFinite(raw) ? raw : 0.0;
        const y = this.b0 * x + this.z1[ch];
        this.z1[ch] = this.b1 * x - this.a1 * y + this.z2[ch];
        this.z2[ch] = this.b2 * x - this.a2 * y;
        this.hpScratch[ch] = y;
        sumSq += y * y;
      }
      const sampleMeanSq = sumSq * invChannels;
      if (this.frameCount > 0 || sampleMeanSq > this.digitalSilenceThreshold) {
        this.frameSumSquares += sampleMeanSq;
        this.frameCount += 1;
        if (this.frameCount >= this.frameSamples) {
          this.updateFrameGain(this.frameSumSquares / this.frameCount);
          this.frameSumSquares = 0.0;
          this.frameCount = 0;
        }
      }
      this.currentGainLin = this.gainSmoothCoeff * this.currentGainLin + (1.0 - this.gainSmoothCoeff) * this.targetGainLin;

      let maxAbs = 0.0;
      for (let ch = 0; ch < activeChannels; ch++) {
        const amplified = this.hpScratch[ch] * this.currentGainLin;
        this.hpScratch[ch] = amplified;
        const a = Math.abs(amplified);
        if (a > maxAbs) maxAbs = a;
      }
      const required = maxAbs > this.ceilingLin ? this.ceilingLin / maxAbs : 1.0;
      if (required < this.limiterEnv) {
        this.limiterEnv = required;
      } else {
        this.limiterEnv = this.limiterReleaseCoeff * this.limiterEnv + (1.0 - this.limiterReleaseCoeff) * required;
      }
      for (let ch = 0; ch < outCount; ch++) {
        if (ch < activeChannels) {
          const val = this.hpScratch[ch] * this.limiterEnv;
          const absVal = Math.abs(val);
          if (absVal <= this.kneeStart) {
            output[ch][i] = val;
          } else {
            const sign = val >= 0.0 ? 1.0 : -1.0;
            const shaped = sign * (this.kneeStart + this.kneeSpan * Math.tanh((absVal - this.kneeStart) / this.kneeSpan));
            output[ch][i] = Math.max(-this.ceilingLin, Math.min(this.ceilingLin, shaped));
          }
        } else if (activeChannels === 1) {
          output[ch][i] = output[0][i];
        } else {
          output[ch][i] = 0.0;
        }
      }
    }
    return true;
  }
}
registerProcessor('${PENDANT_PLAYBACK_WORKLET_PROCESSOR_NAME}', ArkmePendantPlaybackLoudnessProcessor);
`
