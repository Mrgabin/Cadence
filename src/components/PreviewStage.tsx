import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Crop,
  Move,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  SkipBack,
  SkipForward,
  StepBack,
  StepForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  AspectRatioMode,
  AudioVisualizerMode,
  MediaAsset,
  TextOverlay,
  TimelineClip,
  TrackId,
  TrackState,
  VideoEffects,
} from '../types/editor';
import { getLayoutRect, renderTimelineFrame, type ClipQuad } from '../engine/renderer';
import { evaluateClipTransform } from '../engine/keyframes';
import { clamp, clipDuration, formatTimecode } from '../utils/time';

export type PreviewCanvasMode = 'none' | 'transform' | 'crop';

interface PreviewStageProps {
  playhead: number;
  previewTime?: number;
  isSkimming?: boolean;
  totalDuration: number;
  isPlaying: boolean;
  isLooping: boolean;
  isMuted: boolean;
  aspectRatio: AspectRatioMode;
  meterLevel: number; // 0..1
  meterDb: number;
  clips: TimelineClip[];
  selectedClip: TimelineClip | null;
  canvasMode: PreviewCanvasMode;
  assets: Map<string, MediaAsset>;
  overlays: TextOverlay[];
  trackStates: Record<TrackId, TrackState>;
  visualizerMode: AudioVisualizerMode;
  spectrumData?: Uint8Array;
  waveformData?: Float32Array;
  videoElements: Map<string, HTMLVideoElement>;
  imageElements: Map<string, HTMLImageElement>;
  onCanvasModeChange: (mode: PreviewCanvasMode) => void;
  onSelectActiveAtPlayhead: () => void;
  onUpdateClipEffects: (clipId: string, patch: Partial<VideoEffects>) => void;
  onTogglePlay: () => void;
  onSeek: (time: number) => void;
  onToggleLoop: () => void;
  onToggleMute: () => void;
  onAspectChange: (mode: AspectRatioMode) => void;
}

