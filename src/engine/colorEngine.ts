import type { ColorGrade, LutPresetId, MaskSettings } from '../types/editor';
import { clamp } from '../utils/time';

/**
 * Pure pixel-level Color Grading, LUTs, Chroma Key & Reinhard Color Match engine.
 * ZERO AI — deterministic color science running on HTML5 Canvas ImageData.
 */

export function buildCurveLut(points: Array<{ x: number; y: number }>): Uint8Array {
  const lut = new Uint8Array(256);
  const sorted = [...points].sort((a, b) => a.x - b.x);
  if (sorted.length < 2) {
    for (let i = 0; i < 256; i++) lut[i] = i;
    return lut;
  }
  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    if (x <= sorted[0].x) {
      lut[i] = Math.round(clamp(sorted[0].y, 0, 1) * 255);
      continue;
    }
    if (x >= sorted[sorted.length - 1].x) {
      lut[i] = Math.round(clamp(sorted[sorted.length - 1].y, 0, 1) * 255);
      continue;
    }
    for (let p = 0; p < sorted.length - 1; p++) {
      const a = sorted[p];
      const b = sorted[p + 1];
      if (x >= a.x && x <= b.x) {
        const t = (x - a.x) / Math.max(0.0001, b.x - a.x);
        const y = a.y + (b.y - a.y) * t;
        lut[i] = Math.round(clamp(y, 0, 1) * 255);
        break;
      }
    }
  }
  return lut;
}

function getLutTint(lut: LutPresetId): {
  shadowTint: [number, number, number];
  highTint: [number, number, number];
  contrast: number;
  sat: number;
} | null {
  switch (lut) {
    case 'teal-orange':
      return { shadowTint: [-18, 8, 22], highTint: [26, 8, -18], contrast: 1.12, sat: 1.1 };
    case 'kodak-warm':
      return { shadowTint: [10, 4, -8], highTint: [20, 12, -10], contrast: 1.06, sat: 1.05 };
    case 'fuji-soft':
      return { shadowTint: [-6, 8, 10], highTint: [6, 10, 4], contrast: 0.94, sat: 0.9 };
    case 'noir-cinema':
      return { shadowTint: [-8, -8, -8], highTint: [10, 10, 10], contrast: 1.32, sat: 0 };
    case 'midnight-blue':
      return { shadowTint: [-22, -6, 26], highTint: [-10, 6, 24], contrast: 1.16, sat: 0.88 };
    case 'golden-sand':
      return { shadowTint: [14, 6, -12], highTint: [30, 18, -16], contrast: 1.08, sat: 1.12 };
    case 'emerald-film':
      return { shadowTint: [-16, 14, 4], highTint: [4, 16, -6], contrast: 1.09, sat: 0.96 };
    default:
      return null;
  }
}

export function isGradeActive(grade: ColorGrade): boolean {
  const zeroWheel = (w: { x: number; y: number; luma: number }) =>
    Math.abs(w.x) < 0.01 && Math.abs(w.y) < 0.01 && Math.abs(w.luma) < 0.01;
  const zeroHsl = (h: { hue: number; sat: number; lum: number }) =>
    Math.abs(h.hue) < 0.5 && Math.abs(h.sat) < 0.5 && Math.abs(h.lum) < 0.5;
  const defaultCurve = grade.curvePoints.every((p) => Math.abs(p.x - p.y) < 0.01);
  return !(
    zeroWheel(grade.lift) &&
    zeroWheel(grade.gamma) &&
    zeroWheel(grade.gain) &&
    zeroHsl(grade.hslReds) &&
    zeroHsl(grade.hslSkin) &&
    zeroHsl(grade.hslGreens) &&
    zeroHsl(grade.hslBlues) &&
    defaultCurve &&
    grade.lut === 'none' &&
    !grade.colorMatchRefAssetId
  );
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      default:
        h = (rn - gn) / d + 4;
        break;
    }
    h *= 60;
  }
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hn = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = l - c / 2;
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hn < 60) { r1 = c; g1 = x; }
  else if (hn < 120) { r1 = x; g1 = c; }
  else if (hn < 180) { g1 = c; b1 = x; }
  else if (hn < 240) { g1 = x; b1 = c; }
  else if (hn < 300) { r1 = x; b1 = c; }
  else { r1 = c; b1 = x; }
  return [
    Math.round(clamp((r1 + m) * 255, 0, 255)),
    Math.round(clamp((g1 + m) * 255, 0, 255)),
    Math.round(clamp((b1 + m) * 255, 0, 255)),
  ];
}

