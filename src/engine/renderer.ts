import type {
  AudioVisualizerMode,
  MediaAsset,
  MultiLayoutMode,
  TextOverlay,
  TimelineClip,
  TrackId,
  TrackState,
  VideoEffects,
} from '../types/editor';
import { clamp, clipDuration } from '../utils/time';
import { getTrackOrder } from '../types/editor';
import { renderDemoSceneFrame } from './demoMedia';
import { applyPixelGradeAndChroma, isGradeActive } from './colorEngine';
import {
  estimateKeyframeVelocity,
  evaluateClipTransform,
} from './keyframes';

export interface Point2D {
  x: number;
  y: number;
}

export interface ClipQuad {
  clipId: string;
  tl: Point2D;
  tr: Point2D;
  br: Point2D;
  bl: Point2D;
  center: Point2D;
  pivot: Point2D;
}

export interface RenderContextState {
  time: number;
  width: number;
  height: number;
  clips: TimelineClip[];
  assets: Map<string, MediaAsset>;
  overlays: TextOverlay[];
  trackStates: Record<TrackId, TrackState>;
  videoElements: Map<string, HTMLVideoElement>;
  imageElements: Map<string, HTMLImageElement>;
  visualizerMode?: AudioVisualizerMode;
  spectrumData?: Uint8Array;
  waveformData?: Float32Array;
  bypassCropClipId?: string;
  quadClipId?: string;
}

function buildFilterCss(fx: VideoEffects): string {
  const parts: string[] = [];
  if (fx.brightness !== 100) parts.push(`brightness(${fx.brightness}%)`);
  if (fx.contrast !== 100) parts.push(`contrast(${fx.contrast}%)`);
  if (fx.saturation !== 100) parts.push(`saturate(${fx.saturation}%)`);
  if (fx.hueRotate !== 0) parts.push(`hue-rotate(${fx.hueRotate}deg)`);
  if (fx.blur > 0) parts.push(`blur(${fx.blur}px)`);
  if (fx.sepia > 0) parts.push(`sepia(${fx.sepia}%)`);
  if (fx.grayscale > 0) parts.push(`grayscale(${fx.grayscale}%)`);
  if (fx.invert > 0) parts.push(`invert(${fx.invert}%)`);
  return parts.length > 0 ? parts.join(' ') : 'none';
}

export function getLayoutRect(
  layout: MultiLayoutMode,
  w: number,
  h: number
): { x: number; y: number; rw: number; rh: number; skewY: number; scaleX: number } {
  switch (layout) {
    case 'split-left':
      return { x: 0, y: 0, rw: w / 2, rh: h, skewY: 0, scaleX: 1 };
    case 'split-right':
      return { x: w / 2, y: 0, rw: w / 2, rh: h, skewY: 0, scaleX: 1 };
    case 'split-top':
      return { x: 0, y: 0, rw: w, rh: h / 2, skewY: 0, scaleX: 1 };
    case 'split-bottom':
      return { x: 0, y: h / 2, rw: w, rh: h / 2, skewY: 0, scaleX: 1 };
    case 'pip-br':
      return { x: w * 0.64, y: h * 0.62, rw: w * 0.33, rh: h * 0.33, skewY: 0, scaleX: 1 };
    case 'pip-tr':
      return { x: w * 0.64, y: h * 0.05, rw: w * 0.33, rh: h * 0.33, skewY: 0, scaleX: 1 };
    case 'grid-tl':
      return { x: 0, y: 0, rw: w / 2, rh: h / 2, skewY: 0, scaleX: 1 };
    case 'grid-tr':
      return { x: w / 2, y: 0, rw: w / 2, rh: h / 2, skewY: 0, scaleX: 1 };
    case 'grid-bl':
      return { x: 0, y: h / 2, rw: w / 2, rh: h / 2, skewY: 0, scaleX: 1 };
    case 'grid-br':
      return { x: w / 2, y: h / 2, rw: w / 2, rh: h / 2, skewY: 0, scaleX: 1 };
    case 'spatial-3d-left':
      return { x: w * 0.04, y: h * 0.1, rw: w * 0.45, rh: h * 0.8, skewY: 0.12, scaleX: 0.92 };
    case 'spatial-3d-right':
      return { x: w * 0.51, y: h * 0.1, rw: w * 0.45, rh: h * 0.8, skewY: -0.12, scaleX: 0.92 };
    default:
      return { x: 0, y: 0, rw: w, rh: h, skewY: 0, scaleX: 1 };
  }
}

export function getCoverRect(
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): { ox: number; oy: number; drawW: number; drawH: number } {
  const srcRatio = srcW / Math.max(1, srcH);
  const dstRatio = dstW / Math.max(1, dstH);
  let drawW = dstW;
  let drawH = dstH;
  let ox = 0;
  let oy = 0;

  if (srcRatio > dstRatio) {
    drawW = dstH * srcRatio;
    ox = (dstW - drawW) / 2;
  } else {
    drawH = dstW / srcRatio;
    oy = (dstH - drawH) / 2;
  }
  return { ox, oy, drawW, drawH };
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): void {
  const { ox, oy, drawW, drawH } = getCoverRect(srcW, srcH, dstW, dstH);
  ctx.drawImage(source, ox, oy, drawW, drawH);
}

let layerCanvas: HTMLCanvasElement | null = null;
let gradeCanvas: HTMLCanvasElement | null = null;
let matteCanvas: HTMLCanvasElement | null = null;
let tempCanvasA: HTMLCanvasElement | null = null;
let tempCanvasB: HTMLCanvasElement | null = null;
const lastVideoFrameCache = new Map<string, HTMLCanvasElement>();

