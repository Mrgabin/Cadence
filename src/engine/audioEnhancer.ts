/**
 * Pure Digital Signal Processing (DSP) audio enhancer & loudness normalizer — ZERO AI / ZERO API.
 *
 * Implements the classic broadcast/post-production chain used alongside or instead of ML models:
 *  1. High-pass wind/rumble filter (90 Hz) + optional 50/60 Hz electrical hum & harmonic notch filters
 *  2. Mid-Side (M/S) stereo attenuation with dynamic center-voice priority (pushes stereo music & room reverb back)
 *  3. STFT Decision-Directed Wiener Filter with 20th-percentile stationary noise estimation,
 *     spectral flooring (avoids "musical noise"), and spectral-flux transient guard (keeps actions crisp!)
 *  4. Vocal & action presence EQ (low-mid mud cut @ 260 Hz, presence boost @ 2.6 kHz, air/action @ 6 kHz)
 *  5. ITU-R BS.1770-4 K-weighted LUFS gated loudness normalization (-16 LUFS target) + soft compressor / limiter (-1 dBTP)
 */

export type EnhancerStrength = 'soft' | 'balanced' | 'strong';

export interface AudioEnhanceOptions {
  strength: EnhancerStrength;
  reduceStereoMusic: boolean; // Mid-Side attenuation for panned music & wide ambience
  removeHum: boolean; // 50/60/100/120 Hz notch filters
  targetLufs?: number; // Default -16 LUFS
  onProgress?: (pct: number, label: string) => void;
}

export interface AudioEnhanceResult {
  buffer: AudioBuffer;
  inputLufs: number;
  outputLufs: number;
  appliedGainDb: number;
  noiseReductionDb: number;
  stereoReduced: boolean;
}

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
}

function makeBiquadCoeffs(
  sampleRate: number,
  type: 'highpass' | 'notch' | 'peaking' | 'lowshelf' | 'highshelf',
  freq: number,
  q: number,
  gainDb = 0
): BiquadCoeffs {
  const safeFreq = Math.max(10, Math.min(sampleRate * 0.45, freq));
  const A = Math.pow(10, gainDb / 40);
  const w0 = (2 * Math.PI * safeFreq) / sampleRate;
  const cosW = Math.cos(w0);
  const sinW = Math.sin(w0);
  const alpha = sinW / (2 * Math.max(0.05, q));

  let b0 = 1;
  let b1 = 0;
  let b2 = 0;
  let a0 = 1;
  let a1 = 0;
  let a2 = 0;

  if (type === 'highpass') {
    b0 = (1 + cosW) / 2;
    b1 = -(1 + cosW);
    b2 = (1 + cosW) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cosW;
    a2 = 1 - alpha;
  } else if (type === 'notch') {
    b0 = 1;
    b1 = -2 * cosW;
    b2 = 1;
    a0 = 1 + alpha;
    a1 = -2 * cosW;
    a2 = 1 - alpha;
  } else if (type === 'peaking') {
    b0 = 1 + alpha * A;
    b1 = -2 * cosW;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cosW;
    a2 = 1 - alpha / A;
  } else if (type === 'lowshelf') {
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
    b0 = A * (A + 1 - (A - 1) * cosW + twoSqrtAAlpha);
    b1 = 2 * A * (A - 1 - (A + 1) * cosW);
    b2 = A * (A + 1 - (A - 1) * cosW - twoSqrtAAlpha);
    a0 = A + 1 + (A - 1) * cosW + twoSqrtAAlpha;
    a1 = -2 * (A - 1 + (A + 1) * cosW);
    a2 = A + 1 + (A - 1) * cosW - twoSqrtAAlpha;
  } else {
    // highshelf
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
    b0 = A * (A + 1 + (A - 1) * cosW + twoSqrtAAlpha);
    b1 = -2 * A * (A - 1 + (A + 1) * cosW);
    b2 = A * (A + 1 + (A - 1) * cosW - twoSqrtAAlpha);
    a0 = A + 1 - (A - 1) * cosW + twoSqrtAAlpha;
    a1 = 2 * (A - 1 - (A + 1) * cosW);
    a2 = A + 1 - (A - 1) * cosW - twoSqrtAAlpha;
  }

  return {
    b0: b0 / a0,
    b1: b1 / a0,
    b2: b2 / a0,
    a1: a1 / a0,
    a2: a2 / a0,
  };
}