export function computeColorStats(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number
): { mean: [number, number, number]; std: [number, number, number] } {
  const data = ctx.getImageData(0, 0, w, h).data;
  const n = Math.max(1, w * h);
  let sr = 0;
  let sg = 0;
  let sb = 0;
  for (let i = 0; i < data.length; i += 4) {
    sr += data[i];
    sg += data[i + 1];
    sb += data[i + 2];
  }
  const mr = sr / n;
  const mg = sg / n;
  const mb = sb / n;

  let vr = 0;
  let vg = 0;
  let vb = 0;
  for (let i = 0; i < data.length; i += 4) {
    vr += (data[i] - mr) ** 2;
    vg += (data[i + 1] - mg) ** 2;
    vb += (data[i + 2] - mb) ** 2;
  }
  return {
    mean: [mr, mg, mb],
    std: [
      Math.max(6, Math.sqrt(vr / n)),
      Math.max(6, Math.sqrt(vg / n)),
      Math.max(6, Math.sqrt(vb / n)),
    ],
  };
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = parseInt(clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean, 16);
  if (Number.isNaN(n)) return [0, 177, 64];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * Applies curves, Lift/Gamma/Gain color wheels, selective HSL, LUT preset,
 * Reinhard Color Match, and Chroma Key masking on a canvas in-place.
 */
export function applyPixelGradeAndChroma(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  grade: ColorGrade,
  mask: MaskSettings,
  refStats?: { mean: [number, number, number]; std: [number, number, number] }
): void {
  const needsGrade = isGradeActive(grade);
  const needsChroma = mask.chromaEnabled;
  if (!needsGrade && !needsChroma) return;

  const imageData = ctx.getImageData(0, 0, width, height);
  const data = imageData.data;
  const curveLut = buildCurveLut(grade.curvePoints);
  const lutDef = getLutTint(grade.lut);
  const lutStrength = clamp(grade.lutIntensity / 100, 0, 1);

  const hasHsl =
    grade.hslReds.hue !== 0 || grade.hslReds.sat !== 0 || grade.hslReds.lum !== 0 ||
    grade.hslSkin.hue !== 0 || grade.hslSkin.sat !== 0 || grade.hslSkin.lum !== 0 ||
    grade.hslGreens.hue !== 0 || grade.hslGreens.sat !== 0 || grade.hslGreens.lum !== 0 ||
    grade.hslBlues.hue !== 0 || grade.hslBlues.sat !== 0 || grade.hslBlues.lum !== 0;

  // Compute source stats if Color Match active
  let srcMean: [number, number, number] = [128, 128, 128];
  let srcStd: [number, number, number] = [50, 50, 50];
  const doMatch = Boolean(refStats && grade.colorMatchRefAssetId && grade.colorMatchStrength > 0);
  const matchAlpha = clamp(grade.colorMatchStrength / 100, 0, 1);
  if (doMatch) {
    const n = Math.max(1, (data.length / 4) | 0);
    let sr = 0; let sg = 0; let sb = 0;
    for (let i = 0; i < data.length; i += 16) {
      sr += data[i]; sg += data[i + 1]; sb += data[i + 2];
    }
    const samples = Math.max(1, Math.ceil(n / 4));
    srcMean = [sr / samples, sg / samples, sb / samples];
    let vr = 0; let vg = 0; let vb = 0;
    for (let i = 0; i < data.length; i += 16) {
      vr += (data[i] - srcMean[0]) ** 2;
      vg += (data[i + 1] - srcMean[1]) ** 2;
      vb += (data[i + 2] - srcMean[2]) ** 2;
    }
    srcStd = [
      Math.max(8, Math.sqrt(vr / samples)),
      Math.max(8, Math.sqrt(vg / samples)),
      Math.max(8, Math.sqrt(vb / samples)),
    ];
  }

  // Color wheel RGB shifts (x: red/cyan, y: green/magenta + subtle blue balance)
  const wheelToRgb = (w: { x: number; y: number; luma: number }): [number, number, number] => [
    w.x * 48 + w.luma * 42,
    w.y * 44 + w.luma * 42,
    -w.x * 40 - w.y * 20 + w.luma * 42,
  ];
  const liftShift = wheelToRgb(grade.lift);
  const gammaShift = wheelToRgb(grade.gamma);
  const gainShift = wheelToRgb(grade.gain);

  const [keyR, keyG, keyB] = hexToRgb(mask.chromaColor);
  const tol = mask.chromaTolerance;
  const smooth = Math.max(1, mask.chromaSmoothness);

  for (let i = 0; i < data.length; i += 4) {
    let r = data[i];
    let g = data[i + 1];
    let b = data[i + 2];

    if (needsChroma) {
      const dist = Math.hypot(r - keyR, g - keyG, b - keyB);
      if (dist < tol) {
        data[i + 3] = 0;
        continue;
      }
      if (dist < tol + smooth) {
        const edge = (dist - tol) / smooth;
        data[i + 3] = Math.round(data[i + 3] * edge);
      }
    }

    if (needsGrade) {
      // Tone curve
      r = curveLut[r | 0];
      g = curveLut[g | 0];
      b = curveLut[b | 0];

      // 3-way color wheels weighted by luma (shadows, midtones, highlights)
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      const wShadow = Math.pow(1 - lum, 2);
      const wHigh = Math.pow(lum, 2);
      const wMid = 1 - Math.abs(lum - 0.5) * 2;
      r += liftShift[0] * wShadow + gammaShift[0] * wMid + gainShift[0] * wHigh;
      g += liftShift[1] * wShadow + gammaShift[1] * wMid + gainShift[1] * wHigh;
      b += liftShift[2] * wShadow + gammaShift[2] * wMid + gainShift[2] * wHigh;

      // Built-in LUT tint & contrast
      if (lutDef && lutStrength > 0) {
        const lr = (r - 128) * lutDef.contrast + 128 + lutDef.shadowTint[0] * (1 - lum) + lutDef.highTint[0] * lum;
        const lg = (g - 128) * lutDef.contrast + 128 + lutDef.shadowTint[1] * (1 - lum) + lutDef.highTint[1] * lum;
        const lb = (b - 128) * lutDef.contrast + 128 + lutDef.shadowTint[2] * (1 - lum) + lutDef.highTint[2] * lum;
        const lGray = 0.299 * lr + 0.587 * lg + 0.114 * lb;
        const sr = lGray + (lr - lGray) * lutDef.sat;
        const sg = lGray + (lg - lGray) * lutDef.sat;
        const sb = lGray + (lb - lGray) * lutDef.sat;
        r = r + (sr - r) * lutStrength;
        g = g + (sg - g) * lutStrength;
        b = b + (sb - b) * lutStrength;
      }

      // Reinhard Color Match (statistical transfer)
      if (doMatch && refStats) {
        const mr = ((r - srcMean[0]) / srcStd[0]) * refStats.std[0] + refStats.mean[0];
        const mg = ((g - srcMean[1]) / srcStd[1]) * refStats.std[1] + refStats.mean[1];
        const mb = ((b - srcMean[2]) / srcStd[2]) * refStats.std[2] + refStats.mean[2];
        r = r + (mr - r) * matchAlpha;
        g = g + (mg - g) * matchAlpha;
        b = b + (mb - b) * matchAlpha;
      }

      // Selective HSL
      if (hasHsl) {
        const [h, s, l] = rgbToHsl(clamp(r, 0, 255), clamp(g, 0, 255), clamp(b, 0, 255));
        let band = null;
        if (h <= 18 || h >= 340) band = grade.hslReds;
        else if (h > 18 && h <= 52) band = grade.hslSkin;
        else if (h >= 75 && h <= 165) band = grade.hslGreens;
        else if (h >= 190 && h <= 265) band = grade.hslBlues;
        if (band && (band.hue !== 0 || band.sat !== 0 || band.lum !== 0)) {
          const [nr, ng, nb] = hslToRgb(
            h + band.hue,
            clamp(s + band.sat / 100, 0, 1),
            clamp(l + band.lum / 200, 0, 1)
          );
          r = nr;
          g = ng;
          b = nb;
        }
      }

      data[i] = clamp(Math.round(r), 0, 255);
      data[i + 1] = clamp(Math.round(g), 0, 255);
      data[i + 2] = clamp(Math.round(b), 0, 255);
    }
  }

  ctx.putImageData(imageData, 0, 0);
}
