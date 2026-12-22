import type { MediaAsset, SceneCut, VisualAnalysisResult } from '../types/editor';
import { renderDemoSceneFrame } from './demoMedia';

/**
 * Classical Computer Vision module — ZERO AI / ZERO ML.
 * Implements PySceneDetect-inspired algorithms:
 *  - HSV ContentDetector: weighted mean absolute delta across Hue, Saturation, Value
 *  - AdaptiveDetector: compares content_val against rolling local average to prevent
 *    false cuts during rapid camera panning
 *  - Motion Histogram Energy: pixel-wise luminance difference magnitude and burst ratio
 */

function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;

  let h = 0;
  if (d > 1e-5) {
    if (max === rn) {
      h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
    } else if (max === gn) {
      h = ((bn - rn) / d + 2) / 6;
    } else {
      h = ((rn - gn) / d + 4) / 6;
    }
  }
  const s = max === 0 ? 0 : d / max;
  const v = max;
  return [h * 255, s * 255, v * 255];
}

function waitForSeek(video: HTMLVideoElement, time: number): Promise<void> {
  return new Promise((resolve) => {
    const onSeeked = () => {
      video.removeEventListener('seeked', onSeeked);
      resolve();
    };
    video.addEventListener('seeked', onSeeked, { once: true });
    video.currentTime = time;
    // Safety fallback in case browser doesn't emit seeked
    setTimeout(() => {
      video.removeEventListener('seeked', onSeeked);
      resolve();
    }, 350);
  });
}