function updateVideoFrameCache(assetId: string, video: HTMLVideoElement): void {
  if (!video.videoWidth || !video.videoHeight) return;
  const maxW = 1280;
  const scale = video.videoWidth > maxW ? maxW / video.videoWidth : 1;
  const cw = Math.max(16, Math.round(video.videoWidth * scale));
  const ch = Math.max(16, Math.round(video.videoHeight * scale));
  let cache = lastVideoFrameCache.get(assetId);
  if (!cache) {
    cache = document.createElement('canvas');
    lastVideoFrameCache.set(assetId, cache);
  }
  if (cache.width !== cw) cache.width = cw;
  if (cache.height !== ch) cache.height = ch;
  const cctx = cache.getContext('2d');
  if (!cctx) return;
  try {
    cctx.drawImage(video, 0, 0, cw, ch);
  } catch {
    // ignore transient decode error
  }
}

function ensureCanvas(c: HTMLCanvasElement | null, w: number, h: number): HTMLCanvasElement {
  if (!c) c = document.createElement('canvas');
  if (c.width !== w) c.width = w;
  if (c.height !== h) c.height = h;
  return c;
}

function applyMaskPath(
  ctx: CanvasRenderingContext2D,
  fx: VideoEffects,
  w: number,
  h: number
): void {
  const m = fx.mask;
  const cx = (m.x / 100) * w;
  const cy = (m.y / 100) * h;
  const mw = (m.width / 100) * w;
  const mh = (m.height / 100) * h;

  ctx.beginPath();
  if (m.shape === 'circle') {
    const r = Math.min(mw, mh) / 2;
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
  } else if (m.shape === 'ellipse') {
    ctx.ellipse(cx, cy, mw / 2, mh / 2, 0, 0, Math.PI * 2);
  } else if (m.shape === 'diamond') {
    ctx.moveTo(cx, cy - mh / 2);
    ctx.lineTo(cx + mw / 2, cy);
    ctx.lineTo(cx, cy + mh / 2);
    ctx.lineTo(cx - mw / 2, cy);
    ctx.closePath();
  } else {
    ctx.rect(cx - mw / 2, cy - mh / 2, mw, mh);
  }
}

