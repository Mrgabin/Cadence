import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeftToLine,
  Bookmark,
  Eye,
  EyeOff,
  Group,
  Keyboard,
  Lock,
  Magnet,
  MousePointer2,
  Plus,
  Redo2,
  ScanEye,
  Scissors,
  Trash2,
  Undo2,
  Ungroup,
  Unlock,
  Volume2,
  VolumeX,
  Wand2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  MediaAsset,
  MediaTrackId,
  TextOverlay,
  TimelineClip,
  TimelineMarker,
  TimelineTool,
  TrackId,
  TrackState,
} from '../types/editor';
import {
  TRANSITION_LABELS,
  getTrackKind,
  getTrackOrder,
  getTrackState,
} from '../types/editor';
import { clipDuration, formatShortTime } from '../utils/time';

interface TimelineProps {
  clips: TimelineClip[];
  overlays: TextOverlay[];
  markers: TimelineMarker[];
  assets: Map<string, MediaAsset>;
  trackStates: Record<string, TrackState>;
  extraTracks: TrackId[];
  playhead: number;
  totalDuration: number;
  selectedClipIds: string[];
  selectedOverlayId: string | null;
  tool: TimelineTool;
  zoom: number;
  snapEnabled: boolean;
  skimEnabled: boolean;
  skimTime: number | null;
  lastEditedTrack: TrackId | null;
  canUndo: boolean;
  canRedo: boolean;
  onToolChange: (tool: TimelineTool) => void;
  onZoomChange: (zoom: number) => void;
  onToggleSnap: () => void;
  onToggleSkim: () => void;
  onSkimTime: (time: number | null) => void;
  onToggleTrackState: (trackId: TrackId, field: keyof TrackState) => void;
  onAddTrackLane: (kind: 'video' | 'audio' | 'text') => void;
  onUndo: () => void;
  onRedo: () => void;
  onSeek: (time: number) => void;
  onSelectClips: (ids: string[]) => void;
  onSelectOverlay: (overlayId: string | null) => void;
  onSplitAtTime: (time: number, clipId?: string) => void;
  onRippleDeleteSelected: () => void;
  onCloseGaps: (track?: MediaTrackId, aroundGapStart?: number) => void;
  onGroupSelected: () => void;
  onUngroupSelected: () => void;
  onAddMarker: () => void;
  onRemoveMarker: (markerId: string) => void;
  onClearMarkers: () => void;
  onMoveClipsDelta: (clipIds: string[], deltaSec: number) => void;
  onTrimClip: (clipId: string, edge: 'left' | 'right', deltaSec: number) => void;
  onDropAssetAt: (assetId: string, time: number, trackOverride?: MediaTrackId) => void;
  onDropFilesAt?: (files: FileList, time: number, trackOverride?: MediaTrackId) => void;
  onOpenClipContextMenu: (e: React.MouseEvent, clip: TimelineClip) => void;
  onOpenQuickSilence: () => void;
  onOpenAutoMontage: () => void;
  onOpenShortcuts: () => void;
}

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 400;
const TRACK_HEADER_W = 132;

const zoomToSlider = (z: number): number => {
  const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));
  return Math.round((Math.log(clamped / MIN_ZOOM) / Math.log(MAX_ZOOM / MIN_ZOOM)) * 1000);
};

const sliderToZoom = (val: number): number => {
  const ratio = Math.max(0, Math.min(1, val / 1000));
  return MIN_ZOOM * Math.pow(MAX_ZOOM / MIN_ZOOM, ratio);
};

const formatZoomLabel = (z: number): string => {
  if (z < 1) return `${z.toFixed(2)}px/s`;
  if (z < 10) return `${z.toFixed(1)}px/s`;
  return `${Math.round(z)}px/s`;
};

function findTrackGaps(
  clips: TimelineClip[],
  track: MediaTrackId
): Array<{ start: number; end: number; duration: number }> {
  const sorted = clips
    .filter((c) => c.track === track)
    .sort((a, b) => a.startTime - b.startTime);
  const gaps: Array<{ start: number; end: number; duration: number }> = [];
  let cursor = 0;
  for (const clip of sorted) {
    if (clip.startTime - cursor > 0.04) {
      gaps.push({ start: cursor, end: clip.startTime, duration: clip.startTime - cursor });
    }
    const end = clip.startTime + clipDuration(clip.sourceStart, clip.sourceEnd, clip.speed);
    if (end > cursor) cursor = end;
  }
  return gaps;
}

function formatTrackBadge(trackId: string): { title: string; code: string } {
  const kind = getTrackKind(trackId);
  const order = getTrackOrder(trackId);
  if (kind === 'text') return { title: `Titres ${order}`, code: `T${order}` };
  if (kind === 'audio') return { title: `Audio ${order}`, code: `A${order}` };
  return { title: `Vidéo ${order}`, code: `V${order}` };
}

function WaveformCanvas({
  peaks,
  highResPeaks,
  waveformProgress = 100,
  sourceStart,
  sourceEnd,
  assetDuration,
  width,
  height,
  color,
  clipLeftPx = 0,
  viewLeft = 0,
  viewWidth = 2400,
}: {
  peaks: number[];
  highResPeaks?: Float32Array;
  waveformProgress?: number;
  sourceStart: number;
  sourceEnd: number;
  assetDuration: number;
  width: number;
  height: number;
  color: string;
  clipLeftPx?: number;
  viewLeft?: number;
  viewWidth?: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);

  // Only allocate a backing canvas for the visible horizontal slice so ultra-long clips
  // (e.g. 212 min = 280,000+ px) NEVER hit the browser's 32,767px canvas limit / crash icon.
  const overscan = 320;
  const clipRightPx = clipLeftPx + width;
  const visStart =
    width <= 3200
      ? 0
      : Math.max(0, Math.floor(viewLeft - TRACK_HEADER_W - overscan - clipLeftPx));
  const visEnd =
    width <= 3200
      ? width
      : Math.min(width, Math.ceil(viewLeft + viewWidth + overscan - clipLeftPx));
  const sliceW =
    clipRightPx < viewLeft - TRACK_HEADER_W - overscan || clipLeftPx > viewLeft + viewWidth + overscan
      ? 0
      : Math.min(3200, Math.max(0, Math.floor(visEnd - visStart)));

  useEffect(() => {
    const canvas = ref.current;
    const hasData = (highResPeaks && highResPeaks.length > 0) || peaks.length > 0;
    if (!canvas || sliceW < 4 || width < 4 || !hasData) return;
    const dpr = sliceW > 1800 ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(4, Math.floor(sliceW));
    const h = Math.max(12, Math.floor(height));
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    const startRatio = Math.max(0, sourceStart / Math.max(0.01, assetDuration));
    const endRatio = Math.min(1, sourceEnd / Math.max(0.01, assetDuration));
    const mid = h / 2;
    const step = 2;

    // Gentle normalization for highResPeaks (raw PCM 0..1) so quiet recordings stay readable
    let peakGain = 1;
    const useHighRes = Boolean(highResPeaks && highResPeaks.length > 0);
    if (useHighRes && highResPeaks) {
      const len = highResPeaks.length;
      const stride = Math.max(1, Math.floor(len / 2000));
      let maxVal = 0.01;
      for (let i = 0; i < len; i += stride) {
        if (highResPeaks[i] > maxVal) maxVal = highResPeaks[i];
      }
      peakGain = maxVal > 0.02 ? Math.min(3.5, 0.94 / maxVal) : 1;
    }

    const activeDataLen = useHighRes && highResPeaks ? highResPeaks.length : peaks.length;

    ctx.fillStyle = color;
    for (let x = 0; x < w; x += step) {
      const globalX = visStart + x;
      const r0 = startRatio + (globalX / Math.max(1, width)) * (endRatio - startRatio);
      const r1 = startRatio + ((globalX + step) / Math.max(1, width)) * (endRatio - startRatio);
      const i0 = Math.min(activeDataLen - 1, Math.max(0, Math.floor(r0 * activeDataLen)));
      const i1 = Math.min(activeDataLen - 1, Math.max(i0, Math.floor(r1 * activeDataLen)));

      let amp = 0;
      if (useHighRes && highResPeaks) {
        // Max peak in the exact pixel column window so loud spikes are never skipped when zoomed out
        const scanStride = Math.max(1, Math.floor((i1 - i0 + 1) / 24));
        for (let i = i0; i <= i1; i += scanStride) {
          if (highResPeaks[i] > amp) amp = highResPeaks[i];
        }
        amp = Math.min(1, amp * peakGain);
      } else {
        for (let i = i0; i <= i1; i++) {
          if ((peaks[i] ?? 0) > amp) amp = peaks[i] ?? 0;
        }
      }
      const barH = amp > 0.002 ? Math.max(1.2, amp * (h - 6)) : 0.7;
      ctx.fillRect(x, mid - barH / 2, 1.4, barH);
    }
  }, [peaks, highResPeaks, waveformProgress, sourceStart, sourceEnd, assetDuration, width, height, color, visStart, sliceW]);

  if (sliceW < 4) return null;

  return (
    <canvas
      ref={ref}
      style={{
        position: 'absolute',
        left: `${visStart}px`,
        top: 0,
        width: `${sliceW}px`,
        height: `${height}px`,
      }}
      className="block pointer-events-none"
    />
  );
}

