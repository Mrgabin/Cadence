import type {
  ClipAnimType,
  Keyframe,
  KeyframeEasing,
  KeyframeProperty,
  TimelineClip,
} from '../types/editor';
import { clamp, clipDuration } from '../utils/time';

export function applyEasing(t: number, easing: KeyframeEasing): number {
  const x = clamp(t, 0, 1);
  if (easing === 'ease-in') return x * x;
  if (easing === 'ease-out') return 1 - (1 - x) * (1 - x);
  if (easing === 'ease-in-out') return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
  return x;
}

export function evaluateKeyframeProperty(
  keyframes: Keyframe[],
  property: KeyframeProperty,
  localTime: number,
  fallbackValue: number
): number {
  const list = keyframes
    .filter((k) => k.property === property)
    .sort((a, b) => a.time - b.time);

  if (list.length === 0) return fallbackValue;
  if (localTime <= list[0].time) return list[0].value;
  if (localTime >= list[list.length - 1].time) return list[list.length - 1].value;

  for (let i = 0; i < list.length - 1; i++) {
    const a = list[i];
    const b = list[i + 1];
    if (localTime >= a.time && localTime <= b.time) {
      const span = Math.max(0.0001, b.time - a.time);
      const t = applyEasing((localTime - a.time) / span, b.easing);
      return a.value + (b.value - a.value) * t;
    }
  }
  return fallbackValue;
}

export interface EvaluatedTransform {
  panX: number; // %
  panY: number; // %
  zoom: number; // scale multiplier (1 = 100%)
  rotation: number; // deg
  opacity: number; // 0..1
  yaw360: number;
  pitch360: number;
  fov360: number;
}

function applyAnimDelta(
  type: ClipAnimType,
  p: number, // 0 = start of anim, 1 = settled
  out: EvaluatedTransform,
  isExit: boolean
): void {
  const e = isExit ? 1 - p : p; // e goes 0 -> 1 for enter, 1 -> 0 for exit
  if (type === 'none') return;
  if (type === 'fade') {
    out.opacity *= e;
  } else if (type === 'pop') {
    const overshoot = e === 0 ? 0.4 : 0.4 + 0.6 * (1 - Math.pow(1 - e, 3)) + Math.sin(e * Math.PI) * 0.12;
    out.zoom *= overshoot;
    out.opacity *= clamp(e * 1.4, 0, 1);
  } else if (type === 'slide-up') {
    out.panY += (1 - e) * 32;
    out.opacity *= clamp(e * 1.3, 0, 1);
  } else if (type === 'slide-left') {
    out.panX += (1 - e) * 34;
    out.opacity *= clamp(e * 1.3, 0, 1);
  } else if (type === 'zoom-burst') {
    out.zoom *= 1.45 - 0.45 * e;
    out.opacity *= clamp(e * 1.5, 0, 1);
  } else if (type === 'spin') {
    out.rotation += (1 - e) * -90;
    out.zoom *= 0.65 + 0.35 * e;
    out.opacity *= clamp(e * 1.4, 0, 1);
  }
}

export function evaluateClipTransform(
  clip: TimelineClip,
  localTime: number
): EvaluatedTransform {
  const fx = clip.effects;
  const dur = clipDuration(clip.sourceStart, clip.sourceEnd, clip.speed);
  const progress = clamp(localTime / Math.max(0.05, dur), 0, 1);

  const out: EvaluatedTransform = {
    panX: evaluateKeyframeProperty(clip.keyframes, 'panX', localTime, fx.panX),
    panY: evaluateKeyframeProperty(clip.keyframes, 'panY', localTime, fx.panY),
    zoom:
      (evaluateKeyframeProperty(clip.keyframes, 'zoom', localTime, fx.zoom) / 100) *
      (fx.kenBurns ? 1 + progress * 0.14 : 1),
    rotation: evaluateKeyframeProperty(clip.keyframes, 'rotation', localTime, fx.rotation),
    opacity: clamp(
      evaluateKeyframeProperty(clip.keyframes, 'opacity', localTime, fx.opacity) / 100,
      0,
      1
    ),
    yaw360: evaluateKeyframeProperty(clip.keyframes, 'yaw360', localTime, fx.vr360.yaw),
    pitch360: evaluateKeyframeProperty(clip.keyframes, 'pitch360', localTime, fx.vr360.pitch),
    fov360: evaluateKeyframeProperty(clip.keyframes, 'fov360', localTime, fx.vr360.fov),
  };

  const animDur = Math.max(0.15, Math.min(dur * 0.45, fx.animDuration || 0.6));
  if (fx.animIn !== 'none' && localTime < animDur) {
    applyAnimDelta(fx.animIn, localTime / animDur, out, false);
  }
  if (fx.animOut !== 'none' && localTime > dur - animDur) {
    applyAnimDelta(fx.animOut, (localTime - (dur - animDur)) / animDur, out, true);
  }

  // Combo continuous animations
  if (fx.animCombo === 'pulse') {
    out.zoom *= 1 + Math.sin(localTime * 5) * 0.045;
  } else if (fx.animCombo === 'float') {
    out.panY += Math.sin(localTime * 2.4) * 3.2;
    out.rotation += Math.cos(localTime * 1.8) * 1.4;
  } else if (fx.animCombo === 'spin') {
    out.rotation += localTime * 22;
  }

  return out;
}

/**
 * Estimates instantaneous motion velocity from keyframes to drive real multi-sample motion blur.
 */
export function estimateKeyframeVelocity(
  clip: TimelineClip,
  localTime: number
): number {
  if (!clip.effects.motionBlur || clip.keyframes.length < 2) return 0;
  const dt = 0.03;
  const a = evaluateClipTransform(clip, Math.max(0, localTime - dt));
  const b = evaluateClipTransform(clip, localTime + dt);
  return Math.hypot(b.panX - a.panX, b.panY - a.panY) + Math.abs(b.rotation - a.rotation) * 0.6 + Math.abs(b.zoom - a.zoom) * 40;
}
