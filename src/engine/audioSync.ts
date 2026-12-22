import type { MediaAsset, TimelineClip } from '../types/editor';
import { extractMonoSamples } from './audioDsp';

/**
 * Classical Audio Envelope Cross-Correlation Auto-Sync & Sidechain Audio Ducking.
 * ZERO AI — pure signal processing.
 */

function computeEnvelope(buffer: AudioBuffer, hopSec = 0.02): Float32Array {
  const samples = extractMonoSamples(buffer);
  const hop = Math.max(1, Math.floor(buffer.sampleRate * hopSec));
  const len = Math.max(1, Math.floor(samples.length / hop));
  const env = new Float32Array(len);
  let mean = 0;
  for (let i = 0; i < len; i++) {
    let sumSq = 0;
    const start = i * hop;
    const end = Math.min(samples.length, start + hop);
    for (let k = start; k < end; k++) {
      sumSq += samples[k] * samples[k];
    }
    const rms = Math.sqrt(sumSq / Math.max(1, end - start));
    env[i] = rms;
    mean += rms;
  }
  mean /= len;
  for (let i = 0; i < len; i++) {
    env[i] -= mean;
  }
  return env;
}

/**
 * Returns the optimal timeline start offset (seconds) for `targetClip`
 * to align its audio waveform peaks with `referenceClip`.
 */
export function computeAudioSyncOffset(
  refClip: TimelineClip,
  refAsset: MediaAsset,
  targetClip: TimelineClip,
  targetAsset: MediaAsset
): number | null {
  if (!refAsset.audioBuffer || !targetAsset.audioBuffer) return null;
  const hopSec = 0.02;
  const refEnv = computeEnvelope(refAsset.audioBuffer, hopSec);
  const tgtEnv = computeEnvelope(targetAsset.audioBuffer, hopSec);

  const maxLag = Math.min(refEnv.length - 4, Math.floor(20 / hopSec)); // +/- 20s search
  let bestLag = 0;
  let bestScore = -Infinity;

  for (let lag = -maxLag; lag <= maxLag; lag++) {
    let dot = 0;
    let count = 0;
    const iStart = Math.max(0, lag);
    const iEnd = Math.min(refEnv.length, tgtEnv.length + lag);
    for (let i = iStart; i < iEnd; i++) {
      dot += refEnv[i] * tgtEnv[i - lag];
      count++;
    }
    if (count > 20) {
      const score = dot / count;
      if (score > bestScore) {
        bestScore = score;
        bestLag = lag;
      }
    }
  }

  const refZeroPos = refClip.startTime - refClip.sourceStart / refClip.speed;
  const desiredTgtStart = refZeroPos + bestLag * hopSec + targetClip.sourceStart / targetClip.speed;
  return Math.max(0, Math.round(desiredTgtStart * 100) / 100);
}

/**
 * Reverses an AudioBuffer for backward playback.
 */
export function reverseAudioBuffer(buffer: AudioBuffer, ctx: AudioContext): AudioBuffer {
  const out = ctx.createBuffer(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const src = buffer.getChannelData(c);
    const dst = out.getChannelData(c);
    for (let i = 0; i < src.length; i++) {
      dst[i] = src[src.length - 1 - i];
    }
  }
  return out;
}
