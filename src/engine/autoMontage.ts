import type {
  AutoMontageResult,
  AutoMontageWeights,
  HighlightCandidate,
  MediaAsset,
  SilenceAnalysisResult,
  VisualAnalysisResult,
} from '../types/editor';
import { createId, clamp } from '../utils/time';
import { scoreTranscriptCues } from './transcriptEngine';

/**
 * Deterministic Multi-Signal Highlight & Action Arc Detector — ZERO AI / ZERO LLM.
 *
 * Combines 5 classical signals onto a unified 0.2s grid:
 *   1. Audio RMS energy (dBFS normalized)
 *   2. Audio Spectral Flux (sudden sonic impacts/drops/applause)
 *   3. Visual Motion Magnitude (pixel-wise luminance difference)
 *   4. Shot Cut Density (PySceneDetect HSV ContentDetector cuts/sec)
 *   5. Rule-based Transcript Score (TF-IDF density + Hook regex + ?/! + WPM pacing)
 *
 * Then applies moving-average smoothing, local peak detection above
 * (mean + sensitivity * stdDev), and expands each peak into a complete
 * [Début -> Action -> Fin] arc snapped to nearby scene cuts or sentence boundaries.
 */

function smoothCurve(arr: Float32Array, radius = 3): Float32Array {
  const out = new Float32Array(arr.length);
  for (let i = 0; i < arr.length; i++) {
    let sum = 0;
    let weightSum = 0;
    for (let k = -radius; k <= radius; k++) {
      const idx = i + k;
      if (idx >= 0 && idx < arr.length) {
        // Triangular kernel
        const w = radius + 1 - Math.abs(k);
        sum += arr[idx] * w;
        weightSum += w;
      }
    }
    out[i] = weightSum > 0 ? sum / weightSum : 0;
  }
  return out;
}

function normalizeCurve(arr: Float32Array): Float32Array {
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < arr.length; i++) {
    if (arr[i] < min) min = arr[i];
    if (arr[i] > max) max = arr[i];
  }
  const range = Math.max(1e-5, max - min);
  const out = new Float32Array(arr.length);
  for (let i = 0; i < arr.length; i++) {
    out[i] = clamp((arr[i] - min) / range, 0, 1);
  }
  return out;
}

