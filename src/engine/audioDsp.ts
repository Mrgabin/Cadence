import type {
  SilenceAnalysisResult,
  SilenceParams,
  TimeRange,
} from '../types/editor';

/**
 * Pure Digital Signal Processing (DSP) module — ZERO AI / ZERO ML.
 * Implements:
 *  - 2nd-order Butterworth bandpass pre-filter (85 Hz - 7500 Hz) for speech isolation
 *  - Radix-2 Cooley-Tukey FFT & Hann-windowed Short-Time Fourier Transform (STFT)
 *  - Per-frame RMS (dBFS), Zero-Crossing Rate (ZCR), Spectral Flux,
 *    Spectral Flatness (Wiener entropy), and Spectral Centroid
 *  - Adaptive noise-floor estimation (15th percentile dBFS)
 *  - Binary thresholding + optional ZCR/flatness fricative guard
 *  - Morphological min-speech/min-silence smoothing + pre/post margin dilation
 */

export function extractMonoSamples(buffer: AudioBuffer): Float32Array {
  const length = buffer.length;
  const channels = buffer.numberOfChannels;
  if (channels === 1) {
    return buffer.getChannelData(0).slice();
  }
  const mono = new Float32Array(length);
  for (let c = 0; c < channels; c++) {
    const ch = buffer.getChannelData(c);
    for (let i = 0; i < length; i++) {
      mono[i] += ch[i] / channels;
    }
  }
  return mono;
}

export function extractWaveformPeaks(
  buffer: AudioBuffer | undefined,
  bucketCount = 600
): number[] {
  if (!buffer || buffer.length === 0) return Array(bucketCount).fill(0.05);
  const data = extractMonoSamples(buffer);
  const step = Math.max(1, Math.floor(data.length / bucketCount));
  const peaks: number[] = new Array(bucketCount);
  let maxPeak = 0.001;
  for (let i = 0; i < bucketCount; i++) {
    const start = i * step;
    const end = Math.min(data.length, start + step);
    let maxVal = 0;
    for (let j = start; j < end; j++) {
      const a = Math.abs(data[j]);
      if (a > maxVal) maxVal = a;
    }
    peaks[i] = maxVal;
    if (maxVal > maxPeak) maxPeak = maxVal;
  }
  const scale = maxPeak > 0.01 ? 1 / maxPeak : 1;
  for (let i = 0; i < bucketCount; i++) {
    peaks[i] = Math.min(1, peaks[i] * scale);
  }
  return peaks;
}

/**
 * Simple 2nd-order Biquad filter (Direct Form I) applied in-place on a copy.
 */