export async function analyzeVisualContent(
  asset: MediaAsset,
  sampleFps = 2.5,
  onProgress?: (pct: number) => void
): Promise<VisualAnalysisResult> {
  const w = 64;
  const h = 36;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  // Cap total seek samples so very long videos (e.g. 212 min) finish quickly without freezing the tab
  const MAX_VISUAL_SAMPLES = 240;
  const rawFrames = Math.max(2, Math.floor(asset.duration * sampleFps));
  const numFrames = Math.min(MAX_VISUAL_SAMPLES, rawFrames);
  const effectiveFps = numFrames / Math.max(0.1, asset.duration);
  const step = asset.duration / Math.max(1, numFrames);
  const times: number[] = new Array(numFrames);
  const hsvDelta = new Float32Array(numFrames);
  const motionEnergy = new Float32Array(numFrames);
  const motionBurstRatio = new Float32Array(numFrames);

  if (!ctx || asset.kind === 'audio' || asset.kind === 'image') {
    for (let i = 0; i < numFrames; i++) {
      times[i] = i * step;
    }
    onProgress?.(100);
    return {
      assetId: asset.id,
      sampleFps: effectiveFps,
      times,
      hsvDelta,
      motionEnergy,
      motionBurstRatio,
      cuts: [],
    };
  }

  const isVeryLong = asset.duration > 1500;
  let videoEl: HTMLVideoElement | null = null;
  try {
    if (asset.kind === 'video' && asset.url) {
      videoEl = document.createElement('video');
      videoEl.src = asset.url;
      videoEl.muted = true;
      videoEl.playsInline = true;
      videoEl.preload = isVeryLong ? 'metadata' : 'auto';
      await new Promise<void>((resolve) => {
        videoEl!.addEventListener('loadeddata', () => resolve(), { once: true });
        setTimeout(resolve, isVeryLong ? 4000 : 1800);
      });
    }

    let prevHsv: Float32Array | null = null;
    let prevLuma: Float32Array | null = null;
    const pixelCount = w * h;

    for (let i = 0; i < numFrames; i++) {
      const t = Math.min(Math.max(0, asset.duration - 0.05), (i + 0.5) * step);
      times[i] = t;

      if (asset.kind === 'demo') {
        renderDemoSceneFrame(ctx, w, h, t);
      } else if (videoEl && videoEl.readyState >= 2) {
        await waitForSeek(videoEl, t);
        ctx.drawImage(videoEl, 0, 0, w, h);
      }

      const img = ctx.getImageData(0, 0, w, h).data;
      const currHsv = new Float32Array(pixelCount * 3);
      const currLuma = new Float32Array(pixelCount);

      for (let p = 0; p < pixelCount; p++) {
        const idx = p * 4;
        const r = img[idx];
        const g = img[idx + 1];
        const b = img[idx + 2];
        const [hv, sv, vv] = rgbToHsv(r, g, b);
        currHsv[p * 3] = hv;
        currHsv[p * 3 + 1] = sv;
        currHsv[p * 3 + 2] = vv;
        currLuma[p] = 0.299 * r + 0.587 * g + 0.114 * b;
      }

      if (prevHsv && prevLuma) {
        let sumH = 0;
        let sumS = 0;
        let sumV = 0;
        let sumMotion = 0;
        let highMotionCount = 0;

        for (let p = 0; p < pixelCount; p++) {
          // Hue is circular [0..255]
          let dh = Math.abs(currHsv[p * 3] - prevHsv[p * 3]);
          if (dh > 127.5) dh = 255 - dh;
          const ds = Math.abs(currHsv[p * 3 + 1] - prevHsv[p * 3 + 1]);
          const dv = Math.abs(currHsv[p * 3 + 2] - prevHsv[p * 3 + 2]);
          sumH += dh;
          sumS += ds;
          sumV += dv;

          const dl = Math.abs(currLuma[p] - prevLuma[p]);
          sumMotion += dl;
          if (dl > 28) highMotionCount++;
        }

        // Weighted PySceneDetect ContentDetector score (HSV average)
        const contentVal = (sumH + sumS + sumV) / (3 * pixelCount);
        hsvDelta[i] = contentVal;
        motionEnergy[i] = sumMotion / pixelCount;
        motionBurstRatio[i] = highMotionCount / pixelCount;
      }

      prevHsv = currHsv;
      prevLuma = currLuma;

      if (i % 5 === 0 || i === numFrames - 1) {
        onProgress?.(Math.round(((i + 1) / numFrames) * 100));
        // Yield to browser UI thread on long videos
        if (videoEl) {
          await new Promise((r) => setTimeout(r, 0));
        }
      }
    }
  } finally {
    if (videoEl) {
      videoEl.pause();
      videoEl.removeAttribute('src');
      videoEl.load();
    }
  }

  // Adaptive threshold shot boundary detection with min_scene_len debounce
  const cuts: SceneCut[] = [];
  const minSceneLenFrames = Math.max(1, Math.round(effectiveFps * 1.2));
  const windowHalf = Math.max(2, Math.round(effectiveFps * 2));
  let lastCutFrame = -minSceneLenFrames;

  for (let i = 1; i < numFrames; i++) {
    let localSum = 0;
    let localCount = 0;
    for (let k = Math.max(1, i - windowHalf); k <= Math.min(numFrames - 1, i + windowHalf); k++) {
      if (k === i) continue;
      localSum += hsvDelta[k];
      localCount++;
    }
    const localMean = localCount > 0 ? localSum / localCount : 10;
    const ratio = hsvDelta[i] / Math.max(2.5, localMean);
    const isHardCut =
      (hsvDelta[i] >= 24 && ratio >= 2.2) || hsvDelta[i] >= 42;

    if (isHardCut && i - lastCutFrame >= minSceneLenFrames) {
      cuts.push({
        time: times[i],
        hsvDelta: Math.round(hsvDelta[i] * 10) / 10,
        adaptiveRatio: Math.round(ratio * 100) / 100,
      });
      lastCutFrame = i;
    }
  }

  return {
    assetId: asset.id,
    sampleFps: effectiveFps,
    times,
    hsvDelta,
    motionEnergy,
    motionBurstRatio,
    cuts,
  };
}

/**
 * Extracts thumbnail filmstrip frames from a video file.
 */
export async function extractVideoThumbnails(
  url: string,
  duration: number,
  count = 8
): Promise<string[]> {
  const thumbs: string[] = [];
  const isVeryLong = duration > 1500;
  const effectiveCount = isVeryLong ? Math.min(count, 4) : count;
  const video = document.createElement('video');
  video.src = url;
  video.muted = true;
  video.playsInline = true;
  video.preload = isVeryLong ? 'metadata' : 'auto';

  try {
    await new Promise<void>((resolve) => {
      video.addEventListener('loadeddata', () => resolve(), { once: true });
      setTimeout(resolve, isVeryLong ? 4000 : 1800);
    });

    if (video.readyState < 2) return thumbs;

    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 90;
    const ctx = canvas.getContext('2d');
    if (!ctx) return thumbs;

    for (let i = 0; i < effectiveCount; i++) {
      const t = Math.min(duration - 0.05, (i + 0.5) * (duration / effectiveCount));
      await waitForSeek(video, Math.max(0, t));
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      thumbs.push(canvas.toDataURL('image/jpeg', 0.65));
    }
  } finally {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }

  return thumbs;
}