function drawClipVisual(
  ctx: CanvasRenderingContext2D,
  clip: TimelineClip,
  asset: MediaAsset,
  localTimelineTime: number,
  width: number,
  height: number,
  assets: Map<string, MediaAsset>,
  videoElements: Map<string, HTMLVideoElement>,
  imageElements: Map<string, HTMLImageElement>,
  bypassCropClipId?: string,
  quadClipId?: string
): ClipQuad | null {
  const fx = clip.effects;
  const dur = clipDuration(clip.sourceStart, clip.sourceEnd, clip.speed);
  const rawSrc = clip.reversed
    ? clip.sourceEnd - localTimelineTime * clip.speed
    : clip.sourceStart + localTimelineTime * clip.speed;
  const sourceTime = clamp(rawSrc, 0, Math.max(0, asset.duration - 0.02));

  const tf = evaluateClipTransform(clip, localTimelineTime);
  const rect = getLayoutRect(fx.layout, width, height);

  // Render clip content onto GPU-accelerated isolated layer canvas
  const lw = Math.max(16, Math.round(rect.rw));
  const lh = Math.max(16, Math.round(rect.rh));
  layerCanvas = ensureCanvas(layerCanvas, lw, lh);
  const lctx = layerCanvas.getContext('2d');
  if (!lctx) return null;

  lctx.clearRect(0, 0, lw, lh);

  let capturedQuad: ClipQuad | null = null;
  const mapLayerPointToCanvas = (px: number, py: number): Point2D => {
    if (Math.abs(rect.skewY) > 0.001 || Math.abs(rect.scaleX - 1) > 0.001) {
      return {
        x: rect.x + rect.rw / 2 + (px - rect.rw / 2) * rect.scaleX,
        y: rect.y + rect.rh / 2 + (px - rect.rw / 2) * rect.skewY + (py - rect.rh / 2),
      };
    }
    return { x: rect.x + px, y: rect.y + py };
  };

  const renderRawPass = (
    targetCtx: CanvasRenderingContext2D,
    alpha: number,
    extraDx = 0,
    extraDy = 0,
    captureQuad = false
  ) => {
    targetCtx.save();
    targetCtx.globalAlpha = alpha;
    targetCtx.filter = buildFilterCss(fx);

    // 360° manual pan/tilt/FOV equirectangular projection approximation
    const is360 = fx.vr360.enabled;
    const vrScale = is360 ? clamp(115 / Math.max(40, tf.fov360), 0.9, 2.8) : 1;
    const vrPanX = is360 ? (tf.yaw360 / 180) * lw * 0.48 : 0;
    const vrPanY = is360 ? (tf.pitch360 / 90) * lh * 0.4 : 0;

    // Transform center
    const tx = (tf.panX / 100) * lw * 0.5 + vrPanX + extraDx;
    const ty = (tf.panY / 100) * lh * 0.5 + vrPanY + extraDy;
    const scale = tf.zoom * vrScale;

    targetCtx.translate(lw / 2 + tx, lh / 2 + ty);
    targetCtx.rotate((tf.rotation * Math.PI) / 180);
    targetCtx.scale(fx.flipX ? -scale : scale, fx.flipY ? -scale : scale);
    targetCtx.translate(-lw / 2, -lh / 2);

    // Apply photo-style crop inside the clip's own local frame so moving/rotating carries the cropped cutout
    const hasCrop =
      fx.cropLeft > 0 || fx.cropRight > 0 || fx.cropTop > 0 || fx.cropBottom > 0;
    const cropActive = hasCrop && bypassCropClipId !== clip.id;
    const cl = (fx.cropLeft / 100) * lw;
    const cr = (fx.cropRight / 100) * lw;
    const ct = (fx.cropTop / 100) * lh;
    const cb = (fx.cropBottom / 100) * lh;
    if (cropActive) {
      targetCtx.beginPath();
      targetCtx.rect(cl, ct, Math.max(4, lw - cl - cr), Math.max(4, lh - ct - cb));
      targetCtx.clip();
    }

    let drawnRect = { ox: 0, oy: 0, drawW: lw, drawH: lh };

    if (asset.kind === 'demo') {
      renderDemoSceneFrame(targetCtx, lw, lh, sourceTime);
    } else if (asset.kind === 'image') {
      const img = imageElements.get(asset.id);
      if (img && img.complete && img.naturalWidth > 0) {
        drawnRect = getCoverRect(img.naturalWidth, img.naturalHeight, lw, lh);
        targetCtx.drawImage(img, drawnRect.ox, drawnRect.oy, drawnRect.drawW, drawnRect.drawH);
      } else {
        targetCtx.fillStyle = '#181c24';
        targetCtx.fillRect(0, 0, lw, lh);
      }
    } else if (asset.kind === 'video') {
      const video = videoElements.get(asset.id);
      const cached = lastVideoFrameCache.get(asset.id);
      if (video && video.readyState >= 2 && video.videoWidth > 0 && !video.seeking) {
        drawnRect = getCoverRect(video.videoWidth, video.videoHeight, lw, lh);
        targetCtx.drawImage(video, drawnRect.ox, drawnRect.oy, drawnRect.drawW, drawnRect.drawH);
        updateVideoFrameCache(asset.id, video);
      } else if (cached && cached.width > 0) {
        // Hold last decoded frame while 4K decoder seeks so preview/export NEVER flashes black
        drawnRect = getCoverRect(cached.width, cached.height, lw, lh);
        targetCtx.drawImage(cached, drawnRect.ox, drawnRect.oy, drawnRect.drawW, drawnRect.drawH);
      } else if (video && video.readyState >= 2 && video.videoWidth > 0) {
        drawnRect = getCoverRect(video.videoWidth, video.videoHeight, lw, lh);
        targetCtx.drawImage(video, drawnRect.ox, drawnRect.oy, drawnRect.drawW, drawnRect.drawH);
        updateVideoFrameCache(asset.id, video);
      } else {
        targetCtx.fillStyle = '#111419';
        targetCtx.fillRect(0, 0, lw, lh);
      }
    }

    if (captureQuad && quadClipId === clip.id) {
      const x0 = cropActive ? Math.max(drawnRect.ox, cl) : drawnRect.ox;
      const y0 = cropActive ? Math.max(drawnRect.oy, ct) : drawnRect.oy;
      const x1 = cropActive
        ? Math.min(drawnRect.ox + drawnRect.drawW, lw - cr)
        : drawnRect.ox + drawnRect.drawW;
      const y1 = cropActive
        ? Math.min(drawnRect.oy + drawnRect.drawH, lh - cb)
        : drawnRect.oy + drawnRect.drawH;
      const mat = targetCtx.getTransform();
      const xform = (lx: number, ly: number): Point2D =>
        mapLayerPointToCanvas(
          mat.a * lx + mat.c * ly + mat.e,
          mat.b * lx + mat.d * ly + mat.f
        );
      const tl = xform(x0, y0);
      const tr = xform(x1, y0);
      const br = xform(x1, y1);
      const bl = xform(x0, y1);
      capturedQuad = {
        clipId: clip.id,
        tl,
        tr,
        br,
        bl,
        center: {
          x: (tl.x + tr.x + br.x + bl.x) / 4,
          y: (tl.y + tr.y + br.y + bl.y) / 4,
        },
        pivot: mapLayerPointToCanvas(lw / 2 + tx, lh / 2 + ty),
      };
    }

    targetCtx.restore();
  };

  // Multi-sample motion blur when keyframes move rapidly
  const velocity = estimateKeyframeVelocity(clip, localTimelineTime);
  if (velocity > 1.2) {
    const samples = 4;
    const streak = Math.min(28, velocity * 1.1);
    for (let s = 0; s < samples; s++) {
      const f = (s / (samples - 1) - 0.5) * 2;
      renderRawPass(lctx, 1 / samples, f * streak * 0.4, f * streak * 0.15, s === samples - 1);
    }
  } else {
    renderRawPass(lctx, 1, 0, 0, true);
  }

  // Only invoke CPU readback pixel grading/chroma when actively enabled (keeps 4K rotation/playback GPU-accelerated!)
  if (isGradeActive(fx.grade) || fx.mask.chromaEnabled) {
    gradeCanvas = ensureCanvas(gradeCanvas, lw, lh);
    const gctx = gradeCanvas.getContext('2d', { willReadFrequently: true });
    if (gctx) {
      gctx.clearRect(0, 0, lw, lh);
      gctx.drawImage(layerCanvas, 0, 0);
      const refAsset = fx.grade.colorMatchRefAssetId
        ? assets.get(fx.grade.colorMatchRefAssetId)
        : undefined;
      applyPixelGradeAndChroma(
        gctx,
        lw,
        lh,
        fx.grade,
        fx.mask,
        refAsset?.colorStats
      );
      lctx.clearRect(0, 0, lw, lh);
      lctx.drawImage(gradeCanvas, 0, 0);
    }
  }

  // (Manual photo-style crop is now applied in local clip coordinates inside renderRawPass)

  // Geometric Mask with optional Feather & Invert
  if (fx.mask.shape !== 'none') {
    matteCanvas = ensureCanvas(matteCanvas, lw, lh);
    const mctx = matteCanvas.getContext('2d');
    if (mctx) {
      mctx.clearRect(0, 0, lw, lh);
      mctx.save();
      if (fx.mask.feather > 0) {
        mctx.filter = `blur(${fx.mask.feather}px)`;
      }
      if (fx.mask.invert) {
        mctx.fillStyle = '#fff';
        mctx.fillRect(0, 0, lw, lh);
        mctx.globalCompositeOperation = 'destination-out';
        applyMaskPath(mctx, fx, lw, lh);
        mctx.fill();
      } else {
        applyMaskPath(mctx, fx, lw, lh);
        mctx.fillStyle = '#fff';
        mctx.fill();
      }
      mctx.restore();

      lctx.save();
      lctx.globalCompositeOperation = 'destination-in';
      lctx.drawImage(matteCanvas, 0, 0);
      lctx.restore();
    }
  }

  // Vignette inside layer
  if (fx.vignette > 0) {
    const alpha = clamp(fx.vignette / 100, 0, 1) * 0.82;
    const rad = lctx.createRadialGradient(
      lw / 2, lh / 2, Math.min(lw, lh) * 0.28,
      lw / 2, lh / 2, Math.max(lw, lh) * 0.72
    );
    rad.addColorStop(0, 'rgba(0,0,0,0)');
    rad.addColorStop(1, `rgba(0,0,0,${alpha})`);
    lctx.fillStyle = rad;
    lctx.fillRect(0, 0, lw, lh);
  }

  // Composite onto master canvas with layout rect, optional 3D perspective skew, opacity
  ctx.save();
  ctx.globalAlpha = tf.opacity;
  if (Math.abs(rect.skewY) > 0.001 || Math.abs(rect.scaleX - 1) > 0.001) {
    ctx.translate(rect.x + rect.rw / 2, rect.y + rect.rh / 2);
    ctx.transform(rect.scaleX, rect.skewY, 0, 1, 0, 0);
    ctx.drawImage(layerCanvas, -rect.rw / 2, -rect.rh / 2, rect.rw, rect.rh);
  } else {
    ctx.drawImage(layerCanvas, rect.x, rect.y, rect.rw, rect.rh);
  }

  // Subtle hairline frame for PiP / spatial 3D layouts
  if (fx.layout !== 'full') {
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = Math.max(1, width / 640);
    if (Math.abs(rect.skewY) > 0.001) {
      ctx.strokeRect(-rect.rw / 2, -rect.rh / 2, rect.rw, rect.rh);
    } else {
      ctx.strokeRect(rect.x, rect.y, rect.rw, rect.rh);
    }
  }
  ctx.restore();

  // Subtle 360° horizon badge when editing 360 clip
  if (fx.vr360.enabled && dur > 0) {
    ctx.save();
    ctx.font = '600 10px "JetBrains Mono", monospace';
    ctx.fillStyle = 'rgba(229,160,48,0.85)';
    ctx.fillText(
      `360°  Yaw ${Math.round(tf.yaw360)}° · Pitch ${Math.round(tf.pitch360)}° · FOV ${Math.round(tf.fov360)}°`,
      rect.x + 12,
      rect.y + 20
    );
    ctx.restore();
  }
  return capturedQuad;
}