export function Timeline({
  clips,
  overlays,
  markers,
  assets,
  trackStates,
  extraTracks,
  playhead,
  totalDuration,
  selectedClipIds,
  selectedOverlayId,
  tool,
  zoom,
  snapEnabled,
  skimEnabled,
  skimTime,
  lastEditedTrack,
  canUndo,
  canRedo,
  onToolChange,
  onZoomChange,
  onToggleSnap,
  onToggleSkim,
  onSkimTime,
  onToggleTrackState,
  onAddTrackLane,
  onUndo,
  onRedo,
  onSeek,
  onSelectClips,
  onSelectOverlay,
  onSplitAtTime,
  onRippleDeleteSelected,
  onCloseGaps,
  onGroupSelected,
  onUngroupSelected,
  onAddMarker,
  onRemoveMarker,
  onClearMarkers,
  onMoveClipsDelta,
  onTrimClip,
  onDropAssetAt,
  onDropFilesAt,
  onOpenClipContextMenu,
  onOpenQuickSilence,
  onOpenAutoMontage,
  onOpenShortcuts,
}: TimelineProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const onZoomChangeRef = useRef(onZoomChange);
  onZoomChangeRef.current = onZoomChange;

  const [rulerZooming, setRulerZooming] = useState(false);
  const [playheadDragging, setPlayheadDragging] = useState(false);
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [lasso, setLasso] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [dropPreview, setDropPreview] = useState<{ track: MediaTrackId | 'auto'; time: number } | null>(null);
  const [scrollView, setScrollView] = useState<{ left: number; width: number }>({
    left: 0,
    width: 1600,
  });

  const selectedSet = new Set(selectedClipIds);
  const timelineSpan = Math.max(30, totalDuration + Math.max(12, totalDuration * 0.1));
  const contentWidth = Math.max(600, Math.ceil(timelineSpan * zoom));

  // Build purely dynamic lane list: NO empty pre-assigned columns!
  const { textTracks, videoTracks, audioTracks } = useMemo(() => {
    const tSet = new Set<string>();
    const vSet = new Set<string>();
    const aSet = new Set<string>();

    for (const c of clips) {
      if (c.track.startsWith('audio')) aSet.add(c.track);
      else vSet.add(c.track);
    }
    for (const ov of overlays) {
      tSet.add(ov.track ?? 'text');
    }
    for (const tid of extraTracks) {
      const k = getTrackKind(tid);
      if (k === 'text') tSet.add(tid);
      else if (k === 'audio') aSet.add(tid);
      else vSet.add(tid);
    }

    return {
      textTracks: Array.from(tSet).sort((a, b) => getTrackOrder(b) - getTrackOrder(a)),
      videoTracks: Array.from(vSet).sort((a, b) => getTrackOrder(b) - getTrackOrder(a)),
      audioTracks: Array.from(aSet).sort((a, b) => getTrackOrder(a) - getTrackOrder(b)),
    };
  }, [clips, overlays, extraTracks]);

  const hasAnyLane = textTracks.length > 0 || videoTracks.length > 0 || audioTracks.length > 0;

  const gapsByTrack = useMemo(() => {
    const out: Record<string, Array<{ start: number; end: number; duration: number }>> = {};
    for (const tid of [...videoTracks, ...audioTracks]) {
      out[tid] = findTrackGaps(clips, tid);
    }
    return out;
  }, [clips, videoTracks, audioTracks]);

  const selectedClipTrack = clips.find((c) => c.id === selectedClipIds[0])?.track;
  const targetGapTrack: MediaTrackId | null =
    selectedClipTrack ??
    (lastEditedTrack && !lastEditedTrack.startsWith('text') ? lastEditedTrack : null) ??
    [...videoTracks, ...audioTracks].find((t) => (gapsByTrack[t]?.length ?? 0) > 0) ??
    null;
  const targetTrackGapCount = targetGapTrack ? gapsByTrack[targetGapTrack]?.length ?? 0 : 0;

  const clientXToTime = (clientX: number): number => {
    const sc = scrollRef.current;
    if (!sc) return 0;
    const rect = sc.getBoundingClientRect();
    const x = clientX - rect.left + sc.scrollLeft - TRACK_HEADER_W;
    return Math.max(0, Math.min(timelineSpan, x / zoomRef.current));
  };

  // Zoom anchored smoothly at a specific screen X coordinate
  const applyAnchoredZoom = (nextZoomRaw: number, clientX: number) => {
    const sc = scrollRef.current;
    const prevZoom = zoomRef.current;
    const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextZoomRaw));
    if (Math.abs(nextZoom - prevZoom) < 0.001) return;

    if (sc) {
      const rect = sc.getBoundingClientRect();
      const relX = clientX - rect.left - TRACK_HEADER_W;
      const anchorTime = Math.max(0, (sc.scrollLeft + relX) / prevZoom);
      onZoomChangeRef.current(nextZoom);
      requestAnimationFrame(() => {
        if (scrollRef.current) {
          scrollRef.current.scrollLeft = Math.max(0, anchorTime * nextZoom - relX);
        }
      });
    } else {
      onZoomChangeRef.current(nextZoom);
    }
  };

  // Native non-passive wheel listener: Wheel or Ctrl/Cmd+Wheel zooms smoothly anchored on cursor; Shift+Wheel scrolls horizontally
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onNativeWheel = (e: WheelEvent) => {
      if (e.shiftKey) {
        // Horizontal pan with Shift+wheel
        e.preventDefault();
        el.scrollLeft += e.deltaY + e.deltaX;
        return;
      }
      const isHorizontalSwipe = Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.2 && !e.ctrlKey && !e.metaKey;
      if (isHorizontalSwipe) return;

      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.18 : 0.85;
      applyAnchoredZoom(zoomRef.current * factor, e.clientX);
    };
    el.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => el.removeEventListener('wheel', onNativeWheel);
  }, []);

  // Track horizontal viewport window for virtualized WaveformCanvas rendering
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let raf = 0;
    const updateView = () => {
      raf = 0;
      const left = el.scrollLeft;
      const width = el.clientWidth || 1600;
      setScrollView((prev) =>
        Math.abs(prev.left - left) < 24 && Math.abs(prev.width - width) < 24
          ? prev
          : { left, width }
      );
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(updateView);
    };
    updateView();
    el.addEventListener('scroll', schedule, { passive: true });
    const ro = new ResizeObserver(schedule);
    ro.observe(el);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      el.removeEventListener('scroll', schedule);
      ro.disconnect();
    };
  }, []);

  // Close "+ Piste" popover on outside click
  useEffect(() => {
    if (!addMenuOpen) return;
    const close = () => setAddMenuOpen(false);
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [addMenuOpen]);

  // Ruler interaction: short click seeks, dragging left/right zooms/dezooms the entire timeline!
  const handleRulerPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const startX = e.clientX;
    const initZoom = zoomRef.current;
    const sc = scrollRef.current;
    const rect = sc?.getBoundingClientRect();
    const relX = rect ? e.clientX - rect.left - TRACK_HEADER_W : 0;
    const anchorTime = sc ? Math.max(0, (sc.scrollLeft + relX) / initZoom) : 0;
    let dragged = false;

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      if (!dragged && Math.abs(dx) >= 5) {
        dragged = true;
        setRulerZooming(true);
      }
      if (dragged) {
        const nextZoom = Math.max(
          MIN_ZOOM,
          Math.min(MAX_ZOOM, initZoom * Math.exp(dx * 0.008))
        );
        onZoomChangeRef.current(nextZoom);
        requestAnimationFrame(() => {
          if (scrollRef.current) {
            scrollRef.current.scrollLeft = Math.max(0, anchorTime * nextZoom - relX);
          }
        });
      }
    };

    const onUp = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setRulerZooming(false);
      if (!dragged) {
        onSeek(clientXToTime(ev.clientX));
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Dragging the playhead handle ("la petite languette") scrubs smoothly WITHOUT zooming the timeline
  const handlePlayheadPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    setPlayheadDragging(true);
    onSeek(clientXToTime(e.clientX));

    const onMove = (ev: PointerEvent) => {
      onSeek(clientXToTime(ev.clientX));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setPlayheadDragging(false);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Lasso marquee selection on empty track space
  const handleGridPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || !gridRef.current) return;
    const rect = gridRef.current.getBoundingClientRect();
    const startX = e.clientX - rect.left;
    const startY = e.clientY - rect.top;
    if (startX < TRACK_HEADER_W || startY < 28) return;

    const currentBox = { x0: startX, y0: startY, x1: startX, y1: startY };
    setLasso(currentBox);

    const onMove = (ev: PointerEvent) => {
      const r = gridRef.current?.getBoundingClientRect();
      if (!r) return;
      const x1 = ev.clientX - r.left;
      const y1 = ev.clientY - r.top;
      setLasso({ x0: startX, y0: startY, x1, y1 });
    };

    const onUp = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      const r = gridRef.current?.getBoundingClientRect();
      if (!r) {
        setLasso(null);
        return;
      }
      const x1 = ev.clientX - r.left;
      const dist = Math.abs(x1 - startX);
      if (dist > 6) {
        const tMin = (Math.min(startX, x1) - TRACK_HEADER_W) / zoom;
        const tMax = (Math.max(startX, x1) - TRACK_HEADER_W) / zoom;
        const hit = clips
          .filter((c) => {
            const end = c.startTime + clipDuration(c.sourceStart, c.sourceEnd, c.speed);
            return c.startTime < tMax && end > tMin;
          })
          .map((c) => c.id);
        onSelectClips(hit);
        onSelectOverlay(null);
      } else {
        onSelectClips([]);
        onSelectOverlay(null);
      }
      setLasso(null);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const startClipDrag = (e: React.PointerEvent, clip: TimelineClip) => {
    if (e.button !== 0) return;
    e.stopPropagation();

    if (tool === 'razor') {
      if (!getTrackState(trackStates, clip.track).locked) {
        onSplitAtTime(clientXToTime(e.clientX), clip.id);
      }
      return;
    }

    let activeIds: string[];
    if (e.shiftKey || e.ctrlKey || e.metaKey) {
      activeIds = selectedSet.has(clip.id)
        ? selectedClipIds.filter((id) => id !== clip.id)
        : [...selectedClipIds, clip.id];
      onSelectClips(activeIds);
      onSelectOverlay(null);
      return;
    }

    if (clip.groupId) {
      activeIds = clips.filter((c) => c.groupId === clip.groupId).map((c) => c.id);
    } else if (selectedSet.has(clip.id)) {
      activeIds = selectedClipIds;
    } else {
      activeIds = [clip.id];
    }
    onSelectClips(activeIds);
    onSelectOverlay(null);

    if (getTrackState(trackStates, clip.track).locked) return;

    let lastX = e.clientX;
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - lastX;
      lastX = ev.clientX;
      const deltaSec = dx / zoomRef.current;
      if (Math.abs(deltaSec) > 0.001) {
        onMoveClipsDelta(activeIds, deltaSec);
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const startTrimDrag = (e: React.PointerEvent, clip: TimelineClip, edge: 'left' | 'right') => {
    e.stopPropagation();
    e.preventDefault();
    if (getTrackState(trackStates, clip.track).locked) return;
    onSelectClips([clip.id]);
    let lastX = e.clientX;
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - lastX;
      lastX = ev.clientX;
      if (Math.abs(dx) > 0) onTrimClip(clip.id, edge, dx / zoomRef.current);
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const tickStepSec =
    zoom >= 240
      ? 0.2
      : zoom >= 120
        ? 0.5
        : zoom >= 60
          ? 1
          : zoom >= 25
            ? 2
            : zoom >= 12
              ? 5
              : zoom >= 6
                ? 10
                : zoom >= 3.5
                  ? 20
                  : zoom >= 1.8
                    ? 30
                    : zoom >= 0.9
                      ? 60
                      : zoom >= 0.45
                        ? 120
                        : 300;
  const ticks: number[] = [];
  for (let t = 0; t <= timelineSpan; t += tickStepSec) {
    ticks.push(Math.round(t * 10) / 10);
  }

  const isSupportedDrop = (dt: DataTransfer) => {
    const types = Array.from(dt.types);
    return (
      types.includes('application/x-cadence-asset') ||
      types.includes('text/plain') ||
      types.includes('Files')
    );
  };

  const handleTimelineDragOver = (e: React.DragEvent, track: MediaTrackId | 'auto') => {
    if (!isSupportedDrop(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    const rawTime = clientXToTime(e.clientX);
    const time = rawTime < 0.35 ? 0 : rawTime;
    setDropPreview({ track, time });
  };

  const handleTimelineDrop = (e: React.DragEvent, trackOverride?: MediaTrackId) => {
    e.preventDefault();
    e.stopPropagation();
    const rawTime = clientXToTime(e.clientX);
    const dropTime = rawTime < 0.35 ? 0 : rawTime;
    setDropPreview(null);

    const assetId =
      e.dataTransfer.getData('application/x-cadence-asset') ||
      e.dataTransfer.getData('text/plain');
    if (assetId && assets.has(assetId)) {
      onDropAssetAt(assetId, dropTime, trackOverride);
      return;
    }
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0 && onDropFilesAt) {
      onDropFilesAt(e.dataTransfer.files, dropTime, trackOverride);
    }
  };

  const handleFitTimelineZoom = () => {
    const sc = scrollRef.current;
    if (!sc) return;
    const availW = Math.max(200, sc.clientWidth - TRACK_HEADER_W - 40);
    const span = Math.max(10, totalDuration > 0.5 ? totalDuration * 1.05 : 30);
    const fit = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, availW / span));
    onZoomChange(fit);
    requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollLeft = 0;
    });
  };

  const renderTrackHeader = (trackId: TrackId) => {
    const kind = getTrackKind(trackId);
    const { title, code } = formatTrackBadge(trackId);
    const st = getTrackState(trackStates, trackId);
    const hasEye = kind !== 'audio';
    const hasMute = kind === 'audio';
    return (
      <div
        style={{ width: TRACK_HEADER_W }}
        className="shrink-0 sticky left-0 z-10 bg-[#12161d] border-r border-[#232833] px-2 flex flex-col justify-center gap-1"
      >
        <div className="flex items-center justify-between text-[11px]">
          <span className="font-medium text-[#cfd5e0] truncate">{title}</span>
          <span className="font-mono text-[9.5px] text-[#6d778a]">{code}</span>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleTrackState(trackId, 'locked');
            }}
            title={st.locked ? 'Déverrouiller la piste' : 'Verrouiller la piste'}
            className={`p-0.5 rounded cursor-pointer ${
              st.locked ? 'text-[#e5a030] bg-[#e5a030]/15' : 'text-[#6e7789] hover:text-[#dce0e8]'
            }`}
          >
            {st.locked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
          </button>
          {hasEye && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleTrackState(trackId, 'hidden');
              }}
              title={st.hidden ? 'Afficher la piste' : 'Masquer la piste'}
              className={`p-0.5 rounded cursor-pointer ${
                st.hidden ? 'text-[#e06c6c] bg-[#e06c6c]/15' : 'text-[#6e7789] hover:text-[#dce0e8]'
              }`}
            >
              {st.hidden ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
            </button>
          )}
          {hasMute && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onToggleTrackState(trackId, 'muted');
              }}
              title={st.muted ? 'Réactiver le son' : 'Couper le son'}
              className={`p-0.5 rounded cursor-pointer ${
                st.muted ? 'text-[#e06c6c] bg-[#e06c6c]/15' : 'text-[#6e7789] hover:text-[#dce0e8]'
              }`}
            >
              {st.muted ? <VolumeX className="w-3 h-3" /> : <Volume2 className="w-3 h-3" />}
            </button>
          )}
        </div>
      </div>
    );
  };

  const renderTrackGaps = (track: MediaTrackId) => {
    if (getTrackState(trackStates, track).locked) return null;
    const { code } = formatTrackBadge(track);
    return (gapsByTrack[track] ?? []).map((gap) => {
      const w = gap.duration * zoom;
      if (w < 8) return null;
      return (
        <button
          key={`gap_${track}_${gap.start.toFixed(2)}`}
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onCloseGaps(track, gap.start);
          }}
          style={{ left: gap.start * zoom + 1, width: Math.max(8, w - 2) }}
          title={`Fermer ce trou sur ${code} (${gap.duration.toFixed(1)} s)`}
          className="absolute top-1.5 bottom-1.5 rounded-sm border border-dashed border-[#e5a030]/35 hover:border-[#e5a030] hover:bg-[#e5a030]/15 text-[#e5a030]/0 hover:text-[#f2be63] flex items-center justify-center text-[9.5px] font-medium cursor-pointer transition-colors overflow-hidden z-[1]"
        >
          {w >= 68 ? `Raccorder (${gap.duration.toFixed(1)}s)` : w >= 24 ? '←→' : ''}
        </button>
      );
    });
  };

  const renderVideoClipBlock = (clip: TimelineClip) => {
    const asset = assets.get(clip.assetId);
    const dur = clipDuration(clip.sourceStart, clip.sourceEnd, clip.speed);
    const widthPx = Math.max(4, dur * zoom);
    const selected = selectedSet.has(clip.id);
    const hasTrans = clip.transitionIn.type !== 'none' && clip.transitionIn.duration > 0;
    const thumbs = asset?.thumbnails ?? [];
    const thumbCount = widthPx >= 24 ? Math.min(8, Math.max(1, Math.floor(widthPx / 64))) : 0;
    const isLocked = getTrackState(trackStates, clip.track).locked;
    const isOverlayLayer = getTrackOrder(clip.track) > 1;

    return (
      <div
        key={clip.id}
        onPointerDown={(e) => startClipDrag(e, clip)}
        onContextMenu={(e) => onOpenClipContextMenu(e, clip)}
        onClick={(e) => e.stopPropagation()}
        style={{ left: clip.startTime * zoom, width: widthPx }}
        className={`group absolute top-1 bottom-1 rounded-sm overflow-hidden border transition-shadow ${
          isLocked
            ? 'cursor-not-allowed opacity-70'
            : tool === 'razor'
              ? 'cursor-crosshair'
              : 'cursor-grab active:cursor-grabbing'
        } ${
          selected
            ? 'border-[#e5a030] ring-1 ring-[#e5a030]/60 z-[5]'
            : isOverlayLayer
              ? 'border-[#6d59a8] hover:border-[#9b84e0]'
              : 'border-[#3d6b9e] hover:border-[#6294c9]'
        } ${isOverlayLayer ? 'bg-[#2a2244]' : 'bg-[#1c324c]'}`}
      >
        {thumbs.length > 0 && (
          <div className="absolute inset-0 flex opacity-55 pointer-events-none">
            {Array.from({ length: thumbCount }).map((_, idx) => {
              const srcRatio =
                asset && asset.duration > 0
                  ? (clip.sourceStart + ((idx + 0.5) / thumbCount) * (clip.sourceEnd - clip.sourceStart)) / asset.duration
                  : 0;
              const tIdx = Math.min(thumbs.length - 1, Math.max(0, Math.floor(srcRatio * thumbs.length)));
              return (
                <img
                  key={idx}
                  src={thumbs[tIdx]}
                  alt=""
                  referrerPolicy="no-referrer"
                  onError={(e) => {
                    e.currentTarget.style.display = 'none';
                  }}
                  className="flex-1 min-w-0 h-full object-cover"
                />
              );
            })}
          </div>
        )}
        <div className="relative z-10 px-1.5 py-0.5 bg-gradient-to-b from-black/75 to-transparent flex items-center justify-between gap-1 text-[10px] text-[#f2f4f8]">
          <span className="truncate font-medium">
            {clip.groupId ? '● ' : ''}
            {clip.name}
          </span>
          <span className="flex items-center gap-1 shrink-0">
            {asset?.streamingAudio && !clip.audioDetached && (
              <span className="font-mono text-[8.5px] text-[#54c4b6]" title="Audio lu en streaming direct">
                Stream
              </span>
            )}
            {clip.audioDetached && (
              <VolumeX className="w-2.5 h-2.5 text-[#7de0d2]" aria-label="Audio détaché" />
            )}
            <span className="font-mono text-[9px] text-[#cbd5e1]">{dur.toFixed(1)}s</span>
          </span>
        </div>
        {hasTrans && (
          <div className="absolute bottom-4 left-1 z-10 px-1 py-0.5 rounded bg-black/75 border border-[#e5a030]/50 text-[8.5px] text-[#f2be63] truncate max-w-[90%]">
            {TRANSITION_LABELS[clip.transitionIn.type]}
          </div>
        )}
        {!clip.audioDetached && asset && asset.kind !== 'image' && (
          <div className="absolute left-0 right-0 bottom-0 h-[16px] bg-black/50 border-t border-[#4ec9b6]/25 pointer-events-none overflow-hidden">
            {asset.waveformStatus === 'analyzing' && (
              <div
                style={{ width: `${Math.max(2, asset.waveformProgress ?? 0)}%` }}
                className="absolute inset-y-0 left-0 bg-[#4ec9b6]/12 transition-all duration-300"
              />
            )}
            {(asset.streamingFeatures?.framePeak?.length || asset.peaks.length > 0) ? (
              <WaveformCanvas
                peaks={asset.peaks}
                highResPeaks={asset.streamingFeatures?.framePeak}
                waveformProgress={asset.waveformProgress}
                sourceStart={clip.sourceStart}
                sourceEnd={clip.sourceEnd}
                assetDuration={asset.duration}
                width={widthPx}
                height={16}
                color={clip.audio.muted ? '#6b7280' : '#4ec9b6'}
                clipLeftPx={clip.startTime * zoom}
                viewLeft={scrollView.left}
                viewWidth={scrollView.width}
              />
            ) : (
              <div className="h-full px-1.5 flex items-center text-[8.5px] font-mono text-[#7de0d2]/80 truncate">
                {asset.waveformStatus === 'analyzing'
                  ? `Extraction audio réelle ${asset.waveformProgress ?? 0}%`
                  : asset.waveformStatus === 'unsupported'
                    ? 'Forme d’onde indisponible (codec non supporté)'
                    : ''}
              </div>
            )}
          </div>
        )}
        {!isLocked && (
          <>
            <div onPointerDown={(e) => startTrimDrag(e, clip, 'left')} className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize group-hover:bg-[#e5a030]/55 z-20" />
            <div onPointerDown={(e) => startTrimDrag(e, clip, 'right')} className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize group-hover:bg-[#e5a030]/55 z-20" />
          </>
        )}
      </div>
    );
  };

  const renderAudioClipBlock = (clip: TimelineClip) => {
    const asset = assets.get(clip.assetId);
    if (!asset) return null;
    const dur = clipDuration(clip.sourceStart, clip.sourceEnd, clip.speed);
    const widthPx = Math.max(4, dur * zoom);
    const selected = selectedSet.has(clip.id);
    const st = getTrackState(trackStates, clip.track);
    const isSecondary = getTrackOrder(clip.track) > 1;

    return (
      <div
        key={`aud_${clip.id}`}
        onPointerDown={(e) => startClipDrag(e, clip)}
        onContextMenu={(e) => onOpenClipContextMenu(e, clip)}
        onClick={(e) => e.stopPropagation()}
        style={{ left: clip.startTime * zoom, width: widthPx }}
        className={`group absolute top-1 bottom-1 rounded-sm overflow-hidden border z-[2] ${
          st.locked
            ? 'cursor-not-allowed opacity-70'
            : tool === 'razor'
              ? 'cursor-crosshair'
              : 'cursor-grab active:cursor-grabbing'
        } ${
          selected
            ? 'border-[#e5a030] ring-1 ring-[#e5a030]/60 z-[5]'
            : isSecondary
              ? 'border-[#336e78] hover:border-[#7dd3fc]'
              : 'border-[#2f8b7d] hover:border-[#4ec9b6]'
        } ${isSecondary ? 'bg-[#17282b]' : 'bg-[#132f2b]'}`}
      >
        {asset.waveformStatus === 'analyzing' && (
          <div
            style={{ width: `${Math.max(2, asset.waveformProgress ?? 0)}%` }}
            className="absolute inset-y-0 left-0 bg-[#4ec9b6]/12 transition-all duration-300 pointer-events-none"
          />
        )}
        {(asset.streamingFeatures?.framePeak?.length || asset.peaks.length > 0) ? (
          <WaveformCanvas
            peaks={asset.peaks}
            highResPeaks={asset.streamingFeatures?.framePeak}
            waveformProgress={asset.waveformProgress}
            sourceStart={clip.sourceStart}
            sourceEnd={clip.sourceEnd}
            assetDuration={asset.duration}
            width={widthPx}
            height={40}
            color={clip.audio.muted || st.muted ? '#4b5563' : isSecondary ? '#7dd3fc' : '#4ec9b6'}
            clipLeftPx={clip.startTime * zoom}
            viewLeft={scrollView.left}
            viewWidth={scrollView.width}
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center px-2 text-[9.5px] font-mono text-[#7de0d2]/85 pointer-events-none">
            {asset.waveformStatus === 'analyzing'
              ? `Extraction de la vraie onde audio… ${asset.waveformProgress ?? 0}%`
              : asset.waveformStatus === 'unsupported'
                ? 'Forme d’onde indisponible — cliquez droit > Silences'
                : 'En attente d’analyse audio…'}
          </div>
        )}
        <div className="absolute top-0 left-0 right-0 px-1.5 py-0.5 bg-gradient-to-b from-black/70 to-transparent flex items-center justify-between gap-1 text-[9.5px] text-[#e6f7f4] pointer-events-none">
          <span className="truncate font-medium">
            {clip.groupId ? '● ' : ''}
            {clip.name}
          </span>
          <span className="flex items-center gap-1 shrink-0">
            {asset.streamingAudio && asset.waveformStatus === 'analyzing' && (
              <span className="font-mono text-[8.5px] text-[#f2be63]">{asset.waveformProgress ?? 0}%</span>
            )}
            {asset.streamingAudio && asset.waveformStatus === 'ready' && (
              <span className="font-mono text-[8.5px] text-[#54c4b6]" title="Vraie forme d’onde extraite en streaming">
                Réel
              </span>
            )}
            {asset.streamingAudio && asset.waveformStatus !== 'analyzing' && asset.waveformStatus !== 'ready' && (
              <span className="font-mono text-[8.5px] text-[#54c4b6]">Stream</span>
            )}
            <span className="font-mono text-[8.5px] text-[#b8e6df]">{dur.toFixed(1)}s</span>
          </span>
        </div>
        {!st.locked && (
          <>
            <div onPointerDown={(e) => startTrimDrag(e, clip, 'left')} className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize group-hover:bg-[#e5a030]/55 z-20" />
            <div onPointerDown={(e) => startTrimDrag(e, clip, 'right')} className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize group-hover:bg-[#e5a030]/55 z-20" />
          </>
        )}
      </div>
    );
  };

  return (
    <section className="h-[296px] shrink-0 bg-[#101318] border-t border-[#232833] flex flex-col select-none">
      {/* Toolbar */}
      <div className="h-10 px-3 flex items-center justify-between gap-2 border-b border-[#1f242e] bg-[#12161d] shrink-0 overflow-x-auto">
        <div className="flex items-center gap-1 shrink-0">
          <div className="flex items-center bg-[#0d1015] rounded p-0.5 border border-[#252b37]">
            <button
              type="button"
              onClick={() => onToolChange('select')}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] cursor-pointer whitespace-nowrap ${
                tool === 'select' ? 'bg-[#252c3a] text-[#eef0f4]' : 'text-[#848ea2] hover:text-[#dce0e8]'
              }`}
            >
              <MousePointer2 className="w-3 h-3" />
              Sélection
            </button>
            <button
              type="button"
              onClick={() => onToolChange('razor')}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] cursor-pointer whitespace-nowrap ${
                tool === 'razor' ? 'bg-[#e5a030] text-[#111317] font-medium' : 'text-[#848ea2] hover:text-[#dce0e8]'
              }`}
            >
              <Scissors className="w-3 h-3" />
              Rasoir
            </button>
          </div>

          <button type="button" onClick={() => onSplitAtTime(playhead)} title="Scinder (S ou Ctrl+B)" className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] text-[#cfd5e0] hover:bg-[#1e2430] cursor-pointer whitespace-nowrap">
            <Scissors className="w-3 h-3" />
            Scinder
          </button>
          <button
            type="button"
            onClick={onRippleDeleteSelected}
            disabled={selectedClipIds.length === 0 && !selectedOverlayId}
            title="Supprimer avec raccord (Shift+Suppr)"
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] text-[#cfd5e0] hover:bg-[#2a1a1d] hover:text-[#f08b8b] disabled:opacity-35 cursor-pointer whitespace-nowrap"
          >
            <Trash2 className="w-3 h-3" />
            Suppr.
          </button>
          <button
            type="button"
            onClick={() => targetGapTrack && onCloseGaps(targetGapTrack)}
            disabled={!targetGapTrack || targetTrackGapCount === 0}
            title={
              targetGapTrack && targetTrackGapCount > 0
                ? `Fermer automatiquement ${targetTrackGapCount} trou${targetTrackGapCount > 1 ? 's' : ''} sur ${formatTrackBadge(targetGapTrack).code} uniquement`
                : 'Aucun trou à raccorder sur la piste modifiée'
            }
            className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] border cursor-pointer whitespace-nowrap transition-colors disabled:opacity-35 disabled:cursor-not-allowed ${
              targetTrackGapCount > 0
                ? 'bg-[#e5a030]/15 border-[#e5a030]/55 text-[#f2be63] hover:bg-[#e5a030]/25'
                : 'bg-transparent border-transparent text-[#cfd5e0]'
            }`}
          >
            <ArrowLeftToLine className="w-3 h-3" />
            {targetGapTrack && targetTrackGapCount > 0
              ? `Raccorder ${formatTrackBadge(targetGapTrack).code}`
              : 'Raccorder'}
          </button>
          <button
            type="button"
            onClick={onGroupSelected}
            disabled={selectedClipIds.length < 2}
            title="Grouper les clips sélectionnés (Ctrl+G)"
            className="p-1.5 rounded text-[#cfd5e0] hover:bg-[#1e2430] disabled:opacity-30 cursor-pointer"
          >
            <Group className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onUngroupSelected}
            disabled={selectedClipIds.length === 0}
            title="Dégrouper (Ctrl+Shift+G)"
            className="p-1.5 rounded text-[#cfd5e0] hover:bg-[#1e2430] disabled:opacity-30 cursor-pointer"
          >
            <Ungroup className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onAddMarker}
            title="Ajouter un marqueur / chapitre (M)"
            className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] text-[#cfd5e0] hover:bg-[#1e2430] cursor-pointer whitespace-nowrap"
          >
            <Bookmark className="w-3 h-3 text-[#54c4b6]" />
            Marqueur
          </button>
          {markers.length > 0 && (
            <button
              type="button"
              onClick={onClearMarkers}
              title="Supprimer tous les marqueurs"
              className="inline-flex items-center gap-1 px-1.5 py-1 rounded text-[10.5px] font-mono text-[#7de0d2] hover:text-[#f08b8b] hover:bg-[#2a1a1d] cursor-pointer whitespace-nowrap"
            >
              {markers.length}
              <X className="w-3 h-3" />
            </button>
          )}

          <div className="w-px h-4 bg-[#252b37] mx-0.5" />

          <button
            type="button"
            onClick={onOpenQuickSilence}
            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#182927] hover:bg-[#203835] border border-[#284f4a] text-[11px] font-medium text-[#7de0d2] cursor-pointer whitespace-nowrap"
          >
            <Activity className="w-3 h-3" />
            Silences
          </button>
          <button
            type="button"
            onClick={onOpenAutoMontage}
            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#272013] hover:bg-[#362b17] border border-[#56421d] text-[11px] font-medium text-[#f2be63] cursor-pointer whitespace-nowrap"
          >
            <Wand2 className="w-3 h-3" />
            Auto
          </button>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button type="button" onClick={onOpenShortcuts} title="Gestionnaire de raccourcis" className="p-1.5 rounded text-[#9aa4b6] hover:text-[#eef0f4] hover:bg-[#1d222c] cursor-pointer">
            <Keyboard className="w-3.5 h-3.5" />
          </button>
          <button type="button" onClick={onUndo} disabled={!canUndo} title="Annuler (Ctrl+Z)" className="p-1.5 rounded text-[#9aa4b6] hover:text-[#eef0f4] hover:bg-[#1d222c] disabled:opacity-30 cursor-pointer">
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button type="button" onClick={onRedo} disabled={!canRedo} title="Rétablir (Ctrl+Shift+Z)" className="p-1.5 rounded text-[#9aa4b6] hover:text-[#eef0f4] hover:bg-[#1d222c] disabled:opacity-30 cursor-pointer">
            <Redo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onToggleSkim}
            title="Aperçu au survol (type Filmora) : prévisualise partout où passe la souris sur la timeline"
            className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] border cursor-pointer whitespace-nowrap transition-colors ${
              skimEnabled
                ? 'bg-[#132629] border-[#2e7c74] text-[#7de0d2]'
                : 'bg-transparent border-transparent text-[#848ea2] hover:text-[#eef0f4] hover:bg-[#1d222c]'
            }`}
          >
            <ScanEye className="w-3.5 h-3.5" />
            Survol
          </button>
          <button type="button" onClick={onToggleSnap} title="Magnétisme" className={`p-1.5 rounded cursor-pointer ${snapEnabled ? 'text-[#e5a030] bg-[#e5a030]/15' : 'text-[#848ea2] hover:text-[#eef0f4]'}`}>
            <Magnet className="w-3.5 h-3.5" />
          </button>
          <div className="flex items-center gap-1 ml-0.5">
            <button
              type="button"
              onClick={() => onZoomChange(Math.max(MIN_ZOOM, zoom * 0.65))}
              title="Dézoomer (jusqu’à 0.25 px/s)"
              className="p-1 text-[#8e98aa] hover:text-[#eef0f4] cursor-pointer"
              aria-label="Dézoomer"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <input
              type="range"
              min={0}
              max={1000}
              step={5}
              value={zoomToSlider(zoom)}
              onChange={(e) => onZoomChange(sliderToZoom(Number(e.target.value)))}
              className="w-24 studio-slider"
              aria-label="Zoom timeline"
              title={`Échelle : ${formatZoomLabel(zoom)} (${Math.round((zoom / 100) * 100)}% — jusqu’à 400%)`}
            />
            <button
              type="button"
              onClick={() => onZoomChange(Math.min(MAX_ZOOM, zoom * 1.45))}
              title="Zoomer (jusqu’à 400 px/s)"
              className="p-1 text-[#8e98aa] hover:text-[#eef0f4] cursor-pointer"
              aria-label="Zoomer"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Dynamic Multi-track grid */}
      <div
        ref={scrollRef}
        onPointerMove={(e) => {
          if (!skimEnabled || rulerZooming || !gridRef.current) return;
          const rect = gridRef.current.getBoundingClientRect();
          const x = e.clientX - rect.left;
          if (x < TRACK_HEADER_W) {
            onSkimTime(null);
            return;
          }
          const t = Math.max(0, Math.min(timelineSpan, (x - TRACK_HEADER_W) / zoomRef.current));
          onSkimTime(t);
        }}
        onPointerLeave={() => {
          if (skimTime !== null) onSkimTime(null);
        }}
        className="flex-1 overflow-auto studio-scroll relative"
      >
        <div
          ref={gridRef}
          onPointerDown={handleGridPointerDown}
          onDragOver={(e) => handleTimelineDragOver(e, 'auto')}
          onDragLeave={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
              setDropPreview(null);
            }
          }}
          onDrop={(e) => handleTimelineDrop(e, undefined)}
          style={{ width: Math.max(contentWidth + TRACK_HEADER_W, 900) }}
          className="min-w-full min-h-full relative flex flex-col"
        >
          {/* Ruler (click = seek, drag left/right = zoom/dezoom) */}
          <div
            className={`h-7 flex sticky top-0 z-20 border-b border-[#232833] shrink-0 ${
              rulerZooming ? 'bg-[#1a202c]' : 'bg-[#141820]'
            }`}
          >
            <div
              style={{ width: TRACK_HEADER_W }}
              className="shrink-0 sticky left-0 z-30 bg-[#12161d] border-r border-[#232833] px-2 flex items-center justify-between text-[10px] font-mono text-[#7c879b] relative"
            >
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={handleFitTimelineZoom}
                title="Cliquer pour ajuster toute la timeline à l’écran"
                className={`cursor-pointer hover:text-[#f2be63] transition-colors ${
                  rulerZooming ? 'text-[#f2be63]' : ''
                }`}
              >
                {formatZoomLabel(zoom)}
              </button>
              <div className="relative">
                <button
                  type="button"
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => setAddMenuOpen((v) => !v)}
                  title="Ajouter une nouvelle piste (Vidéo, Audio ou Titres)"
                  className="p-0.5 rounded text-[#8e98aa] hover:text-[#e5a030] hover:bg-[#1e2430] cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
                {addMenuOpen && (
                  <div
                    onPointerDown={(e) => e.stopPropagation()}
                    className="absolute left-0 top-6 z-50 w-36 rounded-md bg-[#181c23] border border-[#2e3543] shadow-xl py-1 text-[11.5px] font-sans"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onAddTrackLane('video');
                        setAddMenuOpen(false);
                      }}
                      className="w-full px-3 py-1.5 text-left text-[#dce0e8] hover:bg-[#252b38] cursor-pointer"
                    >
                      + Piste Vidéo
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onAddTrackLane('audio');
                        setAddMenuOpen(false);
                      }}
                      className="w-full px-3 py-1.5 text-left text-[#dce0e8] hover:bg-[#252b38] cursor-pointer"
                    >
                      + Piste Audio
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onAddTrackLane('text');
                        setAddMenuOpen(false);
                      }}
                      className="w-full px-3 py-1.5 text-left text-[#dce0e8] hover:bg-[#252b38] cursor-pointer"
                    >
                      + Piste Titres
                    </button>
                  </div>
                )}
              </div>
            </div>
            <div
              onPointerDown={handleRulerPointerDown}
              title="Cliquer pour déplacer la tête de lecture · Glisser gauche / droite pour dézoomer / zoomer"
              className="relative flex-1 cursor-ew-resize"
            >
              {ticks.map((t) => (
                <div key={t} style={{ left: t * zoom }} className="absolute top-0 bottom-0 flex flex-col justify-between pointer-events-none">
                  <span className="text-[9.5px] font-mono text-[#7f899d] pl-1 pt-0.5 leading-none whitespace-nowrap">
                    {formatShortTime(t)}
                  </span>
                  <span className="w-px h-2 bg-[#343c4d]" />
                </div>
              ))}
              {markers.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    // Only left-click seeks; moving the playhead on right-click steals contextmenu
                    if (e.button === 0) onSeek(m.time);
                  }}
                  onDoubleClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onRemoveMarker(m.id);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onRemoveMarker(m.id);
                  }}
                  title={`${m.label} (${formatShortTime(m.time)}) · Clic droit ou double-clic pour supprimer`}
                  style={{ left: m.time * zoom }}
                  className="group absolute bottom-0 w-5 h-4 -ml-2.5 flex items-end justify-center pb-0.5 cursor-pointer z-20"
                >
                  <span className="w-2.5 h-2.5 rounded-[2px] bg-[#54c4b6] group-hover:bg-[#f08b8b] border border-[#111317] rotate-45 block shadow transition-colors" />
                </button>
              ))}
            </div>
          </div>

          {/* Empty state when NO lanes exist yet (full drop zone!) */}
          {!hasAnyLane && (
            <div
              className={`flex-1 flex items-center justify-center px-6 text-[12.5px] transition-colors ${
                dropPreview
                  ? 'bg-[#e5a030]/10 ring-1 ring-inset ring-[#e5a030]/60 text-[#f2be63]'
                  : 'text-[#737e93]'
              }`}
            >
              <div className="sticky left-[calc(50%-200px)] text-center pointer-events-none">
                {dropPreview
                  ? `Relâchez pour déposer le média à ${formatShortTime(dropPreview.time)}`
                  : 'Glissez-déposez une vidéo, un audio ou une photo ici (ou cliquez « + V1 » / « + A1 » dans la bibliothèque).'}
              </div>
            </div>
          )}

          {/* Dynamic Title lanes */}
          {textTracks.map((tid) => {
            const laneOverlays = overlays.filter((o) => (o.track ?? 'text') === tid);
            return (
              <div key={tid} className="h-10 flex border-b border-[#1d222c] shrink-0">
                {renderTrackHeader(tid)}
                <div className="relative flex-1 bg-[#0e1116]">
                  {laneOverlays.map((ov) => (
                    <div
                      key={ov.id}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectOverlay(ov.id);
                        onSelectClips([]);
                      }}
                      style={{ left: ov.startTime * zoom, width: Math.max(24, ov.duration * zoom) }}
                      className={`absolute top-1 bottom-1 rounded-sm px-2 flex items-center overflow-hidden cursor-pointer border ${
                        ov.id === selectedOverlayId
                          ? 'bg-[#6b5328] border-[#e5a030] text-[#fff8e7]'
                          : 'bg-[#3e321d] border-[#6b542b] text-[#e7d7b8]'
                      }`}
                    >
                      <span className="text-[10.5px] truncate font-medium">{ov.text}</span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}

          {/* Dynamic Video lanes (V3, V2, V1...) */}
          {videoTracks.map((tid) => {
            const laneClips = clips.filter((c) => c.track === tid);
            const isDropTarget = dropPreview?.track === tid;
            return (
              <div
                key={tid}
                onDragOver={(e) => handleTimelineDragOver(e, tid)}
                onDrop={(e) => handleTimelineDrop(e, tid)}
                className="h-[58px] flex border-b border-[#1d222c] shrink-0"
              >
                {renderTrackHeader(tid)}
                <div
                  className={`relative flex-1 transition-colors ${
                    isDropTarget
                      ? 'bg-[#e5a030]/12 ring-1 ring-inset ring-[#e5a030]/70'
                      : getTrackOrder(tid) > 1
                        ? 'bg-[#0e0f16]'
                        : 'bg-[#0d1015]'
                  }`}
                >
                  {renderTrackGaps(tid)}
                  {laneClips.map(renderVideoClipBlock)}
                </div>
              </div>
            );
          })}

          {/* Dynamic Audio lanes (A1, A2, A3...) */}
          {audioTracks.map((tid) => {
            const laneClips = clips.filter((c) => c.track === tid);
            const isDropTarget = dropPreview?.track === tid;
            return (
              <div
                key={tid}
                onDragOver={(e) => handleTimelineDragOver(e, tid)}
                onDrop={(e) => handleTimelineDrop(e, tid)}
                className="h-[50px] flex border-b border-[#1d222c] shrink-0"
              >
                {renderTrackHeader(tid)}
                <div
                  className={`relative flex-1 transition-colors ${
                    isDropTarget
                      ? 'bg-[#54c4b6]/12 ring-1 ring-inset ring-[#54c4b6]/70'
                      : 'bg-[#0b100f]'
                  }`}
                >
                  {renderTrackGaps(tid)}
                  {laneClips.map(renderAudioClipBlock)}
                </div>
              </div>
            );
          })}

          {/* Drop insertion vertical indicator */}
          {dropPreview && (
            <div
              style={{ left: TRACK_HEADER_W + dropPreview.time * zoom }}
              className="absolute top-0 bottom-0 w-0.5 bg-[#f2be63] z-[38] pointer-events-none shadow-[0_0_8px_rgba(242,190,99,0.75)]"
            >
              <span className="sticky top-1 ml-1 inline-block px-1.5 py-0.5 rounded bg-[#231b0e]/95 border border-[#e5a030]/80 text-[9.5px] font-mono text-[#f2be63] tabular-nums whitespace-nowrap">
                Déposer {formatShortTime(dropPreview.time)}
              </span>
            </div>
          )}

          {/* Lasso rectangle overlay */}
          {lasso && (
            <div
              style={{
                left: Math.min(lasso.x0, lasso.x1),
                top: Math.min(lasso.y0, lasso.y1),
                width: Math.abs(lasso.x1 - lasso.x0),
                height: Math.abs(lasso.y1 - lasso.y0),
              }}
              className="absolute border border-[#e5a030] bg-[#e5a030]/15 pointer-events-none z-40"
            />
          )}

          {/* Filmora-style live hover skimmer line */}
          {skimEnabled && skimTime !== null && !rulerZooming && !playheadDragging && (
            <div
              style={{ left: TRACK_HEADER_W + skimTime * zoom }}
              className="absolute top-0 bottom-0 w-px bg-[#54c4b6]/90 z-[28] pointer-events-none"
            >
              <span className="absolute top-0.5 left-1 px-1 py-0.2 rounded bg-[#0e1a1c]/95 border border-[#54c4b6]/60 text-[9px] font-mono text-[#7de0d2] tabular-nums whitespace-nowrap">
                {formatShortTime(skimTime)}
              </span>
            </div>
          )}

          {/* Playhead with interactive draggable handle ("la petite languette") */}
          <div
            style={{ left: TRACK_HEADER_W + playhead * zoom }}
            className="absolute top-0 bottom-0 w-px bg-[#e5a030] z-[35] pointer-events-none"
          >
            <div
              onPointerDown={handlePlayheadPointerDown}
              onContextMenu={(e) => {
                const overlapping = markers.find(
                  (m) => Math.abs((m.time - playhead) * zoom) <= 14
                );
                if (overlapping) {
                  e.preventDefault();
                  e.stopPropagation();
                  onRemoveMarker(overlapping.id);
                }
              }}
              title="Glisser la tête de lecture pour déplacer la prévisualisation (sans zoomer)"
              className="sticky top-0 -ml-2.5 w-5 h-4 flex items-start justify-center cursor-ew-resize pointer-events-auto group"
            >
              <div className="mt-0.5 w-3 h-3 rounded-t-[2px] rounded-b-[1px] bg-[#e5a030] group-hover:bg-[#f2be63] shadow-md relative flex items-center justify-center">
                <div className="w-px h-1.5 bg-[#111317]/60" />
                <div className="absolute -bottom-[4px] left-1/2 -translate-x-1/2 w-0 h-0 border-l-[5px] border-r-[5px] border-t-[4px] border-l-transparent border-r-transparent border-t-[#e5a030] group-hover:border-t-[#f2be63]" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