export function PreviewStage({
  playhead,
  previewTime,
  isSkimming = false,
  totalDuration,
  isPlaying,
  isLooping,
  isMuted,
  aspectRatio,
  meterLevel,
  meterDb,
  clips,
  selectedClip,
  canvasMode,
  assets,
  overlays,
  trackStates,
  visualizerMode,
  spectrumData,
  waveformData,
  videoElements,
  imageElements,
  onCanvasModeChange,
  onSelectActiveAtPlayhead,
  onUpdateClipEffects,
  onTogglePlay,
  onSeek,
  onToggleLoop,
  onToggleMute,
  onAspectChange,
}: PreviewStageProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [clipQuad, setClipQuad] = useState<ClipQuad | null>(null);
  const [stageSize, setStageSize] = useState<{ w: number; h: number } | null>(null);
  const [snapGuides, setSnapGuides] = useState<{
    xs: number[];
    ys: number[];
    centerHit?: boolean;
    label?: string;
    snapped?: boolean;
  }>({ xs: [], ys: [] });

  const displayTime = previewTime ?? playhead;
  const selectedClipCoversTime = Boolean(
    selectedClip &&
      selectedClip.track.startsWith('video') &&
      displayTime >= selectedClip.startTime &&
      displayTime <
        selectedClip.startTime +
          clipDuration(selectedClip.sourceStart, selectedClip.sourceEnd, selectedClip.speed)
  );
  const canEditFrame = Boolean(selectedClip && selectedClip.track.startsWith('video'));
  const activeMode: PreviewCanvasMode = canEditFrame && selectedClipCoversTime ? canvasMode : 'none';

  const canvasDims =
    aspectRatio === '9:16'
      ? { w: 405, h: 720 }
      : aspectRatio === '4:5'
        ? { w: 540, h: 675 }
        : aspectRatio === '1:1'
          ? { w: 640, h: 640 }
          : { w: 960, h: 540 };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (canvas.width !== canvasDims.w) canvas.width = canvasDims.w;
    if (canvas.height !== canvasDims.h) canvas.height = canvasDims.h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const res = renderTimelineFrame(ctx, {
      time: displayTime,
      width: canvas.width,
      height: canvas.height,
      clips,
      assets,
      overlays,
      trackStates,
      visualizerMode,
      spectrumData,
      waveformData,
      videoElements,
      imageElements,
      bypassCropClipId: activeMode === 'crop' && selectedClip ? selectedClip.id : undefined,
      quadClipId: activeMode === 'transform' && selectedClip ? selectedClip.id : undefined,
    });

    const nextQ = res.selectedClipQuad;
    setClipQuad((prev) => {
      if (!nextQ && !prev) return prev;
      if (!nextQ || !prev || nextQ.clipId !== prev.clipId) return nextQ;
      const moved =
        Math.hypot(nextQ.tl.x - prev.tl.x, nextQ.tl.y - prev.tl.y) > 0.35 ||
        Math.hypot(nextQ.tr.x - prev.tr.x, nextQ.tr.y - prev.tr.y) > 0.35 ||
        Math.hypot(nextQ.br.x - prev.br.x, nextQ.br.y - prev.br.y) > 0.35 ||
        Math.hypot(nextQ.bl.x - prev.bl.x, nextQ.bl.y - prev.bl.y) > 0.35;
      return moved ? nextQ : prev;
    });
  }, [
    displayTime,
    clips,
    assets,
    overlays,
    trackStates,
    visualizerMode,
    spectrumData,
    waveformData,
    videoElements,
    imageElements,
    canvasDims.w,
    canvasDims.h,
    activeMode,
    selectedClip,
  ]);

  // Keep the bordered preview box strictly aspect-locked to canvasDims so no black strip appears inside the border
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const updateSize = () => {
      const style = window.getComputedStyle(vp);
      const padX = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      const padY = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
      // Reserve space for the VU meter when visible (>= 640px) + gap
      const vuReserve = window.innerWidth >= 640 ? 36 : 0;
      const maxW = aspectRatio === '16:9' ? 960 : 1200;
      const availW = Math.max(120, Math.min(maxW, vp.clientWidth - padX - vuReserve));
      const availH = Math.max(90, vp.clientHeight - padY);
      const fit = Math.min(availW / canvasDims.w, availH / canvasDims.h);
      const w = Math.max(120, Math.floor(canvasDims.w * fit));
      const h = Math.max(90, Math.floor(canvasDims.h * fit));
      setStageSize((prev) => (prev && prev.w === w && prev.h === h ? prev : { w, h }));
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(vp);
    window.addEventListener('resize', updateSize);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', updateSize);
    };
  }, [canvasDims.w, canvasDims.h, aspectRatio]);

  const localClipTime = selectedClip ? Math.max(0, displayTime - selectedClip.startTime) : 0;
  const evaluatedTf = selectedClip ? evaluateClipTransform(selectedClip, localClipTime) : null;
  const layoutRect = selectedClip
    ? getLayoutRect(selectedClip.effects.layout, canvasDims.w, canvasDims.h)
    : { x: 0, y: 0, rw: canvasDims.w, rh: canvasDims.h, skewY: 0, scaleX: 1 };
  const fx = selectedClip?.effects;

  // Map frameRef client box to the exact object-contain rendered canvas rect
  const getCanvasDisplayRect = (rect: DOMRect) => {
    const scale = Math.min(rect.width / canvasDims.w, rect.height / canvasDims.h);
    const drawW = canvasDims.w * scale;
    const drawH = canvasDims.h * scale;
    return {
      left: rect.left + (rect.width - drawW) / 2,
      top: rect.top + (rect.height - drawH) / 2,
      width: Math.max(1, drawW),
      height: Math.max(1, drawH),
      scale: Math.max(0.001, scale),
    };
  };

  const getPivotClient = (rect: DOMRect) => {
    const disp = getCanvasDisplayRect(rect);
    const lW = (layoutRect.rw / canvasDims.w) * disp.width;
    const lH = (layoutRect.rh / canvasDims.h) * disp.height;
    if (clipQuad && selectedClip && clipQuad.clipId === selectedClip.id) {
      return {
        lW,
        lH,
        cx: disp.left + (clipQuad.pivot.x / canvasDims.w) * disp.width,
        cy: disp.top + (clipQuad.pivot.y / canvasDims.h) * disp.height,
      };
    }
    const tf = evaluatedTf;
    const lLeft = disp.left + (layoutRect.x / canvasDims.w) * disp.width;
    const lTop = disp.top + (layoutRect.y / canvasDims.h) * disp.height;
    return {
      lW,
      lH,
      cx: lLeft + lW / 2 + ((tf?.panX ?? 0) / 100) * lW * 0.5,
      cy: lTop + lH / 2 + ((tf?.panY ?? 0) / 100) * lH * 0.5,
    };
  };

  const startMoveDrag = (e: React.PointerEvent) => {
    if (!selectedClip || !frameRef.current) return;
    e.stopPropagation();
    e.preventDefault();
    const rect = frameRef.current.getBoundingClientRect();
    const disp = getCanvasDisplayRect(rect);
    const lW = (layoutRect.rw / canvasDims.w) * disp.width;
    const lH = (layoutRect.rh / canvasDims.h) * disp.height;
    const startX = e.clientX;
    const startY = e.clientY;
    const initPanX = selectedClip.effects.panX;
    const initPanY = selectedClip.effects.panY;
    const halfW = layoutRect.rw * 0.5;
    const halfH = layoutRect.rh * 0.5;

    // Record starting canvas-space bounding box of the clip for exact center/edge magnetic snapping
    const q = clipQuad && clipQuad.clipId === selectedClip.id ? clipQuad : null;
    const startCenterX = q ? q.center.x : layoutRect.x + halfW + (initPanX / 100) * halfW;
    const startCenterY = q ? q.center.y : layoutRect.y + halfH + (initPanY / 100) * halfH;
    const startMinX = q ? Math.min(q.tl.x, q.tr.x, q.br.x, q.bl.x) : startCenterX - halfW;
    const startMaxX = q ? Math.max(q.tl.x, q.tr.x, q.br.x, q.bl.x) : startCenterX + halfW;
    const startMinY = q ? Math.min(q.tl.y, q.tr.y, q.br.y, q.bl.y) : startCenterY - halfH;
    const startMaxY = q ? Math.max(q.tl.y, q.tr.y, q.br.y, q.bl.y) : startCenterY + halfH;
    const SNAP_PX = 12;

    const onMove = (ev: PointerEvent) => {
      let shiftX = (ev.clientX - startX) / disp.scale;
      let shiftY = (ev.clientY - startY) / disp.scale;
      const xs: number[] = [];
      const ys: number[] = [];
      let centerXHit = false;
      let centerYHit = false;

      if (!ev.altKey) {
        // Horizontal magnetic snap: center, left frame border, right frame border
        const xCandidates = [
          { delta: canvasDims.w / 2 - (startCenterX + shiftX), guide: canvasDims.w / 2, isCenter: true },
          { delta: 0 - (startMinX + shiftX), guide: 0, isCenter: false },
          { delta: canvasDims.w - (startMaxX + shiftX), guide: canvasDims.w, isCenter: false },
        ];
        const bestX = xCandidates.reduce((a, b) => (Math.abs(b.delta) < Math.abs(a.delta) ? b : a));
        if (Math.abs(bestX.delta) <= SNAP_PX) {
          shiftX += bestX.delta;
          xs.push(bestX.guide);
          centerXHit = bestX.isCenter;
        }

        // Vertical magnetic snap: center, top frame border, bottom frame border
        const yCandidates = [
          { delta: canvasDims.h / 2 - (startCenterY + shiftY), guide: canvasDims.h / 2, isCenter: true },
          { delta: 0 - (startMinY + shiftY), guide: 0, isCenter: false },
          { delta: canvasDims.h - (startMaxY + shiftY), guide: canvasDims.h, isCenter: false },
        ];
        const bestY = yCandidates.reduce((a, b) => (Math.abs(b.delta) < Math.abs(a.delta) ? b : a));
        if (Math.abs(bestY.delta) <= SNAP_PX) {
          shiftY += bestY.delta;
          ys.push(bestY.guide);
          centerYHit = bestY.isCenter;
        }
      }

      const nextPanX = clamp(initPanX + (shiftX / Math.max(1, halfW)) * 100, -220, 220);
      const nextPanY = clamp(initPanY + (shiftY / Math.max(1, halfH)) * 100, -220, 220);
      const roundedX = Math.round(nextPanX * 10) / 10;
      const roundedY = Math.round(nextPanY * 10) / 10;

      // Avoid unused var warning if lW/lH used only for bounds
      void lW;
      void lH;

      setSnapGuides({
        xs,
        ys,
        centerHit: centerXHit && centerYHit,
        snapped: xs.length > 0 || ys.length > 0,
        label:
          centerXHit && centerYHit
            ? 'Centré'
            : xs.length > 0 || ys.length > 0
              ? 'Aligné bord'
              : undefined,
      });

      onUpdateClipEffects(selectedClip.id, {
        panX: roundedX,
        panY: roundedY,
      });
    };
    const onUp = () => {
      setSnapGuides({ xs: [], ys: [] });
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const startScaleDrag = (e: React.PointerEvent) => {
    if (!selectedClip || !frameRef.current) return;
    e.stopPropagation();
    e.preventDefault();
    const rect = frameRef.current.getBoundingClientRect();
    const { cx, cy } = getPivotClient(rect);
    const startDist = Math.max(12, Math.hypot(e.clientX - cx, e.clientY - cy));
    const initZoom = selectedClip.effects.zoom;

    // Precompute exact zoom factors where any corner touches the preview frame edges
    const q = clipQuad && clipQuad.clipId === selectedClip.id ? clipQuad : null;
    const edgeTargets: Array<{ zoom: number; guideX?: number; guideY?: number }> = [];
    if (q) {
      const pv = q.pivot;
      const corners = [q.tl, q.tr, q.br, q.bl];
      for (const p of corners) {
        const vx = p.x - pv.x;
        const vy = p.y - pv.y;
        if (vx < -1) edgeTargets.push({ zoom: initZoom * ((0 - pv.x) / vx), guideX: 0 });
        if (vx > 1) edgeTargets.push({ zoom: initZoom * ((canvasDims.w - pv.x) / vx), guideX: canvasDims.w });
        if (vy < -1) edgeTargets.push({ zoom: initZoom * ((0 - pv.y) / vy), guideY: 0 });
        if (vy > 1) edgeTargets.push({ zoom: initZoom * ((canvasDims.h - pv.y) / vy), guideY: canvasDims.h });
      }
    }

    const onMove = (ev: PointerEvent) => {
      const dist = Math.max(12, Math.hypot(ev.clientX - cx, ev.clientY - cy));
      let nextZoom = clamp(initZoom * (dist / startDist), 20, 300);
      const xs: number[] = [];
      const ys: number[] = [];
      let snapped = false;

      if (!ev.altKey) {
        // Snap to 100% native fit first if close
        if (Math.abs(nextZoom - 100) <= 4.5) {
          nextZoom = 100;
          snapped = true;
          xs.push(canvasDims.w / 2);
          ys.push(canvasDims.h / 2);
        } else if (edgeTargets.length > 0) {
          // Snap whenever a video corner hits a canvas edge (within ~10 canvas px equivalent)
          let bestTarget: { zoom: number; guideX?: number; guideY?: number; pxDiff: number } | null = null;
          for (const t of edgeTargets) {
            if (t.zoom < 20 || t.zoom > 300) continue;
            const ratioDiff = Math.abs(nextZoom - t.zoom) / Math.max(1, initZoom);
            const approxPxDiff = ratioDiff * Math.max(layoutRect.rw, layoutRect.rh) * 0.5;
            if (approxPxDiff <= 10 && (!bestTarget || approxPxDiff < bestTarget.pxDiff)) {
              bestTarget = { ...t, pxDiff: approxPxDiff };
            }
          }
          if (bestTarget) {
            nextZoom = bestTarget.zoom;
            snapped = true;
            if (bestTarget.guideX !== undefined) xs.push(bestTarget.guideX);
            if (bestTarget.guideY !== undefined) ys.push(bestTarget.guideY);
          }
        }
      }

      const roundedZoom = Math.round(nextZoom * 10) / 10;
      setSnapGuides({
        xs,
        ys,
        snapped,
        label: snapped
          ? roundedZoom === 100
            ? '100% (Cadre)'
            : `${Math.round(roundedZoom)}% · Bord`
          : `${Math.round(roundedZoom)}%`,
      });
      onUpdateClipEffects(selectedClip.id, { zoom: roundedZoom });
    };
    const onUp = () => {
      setSnapGuides({ xs: [], ys: [] });
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const startRotateDrag = (e: React.PointerEvent) => {
    if (!selectedClip || !frameRef.current) return;
    e.stopPropagation();
    e.preventDefault();
    const rect = frameRef.current.getBoundingClientRect();
    const { cx, cy } = getPivotClient(rect);
    const SNAP_ANGLES = [-180, -135, -90, -45, 0, 45, 90, 135, 180];

    const onMove = (ev: PointerEvent) => {
      let deg = (Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180) / Math.PI + 90;
      if (deg > 180) deg -= 360;
      if (deg < -180) deg += 360;

      let snapped = false;
      if (ev.shiftKey) {
        deg = Math.round(deg / 15) * 15;
        snapped = true;
      } else if (!ev.altKey) {
        for (const target of SNAP_ANGLES) {
          if (Math.abs(deg - target) <= 5.5) {
            deg = target;
            snapped = true;
            break;
          }
        }
      }
      const rounded = Math.round(deg);
      const isCardinal = rounded === 0 || Math.abs(rounded) === 90 || Math.abs(rounded) === 180;
      const pvX = clipQuad?.pivot.x ?? canvasDims.w / 2;
      const pvY = clipQuad?.pivot.y ?? canvasDims.h / 2;
      setSnapGuides({
        xs: snapped && isCardinal ? [pvX] : [],
        ys: snapped && isCardinal ? [pvY] : [],
        snapped,
        label: `${rounded}°${snapped ? ' (aimanté)' : ''}`,
      });
      onUpdateClipEffects(selectedClip.id, { rotation: rounded });
    };
    const onUp = () => {
      setSnapGuides({ xs: [], ys: [] });
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const startCropDrag = (
    e: React.PointerEvent,
    edges: { top?: boolean; bottom?: boolean; left?: boolean; right?: boolean }
  ) => {
    if (!selectedClip || !frameRef.current) return;
    e.stopPropagation();
    e.preventDefault();
    const rect = frameRef.current.getBoundingClientRect();
    const { lW, lH } = getPivotClient(rect);
    const startX = e.clientX;
    const startY = e.clientY;
    const clipFx = selectedClip.effects;
    const init = {
      top: clipFx.cropTop,
      bottom: clipFx.cropBottom,
      left: clipFx.cropLeft,
      right: clipFx.cropRight,
    };
    const scale = Math.max(0.2, (evaluatedTf?.zoom ?? clipFx.zoom / 100));
    const rad = (-(evaluatedTf?.rotation ?? clipFx.rotation) * Math.PI) / 180;
    const cosR = Math.cos(rad);
    const sinR = Math.sin(rad);

    const onMove = (ev: PointerEvent) => {
      const sdx = ev.clientX - startX;
      const sdy = ev.clientY - startY;
      const ldx = ((sdx * cosR - sdy * sinR) / (Math.max(1, lW) * scale)) * 100 * (clipFx.flipX ? -1 : 1);
      const ldy = ((sdx * sinR + sdy * cosR) / (Math.max(1, lH) * scale)) * 100 * (clipFx.flipY ? -1 : 1);

      const patch: Partial<VideoEffects> = {};
      if (edges.left) patch.cropLeft = Math.round(clamp(init.left + ldx, 0, 90 - init.right));
      if (edges.right) patch.cropRight = Math.round(clamp(init.right - ldx, 0, 90 - init.left));
      if (edges.top) patch.cropTop = Math.round(clamp(init.top + ldy, 0, 90 - init.bottom));
      if (edges.bottom) patch.cropBottom = Math.round(clamp(init.bottom - ldy, 0, 90 - init.top));
      onUpdateClipEffects(selectedClip.id, patch);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };



  return (
    <section className="flex-1 min-w-0 min-h-0 flex flex-col bg-[#0c0e11]">
      {/* Canvas Viewport */}
      <div
        ref={viewportRef}
        className="flex-1 min-h-0 px-5 pt-4 pb-2 flex items-center justify-center gap-3 overflow-hidden relative"
      >
        {/* Contextual HUD when editing transform or crop */}
        {activeMode !== 'none' && selectedClip && fx && (
          <div className="absolute top-2 left-1/2 -translate-x-1/2 z-30 flex items-center gap-2.5 px-3 py-1 rounded-md bg-[#161b24]/95 border border-[#323b4d] shadow-xl text-[11px] whitespace-nowrap">
            {activeMode === 'transform' ? (
              <>
                <span className="text-[#f2be63] font-medium">Cadre libre</span>
                <span className="font-mono text-[#b8c1d1] tabular-nums">
                  X {Math.round(fx.panX)}% · Y {Math.round(fx.panY)}% · {Math.round(fx.zoom)}% · {Math.round(fx.rotation)}°
                </span>
                <button
                  type="button"
                  onClick={() => onUpdateClipEffects(selectedClip.id, { panX: 0, panY: 0 })}
                  title="Ramener uniquement le centre au milieu du cadre (garde la rotation et le zoom)"
                  className="inline-flex items-center gap-1 text-[#7de0d2] hover:text-[#eef0f4] cursor-pointer"
                >
                  Centrer
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateClipEffects(selectedClip.id, { panX: 0, panY: 0, zoom: 100, rotation: 0 })
                  }
                  title="Réinitialiser position, zoom et rotation"
                  className="inline-flex items-center gap-1 text-[#9aa4b6] hover:text-[#eef0f4] cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  Réinit.
                </button>
              </>
            ) : (
              <>
                <span className="text-[#7de0d2] font-medium">Recadrage photo</span>
                <span className="font-mono text-[#b8c1d1] tabular-nums">
                  H {fx.cropTop}% · B {fx.cropBottom}% · G {fx.cropLeft}% · D {fx.cropRight}%
                </span>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateClipEffects(selectedClip.id, { cropTop: 0, cropBottom: 0, cropLeft: 0, cropRight: 0 })
                  }
                  className="inline-flex items-center gap-1 text-[#9aa4b6] hover:text-[#eef0f4] cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  Réinit.
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => onCanvasModeChange('none')}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#e5a030] text-[#111317] font-semibold cursor-pointer"
            >
              <Check className="w-3 h-3" />
              OK
            </button>
          </div>
        )}

        {isSkimming && (
          <div className="absolute top-2 right-4 z-30 px-2 py-0.5 rounded bg-[#0f1722]/95 border border-[#54c4b6]/50 text-[#7de0d2] font-mono text-[10.5px] tabular-nums pointer-events-none">
            Survol · {formatTimecode(displayTime)}
          </div>
        )}

        <div
          ref={frameRef}
          onClick={() => {
            onSelectActiveAtPlayhead();
          }}
          style={
            stageSize
              ? { width: `${stageSize.w}px`, height: `${stageSize.h}px` }
              : { aspectRatio: `${canvasDims.w} / ${canvasDims.h}`, maxHeight: '100%', maxWidth: '100%' }
          }
          title="Cliquer pour sélectionner le plan et le déplacer / redimensionner / pivoter (Alt pour désactiver le magnétisme)"
          className={`shrink-0 bg-[#07090b] rounded-sm shadow-2xl relative ${
            activeMode === 'none'
              ? 'overflow-hidden cursor-pointer ring-1 ring-[#2a3140]'
              : 'overflow-visible ring-1 ring-[#e5a030]/55'
          }`}
        >
          <canvas
            ref={canvasRef}
            className="w-full h-full block rounded-sm"
          />

          {/* Live magnetic snap guide pill */}
          {activeMode === 'transform' && snapGuides.label && (
            <div
              className={`absolute bottom-2 left-1/2 -translate-x-1/2 z-30 px-2 py-0.5 rounded font-mono text-[10.5px] tabular-nums pointer-events-none shadow-lg border ${
                snapGuides.snapped
                  ? 'bg-[#0f2422]/95 border-[#54c4b6] text-[#7de0d2]'
                  : 'bg-[#161b24]/95 border-[#323b4d] text-[#dce0e8]'
              }`}
            >
              {snapGuides.label}
            </div>
          )}

          {/* Pixel-locked SVG Transform Overlay driven directly by renderer's 2D Canvas matrix */}
          {activeMode === 'transform' && fx && clipQuad && selectedClip && clipQuad.clipId === selectedClip.id && (() => {
            const { tl, tr, br, bl, center } = clipQuad;
            const midTop = { x: (tl.x + tr.x) / 2, y: (tl.y + tr.y) / 2 };
            const ex = tr.x - tl.x;
            const ey = tr.y - tl.y;
            const eLen = Math.max(1, Math.hypot(ex, ey));
            // Outward unit normal pointing away from quad center
            let nx = ey / eLen;
            let ny = -ex / eLen;
            const toOutX = midTop.x - center.x;
            const toOutY = midTop.y - center.y;
            if (nx * toOutX + ny * toOutY < 0) {
              nx = -nx;
              ny = -ny;
            }
            const stemLen = 30;
            const knob = { x: midTop.x + nx * stemLen, y: midTop.y + ny * stemLen };
            const points = `${tl.x},${tl.y} ${tr.x},${tr.y} ${br.x},${br.y} ${bl.x},${bl.y}`;
            const corners = [
              { id: 'tl', p: tl },
              { id: 'tr', p: tr },
              { id: 'br', p: br },
              { id: 'bl', p: bl },
            ];
            return (
              <svg
                viewBox={`0 0 ${canvasDims.w} ${canvasDims.h}`}
                preserveAspectRatio="xMidYMid meet"
                className="absolute inset-0 w-full h-full overflow-visible pointer-events-none z-20"
              >
                {/* Magnetic snap guide lines (cyan) */}
                {snapGuides.xs.map((gx, i) => (
                  <line
                    key={`gx-${i}`}
                    x1={gx}
                    y1={0}
                    x2={gx}
                    y2={canvasDims.h}
                    stroke="#54c4b6"
                    strokeWidth={gx === 0 || gx === canvasDims.w ? 2.5 : 1.5}
                    strokeDasharray={gx === 0 || gx === canvasDims.w ? undefined : '6 4'}
                    vectorEffect="non-scaling-stroke"
                  />
                ))}
                {snapGuides.ys.map((gy, i) => (
                  <line
                    key={`gy-${i}`}
                    x1={0}
                    y1={gy}
                    x2={canvasDims.w}
                    y2={gy}
                    stroke="#54c4b6"
                    strokeWidth={gy === 0 || gy === canvasDims.h ? 2.5 : 1.5}
                    strokeDasharray={gy === 0 || gy === canvasDims.h ? undefined : '6 4'}
                    vectorEffect="non-scaling-stroke"
                  />
                ))}

                {/* Always-visible subtle frame center dot so re-centering after a flip is effortless */}
                <circle
                  cx={canvasDims.w / 2}
                  cy={canvasDims.h / 2}
                  r={snapGuides.centerHit ? 6 : 3.5}
                  fill={snapGuides.centerHit ? '#54c4b6' : 'rgba(255,255,255,0.35)'}
                  stroke={snapGuides.centerHit ? '#111317' : 'rgba(0,0,0,0.45)'}
                  strokeWidth={1.5}
                />

                <polygon
                  points={points}
                  fill="rgba(229, 160, 48, 0.05)"
                  stroke="#e5a030"
                  strokeWidth={2.5}
                  strokeDasharray="7 5"
                  vectorEffect="non-scaling-stroke"
                  onPointerDown={startMoveDrag}
                  onClick={(e) => e.stopPropagation()}
                  className="pointer-events-auto cursor-move"
                />

                {/* Clip pivot crosshair (double-click to re-center) */}
                <g
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    onUpdateClipEffects(selectedClip.id, { panX: 0, panY: 0 });
                  }}
                  className="pointer-events-auto cursor-pointer"
                >
                  <title>Double-cliquer pour recentrer la vidéo au milieu</title>
                  <circle cx={center.x} cy={center.y} r={10} fill="transparent" />
                  <line
                    x1={center.x - 8}
                    y1={center.y}
                    x2={center.x + 8}
                    y2={center.y}
                    stroke="rgba(229,160,48,0.9)"
                    strokeWidth={1.5}
                    vectorEffect="non-scaling-stroke"
                  />
                  <line
                    x1={center.x}
                    y1={center.y - 8}
                    x2={center.x}
                    y2={center.y + 8}
                    stroke="rgba(229,160,48,0.9)"
                    strokeWidth={1.5}
                    vectorEffect="non-scaling-stroke"
                  />
                </g>

                {/* Rotation stem + knob */}
                <line
                  x1={midTop.x}
                  y1={midTop.y}
                  x2={knob.x}
                  y2={knob.y}
                  stroke="#e5a030"
                  strokeWidth={2}
                  vectorEffect="non-scaling-stroke"
                />
                <g
                  transform={`translate(${knob.x}, ${knob.y})`}
                  onPointerDown={startRotateDrag}
                  onClick={(e) => e.stopPropagation()}
                  className="pointer-events-auto cursor-grab active:cursor-grabbing"
                >
                  <title>Glisser pour pivoter (Maj = crans de 15°)</title>
                  <circle r={11} fill="#e5a030" stroke="#111317" strokeWidth={2.5} />
                  <path
                    d="M -4 0 A 4 4 0 1 1 2.8 2.8"
                    fill="none"
                    stroke="#111317"
                    strokeWidth={1.8}
                    strokeLinecap="round"
                  />
                  <polygon points="3.8,0.2 5.2,4.4 1.0,3.6" fill="#111317" />
                </g>

                {/* Exact corner scale handles */}
                {corners.map(({ id, p }) => (
                  <rect
                    key={id}
                    x={p.x - 7}
                    y={p.y - 7}
                    width={14}
                    height={14}
                    rx={2}
                    fill="#eef0f4"
                    stroke="#e5a030"
                    strokeWidth={2.5}
                    onPointerDown={startScaleDrag}
                    onClick={(e) => e.stopPropagation()}
                    className="pointer-events-auto cursor-nwse-resize"
                  >
                    <title>Glisser pour redimensionner</title>
                  </rect>
                ))}
              </svg>
            );
          })()}

          {/* Interactive Photo-Style Crop Overlay (aligned with clip layout & evaluated transform) */}
          {activeMode === 'crop' && fx && evaluatedTf && (
            <div className="absolute inset-0 pointer-events-none z-20 overflow-hidden rounded-sm">
              <div
                style={{
                  left: `${(layoutRect.x / canvasDims.w) * 100}%`,
                  top: `${(layoutRect.y / canvasDims.h) * 100}%`,
                  width: `${(layoutRect.rw / canvasDims.w) * 100}%`,
                  height: `${(layoutRect.rh / canvasDims.h) * 100}%`,
                }}
                className="absolute"
              >
                <div
                  style={{
                    transform: `translate(${evaluatedTf.panX * 0.5}%, ${evaluatedTf.panY * 0.5}%) rotate(${evaluatedTf.rotation}deg) scale(${evaluatedTf.zoom})`,
                    transformOrigin: '50% 50%',
                  }}
                  className="w-full h-full relative"
                >
                  {/* Dimmed areas outside crop rectangle */}
                  <div className="absolute bg-black/65 top-0 left-0 right-0" style={{ height: `${fx.cropTop}%` }} />
                  <div className="absolute bg-black/65 bottom-0 left-0 right-0" style={{ height: `${fx.cropBottom}%` }} />
                  <div
                    className="absolute bg-black/65 left-0"
                    style={{ top: `${fx.cropTop}%`, bottom: `${fx.cropBottom}%`, width: `${fx.cropLeft}%` }}
                  />
                  <div
                    className="absolute bg-black/65 right-0"
                    style={{ top: `${fx.cropTop}%`, bottom: `${fx.cropBottom}%`, width: `${fx.cropRight}%` }}
                  />

                  {/* Active crop frame with draggable edges & corners */}
                  <div
                    onClick={(e) => e.stopPropagation()}
                    style={{
                      top: `${fx.cropTop}%`,
                      bottom: `${fx.cropBottom}%`,
                      left: `${fx.cropLeft}%`,
                      right: `${fx.cropRight}%`,
                    }}
                    className="absolute border-2 border-[#54c4b6] pointer-events-auto"
                  >
                    {/* Subtle rule-of-thirds guides */}
                    <div className="absolute inset-y-0 left-1/3 w-px bg-white/25 pointer-events-none" />
                    <div className="absolute inset-y-0 left-2/3 w-px bg-white/25 pointer-events-none" />
                    <div className="absolute inset-x-0 top-1/3 h-px bg-white/25 pointer-events-none" />
                    <div className="absolute inset-x-0 top-2/3 h-px bg-white/25 pointer-events-none" />

                    {/* 4 edge handles */}
                    <div onPointerDown={(e) => startCropDrag(e, { top: true })} className="absolute -top-1.5 left-1/2 -translate-x-1/2 w-10 h-2.5 rounded-full bg-[#54c4b6] border border-[#0c0e11] cursor-ns-resize shadow" />
                    <div onPointerDown={(e) => startCropDrag(e, { bottom: true })} className="absolute -bottom-1.5 left-1/2 -translate-x-1/2 w-10 h-2.5 rounded-full bg-[#54c4b6] border border-[#0c0e11] cursor-ns-resize shadow" />
                    <div onPointerDown={(e) => startCropDrag(e, { left: true })} className="absolute -left-1.5 top-1/2 -translate-y-1/2 w-2.5 h-10 rounded-full bg-[#54c4b6] border border-[#0c0e11] cursor-ew-resize shadow" />
                    <div onPointerDown={(e) => startCropDrag(e, { right: true })} className="absolute -right-1.5 top-1/2 -translate-y-1/2 w-2.5 h-10 rounded-full bg-[#54c4b6] border border-[#0c0e11] cursor-ew-resize shadow" />

                    {/* 4 corner handles */}
                    <div onPointerDown={(e) => startCropDrag(e, { top: true, left: true })} className="absolute -top-2 -left-2 w-4 h-4 rounded-sm bg-[#eef0f4] border-2 border-[#54c4b6] cursor-nwse-resize shadow" />
                    <div onPointerDown={(e) => startCropDrag(e, { top: true, right: true })} className="absolute -top-2 -right-2 w-4 h-4 rounded-sm bg-[#eef0f4] border-2 border-[#54c4b6] cursor-nesw-resize shadow" />
                    <div onPointerDown={(e) => startCropDrag(e, { bottom: true, left: true })} className="absolute -bottom-2 -left-2 w-4 h-4 rounded-sm bg-[#eef0f4] border-2 border-[#54c4b6] cursor-nesw-resize shadow" />
                    <div onPointerDown={(e) => startCropDrag(e, { bottom: true, right: true })} className="absolute -bottom-2 -right-2 w-4 h-4 rounded-sm bg-[#eef0f4] border-2 border-[#54c4b6] cursor-nesw-resize shadow" />
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Studio vertical VU meter */}
        <div
          className="hidden sm:flex flex-col items-center justify-between h-[72%] max-h-[320px] w-6 shrink-0"
          title="Niveau audio RMS en direct"
        >
          <span className="font-mono text-[9.5px] text-[#7a8498]">dB</span>
          <div className="relative flex-1 w-2.5 my-1.5 rounded-sm bg-[#161a22] border border-[#262c38] overflow-hidden flex flex-col justify-end">
            <div
              className="w-full transition-all duration-75"
              style={{
                height: `${Math.round(meterLevel * 100)}%`,
                background:
                  meterDb > -4
                    ? '#d15454'
                    : meterDb > -12
                      ? '#e5a030'
                      : '#2f8b7d',
              }}
            />
          </div>
          <span className="font-mono text-[9.5px] text-[#9aa4b6]">
            {meterDb <= -58 ? '-∞' : `${meterDb}`}
          </span>
        </div>
      </div>

      {/* Transport bar */}
      <div className="h-12 px-4 flex items-center justify-between gap-2 border-t border-[#1e232d] bg-[#101318] shrink-0 select-none overflow-x-auto">
        {/* Left: Timecode */}
        <div className="flex items-center gap-1.5 font-mono text-[12px] shrink-0">
          <span className="text-[#eef0f4] font-medium tabular-nums">{formatTimecode(playhead)}</span>
          <span className="text-[#4f586b]">/</span>
          <span className="text-[#7c879b] tabular-nums">{formatTimecode(totalDuration)}</span>
        </div>

        {/* Center: Playback buttons */}
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={() => onSeek(0)}
            title="Aller au début"
            className="p-1.5 rounded text-[#9aa4b6] hover:text-[#eef0f4] hover:bg-[#1c212b] cursor-pointer"
          >
            <SkipBack className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onSeek(Math.max(0, playhead - 1 / 30))}
            title="Image précédente"
            className="p-1.5 rounded text-[#9aa4b6] hover:text-[#eef0f4] hover:bg-[#1c212b] cursor-pointer"
          >
            <StepBack className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onTogglePlay}
            title="Lecture / Pause (Espace)"
            className="mx-1 w-8 h-8 rounded-full bg-[#e5a030] hover:bg-[#f0b144] text-[#111317] flex items-center justify-center cursor-pointer transition-colors"
          >
            {isPlaying ? (
              <Pause className="w-3.5 h-3.5 fill-current" />
            ) : (
              <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
            )}
          </button>
          <button
            type="button"
            onClick={() => onSeek(Math.min(totalDuration, playhead + 1 / 30))}
            title="Image suivante"
            className="p-1.5 rounded text-[#9aa4b6] hover:text-[#eef0f4] hover:bg-[#1c212b] cursor-pointer"
          >
            <StepForward className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onSeek(totalDuration)}
            title="Aller à la fin"
            className="p-1.5 rounded text-[#9aa4b6] hover:text-[#eef0f4] hover:bg-[#1c212b] cursor-pointer"
          >
            <SkipForward className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Right: Transform/Crop, Loop, Mute, Format */}
        <div className="flex items-center gap-1.5 shrink-0 justify-end">
          <button
            type="button"
            disabled={!canEditFrame}
            onClick={() => onCanvasModeChange(activeMode === 'transform' ? 'none' : 'transform')}
            title="Déplacer, redimensionner ou pivoter la vidéo dans le cadre"
            className={`p-1.5 rounded cursor-pointer transition-colors disabled:opacity-35 ${
              activeMode === 'transform'
                ? 'text-[#111317] bg-[#e5a030]'
                : 'text-[#9aa4b6] hover:text-[#eef0f4] hover:bg-[#1c212b]'
            }`}
          >
            <Move className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!canEditFrame}
            onClick={() => onCanvasModeChange(activeMode === 'crop' ? 'none' : 'crop')}
            title="Recadrer la vidéo comme une photo"
            className={`p-1.5 rounded cursor-pointer transition-colors disabled:opacity-35 ${
              activeMode === 'crop'
                ? 'text-[#111317] bg-[#54c4b6]'
                : 'text-[#9aa4b6] hover:text-[#eef0f4] hover:bg-[#1c212b]'
            }`}
          >
            <Crop className="w-3.5 h-3.5" />
          </button>

          <div className="w-px h-4 bg-[#262c38]" />

          <button
            type="button"
            onClick={onToggleLoop}
            title="Lecture en boucle"
            className={`p-1.5 rounded cursor-pointer transition-colors ${
              isLooping
                ? 'text-[#e5a030] bg-[#e5a030]/15'
                : 'text-[#8e98aa] hover:text-[#eef0f4]'
            }`}
          >
            <Repeat className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onToggleMute}
            title={isMuted ? 'Activer le son' : 'Couper le son'}
            className={`p-1.5 rounded cursor-pointer transition-colors ${
              isMuted
                ? 'text-[#e06c6c] bg-[#e06c6c]/15'
                : 'text-[#8e98aa] hover:text-[#eef0f4]'
            }`}
          >
            {isMuted ? (
              <VolumeX className="w-3.5 h-3.5" />
            ) : (
              <Volume2 className="w-3.5 h-3.5" />
            )}
          </button>

          <div className="flex items-center bg-[#181c24] rounded p-0.5 border border-[#262c38] shrink-0">
            {(['16:9', '9:16', '1:1', '4:5'] as AspectRatioMode[]).map((ratio) => (
              <button
                key={ratio}
                type="button"
                onClick={() => onAspectChange(ratio)}
                className={`px-1.5 py-0.5 rounded text-[10.5px] font-mono cursor-pointer transition-colors whitespace-nowrap ${
                  aspectRatio === ratio
                    ? 'bg-[#2a3140] text-[#eef0f4]'
                    : 'text-[#7e889b] hover:text-[#cfd5e0]'
                }`}
              >
                {ratio}
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
