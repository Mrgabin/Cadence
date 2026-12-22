import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, RotateCcw } from 'lucide-react';
import type {
  ColorGrade,
  ColorWheelValue,
  HslBandAdjustment,
  LutPresetId,
  MediaAsset,
  TimelineClip,
  TrackId,
  TrackState,
} from '../types/editor';
import { DEFAULT_COLOR_GRADE, LUT_LABELS } from '../types/editor';
import { renderTimelineFrame } from '../engine/renderer';

interface ColorGradingViewProps {
  selectedClip: TimelineClip | null;
  clips: TimelineClip[];
  assets: Map<string, MediaAsset>;
  assetList: MediaAsset[];
  playhead: number;
  trackStates: Record<TrackId, TrackState>;
  videoElements: Map<string, HTMLVideoElement>;
  imageElements: Map<string, HTMLImageElement>;
  onUpdateGrade: (clipId: string, patch: Partial<ColorGrade>) => void;
  onComputeColorMatch: (targetClipId: string, refAssetId: string) => void;
  onResetGrade: (clipId: string) => void;
  onBackToEditor: () => void;
}

function ColorWheel({
  label,
  value,
  onChange,
}: {
  label: string;
  value: ColorWheelValue;
  onChange: (next: ColorWheelValue) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const size = 128;
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const r = size / 2 - 4;
    const cx = size / 2;
    const cy = size / 2;

    ctx.clearRect(0, 0, size, size);
    // Draw HSV radial color wheel
    for (let angle = 0; angle < 360; angle += 2) {
      const start = ((angle - 1) * Math.PI) / 180;
      const end = ((angle + 2) * Math.PI) / 180;
      const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      grad.addColorStop(0, '#2a2e38');
      grad.addColorStop(1, `hsl(${angle}, 82%, 56%)`);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, r, start, end);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();
    }

    // Center crosshair
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - r, cy);
    ctx.lineTo(cx + r, cy);
    ctx.moveTo(cx, cy - r);
    ctx.lineTo(cx, cy + r);
    ctx.stroke();

    // Active puck
    const px = cx + value.x * (r - 6);
    const py = cy - value.y * (r - 6);
    ctx.beginPath();
    ctx.arc(px, py, 6, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#0c0e11';
    ctx.lineWidth = 2;
    ctx.stroke();
  }, [value]);

  const updateFromPointer = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const r = rect.width / 2 - 4;
    const nx = (clientX - (rect.left + rect.width / 2)) / r;
    const ny = -(clientY - (rect.top + rect.height / 2)) / r;
    const mag = Math.hypot(nx, ny);
    const factor = mag > 1 ? 1 / mag : 1;
    onChange({
      ...value,
      x: Math.round(nx * factor * 100) / 100,
      y: Math.round(ny * factor * 100) / 100,
    });
  };
  const updateFromPointerRef = useRef(updateFromPointer);
  updateFromPointerRef.current = updateFromPointer;

  useEffect(() => {
    if (!dragging) return;
    const onMove = (e: PointerEvent) => updateFromPointerRef.current(e.clientX, e.clientY);
    const onUp = () => setDragging(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [dragging]);

  return (
    <div className="flex flex-col items-center gap-2">
      <span className="text-[12px] font-medium text-[#cfd5e0]">{label}</span>
      <canvas
        ref={canvasRef}
        onPointerDown={(e) => {
          updateFromPointer(e.clientX, e.clientY);
          setDragging(true);
        }}
        onDoubleClick={() => onChange({ x: 0, y: 0, luma: 0 })}
        title="Glissez pour teinter · Double-clic pour réinitialiser"
        className="w-[128px] h-[128px] rounded-full cursor-crosshair border border-[#2c3342]"
      />
      <div className="w-full space-y-1">
        <div className="flex justify-between text-[10.5px] text-[#848ea2]">
          <span>Luma</span>
          <span className="font-mono text-[#dce0e8]">
            {value.luma >= 0 ? `+${Math.round(value.luma * 100)}` : Math.round(value.luma * 100)}
          </span>
        </div>
        <input
          type="range"
          min={-1}
          max={1}
          step={0.02}
          value={value.luma}
          onChange={(e) => onChange({ ...value, luma: Number(e.target.value) })}
          className="w-full studio-slider"
        />
      </div>
    </div>
  );
}

export function ColorGradingView({
  selectedClip,
  clips,
  assets,
  assetList,
  playhead,
  trackStates,
  videoElements,
  imageElements,
  onUpdateGrade,
  onComputeColorMatch,
  onResetGrade,
  onBackToEditor,
}: ColorGradingViewProps) {
  const previewRef = useRef<HTMLCanvasElement>(null);
  const curveRef = useRef<HTMLCanvasElement>(null);
  const [activeCurveIdx, setActiveCurveIdx] = useState<number | null>(null);
  const [compareBefore, setCompareBefore] = useState(false);

  const clip = selectedClip ?? clips.find((c) => c.track === 'video') ?? null;
  const grade = clip?.effects.grade ?? DEFAULT_COLOR_GRADE;

  // Render live color grading preview
  useEffect(() => {
    const canvas = previewRef.current;
    if (!canvas) return;
    canvas.width = 768;
    canvas.height = 432;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const effectiveClips =
      compareBefore && clip
        ? clips.map((c) =>
            c.id === clip.id
              ? {
                  ...c,
                  effects: {
                    ...c.effects,
                    grade: {
                      ...DEFAULT_COLOR_GRADE,
                      curvePoints: DEFAULT_COLOR_GRADE.curvePoints.map((p) => ({ ...p })),
                    },
                  },
                }
              : c
          )
        : clips;

    renderTimelineFrame(ctx, {
      time: clip ? Math.max(clip.startTime + 0.05, playhead) : playhead,
      width: 768,
      height: 432,
      clips: effectiveClips,
      assets,
      overlays: [],
      trackStates,
      videoElements,
      imageElements,
    });
  }, [clip, clips, assets, playhead, trackStates, videoElements, imageElements, compareBefore]);

  // Draw interactive tone curve canvas
  useEffect(() => {
    const canvas = curveRef.current;
    if (!canvas) return;
    const size = 210;
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#0d1016';
    ctx.fillRect(0, 0, size, size);

    ctx.strokeStyle = 'rgba(148,163,184,0.14)';
    ctx.lineWidth = 1;
    for (let i = 1; i < 4; i++) {
      const p = (size * i) / 4;
      ctx.beginPath();
      ctx.moveTo(p, 0);
      ctx.lineTo(p, size);
      ctx.moveTo(0, p);
      ctx.lineTo(size, p);
      ctx.stroke();
    }

    // Diagonal neutral guide
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(148,163,184,0.32)';
    ctx.beginPath();
    ctx.moveTo(0, size);
    ctx.lineTo(size, 0);
    ctx.stroke();
    ctx.setLineDash([]);

    const pts = [...grade.curvePoints].sort((a, b) => a.x - b.x);
    ctx.strokeStyle = '#e5a030';
    ctx.lineWidth = 2;
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const x = p.x * size;
      const y = (1 - p.y) * size;
      if (idx === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    pts.forEach((p) => {
      const x = p.x * size;
      const y = (1 - p.y) * size;
      ctx.beginPath();
      ctx.arc(x, y, 5, 0, Math.PI * 2);
      ctx.fillStyle = '#eef0f4';
      ctx.fill();
      ctx.strokeStyle = '#111317';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    });
  }, [grade.curvePoints]);

  const handleCurvePointerDown = (e: React.PointerEvent) => {
    if (!clip || !curveRef.current) return;
    const rect = curveRef.current.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, 1 - (e.clientY - rect.top) / rect.height));
    let bestIdx = 0;
    let bestDist = Infinity;
    grade.curvePoints.forEach((p, idx) => {
      const d = Math.hypot(p.x - nx, p.y - ny);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = idx;
      }
    });
    setActiveCurveIdx(bestIdx);
  };

  useEffect(() => {
    if (activeCurveIdx === null || !clip) return;
    const onMove = (e: PointerEvent) => {
      if (!curveRef.current) return;
      const rect = curveRef.current.getBoundingClientRect();
      const ny = Math.max(0, Math.min(1, 1 - (e.clientY - rect.top) / rect.height));
      const next = grade.curvePoints.map((p, idx) =>
        idx === activeCurveIdx ? { ...p, y: Math.round(ny * 100) / 100 } : p
      );
      onUpdateGrade(clip.id, { curvePoints: next });
    };
    const onUp = () => setActiveCurveIdx(null);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [activeCurveIdx, clip, grade.curvePoints, onUpdateGrade]);

  const updateHslBand = (
    key: 'hslReds' | 'hslSkin' | 'hslGreens' | 'hslBlues',
    patch: Partial<HslBandAdjustment>
  ) => {
    if (!clip) return;
    onUpdateGrade(clip.id, {
      [key]: { ...grade[key], ...patch },
    });
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col lg:flex-row bg-[#0c0e11] overflow-hidden">
      {/* Left: Live Graded Preview & 3-Way Color Wheels */}
      <div className="flex-1 min-w-0 overflow-y-auto studio-scroll p-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <button
              type="button"
              onClick={onBackToEditor}
              className="inline-flex items-center gap-1.5 text-[12px] text-[#8e98aa] hover:text-[#eef0f4] cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Retour à l’éditeur
            </button>
            <h1 className="font-display text-[22px] font-bold tracking-tight text-[#eef0f4]">
              Étalonnage colorimétrique
            </h1>
            <p className="text-[13px] text-[#8e98aa]">
              {clip ? `Plan actif : ${clip.name}` : 'Ajoutez un plan vidéo sur la timeline pour l’étalonner.'}
            </p>
          </div>
          {clip && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onPointerDown={() => setCompareBefore(true)}
                onPointerUp={() => setCompareBefore(false)}
                onPointerLeave={() => setCompareBefore(false)}
                className="px-3 py-1.5 rounded-md bg-[#1a1f28] hover:bg-[#252c38] border border-[#313a4b] text-[12px] text-[#dce0e8] cursor-pointer"
              >
                {compareBefore ? 'Original affiché' : 'Maintenir : Avant / Après'}
              </button>
              <button
                type="button"
                onClick={() => onResetGrade(clip.id)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#1a1f28] hover:bg-[#252c38] border border-[#313a4b] text-[12px] text-[#e5a030] cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Réinitialiser
              </button>
            </div>
          )}
        </div>

        <div className="max-w-[780px] rounded-md overflow-hidden border border-[#262c38] bg-[#080a0d] shadow-xl">
          <canvas ref={previewRef} className="w-full aspect-video block" />
        </div>

        {clip && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 max-w-[780px] pt-2 border-t border-[#1f242e]">
            <ColorWheel
              label="Ombres (Lift)"
              value={grade.lift}
              onChange={(lift) => onUpdateGrade(clip.id, { lift })}
            />
            <ColorWheel
              label="Tons moyens (Gamma)"
              value={grade.gamma}
              onChange={(gamma) => onUpdateGrade(clip.id, { gamma })}
            />
            <ColorWheel
              label="Hautes lumières (Gain)"
              value={grade.gain}
              onChange={(gain) => onUpdateGrade(clip.id, { gain })}
            />
          </div>
        )}
      </div>

      {/* Right: Tone Curve, LUTs, Color Match & Selective HSL */}
      <aside className="w-full lg:w-[320px] shrink-0 bg-[#12151b] border-t lg:border-t-0 lg:border-l border-[#232833] p-5 overflow-y-auto studio-scroll space-y-6">
        {clip && (
          <>
            {/* LUTs */}
            <div className="space-y-2.5">
              <h2 className="text-[13px] font-semibold text-[#eef0f4]">
                LUTs / Profils cinéma
              </h2>
              <select
                value={grade.lut}
                onChange={(e) =>
                  onUpdateGrade(clip.id, { lut: e.target.value as LutPresetId })
                }
                className="w-full rounded-md bg-[#181c24] border border-[#2c3342] px-2.5 py-2 text-[12.5px] text-[#eef0f4]"
              >
                {(Object.keys(LUT_LABELS) as LutPresetId[]).map((id) => (
                  <option key={id} value={id}>
                    {LUT_LABELS[id]}
                  </option>
                ))}
              </select>
              {grade.lut !== 'none' && (
                <div className="space-y-1">
                  <div className="flex justify-between text-[11.5px]">
                    <span className="text-[#8e98aa]">Intensité LUT</span>
                    <span className="font-mono text-[#eef0f4]">{grade.lutIntensity}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={grade.lutIntensity}
                    onChange={(e) =>
                      onUpdateGrade(clip.id, { lutIntensity: Number(e.target.value) })
                    }
                    className="w-full studio-slider"
                  />
                </div>
              )}
            </div>

            {/* RGB Tone Curve */}
            <div className="space-y-2 pt-3 border-t border-[#232833]">
              <div className="flex items-center justify-between">
                <h2 className="text-[13px] font-semibold text-[#eef0f4]">
                  Courbe de tonalité
                </h2>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateGrade(clip.id, {
                      curvePoints: DEFAULT_COLOR_GRADE.curvePoints.map((p) => ({ ...p })),
                    })
                  }
                  className="text-[11px] text-[#e5a030] hover:underline cursor-pointer"
                >
                  Linéaire
                </button>
              </div>
              <canvas
                ref={curveRef}
                onPointerDown={handleCurvePointerDown}
                className="w-[210px] h-[210px] rounded border border-[#2c3342] cursor-ns-resize mx-auto block"
              />
            </div>

            {/* Color Match (Reinhard statistics transfer) */}
            <div className="space-y-2.5 pt-3 border-t border-[#232833]">
              <h2 className="text-[13px] font-semibold text-[#eef0f4]">
                Correspondance des couleurs
              </h2>
              <p className="text-[11px] text-[#7f899d] leading-snug">
                Aligne la moyenne et l’écart-type RVB de ce plan sur un média de référence (méthode Reinhard, sans IA).
              </p>
              <select
                value={grade.colorMatchRefAssetId ?? ''}
                onChange={(e) => {
                  const refId = e.target.value;
                  if (!refId) {
                    onUpdateGrade(clip.id, { colorMatchRefAssetId: undefined });
                  } else {
                    onComputeColorMatch(clip.id, refId);
                  }
                }}
                className="w-full rounded-md bg-[#181c24] border border-[#2c3342] px-2.5 py-1.5 text-[12px] text-[#eef0f4]"
              >
                <option value="">Aucune référence</option>
                {assetList
                  .filter((a) => a.kind !== 'audio')
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
              </select>
              {grade.colorMatchRefAssetId && (
                <div className="space-y-1">
                  <div className="flex justify-between text-[11.5px]">
                    <span className="text-[#8e98aa]">Intensité</span>
                    <span className="font-mono text-[#eef0f4]">
                      {grade.colorMatchStrength}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={grade.colorMatchStrength}
                    onChange={(e) =>
                      onUpdateGrade(clip.id, {
                        colorMatchStrength: Number(e.target.value),
                      })
                    }
                    className="w-full studio-slider"
                  />
                </div>
              )}
            </div>

            {/* Selective HSL */}
            <div className="space-y-3 pt-3 border-t border-[#232833]">
              <h2 className="text-[13px] font-semibold text-[#eef0f4]">
                HSL sélectif
              </h2>
              {(
                [
                  { key: 'hslReds', label: 'Rouges' },
                  { key: 'hslSkin', label: 'Oranges / Peau' },
                  { key: 'hslGreens', label: 'Verts' },
                  { key: 'hslBlues', label: 'Bleus' },
                ] as const
              ).map((band) => {
                const v = grade[band.key];
                return (
                  <div key={band.key} className="space-y-1.5 pb-2 border-b border-[#1c212b] last:border-none">
                    <div className="text-[12px] font-medium text-[#cfd5e0]">
                      {band.label}
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-[10px]">
                      <label className="space-y-0.5 text-[#848ea2]">
                        <span>Teinte {v.hue}°</span>
                        <input
                          type="range"
                          min={-30}
                          max={30}
                          value={v.hue}
                          onChange={(e) =>
                            updateHslBand(band.key, { hue: Number(e.target.value) })
                          }
                          className="w-full studio-slider"
                        />
                      </label>
                      <label className="space-y-0.5 text-[#848ea2]">
                        <span>Sat {v.sat}</span>
                        <input
                          type="range"
                          min={-100}
                          max={100}
                          value={v.sat}
                          onChange={(e) =>
                            updateHslBand(band.key, { sat: Number(e.target.value) })
                          }
                          className="w-full studio-slider"
                        />
                      </label>
                      <label className="space-y-0.5 text-[#848ea2]">
                        <span>Lum {v.lum}</span>
                        <input
                          type="range"
                          min={-100}
                          max={100}
                          value={v.lum}
                          onChange={(e) =>
                            updateHslBand(band.key, { lum: Number(e.target.value) })
                          }
                          className="w-full studio-slider"
                        />
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </aside>
    </div>
  );
}