function drawTrackLayer(
  ctx: CanvasRenderingContext2D,
  track: string,
  state: RenderContextState
): { activeClip: TimelineClip | null; sourceTime: number; quad: ClipQuad | null } {
  if (state.trackStates[track]?.hidden) {
    return { activeClip: null, sourceTime: 0, quad: null };
  }
  const { time, width, height, clips, assets, videoElements, imageElements } = state;
  const trackClips = clips
    .filter((c) => c.track === track)
    .sort((a, b) => a.startTime - b.startTime);

  const activeIndex = trackClips.findIndex((c) => {
    const end = c.startTime + clipDuration(c.sourceStart, c.sourceEnd, c.speed);
    return time >= c.startTime && time < end;
  });

  if (activeIndex < 0) return { activeClip: null, sourceTime: 0, quad: null };
  const clip = trackClips[activeIndex];
  const asset = assets.get(clip.assetId);
  if (!asset) return { activeClip: null, sourceTime: 0, quad: null };

  const localTime = time - clip.startTime;
  const sourceTime = clip.reversed
    ? clip.sourceEnd - localTime * clip.speed
    : clip.sourceStart + localTime * clip.speed;
  const trans = clip.transitionIn;
  const inTransition =
    trans.type !== 'none' && trans.duration > 0.02 && localTime < trans.duration;

  let quad: ClipQuad | null = null;
  if (inTransition) {
    const tNorm = clamp(localTime / trans.duration, 0, 1);
    const p = tNorm * tNorm * (3 - 2 * tNorm);
    const prevClip = activeIndex > 0 ? trackClips[activeIndex - 1] : null;
    const prevAsset = prevClip ? assets.get(prevClip.assetId) : undefined;

    tempCanvasB = ensureCanvas(tempCanvasB, width, height);
    const ctxB = tempCanvasB.getContext('2d');
    if (ctxB) {
      ctxB.clearRect(0, 0, width, height);
      quad = drawClipVisual(ctxB, clip, asset, localTime, width, height, assets, videoElements, imageElements, state.bypassCropClipId, state.quadClipId);
    }

    const hasPrev = Boolean(prevClip && prevAsset);
    if (hasPrev && prevClip && prevAsset) {
      const prevDur = clipDuration(prevClip.sourceStart, prevClip.sourceEnd, prevClip.speed);
      tempCanvasA = ensureCanvas(tempCanvasA, width, height);
      const ctxA = tempCanvasA.getContext('2d');
      if (ctxA) {
        ctxA.clearRect(0, 0, width, height);
        drawClipVisual(ctxA, prevClip, prevAsset, Math.max(0, prevDur - 0.04), width, height, assets, videoElements, imageElements, state.bypassCropClipId);
      }
    }

    if (trans.type === 'crossfade') {
      if (hasPrev && tempCanvasA) ctx.drawImage(tempCanvasA, 0, 0);
      ctx.save();
      ctx.globalAlpha = p;
      ctx.drawImage(tempCanvasB, 0, 0);
      ctx.restore();
    } else if (trans.type === 'fade-black' || trans.type === 'fade-white') {
      const fill = trans.type === 'fade-white' ? '#ffffff' : '#000000';
      if (p < 0.5) {
        if (hasPrev && tempCanvasA) ctx.drawImage(tempCanvasA, 0, 0);
        ctx.save();
        ctx.globalAlpha = p * 2;
        ctx.fillStyle = fill;
        ctx.fillRect(0, 0, width, height);
        ctx.restore();
      } else {
        ctx.drawImage(tempCanvasB, 0, 0);
        ctx.save();
        ctx.globalAlpha = (1 - p) * 2;
        ctx.fillStyle = fill;
        ctx.fillRect(0, 0, width, height);
        ctx.restore();
      }
    } else if (trans.type === 'slide-left') {
      if (hasPrev && tempCanvasA) ctx.drawImage(tempCanvasA, -p * width, 0);
      ctx.drawImage(tempCanvasB, (1 - p) * width, 0);
    } else if (trans.type === 'slide-right') {
      if (hasPrev && tempCanvasA) ctx.drawImage(tempCanvasA, p * width, 0);
      ctx.drawImage(tempCanvasB, -(1 - p) * width, 0);
    } else if (trans.type === 'wipe-up') {
      if (hasPrev && tempCanvasA) ctx.drawImage(tempCanvasA, 0, 0);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, height * (1 - p), width, height * p);
      ctx.clip();
      ctx.drawImage(tempCanvasB, 0, 0);
      ctx.restore();
    } else if (trans.type === 'zoom-in') {
      if (hasPrev && tempCanvasA) ctx.drawImage(tempCanvasA, 0, 0);
      ctx.save();
      ctx.globalAlpha = p;
      const s = 0.78 + p * 0.22;
      ctx.translate(width / 2, height / 2);
      ctx.scale(s, s);
      ctx.translate(-width / 2, -height / 2);
      ctx.drawImage(tempCanvasB, 0, 0);
      ctx.restore();
    }
  } else {
    // Handle Track Matte mode on overlay video tracks (V2, V3...) controlling underlying layer visibility
    if (track !== 'video' && clip.effects.mask.trackMatte !== 'none') {
      ctx.save();
      ctx.globalCompositeOperation =
        clip.effects.mask.trackMatte === 'alpha-invert'
          ? 'destination-out'
          : 'destination-in';
      quad = drawClipVisual(ctx, clip, asset, localTime, width, height, assets, videoElements, imageElements, state.bypassCropClipId, state.quadClipId);
      ctx.restore();
    } else {
      quad = drawClipVisual(ctx, clip, asset, localTime, width, height, assets, videoElements, imageElements, state.bypassCropClipId, state.quadClipId);
    }
  }

  return { activeClip: clip, sourceTime, quad };
}