function applyBiquad(
  input: Float32Array,
  sampleRate: number,
  type: 'highpass' | 'lowpass',
  freq: number,
  q = 0.7071
): Float32Array {
  const omega = (2 * Math.PI * freq) / sampleRate;
  const sinW = Math.sin(omega);
  const cosW = Math.cos(omega);
  const alpha = sinW / (2 * q);

  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  const a0 = 1 + alpha;
  const a1 = -2 * cosW;
  const a2 = 1 - alpha;

  if (type === 'highpass') {
    b0 = (1 + cosW) / 2;
    b1 = -(1 + cosW);
    b2 = (1 + cosW) / 2;
  } else {
    b0 = (1 - cosW) / 2;
    b1 = 1 - cosW;
    b2 = (1 - cosW) / 2;
  }

  const nb0 = b0 / a0;
  const nb1 = b1 / a0;
  const nb2 = b2 / a0;
  const na1 = a1 / a0;
  const na2 = a2 / a0;

  const out = new Float32Array(input.length);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;

  for (let i = 0; i < input.length; i++) {
    const x0 = input[i];
    const y0 = nb0 * x0 + nb1 * x1 + nb2 * x2 - na1 * y1 - na2 * y2;
    out[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
  return out;
}

export function bandpassSpeechFilter(
  samples: Float32Array,
  sampleRate: number
): Float32Array {
  const hp = applyBiquad(samples, sampleRate, 'highpass', 85);
  return applyBiquad(hp, sampleRate, 'lowpass', Math.min(7500, sampleRate * 0.45));
}

/**
 * In-place Radix-2 Cooley-Tukey FFT.
 */
function fftRadix2(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  let j = 0;
  for (let i = 0; i < n; i++) {
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
    let m = n >> 1;
    while (m >= 1 && j >= m) {
      j -= m;
      m >>= 1;
    }
    j += m;
  }

  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = (-2 * Math.PI) / size;
    const wStepR = Math.cos(step);
    const wStepI = Math.sin(step);
    for (let start = 0; start < n; start += size) {
      let wr = 1;
      let wi = 0;
      for (let k = 0; k < half; k++) {
        const evenIdx = start + k;
        const oddIdx = evenIdx + half;
        const tr = wr * re[oddIdx] - wi * im[oddIdx];
        const ti = wr * im[oddIdx] + wi * re[oddIdx];
        re[oddIdx] = re[evenIdx] - tr;
        im[oddIdx] = im[evenIdx] - ti;
        re[evenIdx] += tr;
        im[evenIdx] += ti;
        const nextWr = wr * wStepR - wi * wStepI;
        wi = wr * wStepI + wi * wStepR;
        wr = nextWr;
      }
    }
  }
}

function downsampleIfLong(
  samples: Float32Array,
  sampleRate: number,
  targetRate = 16000
): { data: Float32Array; rate: number } {
  if (sampleRate <= targetRate * 1.1) {
    return { data: samples, rate: sampleRate };
  }
  const ratio = sampleRate / targetRate;
  const newLen = Math.floor(samples.length / ratio);
  const out = new Float32Array(newLen);
  for (let i = 0; i < newLen; i++) {
    const srcStart = Math.floor(i * ratio);
    const srcEnd = Math.min(samples.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    const count = Math.max(1, srcEnd - srcStart);
    for (let k = srcStart; k < srcEnd; k++) {
      sum += samples[k];
    }
    out[i] = sum / count;
  }
  return { data: out, rate: sampleRate / ratio };
}

export interface SpectralFeaturesCache {
  assetId: string;
  duration: number;
  sampleRate: number;
  hopSec: number;
  frameDb: Float32Array;
  frameZcr: Float32Array;
  frameFlux: Float32Array;
  frameFlatness: Float32Array;
  frameCentroid: Float32Array;
  spectrogram: Float32Array[];
  freqBins: number;
  noiseFloorDb: number;
  suggestedThresholdDb: number;
  bandpassUsed: boolean;
}

/**
 * Computes STFT spectrogram & acoustic features once per asset+bandpass setting.
 * Threshold/margin sliders then re-run instantaneously (<1ms) on these cached arrays!
 */
export function computeSpectralFeatures(
  assetId: string,
  buffer: AudioBuffer,
  bandpassVoice: boolean
): SpectralFeaturesCache {
  const rawMono = extractMonoSamples(buffer);
  const { data: downData, rate } = downsampleIfLong(rawMono, buffer.sampleRate, 16000);
  const signal = bandpassVoice ? bandpassSpeechFilter(downData, rate) : downData;

  const fftSize = 512; // ~32ms window at 16kHz
  const hopSize = 256; // ~16ms hop (62.5 fps feature rate)
  const hopSec = hopSize / rate;
  const numFrames = Math.max(1, Math.floor((signal.length - fftSize) / hopSize) + 1);
  const fullBins = fftSize >> 1;
  // Compact spectrogram vertically to 64 log-spaced visual frequency bands for fast canvas rendering
  const visualBins = 64;

  // Precompute Hann window
  const hann = new Float32Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (fftSize - 1)));
  }

  // Precompute log-spaced bin mapping for visual spectrogram (60 Hz to Nyquist)
  const binMap: Array<[number, number]> = [];
  const minFreq = 60;
  const maxFreq = rate * 0.48;
  for (let b = 0; b < visualBins; b++) {
    const f0 = minFreq * Math.pow(maxFreq / minFreq, b / visualBins);
    const f1 = minFreq * Math.pow(maxFreq / minFreq, (b + 1) / visualBins);
    const k0 = Math.max(1, Math.floor((f0 / rate) * fftSize));
    const k1 = Math.min(fullBins - 1, Math.max(k0 + 1, Math.ceil((f1 / rate) * fftSize)));
    binMap.push([k0, k1]);
  }

  const frameDb = new Float32Array(numFrames);
  const frameZcr = new Float32Array(numFrames);
  const frameFlux = new Float32Array(numFrames);
  const frameFlatness = new Float32Array(numFrames);
  const frameCentroid = new Float32Array(numFrames);
  const spectrogram: Float32Array[] = new Array(numFrames);

  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  const prevMag = new Float32Array(fullBins);
  const currMag = new Float32Array(fullBins);

  let maxFlux = 0.0001;

  for (let f = 0; f < numFrames; f++) {
    const offset = f * hopSize;
    let sumSq = 0;
    let zeroCross = 0;

    for (let i = 0; i < fftSize; i++) {
      const s = signal[offset + i] ?? 0;
      sumSq += s * s;
      re[i] = s * hann[i];
      im[i] = 0;
      if (i > 0) {
        const prevS = signal[offset + i - 1] ?? 0;
        if ((s >= 0 && prevS < 0) || (s < 0 && prevS >= 0)) {
          zeroCross++;
        }
      }
    }

    const rms = Math.sqrt(sumSq / fftSize);
    frameDb[f] = 20 * Math.log10(Math.max(rms, 1e-6));
    frameZcr[f] = zeroCross / (fftSize - 1);

    fftRadix2(re, im);

    let logSum = 0;
    let linSum = 0;
    let weightedFreqSum = 0;
    let fluxSum = 0;
    let magNorm = 0;

    for (let k = 1; k < fullBins; k++) {
      const mag = Math.hypot(re[k], im[k]) / fftSize;
      currMag[k] = mag;
      magNorm += mag;
      const power = mag * mag + 1e-12;
      logSum += Math.log(power);
      linSum += power;
      weightedFreqSum += k * mag;
    }

    const normDenom = Math.max(magNorm, 1e-6);
    frameFlatness[f] = Math.min(
      1,
      Math.exp(logSum / (fullBins - 1)) / (linSum / (fullBins - 1) + 1e-12)
    );
    frameCentroid[f] = (weightedFreqSum / normDenom) * (rate / fftSize);

    // Half-wave rectified spectral flux
    for (let k = 1; k < fullBins; k++) {
      const diff = currMag[k] - prevMag[k];
      if (diff > 0) {
        fluxSum += diff * diff;
      }
      prevMag[k] = currMag[k];
    }
    const flux = Math.sqrt(fluxSum);
    frameFlux[f] = flux;
    if (flux > maxFlux) maxFlux = flux;

    // Build log-frequency visual spectrogram column (normalized -78 dB to -10 dB)
    const col = new Float32Array(visualBins);
    for (let b = 0; b < visualBins; b++) {
      const [k0, k1] = binMap[b];
      let peak = 0;
      for (let k = k0; k < k1; k++) {
        if (currMag[k] > peak) peak = currMag[k];
      }
      const dbVal = 20 * Math.log10(Math.max(peak * 4, 1e-6));
      col[b] = Math.max(0, Math.min(1, (dbVal + 78) / 68));
    }
    spectrogram[f] = col;
  }

  // Normalize spectral flux to 0..1
  for (let f = 0; f < numFrames; f++) {
    frameFlux[f] = Math.min(1, frameFlux[f] / maxFlux);
  }

  // Adaptive noise floor (15th percentile of frame dBFS)
  const sortedDb = Array.from(frameDb).sort((a, b) => a - b);
  const p15 = sortedDb[Math.floor(sortedDb.length * 0.15)] ?? -50;
  const p85 = sortedDb[Math.floor(sortedDb.length * 0.85)] ?? -16;
  const noiseFloorDb = Math.round(p15 * 10) / 10;
  const suggestedThresholdDb = Math.round(
    Math.min(-18, Math.max(-52, p15 + Math.max(8, (p85 - p15) * 0.34)))
  );

  return {
    assetId,
    duration: buffer.duration,
    sampleRate: buffer.sampleRate,
    hopSec,
    frameDb,
    frameZcr,
    frameFlux,
    frameFlatness,
    frameCentroid,
    spectrogram,
    freqBins: visualBins,
    noiseFloorDb,
    suggestedThresholdDb,
    bandpassUsed: bandpassVoice,
  };
}