export function runAutoMontageAnalysis(
  asset: MediaAsset,
  silenceData: SilenceAnalysisResult | null,
  visualData: VisualAnalysisResult,
  weights: AutoMontageWeights
): AutoMontageResult {
  // Cap curve resolution to ~6000 bins so very long videos (e.g. 212 min) analyze instantly
  const stepSec = Math.max(0.2, asset.duration / 6000);
  const n = Math.max(5, Math.ceil(asset.duration / stepSec));
  const times: number[] = new Array(n);
  const rawEnergy = new Float32Array(n);
  const rawFlux = new Float32Array(n);
  const rawMotion = new Float32Array(n);
  const rawCutDensity = new Float32Array(n);
  const rawTranscript = new Float32Array(n);

  const scoredCues = scoreTranscriptCues(asset.transcript);

  for (let i = 0; i < n; i++) {
    const t = i * stepSec;
    times[i] = t;

    // 1. Audio RMS dBFS & Spectral Flux averaged inside [t, t+stepSec] (when decoded PCM is available)
    if (silenceData && silenceData.frameDb.length > 0) {
      const f0 = Math.min(silenceData.frameDb.length - 1, Math.floor(t / silenceData.hopSec));
      const f1 = Math.min(
        silenceData.frameDb.length - 1,
        Math.max(f0, Math.ceil((t + stepSec) / silenceData.hopSec))
      );
      let sumDb = 0;
      let sumFlux = 0;
      let cnt = 0;
      for (let f = f0; f <= f1; f++) {
        // Clamp floor at -58 dB so dead silence stays near 0
        sumDb += Math.max(-58, silenceData.frameDb[f]);
        sumFlux += silenceData.frameFlux[f];
        cnt++;
      }
      rawEnergy[i] = cnt > 0 ? sumDb / cnt : -58;
      rawFlux[i] = cnt > 0 ? sumFlux / cnt : 0;
    } else {
      rawEnergy[i] = -58;
      rawFlux[i] = 0;
    }

    // 2. Visual motion energy interpolated from visual sample frames
    const vIdx = Math.min(
      visualData.motionEnergy.length - 1,
      Math.max(0, Math.round(t * visualData.sampleFps))
    );
    rawMotion[i] =
      (visualData.motionEnergy[vIdx] ?? 0) * 0.7 +
      (visualData.motionBurstRatio[vIdx] ?? 0) * 40 * 0.3;

    // 3. Shot cut density in a window scaled softly with stepSec
    const cutWindow = Math.max(2.5, stepSec * 4);
    let cutScore = 0;
    for (const cut of visualData.cuts) {
      const dist = Math.abs(cut.time - t);
      if (dist <= cutWindow) {
        cutScore += 1 - dist / cutWindow;
      }
    }
    rawCutDensity[i] = cutScore;

    // 4. Transcript score (TF-IDF + Hook + Punctuation + WPM)
    let cueScore = 0;
    for (const cue of scoredCues) {
      if (t >= cue.start && t <= cue.end) {
        const wpmBoost = clamp((cue.pacingWpm - 90) / 110, 0, 1) * 0.25;
        cueScore = Math.max(
          cueScore,
          cue.hookScore * 0.5 + cue.tfidfScore * 0.3 + wpmBoost
        );
      }
    }
    rawTranscript[i] = cueScore;
  }

  const energyCurve = smoothCurve(normalizeCurve(rawEnergy), 2);
  const fluxCurve = smoothCurve(normalizeCurve(rawFlux), 2);
  const motionCurve = smoothCurve(normalizeCurve(rawMotion), 2);
  const cutDensityCurve = smoothCurve(normalizeCurve(rawCutDensity), 3);
  const transcriptCurve = smoothCurve(normalizeCurve(rawTranscript), 2);

  // Normalize weights to sum = 1 across ACTUALLY available signals
  const hasAudio = Boolean(silenceData && silenceData.frameDb.length > 0);
  const hasVisual = asset.kind === 'video' || asset.kind === 'demo';
  const hasTranscript = scoredCues.length > 0;
  const wEnergy = hasAudio ? weights.audioEnergy : 0;
  const wFlux = hasAudio ? weights.spectralFlux : 0;
  const wMotion = hasVisual ? weights.motion : 0;
  const wCuts = hasVisual ? weights.cutDensity : 0;
  const wText = hasTranscript ? weights.transcript : 0;
  const wTotal = Math.max(0.001, wEnergy + wFlux + wMotion + wCuts + wText);

  const compositeRaw = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    compositeRaw[i] =
      (wEnergy * energyCurve[i] +
        wFlux * fluxCurve[i] +
        wMotion * motionCurve[i] +
        wCuts * cutDensityCurve[i] +
        wText * transcriptCurve[i]) /
      wTotal;
  }
  const compositeCurve = smoothCurve(compositeRaw, 4);

  // Stats for dynamic threshold
  let sum = 0;
  for (let i = 0; i < n; i++) sum += compositeCurve[i];
  const mean = sum / n;
  let sqSum = 0;
  for (let i = 0; i < n; i++) {
    const d = compositeCurve[i] - mean;
    sqSum += d * d;
  }
  const stdDev = Math.sqrt(sqSum / n);
  const thresholdValue = clamp(mean + weights.sensitivity * stdDev, 0.15, 0.92);
  const hysteresisLow = Math.max(0.08, thresholdValue * 0.62);

  // Find local maxima above threshold with minimum peak separation
  const minSeparationBins = Math.max(3, Math.round(weights.minClipDuration / stepSec));
  const rawPeaks: Array<{ idx: number; val: number }> = [];

  for (let i = 2; i < n - 2; i++) {
    const val = compositeCurve[i];
    if (
      val >= thresholdValue &&
      val >= compositeCurve[i - 1] &&
      val >= compositeCurve[i + 1] &&
      val >= compositeCurve[i - 2] &&
      val >= compositeCurve[i + 2]
    ) {
      rawPeaks.push({ idx: i, val });
    }
  }

  // Greedy non-maximum suppression sorted by strongest peaks first
  rawPeaks.sort((a, b) => b.val - a.val);
  const acceptedPeaks: Array<{ idx: number; val: number }> = [];
  for (const peak of rawPeaks) {
    const tooClose = acceptedPeaks.some(
      (p) => Math.abs(p.idx - peak.idx) < minSeparationBins
    );
    if (!tooClose) {
      acceptedPeaks.push(peak);
    }
  }
  acceptedPeaks.sort((a, b) => a.idx - b.idx);

  // Expand each peak into a complete narrative arc:
  // [Début / Mise en place / Explication -> Action / Pic -> Fin / Réaction]
  const candidates: HighlightCandidate[] = acceptedPeaks.map((peak) => {
    const peakTime = times[peak.idx];

    // Give generous backward lead-in so the editor catches the explanation / start of the event
    let startIdx = peak.idx;
    const maxBack = Math.floor((weights.maxClipDuration * 0.65) / stepSec);
    while (
      startIdx > 0 &&
      peak.idx - startIdx < maxBack &&
      compositeCurve[startIdx - 1] > hysteresisLow * 0.85
    ) {
      startIdx--;
    }

    // Give follow-through so the editor catches the outcome / reaction / end of the event
    let endIdx = peak.idx;
    const maxFwd = Math.floor((weights.maxClipDuration * 0.55) / stepSec);
    while (
      endIdx < n - 1 &&
      endIdx - peak.idx < maxFwd &&
      compositeCurve[endIdx + 1] > hysteresisLow * 0.85
    ) {
      endIdx++;
    }

    let start = times[startIdx];
    let end = times[endIdx];

    // Enforce minimum duration around the peak (favoring lead-in context slightly)
    if (end - start < weights.minClipDuration) {
      const pad = weights.minClipDuration - (end - start);
      start = Math.max(0, start - pad * 0.6);
      end = Math.min(asset.duration, end + pad * 0.4);
    }

    // Snap boundaries gently to nearby transcript sentence edges (<= 2.5s) to preserve complete explanations
    const coveringCues = scoredCues.filter((c) => c.end > start && c.start < end);
    if (coveringCues.length > 0) {
      const firstCue = coveringCues[0];
      const lastCue = coveringCues[coveringCues.length - 1];
      if (Math.abs(firstCue.start - start) <= 2.5 && end - firstCue.start <= weights.maxClipDuration + 3) {
        start = Math.max(0, firstCue.start - 0.15);
      }
      if (Math.abs(lastCue.end - end) <= 2.5 && lastCue.end - start <= weights.maxClipDuration + 3) {
        end = Math.min(asset.duration, lastCue.end + 0.22);
      }
    }

    // Snap start/end gently to nearby HSV scene cuts for clean editorial framing
    for (const cut of visualData.cuts) {
      if (Math.abs(cut.time - start) <= 1.2) {
        start = cut.time;
        break;
      }
    }
    for (const cut of visualData.cuts) {
      if (cut.time > start + weights.minClipDuration && Math.abs(cut.time - end) <= 1.0) {
        end = cut.time;
        break;
      }
    }

    // Compute per-signal average breakdown inside [start, end]
    const b0 = Math.max(0, Math.floor(start / stepSec));
    const b1 = Math.min(n - 1, Math.ceil(end / stepSec));
    const len = Math.max(1, b1 - b0 + 1);
    let sE = 0;
    let sF = 0;
    let sM = 0;
    let sC = 0;
    let sT = 0;
    for (let i = b0; i <= b1; i++) {
      sE += energyCurve[i];
      sF += fluxCurve[i];
      sM += motionCurve[i];
      sC += cutDensityCurve[i];
      sT += transcriptCurve[i];
    }

    const breakdown = {
      audioEnergy: Math.round((sE / len) * 100),
      spectralFlux: Math.round((sF / len) * 100),
      motion: Math.round((sM / len) * 100),
      cutDensity: Math.round((sC / len) * 100),
      transcript: Math.round((sT / len) * 100),
    };

    const cutCount = visualData.cuts.filter((c) => c.time >= start && c.time <= end).length;
    const avgWpm =
      coveringCues.length > 0
        ? Math.round(
            coveringCues.reduce((a, c) => a + c.pacingWpm, 0) / coveringCues.length
          )
        : 0;

    // Classify editorial role deterministically
    const role: HighlightCandidate['role'] =
      start < 4
        ? 'intro'
        : breakdown.transcript >= 45 && breakdown.motion < 45
          ? 'context'
          : end >= asset.duration * 0.9 && asset.duration >= 30
            ? 'outro'
            : breakdown.motion >= 50 || breakdown.spectralFlux >= 50 || cutCount >= 2
              ? 'action'
              : 'reaction';

    // Build honest, deterministic explanation strings
    const reasons: string[] = [];
    if (role === 'context') reasons.push('Explication / contexte');
    if (role === 'reaction') reasons.push('Fin de séquence / réaction');
    if (breakdown.audioEnergy >= 55) reasons.push("Pic d'énergie audio");
    if (breakdown.spectralFlux >= 48) reasons.push('Fort flux spectral');
    if (hasVisual && breakdown.motion >= 52) reasons.push('Mouvement visuel intense');
    if (cutCount >= 1) reasons.push(`${cutCount} coupe${cutCount > 1 ? 's' : ''} visuelle${cutCount > 1 ? 's' : ''} HSV`);
    const hookMatches = Array.from(
      new Set(coveringCues.flatMap((c) => c.matchedHooks))
    );
    if (hookMatches.length > 0) {
      reasons.push(hookMatches.slice(0, 2).join(', '));
    }
    if (reasons.length === 0) reasons.push('Arc narratif combiné');

    const hookText = coveringCues.map((c) => c.text).join(' ').slice(0, 120);

    return {
      id: createId('hl'),
      start: Math.round(start * 100) / 100,
      peakTime: Math.round(peakTime * 100) / 100,
      end: Math.round(end * 100) / 100,
      duration: Math.round((end - start) * 100) / 100,
      totalScore: Math.round(clamp(peak.val * 100, 1, 99)),
      breakdown,
      reasons,
      hookText,
      selected: true,
      wpm: avgWpm,
      cutCount,
      role,
    };
  });

  // Merge closely spaced arcs (gap <= 3.5s) into one continuous event instead of chopping it up
  const mergedCandidates: HighlightCandidate[] = [];
  for (const cand of candidates) {
    const prev = mergedCandidates[mergedCandidates.length - 1];
    const gap = prev ? cand.start - prev.end : Infinity;
    const combinedDur = prev ? cand.end - prev.start : 0;
    if (prev && gap <= 3.5 && combinedDur <= weights.maxClipDuration * 1.45) {
      const strong = cand.totalScore >= prev.totalScore ? cand : prev;
      mergedCandidates[mergedCandidates.length - 1] = {
        ...strong,
        start: prev.start,
        end: Math.max(prev.end, cand.end),
        duration: Math.round((Math.max(prev.end, cand.end) - prev.start) * 100) / 100,
        cutCount: prev.cutCount + cand.cutCount,
        reasons: Array.from(new Set([...prev.reasons, ...cand.reasons])).slice(0, 4),
        hookText: prev.hookText || cand.hookText,
        role: prev.role === 'intro' ? 'intro' : strong.role,
      };
    } else if (prev && cand.start < prev.end - 0.3) {
      if (cand.totalScore > prev.totalScore) {
        mergedCandidates[mergedCandidates.length - 1] = cand;
      }
    } else {
      mergedCandidates.push(cand);
    }
  }

  // Always prepend an Intro/Hook segment when includeIntro is enabled and opening isn't covered yet
  const shouldIncludeIntro = weights.includeIntro !== false;
  if (
    shouldIncludeIntro &&
    asset.duration >= 12 &&
    (mergedCandidates.length === 0 || mergedCandidates[0].start > 4)
  ) {
    const maxIntroEnd = Math.min(
      14,
      asset.duration * 0.2,
      mergedCandidates[0] ? Math.max(4, mergedCandidates[0].start - 0.4) : 14
    );
    let introEnd = Math.max(3.5, maxIntroEnd);
    const introCut = visualData.cuts.find((c) => c.time >= 3.2 && c.time <= maxIntroEnd);
    if (introCut) introEnd = introCut.time;
    const introCues = scoredCues.filter((c) => c.start < maxIntroEnd);
    if (introCues.length > 0) {
      const lastIntroCue = introCues[introCues.length - 1];
      if (lastIntroCue.end >= 2.5 && lastIntroCue.end <= maxIntroEnd + 2) {
        introEnd = Math.min(asset.duration, lastIntroCue.end + 0.15);
      }
    }
    mergedCandidates.unshift({
      id: createId('hl_intro'),
      start: 0,
      peakTime: Math.round(introEnd * 0.5 * 100) / 100,
      end: Math.round(introEnd * 100) / 100,
      duration: Math.round(introEnd * 100) / 100,
      totalScore: 88,
      breakdown: {
        audioEnergy: 50,
        spectralFlux: 40,
        motion: 45,
        cutDensity: introCut ? 60 : 20,
        transcript: introCues.length > 0 ? 75 : 25,
      },
      reasons: ['Intro / mise en contexte d’ouverture'],
      hookText: introCues.map((c) => c.text).join(' ').slice(0, 120),
      selected: true,
      wpm: 0,
      cutCount: introCut ? 1 : 0,
      role: 'intro',
    });
  }

  // Assign selective editor-style transitions (mostly hard cuts, occasional transitions on chapter/action jumps)
  let actionTransitionIdx = 0;
  for (let i = 0; i < mergedCandidates.length; i++) {
    const curr = mergedCandidates[i];
    if (i === 0) {
      curr.suggestedTransition = curr.role === 'intro' ? 'fade-black' : 'none';
      continue;
    }
    const prev = mergedCandidates[i - 1];
    const timeJump = Math.max(0, curr.start - prev.end);
    if (curr.role === 'outro' || prev.role === 'intro') {
      curr.suggestedTransition = 'crossfade';
    } else if (timeJump >= 45) {
      curr.suggestedTransition = 'fade-black';
    } else if (curr.role === 'action' && actionTransitionIdx % 3 === 1) {
      curr.suggestedTransition = actionTransitionIdx % 6 === 1 ? 'zoom-in' : 'slide-left';
      actionTransitionIdx++;
    } else if (timeJump >= 15) {
      curr.suggestedTransition = 'crossfade';
    } else {
      if (curr.role === 'action') actionTransitionIdx++;
      curr.suggestedTransition = 'none';
    }
  }

  return {
    assetId: asset.id,
    duration: asset.duration,
    stepSec,
    times,
    energyCurve,
    fluxCurve,
    motionCurve,
    cutDensityCurve,
    transcriptCurve,
    compositeCurve,
    thresholdValue,
    scoredCues,
    cuts: visualData.cuts,
    candidates: mergedCandidates,
  };
}