function drawAudioVisualizer(
  ctx: CanvasRenderingContext2D,
  mode: AudioVisualizerMode,
  width: number,
  height: number,
  spectrum?: Uint8Array,
  waveform?: Float32Array
): void {
  if (mode === 'none') return;
  ctx.save();
  if (mode === 'bars') {
    const count = 48;
    const totalW = width * 0.62;
    const startX = (width - totalW) / 2;
    const barW = totalW / count;
    ctx.fillStyle = 'rgba(229, 160, 48, 0.85)';
    for (let i = 0; i < count; i++) {
      const val = spectrum
        ? (spectrum[Math.floor((i / count) * spectrum.length)] ?? 0) / 255
        : 0.08 + 0.05 * Math.sin(i * 0.7);
      const bh = Math.max(3, val * height * 0.24);
      ctx.fillRect(startX + i * barW + 1.5, height - 30 - bh, Math.max(2, barW - 3), bh);
    }
  } else if (mode === 'waveform' && waveform) {
    ctx.strokeStyle = '#54c4b6';
    ctx.lineWidth = Math.max(2, width / 400);
    ctx.beginPath();
    const startX = width * 0.14;
    const spanW = width * 0.72;
    const baseY = height * 0.82;
    for (let i = 0; i < waveform.length; i++) {
      const x = startX + (i / waveform.length) * spanW;
      const y = baseY + waveform[i] * height * 0.18;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  } else if (mode === 'circle') {
    const cx = width / 2;
    const cy = height / 2;
    const baseR = Math.min(width, height) * 0.2;
    const rays = 60;
    ctx.strokeStyle = 'rgba(229, 160, 48, 0.85)';
    ctx.lineWidth = Math.max(2, width / 420);
    for (let i = 0; i < rays; i++) {
      const angle = (i / rays) * Math.PI * 2;
      const val = spectrum
        ? (spectrum[Math.floor((i / rays) * spectrum.length)] ?? 0) / 255
        : 0.1;
      const len = 6 + val * baseR * 0.65;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(angle) * baseR, cy + Math.sin(angle) * baseR);
      ctx.lineTo(cx + Math.cos(angle) * (baseR + len), cy + Math.sin(angle) * (baseR + len));
      ctx.stroke();
    }
  }
  ctx.restore();
}