/**
 * Applies thresholding, ZCR/flatness protection, min-silence bridging,
 * min-speech noise removal, and pre/post margin dilation.
 */
export function detectSilencesFromFeatures(
  features: SpectralFeaturesCache,
  params: SilenceParams
): SilenceAnalysisResult {
  const n = features.frameDb.length;
  const rawActiveMask = new Uint8Array(n);

  // Step 1: Frame-level classification (RMS threshold + optional unvoiced fricative guard)
  for (let i = 0; i < n; i++) {
    const db = features.frameDb[i];
    const zcr = features.frameZcr[i];
    const flat = features.frameFlatness[i];
    const overThreshold = db >= params.thresholdDb;
    const isSoftConsonant =
      params.useSpectralZcr &&
      db >= params.thresholdDb - 7 &&
      zcr >= 0.08 &&
      flat < 0.72;
    rawActiveMask[i] = overThreshold || isSoftConsonant ? 1 : 0;
  }

  // Step 2: Convert raw active mask to segments
  const rawSpeech: TimeRange[] = [];
  let inActive = false;
  let segStart = 0;
  for (let i = 0; i < n; i++) {
    if (rawActiveMask[i] === 1 && !inActive) {
      inActive = true;
      segStart = i * features.hopSec;
    } else if (rawActiveMask[i] === 0 && inActive) {
      inActive = false;
      rawSpeech.push({ start: segStart, end: i * features.hopSec });
    }
  }
  if (inActive) {
    rawSpeech.push({ start: segStart, end: features.duration });
  }

  // Step 3: Discard ultra-short clicks/pops (< minSpeechDuration)
  const validSpeech = rawSpeech.filter(
    (s) => s.end - s.start >= Math.max(0.02, params.minSpeechDuration)
  );

  // Step 4: Bridge micro-silences shorter than minSilenceDuration
  const bridged: TimeRange[] = [];
  for (const seg of validSpeech) {
    const prev = bridged[bridged.length - 1];
    if (prev && seg.start - prev.end < params.minSilenceDuration) {
      prev.end = seg.end;
    } else {
      bridged.push({ start: seg.start, end: seg.end });
    }
  }

  // Step 5: Expand each speech block with pre/post margins and merge overlaps
  const keepSegments: TimeRange[] = [];
  for (const seg of bridged) {
    const start = Math.max(0, seg.start - params.marginBefore);
    const end = Math.min(features.duration, seg.end + params.marginAfter);
    const prev = keepSegments[keepSegments.length - 1];
    if (prev && start <= prev.end + 0.02) {
      prev.end = Math.max(prev.end, end);
    } else {
      keepSegments.push({ start, end });
    }
  }

  // Fallback: if entire audio was silent, keep a tiny safety range? No—return empty cleanly so UI informs user
  const silenceSegments: TimeRange[] = [];
  let cursor = 0;
  for (const seg of keepSegments) {
    if (seg.start - cursor > 0.02) {
      silenceSegments.push({ start: cursor, end: seg.start });
    }
    cursor = seg.end;
  }
  if (features.duration - cursor > 0.02) {
    silenceSegments.push({ start: cursor, end: features.duration });
  }

  // Build final binary mask for canvas overlay
  const finalActiveMask = new Uint8Array(n);
  for (const seg of keepSegments) {
    const i0 = Math.max(0, Math.floor(seg.start / features.hopSec));
    const i1 = Math.min(n - 1, Math.ceil(seg.end / features.hopSec));
    for (let i = i0; i <= i1; i++) {
      finalActiveMask[i] = 1;
    }
  }

  const keptDuration = keepSegments.reduce((acc, s) => acc + (s.end - s.start), 0);
  const removedDuration = Math.max(0, features.duration - keptDuration);

  return {
    assetId: features.assetId,
    duration: features.duration,
    sampleRate: features.sampleRate,
    hopSec: features.hopSec,
    frameDb: features.frameDb,
    frameZcr: features.frameZcr,
    frameFlux: features.frameFlux,
    frameFlatness: features.frameFlatness,
    frameCentroid: features.frameCentroid,
    spectrogram: features.spectrogram,
    freqBins: features.freqBins,
    noiseFloorDb: features.noiseFloorDb,
    suggestedThresholdDb: features.suggestedThresholdDb,
    rawActiveMask,
    finalActiveMask,
    keepSegments,
    silenceSegments,
    removedDuration,
    keptDuration,
    silenceCount: silenceSegments.length,
  };
}