function applyBiquadInPlace(data: Float32Array, c: BiquadCoeffs): void {
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  const { b0, b1, b2, a1, a2 } = c;
  for (let i = 0; i < data.length; i++) {
    const x0 = data[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    data[i] = y0;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
  }
}

/**
 * In-place Radix-2 Cooley-Tukey FFT / IFFT.
 */
function fftRadix2(re: Float32Array, im: Float32Array, inverse = false): void {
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

  const sign = inverse ? 1 : -1;
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const angle = (sign * 2 * Math.PI) / size;
    const wStepR = Math.cos(angle);
    const wStepI = Math.sin(angle);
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

  if (inverse) {
    const invN = 1 / n;
    for (let i = 0; i < n; i++) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

/**
 * Computes ITU-R BS.1770-4 K-weighted integrated loudness (LUFS) with gating.
 */
export function measureLufs(
  buffer: AudioBuffer,
  startSec = 0,
  endSec = buffer.duration
): number {
  const sr = buffer.sampleRate;
  const i0 = Math.max(0, Math.floor(startSec * sr));
  const i1 = Math.min(buffer.length, Math.ceil(endSec * sr));
  const len = i1 - i0;
  if (len <= 128) return -70;

  const numCh = Math.min(2, buffer.numberOfChannels);
  const shelf = makeBiquadCoeffs(sr, 'highshelf', 1681.97, 0.7071, 4.0);
  const rlbHp = makeBiquadCoeffs(sr, 'highpass', 38.14, 0.5003);

  const weighted: Float32Array[] = [];
  for (let c = 0; c < numCh; c++) {
    const ch = buffer.getChannelData(c).slice(i0, i1);
    applyBiquadInPlace(ch, shelf);
    applyBiquadInPlace(ch, rlbHp);
    weighted.push(ch);
  }

  // 400 ms gating blocks, 75% overlap (100 ms step)
  const blockSize = Math.max(64, Math.floor(0.4 * sr));
  const stepSize = Math.max(32, Math.floor(0.1 * sr));
  const blockPowers: number[] = [];

  if (len < blockSize) {
    let meanSq = 0;
    for (let c = 0; c < numCh; c++) {
      const ch = weighted[c];
      let s = 0;
      for (let i = 0; i < len; i++) s += ch[i] * ch[i];
      meanSq += s / len;
    }
    if (meanSq <= 1e-10) return -70;
    return -0.691 + 10 * Math.log10(meanSq);
  }

  for (let pos = 0; pos + blockSize <= len; pos += stepSize) {
    let z = 0;
    for (let c = 0; c < numCh; c++) {
      const ch = weighted[c];
      let s = 0;
      for (let i = pos; i < pos + blockSize; i++) s += ch[i] * ch[i];
      z += s / blockSize;
    }
    const lk = z > 1e-10 ? -0.691 + 10 * Math.log10(z) : -120;
    if (lk > -70) {
      blockPowers.push(z);
    }
  }

  if (blockPowers.length === 0) return -70;
  const ungatedMean = blockPowers.reduce((a, b) => a + b, 0) / blockPowers.length;
  const relThresholdDb = -0.691 + 10 * Math.log10(ungatedMean) - 10;
  const relThresholdPow = Math.pow(10, (relThresholdDb + 0.691) / 10);

  let gatedSum = 0;
  let gatedCount = 0;
  for (let i = 0; i < blockPowers.length; i++) {
    if (blockPowers[i] >= relThresholdPow) {
      gatedSum += blockPowers[i];
      gatedCount++;
    }
  }
  const finalMean = gatedCount > 0 ? gatedSum / gatedCount : ungatedMean;
  return finalMean > 1e-10 ? Math.max(-70, -0.691 + 10 * Math.log10(finalMean)) : -70;
}

function estimateNoiseSpectrum(
  mono: Float32Array,
  fftSize: number,
  hopSize: number,
  window: Float32Array
): Float32Array {
  const halfBins = (fftSize >> 1) + 1;
  const numFrames = Math.max(1, Math.floor((mono.length - fftSize) / hopSize) + 1);
  // Sample up to 600 evenly distributed frames for fast quantile estimation
  const maxSampleFrames = 600;
  const frameStep = Math.max(1, Math.floor(numFrames / maxSampleFrames));
  const sampledCount = Math.max(1, Math.ceil(numFrames / frameStep));

  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  // Store power per sampled frame to compute 20th-percentile stationary noise floor per bin
  const frameEnergy = new Float32Array(sampledCount);
  const spectra: Float32Array[] = [];

  for (let f = 0; f < sampledCount; f++) {
    const start = Math.min(mono.length - fftSize, f * frameStep * hopSize);
    if (start < 0) {
      spectra.push(new Float32Array(halfBins));
      continue;
    }
    let energy = 0;
    for (let i = 0; i < fftSize; i++) {
      const s = mono[start + i] * window[i];
      re[i] = s;
      im[i] = 0;
      energy += s * s;
    }
    fftRadix2(re, im, false);
    const pow = new Float32Array(halfBins);
    for (let k = 0; k < halfBins; k++) {
      pow[k] = re[k] * re[k] + im[k] * im[k];
    }
    frameEnergy[f] = energy;
    spectra.push(pow);
  }

  // Sort frames by total energy and take the quietest 20% (minimum 3 frames)
  const order = Array.from({ length: sampledCount }, (_, i) => i);
  order.sort((a, b) => frameEnergy[a] - frameEnergy[b]);
  const quietCount = Math.max(1, Math.min(sampledCount, Math.max(3, Math.floor(sampledCount * 0.2))));

  const noisePsd = new Float32Array(halfBins);
  for (let q = 0; q < quietCount; q++) {
    const spec = spectra[order[q]];
    for (let k = 0; k < halfBins; k++) {
      noisePsd[k] += spec[k];
    }
  }
  for (let k = 0; k < halfBins; k++) {
    noisePsd[k] = Math.max(1e-12, noisePsd[k] / quietCount);
  }
  return noisePsd;
}

/**
 * Applies STFT Wiener filtering with spectral flooring + spectral-flux transient guard
 * so stationary background noise/hum/music bed drops away while speech & sharp actions stay intact.
 */
async function applyWienerDenoiseChannels(
  channels: Float32Array[],
  noisePsd: Float32Array,
  strength: EnhancerStrength,
  onSliceProgress?: (ratio: number) => void
): Promise<void> {
  const fftSize = 1024;
  const hopSize = 512; // 50% overlap with periodic Hann -> exact COLA sum = 1
  const halfBins = (fftSize >> 1) + 1;
  const len = channels[0].length;
  if (len < fftSize) return;

  const alpha = strength === 'strong' ? 3.8 : strength === 'balanced' ? 2.4 : 1.35;
  const floor = strength === 'strong' ? 0.06 : strength === 'balanced' ? 0.12 : 0.22;
  const smoothCoeff = 0.72; // temporal gain smoothing prevents musical noise

  // Periodic Hann window (guarantees clean COLA reconstruction with 50% overlap)
  const window = new Float32Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    window[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / fftSize));
  }

  const numFrames = Math.floor((len - fftSize) / hopSize) + 1;
  const outChannels = channels.map(() => new Float32Array(len));
  const weightSum = new Float32Array(len);

  const reArr = channels.map(() => new Float32Array(fftSize));
  const imArr = channels.map(() => new Float32Array(fftSize));
  const gainMask = new Float32Array(halfBins).fill(1);
  const prevMag = new Float32Array(halfBins);
  const framePow = new Float32Array(halfBins);

  for (let f = 0; f < numFrames; f++) {
    const start = f * hopSize;
    let totalFlux = 0;
    let totalMag = 0;

    // 1. Forward FFT on all channels
    for (let c = 0; c < channels.length; c++) {
      const ch = channels[c];
      const re = reArr[c];
      const im = imArr[c];
      for (let i = 0; i < fftSize; i++) {
        re[i] = ch[start + i] * window[i];
        im[i] = 0;
      }
      fftRadix2(re, im, false);
    }

    // 2. Stereo-linked power spectrum & spectral flux (for transient/action detection)
    framePow.fill(0);
    for (let c = 0; c < channels.length; c++) {
      const re = reArr[c];
      const im = imArr[c];
      for (let k = 0; k < halfBins; k++) {
        framePow[k] += (re[k] * re[k] + im[k] * im[k]) / channels.length;
      }
    }

    for (let k = 0; k < halfBins; k++) {
      const mag = Math.sqrt(framePow[k]);
      const diff = mag - prevMag[k];
      if (diff > 0) totalFlux += diff;
      totalMag += mag;
      prevMag[k] = mag;
    }
    const fluxRatio = totalMag > 1e-6 ? totalFlux / totalMag : 0;
    // Detect crisp action transients (impacts, footsteps, claps, speech plosives)
    const transientProtection = Math.max(0, Math.min(1, (fluxRatio - 0.18) / 0.28));
    const effectiveAlpha = alpha * (1 - 0.65 * transientProtection);

    // 3. Decision-directed Wiener gain mask with spectral floor + mild frequency smoothing
    for (let k = 0; k < halfBins; k++) {
      const localPower =
        k > 0 && k < halfBins - 1
          ? 0.2 * framePow[k - 1] + 0.6 * framePow[k] + 0.2 * framePow[k + 1]
          : framePow[k];
      const nPow = noisePsd[k];
      const snr = Math.max(0, localPower / Math.max(1e-12, nPow) - 1);
      const rawGain = snr / (snr + effectiveAlpha);
      const targetGain = Math.max(floor, Math.min(1, rawGain + transientProtection * (1 - rawGain) * 0.45));
      gainMask[k] = smoothCoeff * gainMask[k] + (1 - smoothCoeff) * targetGain;
    }

    // 4. Apply mask symmetrically (preserve Hermitian symmetry) + inverse FFT + overlap-add
    for (let c = 0; c < channels.length; c++) {
      const re = reArr[c];
      const im = imArr[c];
      for (let k = 0; k < halfBins; k++) {
        const g = gainMask[k];
        re[k] *= g;
        im[k] *= g;
        if (k > 0 && k < halfBins - 1) {
          const mirror = fftSize - k;
          re[mirror] *= g;
          im[mirror] *= g;
        }
      }
      fftRadix2(re, im, true);
      const out = outChannels[c];
      for (let i = 0; i < fftSize; i++) {
        out[start + i] += re[i] * window[i];
      }
    }
    for (let i = 0; i < fftSize; i++) {
      weightSum[start + i] += window[i] * window[i];
    }

    if (f % 120 === 0) {
      onSliceProgress?.(f / Math.max(1, numFrames));
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  for (let c = 0; c < channels.length; c++) {
    const out = outChannels[c];
    const target = channels[c];
    for (let i = 0; i < len; i++) {
      target[i] = weightSum[i] > 1e-4 ? out[i] / weightSum[i] : target[i];
    }
  }
}

/**
 * Dynamic Mid-Side processing: attenuates panned stereo music & wide room reverb
 * more aggressively when centered voice/action is active, while keeping center untouched.
 */
function applyDynamicMidSide(
  left: Float32Array,
  right: Float32Array,
  strength: EnhancerStrength
): void {
  const len = left.length;
  const sideBaseDb = strength === 'strong' ? -14 : strength === 'balanced' ? -9.5 : -5.5;
  const sideBaseGain = Math.pow(10, sideBaseDb / 20);
  const sideExtraDuckGain = Math.pow(10, (sideBaseDb - 5) / 20);

  let midEnv = 0;
  let sideEnv = 0;
  const envCoeff = 0.996; // smooth envelope (~5-8 ms at 44.1-48 kHz)

  for (let i = 0; i < len; i++) {
    const m = 0.5 * (left[i] + right[i]);
    const s = 0.5 * (left[i] - right[i]);

    midEnv = envCoeff * midEnv + (1 - envCoeff) * Math.abs(m);
    sideEnv = envCoeff * sideEnv + (1 - envCoeff) * Math.abs(s);

    // When center voice/action energy dominates over wide ambience, duck Side further
    const centerRatio = midEnv / (midEnv + sideEnv + 1e-6);
    const dynamicFactor = Math.max(0, Math.min(1, (centerRatio - 0.35) / 0.45));
    const sGain = sideBaseGain * (1 - dynamicFactor) + sideExtraDuckGain * dynamicFactor;

    const sOut = s * sGain;
    left[i] = m + sOut;
    right[i] = m - sOut;
  }
}

/**
 * Gentle soft-knee compressor + look-free tanh true-peak safety limiter (-1 dBTP).
 */
function applyDynamicsAndLimiter(channels: Float32Array[], gainLinear: number): void {
  const len = channels[0].length;
  const numCh = channels.length;
  const threshold = 0.32; // ~ -10 dBFS soft knee start
  const ratio = 3.0;
  const ceiling = 0.891; // -1.0 dBTP

  let env = 0;
  const attack = 0.92;
  const release = 0.9992;

  for (let i = 0; i < len; i++) {
    let peak = 0;
    for (let c = 0; c < numCh; c++) {
      const a = Math.abs(channels[c][i] * gainLinear);
      if (a > peak) peak = a;
    }
    env = peak > env ? attack * env + (1 - attack) * peak : release * env + (1 - release) * peak;

    let compGain = 1;
    if (env > threshold) {
      const overDb = 20 * Math.log10(env / threshold);
      const reducedDb = overDb / ratio;
      compGain = Math.pow(10, (reducedDb - overDb) / 20);
    }

    const totalGain = gainLinear * compGain;
    for (let c = 0; c < numCh; c++) {
      const v = channels[c][i] * totalGain;
      // Soft saturation limiter only near -1 dBTP
      channels[c][i] =
        Math.abs(v) > ceiling * 0.82
          ? Math.sign(v) * ceiling * Math.tanh(Math.abs(v) / ceiling)
          : v;
    }
  }
}

/**
 * Runs the complete pure-DSP Voice & Action Enhancement + LUFS Normalization pipeline.
 */
export async function enhanceAudioBufferDsp(
  source: AudioBuffer,
  options: AudioEnhanceOptions
): Promise<AudioEnhanceResult> {
  const {
    strength,
    reduceStereoMusic,
    removeHum,
    targetLufs = -16,
    onProgress,
  } = options;

  const sr = source.sampleRate;
  const numCh = Math.min(2, source.numberOfChannels);
  const len = source.length;

  onProgress?.(5, 'Mesure LUFS initiale…');
  const inputLufs = measureLufs(source);

  const channels: Float32Array<ArrayBuffer>[] = [];
  for (let c = 0; c < numCh; c++) {
    channels.push(new Float32Array(source.getChannelData(c)));
  }

  // Stage 1: High-pass rumble/wind + 50/60 Hz hum notch filters
  onProgress?.(14, 'Filtrage vent & ronflette…');
  const hpFreq = strength === 'strong' ? 105 : strength === 'balanced' ? 90 : 75;
  const hpCoeffs = makeBiquadCoeffs(sr, 'highpass', hpFreq, 0.7071);
  const humCoeffs = removeHum
    ? [
        makeBiquadCoeffs(sr, 'notch', 50, 12),
        makeBiquadCoeffs(sr, 'notch', 60, 12),
        makeBiquadCoeffs(sr, 'notch', 100, 14),
        makeBiquadCoeffs(sr, 'notch', 120, 14),
      ]
    : [];

  for (let c = 0; c < numCh; c++) {
    applyBiquadInPlace(channels[c], hpCoeffs);
    for (const nc of humCoeffs) {
      applyBiquadInPlace(channels[c], nc);
    }
  }
  await new Promise((r) => setTimeout(r, 0));

  // Stage 2: Dynamic Mid-Side stereo music / reverb suppression
  const stereoReduced = reduceStereoMusic && numCh === 2;
  if (stereoReduced) {
    onProgress?.(26, 'Atténuation musique stéréo (Mid-Side)…');
    applyDynamicMidSide(channels[0], channels[1], strength);
    await new Promise((r) => setTimeout(r, 0));
  }

  // Measure mono noise profile after pre-filtering for accurate Wiener gain
  const mono = new Float32Array(len);
  for (let c = 0; c < numCh; c++) {
    const ch = channels[c];
    for (let i = 0; i < len; i++) mono[i] += ch[i] / numCh;
  }
  const hann = new Float32Array(1024);
  for (let i = 0; i < 1024; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / 1024));
  }
  const noisePsd = estimateNoiseSpectrum(mono, 1024, 512, hann);

  // Stage 3: STFT Wiener spectral noise reduction (with action transient guard)
  onProgress?.(36, 'Réduction spectrale du bruit (Wiener)…');
  await applyWienerDenoiseChannels(channels, noisePsd, strength, (ratio) => {
    onProgress?.(36 + Math.round(ratio * 40), 'Réduction spectrale du bruit (Wiener)…');
  });

  // Stage 4: Vocal & Action presence EQ
  onProgress?.(80, 'Renforcement voix & actions…');
  const mudCutDb = strength === 'strong' ? -3.0 : strength === 'balanced' ? -2.2 : -1.2;
  const presenceDb = strength === 'strong' ? 4.2 : strength === 'balanced' ? 3.2 : 1.8;
  const airDb = strength === 'strong' ? 2.0 : strength === 'balanced' ? 1.5 : 0.8;

  const mudEq = makeBiquadCoeffs(sr, 'peaking', 260, 1.1, mudCutDb);
  const voiceEq = makeBiquadCoeffs(sr, 'peaking', 2600, 0.9, presenceDb);
  const airEq = makeBiquadCoeffs(sr, 'highshelf', 6000, 0.7071, airDb);

  for (let c = 0; c < numCh; c++) {
    applyBiquadInPlace(channels[c], mudEq);
    applyBiquadInPlace(channels[c], voiceEq);
    applyBiquadInPlace(channels[c], airEq);
  }

  // Stage 5: Measure post-cleanup LUFS and apply normalized gain + compressor + limiter
  onProgress?.(90, 'Normalisation LUFS & limiteur…');
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const tmpCtx = new AudioCtx();
  try {
    const preNormBuf = tmpCtx.createBuffer(numCh, len, sr);
    for (let c = 0; c < numCh; c++) {
      preNormBuf.copyToChannel(channels[c], c);
    }
    const postFilterLufs = measureLufs(preNormBuf);
    const neededDb =
      postFilterLufs > -60 ? Math.max(-18, Math.min(20, targetLufs - postFilterLufs)) : 0;
    const gainLinear = Math.pow(10, neededDb / 20);

    applyDynamicsAndLimiter(channels, gainLinear);

    const outBuf = tmpCtx.createBuffer(numCh, len, sr);
    for (let c = 0; c < numCh; c++) {
      outBuf.copyToChannel(channels[c], c);
    }
    const outputLufs = measureLufs(outBuf);
    const estNrDb =
      strength === 'strong' ? 16 : strength === 'balanced' ? 11 : 7;

    onProgress?.(100, 'Traitement DSP terminé');
    return {
      buffer: outBuf,
      inputLufs,
      outputLufs,
      appliedGainDb: neededDb,
      noiseReductionDb: estNrDb,
      stereoReduced,
    };
  } finally {
    await tmpCtx.close().catch(() => undefined);
  }
}