export function renderTimelineFrame(
  ctx: CanvasRenderingContext2D,
  state: RenderContextState
): { activeClip: TimelineClip | null; sourceTime: number; selectedClipQuad: ClipQuad | null } {
  const { time, width, height, clips, overlays, trackStates } = state;

  ctx.fillStyle = '#090b0e';
  ctx.fillRect(0, 0, width, height);

  const videoTrackIds = Array.from(
    new Set(clips.filter((c) => c.track.startsWith('video')).map((c) => c.track))
  ).sort((a, b) => getTrackOrder(a) - getTrackOrder(b));

  let topActive: { activeClip: TimelineClip | null; sourceTime: number; selectedClipQuad: ClipQuad | null } = {
    activeClip: null,
    sourceTime: 0,
    selectedClipQuad: null,
  };
  let foundQuad: ClipQuad | null = null;
  for (const tid of videoTrackIds) {
    const res = drawTrackLayer(ctx, tid, state);
    if (res.activeClip) {
      topActive = { activeClip: res.activeClip, sourceTime: res.sourceTime, selectedClipQuad: foundQuad };
    }
    if (res.quad) foundQuad = res.quad;
  }
  topActive.selectedClipQuad = foundQuad;

  const hasAnyVideo = videoTrackIds.length > 0;
  if (!hasAnyVideo) {
    ctx.fillStyle = '#111419';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#667085';
    ctx.font = `500 ${Math.round(height * 0.036)}px "DM Sans", sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(
      'Importez une vidéo, capturez votre écran ou ajoutez un média sur la timeline',
      width / 2,
      height / 2
    );
  }

  // Live audio visualizer overlay
  if (state.visualizerMode && state.visualizerMode !== 'none') {
    drawAudioVisualizer(
      ctx,
      state.visualizerMode,
      width,
      height,
      state.spectrumData,
      state.waveformData
    );
  }

  // Text overlays, animated viral captions, perspective titles & rolling credits
  const scaleFactor = height / 720;
  for (const ov of overlays) {
    if (trackStates[ov.track ?? 'text']?.hidden) continue;
    if (time < ov.startTime || time > ov.startTime + ov.duration) continue;
    renderStyledTextOverlay(ctx, ov, time, width, height, scaleFactor);
  }

  return topActive;
}

function easeOutBack(x: number): number {
  const t = clamp(x, 0, 1);
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}

function renderStyledTextOverlay(
  ctx: CanvasRenderingContext2D,
  ov: TextOverlay,
  time: number,
  width: number,
  height: number,
  scaleFactor: number
): void {
  const style = ov.captionStyle ?? 'classic';
  const localT = Math.max(0, time - ov.startTime);
  const dur = Math.max(0.08, ov.duration);
  const p = clamp(localT / dur, 0, 1);
  const baseFontSize = Math.max(12, Math.round(ov.fontSize * scaleFactor));
  const accent = ov.accentColor || '#5ce1ff';
  const baseColor = ov.color || '#ffffff';
  const outlinePx =
    ov.outlineWidth !== undefined
      ? ov.outlineWidth * scaleFactor
      : style === 'impact-italic' || style === 'comic-highlight'
        ? Math.max(3, baseFontSize * 0.14)
        : 0;

  const transformText = (s: string) =>
    ov.uppercase === true
      ? s.toUpperCase()
      : ov.uppercase === false
        ? s
        : style === 'typewriter' || style === 'classic'
          ? s
          : s.toUpperCase();

  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;

  const x = (ov.x / 100) * width;
  let y = (ov.y / 100) * height;
  const maxTextW = width * 0.86;

  // Compute font family & animation transforms per preset
  let displayLines: string[] = [];
  let lineH = baseFontSize * 1.24;
  let fontSpec = `${ov.bold ? '700' : '500'} ${baseFontSize}px Manrope, "DM Sans", sans-serif`;
  let popScale = 1;
  let skewSlant = 0;

  const words = ov.text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const activeWordIdx =
    words.length > 0 ? Math.min(words.length - 1, Math.floor(p * words.length)) : 0;
  const wordLocalP = words.length > 0 ? (p * words.length) - activeWordIdx : p;

  if (style === 'impact-italic') {
    fontSpec = `italic 900 ${Math.round(baseFontSize * 1.18)}px "Barlow Condensed", "Anton", Impact, sans-serif`;
    lineH = baseFontSize * 1.18;
    skewSlant = -0.14;
    const enterP = ov.wordByWord && words.length > 1 ? clamp(wordLocalP / 0.28, 0, 1) : clamp(localT / 0.18, 0, 1);
    popScale = 0.72 + 0.28 * easeOutBack(enterP);
    if (ov.wordByWord && words.length > 0) {
      displayLines = [transformText(words[activeWordIdx])];
    } else {
      ctx.font = fontSpec;
      displayLines = ov.text.split('\n').flatMap((l) => wrapTextLines(ctx, transformText(l), maxTextW));
    }
  } else if (style === 'neon-cyan') {
    fontSpec = `800 ${baseFontSize}px "Plus Jakarta Sans", Manrope, sans-serif`;
    lineH = baseFontSize * 1.2;
    const enterP = ov.wordByWord && words.length > 1 ? clamp(wordLocalP / 0.3, 0, 1) : clamp(localT / 0.22, 0, 1);
    popScale = 0.86 + 0.14 * easeOutBack(enterP);
    if (ov.wordByWord && words.length > 0) {
      displayLines = [transformText(words[activeWordIdx])];
    } else {
      ctx.font = fontSpec;
      displayLines = ov.text.split('\n').flatMap((l) => wrapTextLines(ctx, transformText(l), maxTextW));
    }
  } else if (style === 'word-pop') {
    fontSpec = `800 ${baseFontSize}px "Plus Jakarta Sans", Manrope, sans-serif`;
    lineH = baseFontSize * 1.2;
    const enterP = ov.wordByWord && words.length > 1 ? clamp(wordLocalP / 0.25, 0, 1) : clamp(localT / 0.18, 0, 1);
    popScale = 0.76 + 0.24 * easeOutBack(enterP);
    if (ov.wordByWord && words.length > 0) {
      displayLines = [transformText(words[activeWordIdx])];
    } else {
      ctx.font = fontSpec;
      displayLines = ov.text.split('\n').flatMap((l) => wrapTextLines(ctx, transformText(l), maxTextW));
    }
  } else if (style === 'typewriter') {
    fontSpec = `700 ${baseFontSize}px "Plus Jakarta Sans", "DM Sans", sans-serif`;
    lineH = baseFontSize * 1.26;
    const fullStr = transformText(ov.text);
    const revealP = clamp(p / 0.78, 0, 1);
    const charCount = Math.max(0, Math.round(revealP * fullStr.length));
    const shown = fullStr.slice(0, charCount);
    ctx.font = fontSpec;
    displayLines = shown.split('\n').flatMap((l) => (l ? wrapTextLines(ctx, l, maxTextW) : ['']));
  } else if (style === 'comic-highlight') {
    fontSpec = `italic 900 ${Math.round(baseFontSize * 1.06)}px "Bangers", "Barlow Condensed", Impact, sans-serif`;
    lineH = baseFontSize * 1.18;
    skewSlant = -0.09;
    popScale = 0.88 + 0.12 * easeOutBack(clamp(localT / 0.2, 0, 1));
    ctx.font = fontSpec;
    displayLines = ov.text.split('\n').flatMap((l) => wrapTextLines(ctx, transformText(l), maxTextW));
  } else if (style === 'fade-glow') {
    fontSpec = `800 ${baseFontSize}px "Plus Jakarta Sans", Manrope, sans-serif`;
    lineH = baseFontSize * 1.16;
    ctx.font = fontSpec;
    displayLines = ov.text.split('\n').flatMap((l) => wrapTextLines(ctx, transformText(l), maxTextW));
  } else {
    ctx.font = fontSpec;
    displayLines = ov.text.split('\n').flatMap((l) => wrapTextLines(ctx, transformText(l), maxTextW));
    lineH = baseFontSize * 1.32;
  }

  ctx.font = fontSpec;
  const blockH = Math.max(1, displayLines.length) * lineH;

  if (ov.rollingCredits) {
    y = height + blockH / 2 - p * (height + blockH + 40);
  }

  ctx.translate(x, y);
  if (ov.perspectiveSkewX !== 0 || ov.perspectiveTilt !== 0 || skewSlant !== 0) {
    ctx.transform(
      1,
      Math.tan((ov.perspectiveTilt * Math.PI) / 180) * 0.45,
      Math.tan((ov.perspectiveSkewX * Math.PI) / 180) * 0.55 + skewSlant,
      1,
      0,
      0
    );
  }
  if (popScale !== 1) ctx.scale(popScale, popScale);

  // Optional background pill box (classic or user-enabled)
  if (ov.background && !ov.rollingCredits && style === 'classic') {
    const widest = Math.max(...displayLines.map((l) => ctx.measureText(l).width), 40);
    const padX = baseFontSize * 0.55;
    const padY = baseFontSize * 0.32;
    ctx.fillStyle = 'rgba(10, 12, 16, 0.78)';
    roundRect(
      ctx,
      -widest / 2 - padX,
      -blockH / 2 - padY,
      widest + padX * 2,
      blockH + padY * 2,
      Math.max(4, baseFontSize * 0.22)
    );
    ctx.fill();
  }

  // Preset-specific painting
  if (style === 'comic-highlight') {
    // Draw phrase word-by-word with active spoken word highlighted in accent color
    let globalWordCursor = 0;
    displayLines.forEach((line, i) => {
      const ly = -blockH / 2 + lineH * (i + 0.5);
      const lineWords = line.split(/\s+/).filter(Boolean);
      const spaceW = ctx.measureText(' ').width * 1.15;
      const wordWidths = lineWords.map((w) => ctx.measureText(w).width);
      const totalLineW =
        wordWidths.reduce((s, w) => s + w, 0) + Math.max(0, lineWords.length - 1) * spaceW;
      let cursorX = -totalLineW / 2;

      lineWords.forEach((w, wi) => {
        const wWidth = wordWidths[wi];
        const isCurrent = globalWordCursor === activeWordIdx;
        const wx = cursorX + wWidth / 2;

        ctx.save();
        ctx.translate(wx, ly);
        if (isCurrent) {
          const wPop = 1 + 0.14 * Math.sin(clamp(wordLocalP / 0.45, 0, 1) * Math.PI);
          ctx.scale(wPop, wPop);
        }
        if (outlinePx > 0) {
          ctx.shadowColor = 'rgba(0,0,0,0.82)';
          ctx.shadowBlur = 10 * scaleFactor;
          ctx.shadowOffsetY = 3 * scaleFactor;
          ctx.strokeStyle = '#07090d';
          ctx.lineWidth = outlinePx * 2;
          ctx.strokeText(w, 0, 0);
          ctx.shadowColor = 'transparent';
        }
        ctx.fillStyle = isCurrent ? accent : baseColor;
        ctx.fillText(w, 0, 0);
        ctx.restore();

        cursorX += wWidth + spaceW;
        globalWordCursor += 1;
      });
    });
  } else if (style === 'typewriter') {
    const cursorOn = Math.floor(localT * 3.5) % 2 === 0 || p < 0.78;
    displayLines.forEach((line, i) => {
      const ly = -blockH / 2 + lineH * (i + 0.5);
      const textW = ctx.measureText(line).width;
      ctx.shadowColor = 'rgba(0,0,0,0.75)';
      ctx.shadowBlur = 8 * scaleFactor;
      ctx.fillStyle = baseColor;
      ctx.fillText(line, 0, ly);

      if (i === displayLines.length - 1 && cursorOn) {
        ctx.shadowColor = 'transparent';
        const curW = Math.max(6 * scaleFactor, baseFontSize * 0.28);
        const curH = baseFontSize * 0.92;
        ctx.fillStyle = baseColor;
        ctx.fillRect(textW / 2 + 5 * scaleFactor, ly - curH / 2, curW, curH);
      }
    });
  } else if (style === 'neon-cyan') {
    displayLines.forEach((line, i) => {
      const ly = -blockH / 2 + lineH * (i + 0.5);
      // Multi-pass luminous glow matching IMG_0565 "MOTION"
      ctx.shadowColor = accent;
      ctx.shadowBlur = 24 * scaleFactor;
      ctx.fillStyle = accent;
      ctx.fillText(line, 0, ly);
      ctx.shadowBlur = 10 * scaleFactor;
      ctx.fillStyle = '#e8fdff';
      ctx.fillText(line, 0, ly);
    });
  } else if (style === 'fade-glow') {
    const revealEdge = clamp(p / 0.85, 0, 1);
    const widest = Math.max(...displayLines.map((l) => ctx.measureText(l).width), 40);
    const grad = ctx.createLinearGradient(-widest * 0.6, 0, widest * 0.6, 0);
    const stopA = clamp(revealEdge - 0.35, 0, 1);
    const stopB = clamp(revealEdge + 0.12, 0, 1);
    grad.addColorStop(0, baseColor);
    grad.addColorStop(stopA, baseColor);
    grad.addColorStop(stopB, 'rgba(255,255,255,0.08)');
    grad.addColorStop(1, 'rgba(255,255,255,0.03)');

    displayLines.forEach((line, i) => {
      const ly = -blockH / 2 + lineH * (i + 0.5);
      ctx.shadowColor = 'rgba(255,255,255,0.35)';
      ctx.shadowBlur = 14 * scaleFactor;
      ctx.fillStyle = grad;
      ctx.fillText(line, 0, ly);
    });
  } else if (style === 'impact-italic') {
    displayLines.forEach((line, i) => {
      const ly = -blockH / 2 + lineH * (i + 0.5);
      // Thick crisp black rounded outline + soft dark outer shadow (exact match for IMG_0564 "LES")
      ctx.shadowColor = 'rgba(0,0,0,0.9)';
      ctx.shadowBlur = 16 * scaleFactor;
      ctx.shadowOffsetY = 4 * scaleFactor;
      ctx.strokeStyle = '#050608';
      ctx.lineWidth = Math.max(outlinePx * 2, baseFontSize * 0.24);
      ctx.strokeText(line, 0, ly);

      ctx.shadowColor = 'transparent';
      ctx.fillStyle = baseColor;
      ctx.fillText(line, 0, ly);
    });
  } else if (style === 'word-pop') {
    displayLines.forEach((line, i) => {
      const ly = -blockH / 2 + lineH * (i + 0.5);
      ctx.shadowColor = 'rgba(0,0,0,0.85)';
      ctx.shadowBlur = 14 * scaleFactor;
      ctx.shadowOffsetY = 3 * scaleFactor;
      if (outlinePx > 0) {
        ctx.strokeStyle = '#07090d';
        ctx.lineWidth = outlinePx * 1.6;
        ctx.strokeText(line, 0, ly);
      }
      ctx.fillStyle = baseColor;
      ctx.fillText(line, 0, ly);
    });
  } else {
    ctx.fillStyle = baseColor;
    ctx.shadowColor = ov.background ? 'transparent' : 'rgba(0,0,0,0.85)';
    ctx.shadowBlur = ov.background ? 0 : 12 * scaleFactor;
    displayLines.forEach((line, i) => {
      const ly = -blockH / 2 + lineH * (i + 0.5);
      ctx.fillText(line, 0, ly);
    });
  }

  ctx.restore();
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const test = current ? `${current} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && current) {
      lines.push(current);
      current = word;
    } else {
      current = test;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