export const MAX_DECODE_AUDIO_BYTES = 500 * 1024 * 1024; // 500 MB
export const MAX_DECODE_AUDIO_DURATION_SEC = 45 * 60; // 45 minutes

/**
 * Decodes an uploaded video/audio File into a Web Audio AudioBuffer.
 * Skips full in-memory decoding for very large or very long files to prevent
 * browser ArrayBuffer/RAM exhaustion (caller should stream audio via native media element).
 */
export async function decodeAudioFromFile(
  file: File,
  durationHintSec?: number
): Promise<AudioBuffer | undefined> {
  if (file.size > MAX_DECODE_AUDIO_BYTES) {
    return undefined;
  }
  if (
    typeof durationHintSec === 'number' &&
    Number.isFinite(durationHintSec) &&
    durationHintSec > MAX_DECODE_AUDIO_DURATION_SEC
  ) {
    return undefined;
  }
  try {
    const arrayBuffer = await file.arrayBuffer();
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    const ctx = new AudioCtx();
    try {
      const decoded = await ctx.decodeAudioData(arrayBuffer);
      return decoded;
    } finally {
      await ctx.close().catch(() => undefined);
    }
  } catch {
    return undefined;
  }
}

/**
 * Lightweight placeholder waveform peaks for streamed long media files
 * where full PCM decoding into RAM is intentionally skipped.
 */
export function extractStreamingWaveformPeaks(bucketCount = 640): number[] {
  const peaks: number[] = new Array(bucketCount);
  for (let i = 0; i < bucketCount; i++) {
    const wave =
      0.24 +
      0.1 * Math.sin(i * 0.23) +
      0.06 * Math.sin(i * 0.71 + 1.3);
    peaks[i] = Math.max(0.12, Math.min(0.45, wave));
  }
  return peaks;
}

/**
 * Synthesizes a silent fallback AudioBuffer when a short video has no audio track.
 * Clamped to MAX_DECODE_AUDIO_DURATION_SEC to avoid multi-gigabyte allocations.
 */
export function createEmptyAudioBuffer(duration: number, sampleRate = 16000): AudioBuffer {
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext })
      .webkitAudioContext;
  const ctx = new AudioCtx();
  const safeDuration = Math.min(Math.max(0.5, duration), MAX_DECODE_AUDIO_DURATION_SEC);
  const buf = ctx.createBuffer(1, Math.max(1, Math.floor(safeDuration * sampleRate)), sampleRate);
  ctx.close().catch(() => undefined);
  return buf;
}
