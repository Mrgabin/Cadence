/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AppView,
  AspectRatioMode,
  AudioSettings,
  AudioVisualizerMode,
  AutoMontageWeights,
  CaptionStylePreset,
  ClipTransition,
  ColorGrade,
  ContextMenuState,
  HighlightCandidate,
  KeyframeEasing,
  KeyframeProperty,
  LeftTab,
  LutPresetId,
  MediaAsset,
  MediaTrackId,
  SilenceAnalysisResult,
  SilenceParams,
  TextOverlay,
  TimelineClip,
  TimelineMarker,
  TimelineTool,
  TrackId,
  TrackState,
  VideoEffects,
} from './types/editor';
import {
  DEFAULT_AUDIO_SETTINGS,
  DEFAULT_COLOR_GRADE,
  DEFAULT_SILENCE_PARAMS,
  DEFAULT_TRACK_STATES,
  DEFAULT_VIDEO_EFFECTS,
  getTrackOrder,
  getTrackState,
} from './types/editor';
import { renderDemoSceneFrame } from './engine/demoMedia';
import {
  computeSpectralFeatures,
  detectSilencesFromFeatures,
  extractMonoSamples,
  extractWaveformPeaks,
} from './engine/audioDsp';
import {
  enhanceAudioBufferDsp,
  measureLufs,
  type EnhancerStrength,
} from './engine/audioEnhancer';
import { computeColorStats } from './engine/colorEngine';
import { computeAudioSyncOffset } from './engine/audioSync';
import {
  importLocalMediaFile,
  isSupportedMediaFile,
  type ImportedFileEntry,
} from './engine/mediaImport';
import { importClipsFromFcpXml } from './engine/xmlExchange';
import { parseTranscriptText } from './engine/transcriptEngine';
import { renderTimelineAudioMix } from './engine/audioExport';
import { generateDspSubtitleCues, transcribeAudioBuffer } from './engine/autoTranscribe';
import { analyzeStreamingAudioFromFile } from './engine/streamingAudioAnalysis';
import { TimelineAudioEngine } from './engine/audioPlayback';
import {
  SHORTCUT_PRESETS,
  formatEventToCombo,
  type ShortcutActionId,
  type ShortcutPresetName,
} from './utils/shortcuts';
import { clipDuration, createId, formatShortTime } from './utils/time';
import { TopBar } from './components/TopBar';
import { MediaBin } from './components/MediaBin';
import { PreviewStage, type PreviewCanvasMode } from './components/PreviewStage';
import { SourcePreview } from './components/SourcePreview';
import { InspectorPanel } from './components/InspectorPanel';
import { Timeline } from './components/Timeline';
import { SilenceAnalyzerView } from './components/SilenceAnalyzerView';
import { AutoMontageView } from './components/AutoMontageView';
import { ColorGradingView } from './components/ColorGradingView';
import { ExportModal } from './components/ExportModal';
import { ShortcutsModal } from './components/ShortcutsModal';
import { CaptureModal } from './components/CaptureModal';
import { ScanToUploadModal } from './components/ScanToUploadModal';
import { ContextMenu } from './components/ContextMenu';

interface HistorySnapshot {
  clips: TimelineClip[];
  overlays: TextOverlay[];
}

function cloneDefaultEffects(): VideoEffects {
  return {
    ...DEFAULT_VIDEO_EFFECTS,
    mask: { ...DEFAULT_VIDEO_EFFECTS.mask },
    vr360: { ...DEFAULT_VIDEO_EFFECTS.vr360 },
    grade: {
      ...DEFAULT_COLOR_GRADE,
      lift: { ...DEFAULT_COLOR_GRADE.lift },
      gamma: { ...DEFAULT_COLOR_GRADE.gamma },
      gain: { ...DEFAULT_COLOR_GRADE.gain },
      curvePoints: DEFAULT_COLOR_GRADE.curvePoints.map((p) => ({ ...p })),
      hslReds: { ...DEFAULT_COLOR_GRADE.hslReds },
      hslSkin: { ...DEFAULT_COLOR_GRADE.hslSkin },
      hslGreens: { ...DEFAULT_COLOR_GRADE.hslGreens },
      hslBlues: { ...DEFAULT_COLOR_GRADE.hslBlues },
    },
  };
}

function makeClipFromAsset(
  asset: MediaAsset,
  startTime: number,
  trackOverride?: MediaTrackId
): TimelineClip {
  return {
    id: createId('clip'),
    assetId: asset.id,
    name: asset.name,
    track: trackOverride ?? (asset.kind === 'audio' ? 'audio' : 'video'),
    startTime,
    sourceStart: 0,
    sourceEnd: asset.duration,
    speed: 1,
    reversed: false,
    effects: cloneDefaultEffects(),
    audio: { ...DEFAULT_AUDIO_SETTINGS },
    transitionIn: { type: 'none', duration: 0 },
    keyframes: [],
  };
}

export default function App() {
  const [activeView, setActiveView] = useState<AppView>('editor');
  const [leftTab, setLeftTab] = useState<LeftTab>('media');
  const [aspectRatio, setAspectRatio] = useState<AspectRatioMode>('16:9');
  const [tool, setTool] = useState<TimelineTool>('select');
  const [zoom, setZoom] = useState<number>(22);
  const [snapEnabled, setSnapEnabled] = useState<boolean>(true);
  const [canvasMode, setCanvasMode] = useState<PreviewCanvasMode>('none');
  const [lastEditedTrack, setLastEditedTrack] = useState<TrackId | null>(null);
  const [visualizerMode, setVisualizerMode] = useState<AudioVisualizerMode>('none');

  const [exportOpen, setExportOpen] = useState<boolean>(false);
  const [shortcutsOpen, setShortcutsOpen] = useState<boolean>(false);
  const [captureOpen, setCaptureOpen] = useState<boolean>(false);
  const [scanOpen, setScanOpen] = useState<boolean>(false);
  const [importing, setImporting] = useState<boolean>(false);

  const [shortcutPreset, setShortcutPreset] = useState<ShortcutPresetName>('cadence');
  const [shortcutBindings, setShortcutBindings] = useState<Record<ShortcutActionId, string>>(
    { ...SHORTCUT_PRESETS.cadence.map }
  );

  const [assets, setAssets] = useState<MediaAsset[]>([]);
  const [previewAssetId, setPreviewAssetId] = useState<string | null>(null);
  const [clips, setClips] = useState<TimelineClip[]>([]);
  const [overlays, setOverlays] = useState<TextOverlay[]>([]);
  const [markers, setMarkers] = useState<TimelineMarker[]>([]);
  const [trackStates, setTrackStates] = useState<Record<TrackId, TrackState>>({
    text: { ...DEFAULT_TRACK_STATES.text },
    video2: { ...DEFAULT_TRACK_STATES.video2 },
    video: { ...DEFAULT_TRACK_STATES.video },
    audio: { ...DEFAULT_TRACK_STATES.audio },
    audio2: { ...DEFAULT_TRACK_STATES.audio2 },
  });
  const [extraTracks, setExtraTracks] = useState<TrackId[]>([]);

  const [historyPast, setHistoryPast] = useState<HistorySnapshot[]>([]);
  const [historyFuture, setHistoryFuture] = useState<HistorySnapshot[]>([]);

  const [selectedClipIds, setSelectedClipIds] = useState<string[]>([]);
  const [selectedOverlayId, setSelectedOverlayId] = useState<string | null>(null);
  const [silenceTargetAssetId, setSilenceTargetAssetId] = useState<string | null>(null);
  const [autoTargetAssetId, setAutoTargetAssetId] = useState<string | null>(null);
  const [silenceParams, setSilenceParams] = useState<SilenceParams>(DEFAULT_SILENCE_PARAMS);
  const [lastSilenceSaved, setLastSilenceSaved] = useState<number>(0);

  const [playhead, setPlayhead] = useState<number>(0);
  const [skimEnabled, setSkimEnabled] = useState<boolean>(true);
  const [skimTime, setSkimTime] = useState<number | null>(null);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isLooping, setIsLooping] = useState<boolean>(false);
  const [isMuted, setIsMuted] = useState<boolean>(false);
  const [meter, setMeter] = useState<{ rms: number; db: number }>({ rms: 0, db: -60 });
  const [vizData, setVizData] = useState<{ spectrum?: Uint8Array; waveform?: Float32Array }>({});

  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const audioEngineRef = useRef<TimelineAudioEngine | null>(null);
  const videoElementsRef = useRef<Map<string, HTMLVideoElement>>(new Map());
  const audioElementsRef = useRef<Map<string, HTMLAudioElement>>(new Map());
  const imageElementsRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const originalAudioBuffersRef = useRef<Map<string, { buffer: AudioBuffer; peaks: number[] }>>(
    new Map()
  );
  const waveformAbortsRef = useRef<Map<string, AbortController>>(new Map());
  const playheadRef = useRef<number>(0);
  const playStartWallRef = useRef<number>(0);
  const playStartTimeRef = useRef<number>(0);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    playheadRef.current = playhead;
  }, [playhead]);

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3400);
  }, []);

  // Initialize audio playback engine with a clean empty project (no demo video)
  useEffect(() => {
    audioEngineRef.current = new TimelineAudioEngine();
    const aborts = waveformAbortsRef.current;
    return () => {
      audioEngineRef.current?.stop();
      aborts.forEach((ctrl) => ctrl.abort());
      aborts.clear();
    };
  }, []);

  const cancelStreamingWaveformAnalysis = useCallback((assetId: string) => {
    const ctrl = waveformAbortsRef.current.get(assetId);
    if (ctrl) {
      ctrl.abort();
      waveformAbortsRef.current.delete(assetId);
    }
    setAssets((prev) =>
      prev.map((a) =>
        a.id === assetId && a.waveformStatus === 'analyzing'
          ? { ...a, waveformStatus: 'idle' }
          : a
      )
    );
  }, []);

  const startStreamingWaveformAnalysis = useCallback(
    (asset: MediaAsset) => {
      if (!asset.file || asset.audioBuffer) return;
      const existing = waveformAbortsRef.current.get(asset.id);
      if (existing) existing.abort();
      const ctrl = new AbortController();
      waveformAbortsRef.current.set(asset.id, ctrl);

      setAssets((prev) =>
        prev.map((a) =>
          a.id === asset.id
            ? {
                ...a,
                waveformStatus: 'analyzing',
                waveformProgress: 0,
                waveformError: undefined,
              }
            : a
        )
      );

      void analyzeStreamingAudioFromFile(
        asset.id,
        asset.file,
        asset.duration,
        (prog) => {
          if (ctrl.signal.aborted) return;
          setAssets((prev) =>
            prev.map((a) =>
              a.id === asset.id
                ? {
                    ...a,
                    peaks: prog.peaks,
                    streamingFeatures: prog.features,
                    waveformStatus: prog.progress >= 100 ? 'ready' : 'analyzing',
                    waveformProgress: prog.progress,
                  }
                : a
            )
          );
        },
        ctrl.signal
      )
        .then((res) => {
          if (ctrl.signal.aborted) return;
          waveformAbortsRef.current.delete(asset.id);
          setAssets((prev) =>
            prev.map((a) =>
              a.id === asset.id
                ? {
                    ...a,
                    peaks: res.peaks,
                    streamingFeatures: res.features,
                    waveformStatus: 'ready',
                    waveformProgress: 100,
                    waveformError: undefined,
                    audioNote: `Vraie forme d’onde extraite en streaming (${res.codecLabel})`,
                  }
                : a
            )
          );
          showToast(`Vraie forme d’onde extraite pour « ${asset.name} » (${res.codecLabel})`);
        })
        .catch((err) => {
          if (ctrl.signal.aborted) return;
          waveformAbortsRef.current.delete(asset.id);
          const msg = err instanceof Error ? err.message : 'Format non pris en charge';
          setAssets((prev) =>
            prev.map((a) =>
              a.id === asset.id
                ? {
                    ...a,
                    waveformStatus: 'unsupported',
                    waveformProgress: 0,
                    waveformError: msg,
                  }
                : a
            )
          );
        });
    },
    [showToast]
  );

  useEffect(() => {
    for (const asset of assets) {
      if (asset.kind === 'video' && asset.url && !videoElementsRef.current.has(asset.id)) {
        const v = document.createElement('video');
        v.src = asset.url;
        v.muted = true;
        v.playsInline = true;
        v.preload = asset.streamingAudio || asset.duration > 1500 ? 'metadata' : 'auto';
        videoElementsRef.current.set(asset.id, v);
      }
      const needsStreamAudioEl =
        !asset.audioBuffer &&
        asset.url &&
        (asset.kind === 'audio' ||
          clips.some((c) => c.assetId === asset.id && c.track.startsWith('audio')));
      if (needsStreamAudioEl && asset.url && !audioElementsRef.current.has(asset.id)) {
        const a = document.createElement('audio');
        a.src = asset.url;
        a.muted = true;
        a.preload = 'metadata';
        audioElementsRef.current.set(asset.id, a);
      }
      if (asset.kind === 'image' && asset.url && !imageElementsRef.current.has(asset.id)) {
        const img = new Image();
        img.src = asset.url;
        imageElementsRef.current.set(asset.id, img);
      }
    }
  }, [assets, clips]);

  const assetMap = useMemo(() => {
    const map = new Map<string, MediaAsset>();
    for (const a of assets) map.set(a.id, a);
    return map;
  }, [assets]);

  const totalDuration = useMemo(() => {
    const clipEnd = clips.reduce(
      (max, c) =>
        Math.max(max, c.startTime + clipDuration(c.sourceStart, c.sourceEnd, c.speed)),
      0
    );
    const ovEnd = overlays.reduce(
      (max, o) => Math.max(max, o.startTime + o.duration),
      0
    );
    return Math.max(0, clipEnd, ovEnd);
  }, [clips, overlays]);

  const selectedClip = useMemo(() => {
    const firstId = selectedClipIds[0];
    return firstId ? clips.find((c) => c.id === firstId) ?? null : null;
  }, [clips, selectedClipIds]);

  const selectedOverlay = useMemo(
    () => overlays.find((o) => o.id === selectedOverlayId) ?? null,
    [overlays, selectedOverlayId]
  );

  const commitTimeline = useCallback(
    (nextClips: TimelineClip[], nextOverlays: TextOverlay[] = overlays) => {
      setHistoryPast((past) => [...past.slice(-29), { clips, overlays }]);
      setHistoryFuture([]);
      setClips(nextClips);
      setOverlays(nextOverlays);
    },
    [clips, overlays]
  );

  const handleUndo = useCallback(() => {
    if (historyPast.length === 0) return;
    const prev = historyPast[historyPast.length - 1];
    setHistoryPast((p) => p.slice(0, -1));
    setHistoryFuture((f) => [{ clips, overlays }, ...f]);
    setClips(prev.clips);
    setOverlays(prev.overlays);
    setIsPlaying(false);
    audioEngineRef.current?.stop();
  }, [historyPast, clips, overlays]);

  const handleRedo = useCallback(() => {
    if (historyFuture.length === 0) return;
    const next = historyFuture[0];
    setHistoryFuture((f) => f.slice(1));
    setHistoryPast((p) => [...p, { clips, overlays }]);
    setClips(next.clips);
    setOverlays(next.overlays);
    setIsPlaying(false);
    audioEngineRef.current?.stop();
  }, [historyFuture, clips, overlays]);

  const syncVideoElements = useCallback(
    (time: number, playing: boolean) => {
      const isTrackMuted = (track: TrackId) =>
        Boolean(
          trackStates[track]?.muted ||
            (track === 'audio' && trackStates.audio?.muted) ||
            (track === 'audio2' && trackStates.audio2?.muted)
        );

      const activeVideos = clips.filter(
        (c) =>
          c.track.startsWith('video') &&
          time >= c.startTime &&
          time < c.startTime + clipDuration(c.sourceStart, c.sourceEnd, c.speed)
      );
      const activeVideoMap = new Map(activeVideos.map((c) => [c.assetId, c]));

      videoElementsRef.current.forEach((el, assetId) => {
        const clip = activeVideoMap.get(assetId);
        const asset = assetMap.get(assetId);
        if (clip) {
          const local = time - clip.startTime;
          const target = clip.reversed
            ? Math.max(0, clip.sourceEnd - local * clip.speed)
            : Math.max(0, clip.sourceStart + local * clip.speed);
          // While playing, never force-seek a buffering/long video (causes GOP "mini rollbacks");
          // only correct large jumps (e.g. scrub/loop/clip switch) once ready.
          const driftThreshold = playing ? 2.2 : 0.04;
          const canSeek = !el.seeking && (!playing || el.readyState >= 3);
          if (canSeek && Math.abs(el.currentTime - target) > driftThreshold) {
            try {
              el.currentTime = target;
            } catch {
              // ignore
            }
          }
          el.playbackRate = Math.max(0.25, Math.min(4, clip.speed));

          // Stream audio directly from <video> when no decoded AudioBuffer is in RAM (unless audio was detached!)
          const useNativeAudio = Boolean(
            playing && asset && !asset.audioBuffer && !clip.reversed && !clip.audioDetached
          );
          if (useNativeAudio) {
            el.muted = isMuted || clip.audio.muted || isTrackMuted(clip.track);
            el.volume = Math.max(0, Math.min(1, clip.audio.volume));
          } else {
            el.muted = true;
          }

          if (playing && !clip.reversed && el.paused) {
            el.play().catch(() => undefined);
          } else if ((!playing || clip.reversed) && !el.paused) {
            el.pause();
          }
        } else {
          el.muted = true;
          if (!el.paused) el.pause();
        }
      });

      const activeAudios = clips.filter(
        (c) =>
          c.track.startsWith('audio') &&
          time >= c.startTime &&
          time < c.startTime + clipDuration(c.sourceStart, c.sourceEnd, c.speed)
      );
      const activeAudioMap = new Map(activeAudios.map((c) => [c.assetId, c]));

      audioElementsRef.current.forEach((el, assetId) => {
        const clip = activeAudioMap.get(assetId);
        const asset = assetMap.get(assetId);
        if (clip && playing && asset && !asset.audioBuffer && !clip.reversed) {
          const local = time - clip.startTime;
          const target = Math.max(0, clip.sourceStart + local * clip.speed);
          if (!el.seeking && el.readyState >= 3 && Math.abs(el.currentTime - target) > 2.2) {
            try {
              el.currentTime = target;
            } catch {
              // ignore
            }
          }
          el.playbackRate = Math.max(0.25, Math.min(4, clip.speed));
          el.muted = isMuted || clip.audio.muted || isTrackMuted(clip.track);
          el.volume = Math.max(0, Math.min(1, clip.audio.volume));
          if (el.paused) el.play().catch(() => undefined);
        } else {
          el.muted = true;
          if (!el.paused) el.pause();
        }
      });
    },
    [clips, assetMap, isMuted, trackStates]
  );
  const syncVideoElementsRef = useRef(syncVideoElements);
  syncVideoElementsRef.current = syncVideoElements;

  // Sync video elements smoothly when skimming across the timeline (Filmora-style hover preview)
  useEffect(() => {
    if (isPlaying || !skimEnabled || skimTime === null) return;
    syncVideoElements(skimTime, false);
  }, [skimTime, skimEnabled, isPlaying, syncVideoElements]);

  // Select topmost visible video/photo clip at playhead and enter free transform mode directly
  const handleSelectActiveAtPlayhead = useCallback(() => {
    const active = clips
      .filter((c) => {
        if (!c.track.startsWith('video')) return false;
        if (trackStates[c.track]?.hidden) return false;
        const end = c.startTime + clipDuration(c.sourceStart, c.sourceEnd, c.speed);
        return playhead >= c.startTime && playhead < end;
      })
      .sort((a, b) => getTrackOrder(b.track) - getTrackOrder(a.track));

    if (active.length > 0) {
      setSelectedClipIds([active[0].id]);
      setSelectedOverlayId(null);
      setCanvasMode('transform');
    } else {
      setCanvasMode('none');
    }
  }, [clips, playhead, trackStates]);

  // Playback loop
  useEffect(() => {
    if (!isPlaying) {
      audioEngineRef.current?.stop();
      syncVideoElements(playhead, false);
      setMeter((prev) => (prev.rms === 0 && prev.db === -60 ? prev : { rms: 0, db: -60 }));
      return;
    }

    audioEngineRef.current?.setMuted(isMuted);
    audioEngineRef.current?.scheduleFrom(playhead, clips, assetMap, trackStates);
    playStartWallRef.current = performance.now();
    playStartTimeRef.current = playhead;

    let rafId = 0;
    const tick = () => {
      const elapsed = (performance.now() - playStartWallRef.current) / 1000;
      let nextTime = playStartTimeRef.current + elapsed;

      // For long/streamed videos, let the hardware video decoder drive the timeline clock
      // so buffering pauses the playhead smoothly instead of causing GOP "mini rollbacks".
      const activeStreamClip = clips.find(
        (c) =>
          c.track.startsWith('video') &&
          !c.reversed &&
          nextTime >= c.startTime &&
          nextTime < c.startTime + clipDuration(c.sourceStart, c.sourceEnd, c.speed) &&
          assetMap.get(c.assetId)?.streamingAudio
      );
      if (activeStreamClip) {
        const vidEl = videoElementsRef.current.get(activeStreamClip.assetId);
        if (vidEl && !vidEl.seeking && vidEl.readyState >= 3 && !vidEl.paused) {
          const mediaTime =
            activeStreamClip.startTime +
            (vidEl.currentTime - activeStreamClip.sourceStart) / Math.max(0.25, activeStreamClip.speed);
          const clipEnd =
            activeStreamClip.startTime +
            clipDuration(activeStreamClip.sourceStart, activeStreamClip.sourceEnd, activeStreamClip.speed);
          if (mediaTime >= activeStreamClip.startTime && mediaTime <= clipEnd + 0.15) {
            nextTime = mediaTime;
            playStartTimeRef.current = mediaTime;
            playStartWallRef.current = performance.now();
          }
        } else if (vidEl && (vidEl.seeking || vidEl.readyState < 3)) {
          // Hold wall clock while the huge video file buffers a frame/keyframe
          nextTime = playStartTimeRef.current;
          playStartWallRef.current = performance.now();
        }
      }

      if (nextTime >= totalDuration) {
        if (isLooping && totalDuration > 0.1) {
          playStartWallRef.current = performance.now();
          playStartTimeRef.current = 0;
          setPlayhead(0);
          audioEngineRef.current?.scheduleFrom(0, clips, assetMap, trackStates);
          syncVideoElementsRef.current(0, true);
        } else {
          setPlayhead(totalDuration);
          setIsPlaying(false);
          return;
        }
      } else {
        setPlayhead(nextTime);
        syncVideoElementsRef.current(nextTime, true);
      }

      if (audioEngineRef.current) {
        setMeter(audioEngineRef.current.getMeterLevel());
        if (visualizerMode !== 'none') {
          const v = audioEngineRef.current.getVisualizerData();
          setVizData({
            spectrum: v.spectrum.slice(),
            waveform: v.waveform.slice(),
          });
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafId);
      audioEngineRef.current?.stop();
    };
  }, [isPlaying, isLooping, totalDuration, visualizerMode, trackStates]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    audioEngineRef.current?.setMuted(isMuted);
    syncVideoElements(playheadRef.current, isPlaying);
  }, [isMuted, isPlaying, clips, trackStates, syncVideoElements]);

  const handleSeek = useCallback(
    (time: number) => {
      const clamped = Math.max(0, Math.min(totalDuration || 60, time));
      setPlayhead(clamped);
      syncVideoElements(clamped, isPlaying);
      if (isPlaying) {
        playStartWallRef.current = performance.now();
        playStartTimeRef.current = clamped;
        audioEngineRef.current?.scheduleFrom(clamped, clips, assetMap, trackStates);
      }
    },
    [totalDuration, isPlaying, clips, assetMap, trackStates, syncVideoElements]
  );

  const handleTogglePlay = useCallback(() => {
    if (totalDuration <= 0.05) return;
    const willPlay = !isPlaying;
    const startAt = willPlay && playhead >= totalDuration - 0.05 ? 0 : playhead;
    if (willPlay && startAt === 0 && playhead !== 0) setPlayhead(0);
    // Start native streaming video/audio synchronously inside user gesture so browsers allow unmuted sound
    syncVideoElements(startAt, willPlay);
    setIsPlaying(willPlay);
  }, [totalDuration, isPlaying, playhead, syncVideoElements]);

  // Import media files or full folder trees into the library (user decides when to place them on the timeline)
  const handleImportFiles = async (input: FileList | ImportedFileEntry[]) => {
    const entries: ImportedFileEntry[] = Array.isArray(input)
      ? input.filter((e) => isSupportedMediaFile(e.file))
      : Array.from(input)
          .filter(isSupportedMediaFile)
          .map((file) => ({ file }));

    if (entries.length === 0) {
      showToast('Aucun média compatible trouvé dans cette sélection (vidéo, audio ou image).');
      return;
    }

    setImporting(true);
    try {
      const imported: MediaAsset[] = [];
      let skipped = 0;
      for (const entry of entries) {
        try {
          imported.push(await importLocalMediaFile(entry.file, entry.folderPath));
        } catch {
          skipped += 1;
        }
      }
      if (imported.length === 0) {
        showToast('Impossible de lire les fichiers sélectionnés.');
        return;
      }
      setAssets((prev) => [...imported, ...prev]);
      const first = imported[0];
      setSilenceTargetAssetId((prev) => prev ?? first.id);
      setAutoTargetAssetId((prev) => prev ?? first.id);
      const streamed = imported.filter((a) => a.streamingAudio && a.file);
      for (const a of streamed) startStreamingWaveformAnalysis(a);

      const folderSet = new Set<string>();
      const topFolders = new Set<string>();
      for (const a of imported) {
        if (!a.folderPath) continue;
        folderSet.add(a.folderPath);
        topFolders.add(a.folderPath.split('/')[0]);
      }

      if (folderSet.size > 0) {
        const folderLabel =
          topFolders.size === 1 ? `« ${Array.from(topFolders)[0]} »` : `${topFolders.size} dossiers`;
        const skippedNote = skipped > 0 ? ` (${skipped} ignoré${skipped > 1 ? 's' : ''})` : '';
        showToast(
          `Dossier ${folderLabel} importé : ${imported.length} fichier${imported.length > 1 ? 's' : ''} dans ${folderSet.size} dossier${folderSet.size > 1 ? 's' : ''}${skippedNote}`
        );
      } else {
        showToast(
          streamed.length > 0
            ? `Importé en streaming audio direct — extraction réelle de la forme d’onde en cours…`
            : `${imported.length} média${imported.length > 1 ? 's' : ''} ajouté${imported.length > 1 ? 's' : ''} à la bibliothèque — cliquez « + V1 » ou « + A1 » pour le placer`
        );
      }
    } finally {
      setImporting(false);
    }
  };

  // Handle multi-source captures landing on separate tracks
  const handleCaptureComplete = async (
    entries: Array<{ file: File; trackHint: 'video' | 'video2' | 'audio' | 'audio2' }>
  ) => {
    setImporting(true);
    try {
      const addedAssets: MediaAsset[] = [];
      const addedClips: TimelineClip[] = [];
      const groupId = entries.length > 1 ? createId('grp') : undefined;
      for (const entry of entries) {
        const asset = await importLocalMediaFile(entry.file);
        addedAssets.push(asset);
        const clip = makeClipFromAsset(asset, playhead, entry.trackHint);
        if (groupId) clip.groupId = groupId;
        addedClips.push(clip);
      }
      setAssets((prev) => [...addedAssets, ...prev]);
      commitTimeline([...clips, ...addedClips]);
      setSelectedClipIds(addedClips.map((c) => c.id));
      for (const a of addedAssets) {
        if (a.streamingAudio && a.file) startStreamingWaveformAnalysis(a);
      }
      showToast(`Capture importée (${entries.length} piste${entries.length > 1 ? 's' : ''})`);
    } finally {
      setImporting(false);
    }
  };

  const handleImportXmlFile = (xmlText: string) => {
    const { clips: xmlClips, warnings } = importClipsFromFcpXml(xmlText, assets);
    if (xmlClips.length === 0) {
      showToast(warnings[0] ?? 'Aucun clip trouvé dans ce fichier XML.');
      return;
    }
    commitTimeline([...clips, ...xmlClips]);
    showToast(`Import XML réussi : ${xmlClips.length} plans ajoutés`);
  };

  const handleAddAssetToTimeline = (
    asset: MediaAsset,
    trackOverride?: 'video' | 'video2' | 'audio' | 'audio2'
  ) => {
    const track = trackOverride ?? (asset.kind === 'audio' ? 'audio' : 'video');
    const trackEnd = clips
      .filter((c) => c.track === track)
      .reduce((m, c) => Math.max(m, c.startTime + clipDuration(c.sourceStart, c.sourceEnd, c.speed)), 0);
    const clip = makeClipFromAsset(asset, track === 'video2' ? playhead : trackEnd, track);
    if (track === 'video2') {
      clip.effects.layout = 'pip-br';
    }
    commitTimeline([...clips, clip]);
    setSelectedClipIds([clip.id]);
    setLastEditedTrack(track);
    showToast(`« ${asset.name} » ajouté sur ${track === 'video2' ? 'V2' : track === 'audio2' ? 'A2' : track === 'audio' ? 'A1' : 'V1'}`);
  };

  const handleDropAssetAt = (
    assetId: string,
    time: number,
    trackOverride?: MediaTrackId
  ) => {
    const asset = assetMap.get(assetId);
    if (!asset) return;
    let targetTrack: MediaTrackId;
    if (trackOverride) {
      if (asset.kind === 'audio' && !trackOverride.startsWith('audio')) {
        targetTrack = 'audio';
      } else if (asset.kind !== 'audio' && trackOverride.startsWith('audio')) {
        targetTrack = 'video';
      } else {
        targetTrack = trackOverride;
      }
    } else {
      targetTrack = asset.kind === 'audio' ? 'audio' : 'video';
    }

    const startTime = Math.max(0, time);
    const clip = makeClipFromAsset(asset, startTime, targetTrack);
    if (targetTrack.startsWith('video') && getTrackOrder(targetTrack) > 1) {
      clip.effects.layout = 'pip-br';
    }
    commitTimeline([...clips, clip]);
    setSelectedClipIds([clip.id]);
    setLastEditedTrack(targetTrack);
    const code = `${targetTrack.startsWith('audio') ? 'A' : 'V'}${getTrackOrder(targetTrack)}`;
    showToast(`« ${asset.name} » déposé sur ${code} à ${formatShortTime(startTime)}`);
  };

  const handleDropFilesAt = async (
    files: FileList,
    time: number,
    trackOverride?: MediaTrackId
  ) => {
    setImporting(true);
    try {
      const imported: MediaAsset[] = [];
      for (const file of Array.from(files)) {
        imported.push(await importLocalMediaFile(file));
      }
      if (imported.length === 0) return;
      setAssets((prev) => [...imported, ...prev]);

      let cursor = Math.max(0, time);
      const newClips: TimelineClip[] = [];
      let lastTrack: MediaTrackId = 'video';
      for (const asset of imported) {
        const targetTrack: MediaTrackId = trackOverride
          ? asset.kind === 'audio' && !trackOverride.startsWith('audio')
            ? 'audio'
            : asset.kind !== 'audio' && trackOverride.startsWith('audio')
              ? 'video'
              : trackOverride
          : asset.kind === 'audio'
            ? 'audio'
            : 'video';
        const clip = makeClipFromAsset(asset, cursor, targetTrack);
        newClips.push(clip);
        lastTrack = targetTrack;
        cursor += clipDuration(clip.sourceStart, clip.sourceEnd, clip.speed);
      }
      commitTimeline([...clips, ...newClips]);
      setSelectedClipIds(newClips.map((c) => c.id));
      setLastEditedTrack(lastTrack);
      for (const a of imported) {
        if (a.streamingAudio && a.file) startStreamingWaveformAnalysis(a);
      }
      showToast(
        `${newClips.length} média${newClips.length > 1 ? 's' : ''} déposé${newClips.length > 1 ? 's' : ''} sur la timeline`
      );
    } finally {
      setImporting(false);
    }
  };

  const handleDeleteAsset = (assetId: string) => {
    const vid = videoElementsRef.current.get(assetId);
    if (vid) {
      vid.pause();
      vid.removeAttribute('src');
      vid.load();
      videoElementsRef.current.delete(assetId);
    }
    const aud = audioElementsRef.current.get(assetId);
    if (aud) {
      aud.pause();
      aud.removeAttribute('src');
      aud.load();
      audioElementsRef.current.delete(assetId);
    }
    imageElementsRef.current.delete(assetId);
    originalAudioBuffersRef.current.delete(assetId);
    const abortCtrl = waveformAbortsRef.current.get(assetId);
    if (abortCtrl) {
      abortCtrl.abort();
      waveformAbortsRef.current.delete(assetId);
    }
    audioEngineRef.current?.clearReversedCache(assetId);
    const target = assets.find((a) => a.id === assetId);
    if (target?.url) URL.revokeObjectURL(target.url);
    setAssets((prev) => prev.filter((a) => a.id !== assetId));
    commitTimeline(clips.filter((c) => c.assetId !== assetId));
  };

  const handleDeleteFolder = (folderPath: string) => {
    const prefix = `${folderPath}/`;
    const toRemove = assets.filter(
      (a) => a.folderPath === folderPath || Boolean(a.folderPath?.startsWith(prefix))
    );
    if (toRemove.length === 0) return;
    const removeIds = new Set(toRemove.map((a) => a.id));
    for (const target of toRemove) {
      const vid = videoElementsRef.current.get(target.id);
      if (vid) {
        vid.pause();
        vid.removeAttribute('src');
        vid.load();
        videoElementsRef.current.delete(target.id);
      }
      const aud = audioElementsRef.current.get(target.id);
      if (aud) {
        aud.pause();
        aud.removeAttribute('src');
        aud.load();
        audioElementsRef.current.delete(target.id);
      }
      imageElementsRef.current.delete(target.id);
      originalAudioBuffersRef.current.delete(target.id);
      const abortCtrl = waveformAbortsRef.current.get(target.id);
      if (abortCtrl) {
        abortCtrl.abort();
        waveformAbortsRef.current.delete(target.id);
      }
      audioEngineRef.current?.clearReversedCache(target.id);
      if (target.url) URL.revokeObjectURL(target.url);
    }
    setAssets((prev) => prev.filter((a) => !removeIds.has(a.id)));
    commitTimeline(clips.filter((c) => !removeIds.has(c.assetId)));
    const folderName = folderPath.split('/').pop() ?? folderPath;
    showToast(`Dossier « ${folderName} » supprimé (${toRemove.length} élément${toRemove.length > 1 ? 's' : ''})`);
  };

  const handleSplitAtTime = useCallback(
    (time: number, clipId?: string) => {
      const target = clipId
        ? clips.find((c) => c.id === clipId)
        : clips.find((c) => {
            if (trackStates[c.track]?.locked) return false;
            const end = c.startTime + clipDuration(c.sourceStart, c.sourceEnd, c.speed);
            return time > c.startTime + 0.06 && time < end - 0.06;
          });
      if (!target || trackStates[target.track]?.locked) {
        showToast('Placez le curseur à l’intérieur d’un plan déverrouillé.');
        return;
      }
      const end = target.startTime + clipDuration(target.sourceStart, target.sourceEnd, target.speed);
      if (time <= target.startTime + 0.06 || time >= end - 0.06) return;

      const splitSourceTime = target.sourceStart + (time - target.startTime) * target.speed;
      const left: TimelineClip = { ...target, sourceEnd: splitSourceTime };
      const right: TimelineClip = {
        ...target,
        id: createId('clip'),
        startTime: time,
        sourceStart: splitSourceTime,
        transitionIn: { type: 'none', duration: 0 },
        keyframes: [],
      };
      commitTimeline(clips.flatMap((c) => (c.id === target.id ? [left, right] : [c])));
      setLastEditedTrack(target.track);
      setSelectedClipIds([right.id]);
      setIsPlaying(false);
    },
    [clips, trackStates, commitTimeline, showToast]
  );

  const handleDeleteSelected = useCallback(() => {
    if (selectedOverlayId && !trackStates.text.locked) {
      commitTimeline(clips, overlays.filter((o) => o.id !== selectedOverlayId));
      setSelectedOverlayId(null);
      return;
    }
    const unlockedIds = selectedClipIds.filter((id) => {
      const c = clips.find((x) => x.id === id);
      return c && !trackStates[c.track]?.locked;
    });
    if (unlockedIds.length === 0) return;
    const firstClip = clips.find((c) => c.id === unlockedIds[0]);
    if (firstClip) setLastEditedTrack(firstClip.track);
    const rm = new Set(unlockedIds);
    commitTimeline(clips.filter((c) => !rm.has(c.id)));
    setSelectedClipIds([]);
    setIsPlaying(false);
  }, [selectedClipIds, selectedOverlayId, clips, overlays, trackStates, commitTimeline]);

  const handleRippleDeleteSelected = useCallback(() => {
    if (selectedOverlayId && !trackStates.text.locked) {
      commitTimeline(clips, overlays.filter((o) => o.id !== selectedOverlayId));
      setSelectedOverlayId(null);
      return;
    }
    const targets = clips.filter(
      (c) => selectedClipIds.includes(c.id) && !trackStates[c.track]?.locked
    );
    if (targets.length === 0) return;
    const rmIds = new Set(targets.map((t) => t.id));
    let next = clips.filter((c) => !rmIds.has(c.id));
    targets
      .sort((a, b) => b.startTime - a.startTime)
      .forEach((del) => {
        const dur = clipDuration(del.sourceStart, del.sourceEnd, del.speed);
        next = next.map((c) =>
          c.track === del.track && c.startTime > del.startTime
            ? { ...c, startTime: Math.max(0, c.startTime - dur) }
            : c
        );
      });
    commitTimeline(next);
    if (targets[0]) setLastEditedTrack(targets[0].track);
    setSelectedClipIds([]);
    showToast('Supprimé avec raccord automatique (Ripple)');
  }, [selectedClipIds, selectedOverlayId, clips, overlays, trackStates, commitTimeline, showToast]);

  const handleCloseGaps = useCallback(
    (trackOverride?: MediaTrackId, aroundGapStart?: number) => {
      const targetTrack =
        trackOverride ??
        selectedClip?.track ??
        (lastEditedTrack && lastEditedTrack !== 'text' ? lastEditedTrack : undefined);
      if (!targetTrack) return;
      if (getTrackState(trackStates, targetTrack).locked) {
        showToast('Cette piste est verrouillée.');
        return;
      }

      const sorted = clips
        .filter((c) => c.track === targetTrack)
        .sort((a, b) => a.startTime - b.startTime);
      if (sorted.length === 0) return;

      const trackCode = `${targetTrack.startsWith('audio') ? 'A' : 'V'}${getTrackOrder(targetTrack)}`;

      // Mode 1: close a single clicked gap only
      if (aroundGapStart !== undefined) {
        let cursor = 0;
        let matchedGap: { start: number; end: number; dur: number } | null = null;
        for (const c of sorted) {
          if (c.startTime - cursor > 0.04 && Math.abs(cursor - aroundGapStart) < 0.15) {
            matchedGap = { start: cursor, end: c.startTime, dur: c.startTime - cursor };
            break;
          }
          const end = c.startTime + clipDuration(c.sourceStart, c.sourceEnd, c.speed);
          if (end > cursor) cursor = end;
        }
        if (!matchedGap) return;
        const shift = matchedGap.dur;
        const gapEnd = matchedGap.end;
        const next = clips.map((c) =>
          c.track === targetTrack && c.startTime >= gapEnd - 0.01
            ? { ...c, startTime: Math.max(0, Math.round((c.startTime - shift) * 1000) / 1000) }
            : c
        );
        commitTimeline(next);
        setLastEditedTrack(targetTrack);
        showToast(`Raccord fait sur ${trackCode} (${shift.toFixed(1)} s)`);
        return;
      }

      // Mode 2: close all gaps ONLY on this modified/selected track
      let cursor = 0;
      let closedCount = 0;
      let savedSec = 0;
      const startById = new Map<string, number>();
      for (const c of sorted) {
        const gap = c.startTime - cursor;
        if (gap > 0.04) {
          closedCount += 1;
          savedSec += gap;
          startById.set(c.id, Math.round(cursor * 1000) / 1000);
        } else {
          startById.set(c.id, c.startTime);
        }
        const newStart = startById.get(c.id) ?? c.startTime;
        const end = newStart + clipDuration(c.sourceStart, c.sourceEnd, c.speed);
        if (end > cursor) cursor = end;
      }

      if (closedCount === 0) {
        showToast(`Aucun trou à raccorder sur ${trackCode}.`);
        return;
      }

      const next = clips.map((c) =>
        startById.has(c.id) ? { ...c, startTime: startById.get(c.id)! } : c
      );
      commitTimeline(next);
      setLastEditedTrack(targetTrack);
      showToast(
        `${closedCount} trou${closedCount > 1 ? 's' : ''} raccordé${closedCount > 1 ? 's' : ''} sur ${trackCode} (${savedSec.toFixed(1)} s)`
      );
    },
    [clips, selectedClip, lastEditedTrack, trackStates, commitTimeline, showToast]
  );

  const handleGroupSelected = useCallback(() => {
    if (selectedClipIds.length < 2) return;
    const gid = createId('grp');
    const set = new Set(selectedClipIds);
    commitTimeline(clips.map((c) => (set.has(c.id) ? { ...c, groupId: gid } : c)));
    showToast(`${selectedClipIds.length} clips groupés`);
  }, [selectedClipIds, clips, commitTimeline, showToast]);

  const handleUngroupSelected = useCallback(() => {
    if (selectedClipIds.length === 0) return;
    const set = new Set(selectedClipIds);
    commitTimeline(clips.map((c) => (set.has(c.id) ? { ...c, groupId: undefined } : c)));
    showToast('Clips dégroupés');
  }, [selectedClipIds, clips, commitTimeline, showToast]);

  const handleAddMarker = useCallback(() => {
    const mk: TimelineMarker = {
      id: createId('mk'),
      time: Math.round(playhead * 100) / 100,
      label: `Chapitre ${markers.length + 1}`,
      color: '#e5a030',
      isChapter: true,
    };
    setMarkers((prev) => [...prev, mk].sort((a, b) => a.time - b.time));
    showToast(`Marqueur ajouté à ${mk.time.toFixed(1)}s`);
  }, [playhead, markers.length, showToast]);

  const handleDuplicateClip = (clip?: TimelineClip) => {
    const target = clip ?? selectedClip;
    if (!target) return;
    const dur = clipDuration(target.sourceStart, target.sourceEnd, target.speed);
    const copy: TimelineClip = {
      ...target,
      id: createId('clip'),
      startTime: target.startTime + dur,
      groupId: undefined,
      effects: { ...target.effects, mask: { ...target.effects.mask }, vr360: { ...target.effects.vr360 }, grade: { ...target.effects.grade } },
      audio: { ...target.audio },
      transitionIn: { ...target.transitionIn },
      keyframes: target.keyframes.map((k) => ({ ...k, id: createId('kf') })),
    };
    commitTimeline([...clips, copy]);
    setSelectedClipIds([copy.id]);
  };

  const handleMoveClipsDelta = (ids: string[], deltaSec: number) => {
    const movedClip = clips.find((c) => ids.includes(c.id));
    if (movedClip) setLastEditedTrack(movedClip.track);
    const set = new Set(ids);
    setClips((prev) =>
      prev.map((c) => {
        if (!set.has(c.id) || trackStates[c.track]?.locked) return c;
        let nextStart = Math.max(0, c.startTime + deltaSec);
        if (snapEnabled) {
          if (Math.abs(nextStart - playhead) * zoom < 8) nextStart = playhead;
          for (const mk of markers) {
            if (Math.abs(nextStart - mk.time) * zoom < 8) nextStart = mk.time;
          }
        }
        return { ...c, startTime: Math.round(nextStart * 1000) / 1000 };
      })
    );
  };

  const handleTrimClip = (clipId: string, edge: 'left' | 'right', deltaSec: number) => {
    const trimmed = clips.find((c) => c.id === clipId);
    if (trimmed) setLastEditedTrack(trimmed.track);
    setClips((prev) =>
      prev.map((c) => {
        if (c.id !== clipId || trackStates[c.track]?.locked) return c;
        const asset = assetMap.get(c.assetId);
        if (!asset) return c;
        const srcDelta = deltaSec * c.speed;
        // Photos can be freely extended up to 60s
        const maxSourceEnd = asset.kind === 'image' ? Math.max(60, asset.duration) : asset.duration;
        if (edge === 'left') {
          const nextSrcStart = Math.max(0, Math.min(c.sourceEnd - 0.15, c.sourceStart + srcDelta));
          const actualDelta = (nextSrcStart - c.sourceStart) / c.speed;
          return {
            ...c,
            startTime: Math.max(0, c.startTime + actualDelta),
            sourceStart: nextSrcStart,
          };
        }
        const nextSrcEnd = Math.min(maxSourceEnd, Math.max(c.sourceStart + 0.15, c.sourceEnd + srcDelta));
        return { ...c, sourceEnd: nextSrcEnd };
      })
    );
  };

  const handleUpdateClip = (clipId: string, patch: Partial<TimelineClip>) => {
    setClips((prev) => prev.map((c) => (c.id === clipId ? { ...c, ...patch } : c)));
  };

  const handleUpdateClipEffects = (clipId: string, patch: Partial<VideoEffects>) => {
    setClips((prev) =>
      prev.map((c) => (c.id === clipId ? { ...c, effects: { ...c.effects, ...patch } } : c))
    );
  };

  const handleUpdateGrade = useCallback((clipId: string, patch: Partial<ColorGrade>) => {
    setClips((prev) =>
      prev.map((c) =>
        c.id === clipId
          ? {
              ...c,
              effects: { ...c.effects, grade: { ...c.effects.grade, ...patch } },
            }
          : c
      )
    );
  }, []);

  const handleComputeColorMatch = (targetClipId: string, refAssetId: string) => {
    const refAsset = assetMap.get(refAssetId);
    if (!refAsset) return;
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 36;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      if (refAsset.kind === 'demo') {
        renderDemoSceneFrame(ctx, 64, 36, Math.min(refAsset.duration * 0.5, 24));
      } else if (refAsset.kind === 'image') {
        const img = imageElementsRef.current.get(refAsset.id);
        if (img && img.complete) ctx.drawImage(img, 0, 0, 64, 36);
      } else {
        const vid = videoElementsRef.current.get(refAsset.id);
        if (vid && vid.readyState >= 2) ctx.drawImage(vid, 0, 0, 64, 36);
      }
      const stats = computeColorStats(ctx, 64, 36);
      setAssets((prev) =>
        prev.map((a) => (a.id === refAssetId ? { ...a, colorStats: stats } : a))
      );
      handleUpdateGrade(targetClipId, {
        colorMatchRefAssetId: refAssetId,
        colorMatchStrength: 75,
      });
      showToast(`Correspondance couleur calculée depuis « ${refAsset.name} »`);
    }
  };

  const handleAddKeyframe = (
    clipId: string,
    property: KeyframeProperty,
    value: number,
    easing: KeyframeEasing
  ) => {
    setClips((prev) =>
      prev.map((c) => {
        if (c.id !== clipId) return c;
        const localT = Math.max(
          0,
          Math.min(clipDuration(c.sourceStart, c.sourceEnd, c.speed), playhead - c.startTime)
        );
        const filtered = c.keyframes.filter(
          (k) => !(k.property === property && Math.abs(k.time - localT) < 0.05)
        );
        return {
          ...c,
          keyframes: [
            ...filtered,
            { id: createId('kf'), time: Number(localT.toFixed(2)), property, value, easing },
          ],
        };
      })
    );
    showToast(`Image clé ajoutée (${property})`);
  };

  const handleDeleteKeyframe = (clipId: string, keyframeId: string) => {
    setClips((prev) =>
      prev.map((c) =>
        c.id === clipId
          ? { ...c, keyframes: c.keyframes.filter((k) => k.id !== keyframeId) }
          : c
      )
    );
  };

  const handleUpdateAudio = (patch: Partial<AudioSettings>) => {
    if (!selectedClip) return;
    setClips((prev) =>
      prev.map((c) =>
        c.id === selectedClip.id ? { ...c, audio: { ...c.audio, ...patch } } : c
      )
    );
  };

  const handleNormalizeAudio = () => {
    if (!selectedClip) return;
    const asset = assetMap.get(selectedClip.assetId);
    if (!asset?.audioBuffer) {
      showToast(
        asset?.streamingAudio
          ? 'Normalisation LUFS non disponible sur un média long en streaming (> 45 min / 500 Mo).'
          : 'Aucune piste audio décodée à normaliser.'
      );
      return;
    }
    const targetLufs = -16;
    const measuredLufs = measureLufs(
      asset.audioBuffer,
      selectedClip.sourceStart,
      selectedClip.sourceEnd
    );
    if (measuredLufs <= -62) {
      showToast('Segment trop silencieux pour être normalisé.');
      return;
    }
    const gainDb = Math.max(-14, Math.min(6, targetLufs - measuredLufs));
    const gain = Math.max(0.15, Math.min(2.0, Math.pow(10, gainDb / 20)));
    handleUpdateAudio({ volume: Number(gain.toFixed(2)) });
    showToast(
      `Normalisé à ${targetLufs} LUFS (mesuré ${measuredLufs.toFixed(1)} LUFS · ${gainDb >= 0 ? '+' : ''}${gainDb.toFixed(1)} dB)`
    );
  };

  const handleEnhanceAudio = async (options: {
    strength: EnhancerStrength;
    reduceStereoMusic: boolean;
    removeHum: boolean;
    onProgress?: (pct: number, label: string) => void;
  }) => {
    if (!selectedClip) return;
    const asset = assetMap.get(selectedClip.assetId);
    if (!asset?.audioBuffer) {
      showToast(
        asset?.streamingAudio
          ? 'Le nettoyage DSP (Wiener + Mid-Side) nécessite un média décodé en RAM (≤ 45 min et ≤ 500 Mo).'
          : 'Aucune piste audio décodée sur ce plan.'
      );
      return;
    }

    // Preserve untouched original audio non-destructively so repeated runs stay lossless
    let orig = originalAudioBuffersRef.current.get(asset.id);
    if (!orig) {
      orig = { buffer: asset.audioBuffer, peaks: asset.peaks };
      originalAudioBuffersRef.current.set(asset.id, orig);
    }

    const res = await enhanceAudioBufferDsp(orig.buffer, {
      strength: options.strength,
      reduceStereoMusic: options.reduceStereoMusic,
      removeHum: options.removeHum,
      targetLufs: -16,
      onProgress: options.onProgress,
    });

    const newPeaks = extractWaveformPeaks(res.buffer, orig.peaks.length || 600);
    audioEngineRef.current?.clearReversedCache(asset.id);

    setAssets((prev) =>
      prev.map((a) =>
        a.id === asset.id
          ? { ...a, audioBuffer: res.buffer, peaks: newPeaks, audioEnhanced: true }
          : a
      )
    );
    // Reset manual gain/highpass on clips using this asset since cleanup + LUFS normalization are baked in
    setClips((prev) =>
      prev.map((c) =>
        c.assetId === asset.id
          ? { ...c, audio: { ...c.audio, volume: 1, highpass: false } }
          : c
      )
    );

    const msNote = res.stereoReduced ? ' · Mid-Side actif' : '';
    showToast(
      `Voix & actions nettoyées (DSP) : ${res.inputLufs.toFixed(1)} → ${res.outputLufs.toFixed(1)} LUFS${msNote}`
    );
  };

  const handleRestoreOriginalAudio = () => {
    if (!selectedClip) return;
    const asset = assetMap.get(selectedClip.assetId);
    if (!asset) return;
    const orig = originalAudioBuffersRef.current.get(asset.id);
    if (!orig) return;

    audioEngineRef.current?.clearReversedCache(asset.id);
    setAssets((prev) =>
      prev.map((a) =>
        a.id === asset.id
          ? { ...a, audioBuffer: orig.buffer, peaks: orig.peaks, audioEnhanced: false }
          : a
      )
    );
    originalAudioBuffersRef.current.delete(asset.id);
    showToast('Audio original restauré');
  };

  const handleAutoSyncSelected = () => {
    if (!selectedClip) return;
    const refClip = clips.find((c) => c.id !== selectedClip.id && assetMap.get(c.assetId)?.audioBuffer);
    if (!refClip) {
      showToast('Ajoutez un second plan audio/vidéo pour synchroniser.');
      return;
    }
    const refAsset = assetMap.get(refClip.assetId);
    const tgtAsset = assetMap.get(selectedClip.assetId);
    if (!refAsset || !tgtAsset) return;
    const offset = computeAudioSyncOffset(refClip, refAsset, selectedClip, tgtAsset);
    if (offset === null) {
      showToast('Synchronisation impossible (pistes audio manquantes).');
      return;
    }
    handleUpdateClip(selectedClip.id, { startTime: offset });
    showToast(`Synchronisé à ${offset.toFixed(2)}s par corrélation audio`);
  };

  const handleDetachAudio = (targetClip?: TimelineClip) => {
    const clip = targetClip ?? selectedClip;
    if (!clip || !clip.track.startsWith('video')) return;

    if (clip.audioDetached) {
      const next = clips.map((c) =>
        c.id === clip.id
          ? { ...c, audioDetached: false, audio: { ...c.audio, muted: false } }
          : c
      );
      commitTimeline(next);
      showToast('Audio réattaché à la vidéo');
      return;
    }

    const asset = assetMap.get(clip.assetId);
    const canDetach = Boolean(
      asset && asset.kind !== 'image' && (asset.audioBuffer || (asset.streamingAudio && asset.url))
    );
    if (!canDetach) {
      showToast('Cette vidéo ne contient aucune piste audio à détacher.');
      return;
    }

    const clipDur = clipDuration(clip.sourceStart, clip.sourceEnd, clip.speed);
    const clipEnd = clip.startTime + clipDur;
    // Automatically pick the first free audio lane (A1, A2, A3...) so multiple detached clips never collide
    let destIndex = 1;
    let destTrack: MediaTrackId = 'audio';
    while (destIndex < 32) {
      const candidate = destIndex === 1 ? 'audio' : `audio${destIndex}`;
      const busy = clips.some((c) => {
        if (c.track !== candidate) return false;
        const cEnd = c.startTime + clipDuration(c.sourceStart, c.sourceEnd, c.speed);
        return c.startTime < clipEnd && cEnd > clip.startTime;
      });
      if (!busy) {
        destTrack = candidate;
        break;
      }
      destIndex += 1;
    }

    const audioCopy: TimelineClip = {
      id: createId('clip_aud'),
      assetId: clip.assetId,
      name: `${clip.name} (Audio)`,
      track: destTrack,
      startTime: clip.startTime,
      sourceStart: clip.sourceStart,
      sourceEnd: clip.sourceEnd,
      speed: clip.speed,
      reversed: clip.reversed,
      effects: cloneDefaultEffects(),
      audio: { ...clip.audio, muted: false },
      transitionIn: { type: 'none', duration: 0 },
      keyframes: [],
      tag: 'Audio détaché',
    };
    const next = clips.map((c) =>
      c.id === clip.id
        ? { ...c, audioDetached: true, audio: { ...c.audio, muted: true } }
        : c
    );
    commitTimeline([...next, audioCopy]);
    setSelectedClipIds([audioCopy.id]);
    showToast(`Audio détaché sur A${getTrackOrder(destTrack)} (indépendant)`);
  };

  const applySilenceResultToTimeline = useCallback(
    (assetId: string, result: SilenceAnalysisResult, targetClipId?: string) => {
      const asset = assetMap.get(assetId);
      if (!asset || result.keepSegments.length === 0) {
        showToast('Aucun segment sonore détecté au-dessus du seuil.');
        return;
      }
      const targetClip = targetClipId ? clips.find((c) => c.id === targetClipId) : undefined;
      const segments = targetClip
        ? result.keepSegments
            .map((s) => ({
              start: Math.max(targetClip.sourceStart, s.start),
              end: Math.min(targetClip.sourceEnd, s.end),
            }))
            .filter((s) => s.end - s.start > 0.06)
        : result.keepSegments;

      if (segments.length === 0) {
        showToast('Aucun blanc à supprimer dans ce segment.');
        return;
      }

      let cursor = targetClip ? targetClip.startTime : 0;
      const newClips: TimelineClip[] = segments.map((seg, idx) => {
        const base = targetClip ?? makeClipFromAsset(asset, cursor);
        const created: TimelineClip = {
          ...base,
          id: createId('clip'),
          startTime: cursor,
          sourceStart: seg.start,
          sourceEnd: seg.end,
          effects: {
            ...base.effects,
            mask: { ...base.effects.mask },
            vr360: { ...base.effects.vr360 },
            grade: { ...base.effects.grade },
          },
          audio: { ...base.audio },
          transitionIn: idx === 0 ? { ...base.transitionIn } : { type: 'none', duration: 0 },
          keyframes: [],
          tag: 'Sans silence',
        };
        cursor += clipDuration(seg.start, seg.end, created.speed);
        return created;
      });

      const replacedIds = new Set<string>();
      if (targetClip) replacedIds.add(targetClip.id);
      else clips.forEach((c) => { if (c.assetId === assetId) replacedIds.add(c.id); });

      const originalSpan = targetClip
        ? clipDuration(targetClip.sourceStart, targetClip.sourceEnd, targetClip.speed)
        : result.duration;
      const keptSpan = newClips.reduce(
        (sum, c) => sum + clipDuration(c.sourceStart, c.sourceEnd, c.speed),
        0
      );
      const actualRemoved = Math.max(0, originalSpan - keptSpan);
      const cutCount = targetClip ? Math.max(0, newClips.length - 1) : result.silenceCount;

      const others = clips.filter((c) => !replacedIds.has(c.id));
      commitTimeline([...others, ...newClips].sort((a, b) => a.startTime - b.startTime));
      setSelectedClipIds(newClips[0] ? [newClips[0].id] : []);
      setLastSilenceSaved((prev) => prev + actualRemoved);
      setPlayhead(newClips[0]?.startTime ?? 0);
      setIsPlaying(false);
      setActiveView('editor');
      showToast(`${cutCount} blanc${cutCount > 1 ? 's' : ''} coupé${cutCount > 1 ? 's' : ''} · ${actualRemoved.toFixed(1)} s économisés`);
    },
    [assetMap, clips, commitTimeline, showToast]
  );

  const runInstantSilenceCut = useCallback(
    (assetId: string, targetClipId?: string) => {
      const asset = assetMap.get(assetId);
      const features = asset?.audioBuffer
        ? computeSpectralFeatures(asset.id, asset.audioBuffer, silenceParams.bandpassVoice)
        : asset?.streamingFeatures && !asset.streamingFeatures.isPartial
          ? asset.streamingFeatures
          : null;
      if (!asset || !features) {
        showToast(
          asset?.waveformStatus === 'analyzing'
            ? 'Attendez la fin de l’extraction audio réelle avant de couper les blancs.'
            : 'Ce média ne contient pas encore d’analyse audio exploitable.'
        );
        return;
      }
      const effectiveParams: SilenceParams = {
        ...silenceParams,
        thresholdDb: silenceParams.adaptiveFloor ? features.suggestedThresholdDb : silenceParams.thresholdDb,
      };
      applySilenceResultToTimeline(assetId, detectSilencesFromFeatures(features, effectiveParams), targetClipId);
    },
    [assetMap, silenceParams, applySilenceResultToTimeline, showToast]
  );

  const handleBuildAutoMontage = (
    asset: MediaAsset,
    candidates: HighlightCandidate[],
    weights: AutoMontageWeights
  ) => {
    if (candidates.length === 0) return;
    let silenceResult: SilenceAnalysisResult | null = null;
    if (weights.removeSilencesInside) {
      const features = asset.audioBuffer
        ? computeSpectralFeatures(asset.id, asset.audioBuffer, silenceParams.bandpassVoice)
        : asset.streamingFeatures ?? null;
      if (features) {
        silenceResult = detectSilencesFromFeatures(features, silenceParams);
      }
    }

    const builtClips: TimelineClip[] = [];
    const builtOverlays: TextOverlay[] = [];
    let cursor = 0;

    const roleLabels: Record<NonNullable<HighlightCandidate['role']>, string> = {
      intro: 'Intro',
      context: 'Explication',
      action: 'Événement',
      reaction: 'Réaction',
      outro: 'Conclusion',
    };

    const useRhythm = weights.editorRhythm !== false;
    let builtIndex = 0;

    candidates.forEach((cand, cIdx) => {
      const subRanges =
        silenceResult && silenceResult.keepSegments.length > 0
          ? silenceResult.keepSegments
              .map((s) => ({ start: Math.max(cand.start, s.start), end: Math.min(cand.end, s.end) }))
              .filter((s) => s.end - s.start >= 0.2)
          : [{ start: cand.start, end: cand.end }];

      const finalRanges = subRanges.length > 0 ? subRanges : [{ start: cand.start, end: cand.end }];
      const roleName = cand.role ? roleLabels[cand.role] : 'Séquence';

      finalRanges.forEach((r, rIdx) => {
        const clip = makeClipFromAsset(asset, cursor, asset.kind === 'audio' ? 'audio' : 'video');
        clip.name =
          finalRanges.length > 1 ? `${roleName} ${cIdx + 1}.${rIdx + 1}` : `${roleName} ${cIdx + 1}`;
        clip.sourceStart = r.start;
        clip.sourceEnd = r.end;

        // Selective editor-style transitions (mostly hard cuts; smooth/dynamic transitions only on key shifts)
        if (weights.addTransitions && rIdx === 0 && cand.suggestedTransition && cand.suggestedTransition !== 'none') {
          const transDur =
            cand.suggestedTransition === 'fade-black'
              ? 0.45
              : cand.suggestedTransition === 'zoom-in' || cand.suggestedTransition === 'slide-left'
                ? 0.28
                : 0.35;
          clip.transitionIn = { type: cand.suggestedTransition, duration: transDur };
        } else {
          clip.transitionIn = { type: 'none', duration: 0 };
        }

        // Subtle visual editor rhythm (punch-in zoom on alternating shots to soften jump cuts, ZERO added SFX)
        if (useRhythm && asset.kind !== 'audio') {
          if (cand.role === 'intro' && rIdx === 0) {
            clip.effects.animIn = 'fade';
            clip.effects.animDuration = 0.5;
          } else if (cand.role === 'context' && builtIndex % 2 === 1) {
            clip.effects.zoom = 106;
          } else if (cand.role === 'action' && rIdx === 0 && builtIndex % 3 === 1) {
            clip.effects.zoom = 105;
          } else if (cand.role === 'reaction' && builtIndex % 2 === 0) {
            clip.effects.zoom = 107;
          }
        }

        clip.tag = roleName;
        const dur = clipDuration(r.start, r.end, 1);

        if (weights.addCaptions && asset.transcript.length > 0) {
          for (const cue of asset.transcript) {
            const ovStart = Math.max(r.start, cue.start);
            const ovEnd = Math.min(r.end, cue.end);
            if (ovEnd - ovStart > 0.35) {
              builtOverlays.push({
                id: createId('sub'),
                text: cue.text,
                startTime: cursor + (ovStart - r.start),
                duration: ovEnd - ovStart,
                x: 50,
                y: 84,
                fontSize: 32,
                color: '#ffffff',
                background: true,
                bold: true,
                perspectiveSkewX: 0,
                perspectiveTilt: 0,
                rollingCredits: false,
              });
            }
          }
        }
        builtClips.push(clip);
        cursor += dur;
        builtIndex++;
      });
    });

    commitTimeline(builtClips, builtOverlays);
    setSelectedClipIds(builtClips[0] ? [builtClips[0].id] : []);
    setPlayhead(0);
    setIsPlaying(false);
    setActiveView('editor');
    showToast(`Auto-montage monteur généré · ${candidates.length} séquences (${builtClips.length} plans, sans SFX)`);
  };

  const handleUpdateTranscript = (assetId: string, rawText: string) => {
    const asset = assetMap.get(assetId);
    if (!asset) return;
    let speechSegments;
    if (asset.audioBuffer) {
      const feat = computeSpectralFeatures(asset.id, asset.audioBuffer, true);
      speechSegments = detectSilencesFromFeatures(feat, silenceParams).keepSegments;
    } else if (asset.streamingFeatures) {
      speechSegments = detectSilencesFromFeatures(asset.streamingFeatures, silenceParams).keepSegments;
    }
    const parsed = parseTranscriptText(rawText, asset.duration, speechSegments);
    if (parsed.length === 0) {
      showToast('Aucun texte exploitable détecté.');
      return;
    }
    setAssets((prev) => prev.map((a) => (a.id === assetId ? { ...a, transcript: parsed } : a)));
    showToast(`Transcription associée (${parsed.length} segments)`);
  };

  const handleAddTextOverlay = (
    text: string,
    fontSize: number,
    yPos: number,
    bg: boolean,
    skewX: number,
    tilt: number,
    rollingCredits: boolean,
    captionStyle: CaptionStylePreset = 'classic',
    accentColor = '#5ce1ff'
  ) => {
    const ov: TextOverlay = {
      id: createId('txt'),
      text,
      startTime: playhead,
      duration: rollingCredits ? 8 : 3.5,
      x: 50,
      y: yPos,
      fontSize,
      color: '#ffffff',
      accentColor,
      captionStyle,
      outlineWidth: captionStyle === 'impact-italic' || captionStyle === 'comic-highlight' ? 7 : 0,
      uppercase: captionStyle !== 'classic' && captionStyle !== 'typewriter',
      background: bg,
      bold: true,
      perspectiveSkewX: skewX,
      perspectiveTilt: tilt,
      rollingCredits,
    };
    commitTimeline(clips, [...overlays, ov]);
    setSelectedOverlayId(ov.id);
    setSelectedClipIds([]);
  };

  const handleAddAnimatedCaptions = (params: {
    rawText: string;
    assetId?: string;
    style: CaptionStylePreset;
    accentColor: string;
    fontSize: number;
    yPos: number;
    outlineWidth: number;
    chunkMode: 'word' | 'short' | 'phrase';
    alignToVoice: boolean;
    uppercase: boolean;
    replaceExisting?: boolean;
  }) => {
    const {
      rawText,
      assetId,
      style,
      accentColor,
      fontSize,
      yPos,
      outlineWidth,
      chunkMode,
      alignToVoice,
      uppercase,
      replaceExisting,
    } = params;
    const trimmed = rawText.trim();
    if (!trimmed) return;

    const targetAsset = assetId ? assetMap.get(assetId) : undefined;
    let speechSegments: Array<{ start: number; end: number }> | undefined = undefined;
    if (alignToVoice && targetAsset?.audioBuffer) {
      const feat = computeSpectralFeatures(targetAsset.id, targetAsset.audioBuffer, true);
      speechSegments = detectSilencesFromFeatures(feat, silenceParams).keepSegments;
    } else if (alignToVoice && targetAsset?.streamingFeatures) {
      speechSegments = detectSilencesFromFeatures(targetAsset.streamingFeatures, silenceParams).keepSegments;
    }

    const totalWords = trimmed.split(/\s+/).filter(Boolean).length;
    const estDuration =
      targetAsset && targetAsset.duration > 0.5
        ? targetAsset.duration
        : /-->/.test(trimmed) && totalDuration > 0.5
          ? totalDuration
          : Math.max(totalDuration, totalWords * 0.42, 2);

    const parsed = parseTranscriptText(trimmed, estDuration, speechSegments);
    if (parsed.length === 0) {
      showToast('Aucun texte exploitable détecté.');
      return;
    }

    const baseOffset =
      /-->/.test(trimmed) || /^\s*\[?\d{1,2}:\d{2}/m.test(trimmed) || (alignToVoice && speechSegments?.length)
        ? 0
        : playhead;

    const wordsPerChunk = chunkMode === 'word' ? 1 : chunkMode === 'short' ? 3 : 99;
    const generated: TextOverlay[] = [];

    for (const cue of parsed) {
      const words = cue.text.split(/\s+/).filter(Boolean);
      if (words.length === 0) continue;
      const cueStart = Math.max(0, baseOffset + cue.start);
      const cueEnd = Math.max(cueStart + 0.35, baseOffset + cue.end);
      const cueDur = cueEnd - cueStart;

      if (wordsPerChunk >= words.length) {
        generated.push({
          id: createId('cap'),
          track: 'text',
          text: cue.text,
          startTime: cueStart,
          duration: cueDur,
          x: 50,
          y: yPos,
          fontSize,
          color: '#ffffff',
          accentColor,
          captionStyle: style,
          wordByWord: chunkMode === 'word',
          outlineWidth,
          uppercase,
          background: false,
          bold: true,
          perspectiveSkewX: 0,
          perspectiveTilt: 0,
          rollingCredits: false,
        });
      } else {
        const chunks: string[] = [];
        for (let i = 0; i < words.length; i += wordsPerChunk) {
          chunks.push(words.slice(i, i + wordsPerChunk).join(' '));
        }
        const totalChars = chunks.reduce((s, c) => s + Math.max(1, c.length), 0);
        let cursor = cueStart;
        chunks.forEach((chunk) => {
          const share = (Math.max(1, chunk.length) / totalChars) * cueDur;
          const dur = Math.max(0.22, share);
          generated.push({
            id: createId('cap'),
            track: 'text',
            text: chunk,
            startTime: cursor,
            duration: dur,
            x: 50,
            y: yPos,
            fontSize,
            color: '#ffffff',
            accentColor,
            captionStyle: style,
            wordByWord: chunkMode === 'word',
            outlineWidth,
            uppercase,
            background: false,
            bold: true,
            perspectiveSkewX: 0,
            perspectiveTilt: 0,
            rollingCredits: false,
          });
          cursor += share;
        });
      }
    }

    if (generated.length === 0) return;
    const baseOverlays = replaceExisting
      ? overlays.filter((ov) => !ov.id.startsWith('cap_'))
      : overlays;
    commitTimeline(clips, [...baseOverlays, ...generated]);
    setSelectedOverlayId(generated[0].id);
    setSelectedClipIds([]);
    setPlayhead(generated[0].startTime);
    showToast(`${generated.length} sous-titre${generated.length > 1 ? 's' : ''} animé${generated.length > 1 ? 's' : ''} ajouté${generated.length > 1 ? 's' : ''}`);
  };

  const handleAutoTranscribe = async (params: {
    mode?: 'dsp' | 'api';
    sourceMode: 'timeline' | string;
    languageHint?: string;
    style: CaptionStylePreset;
    accentColor: string;
    fontSize: number;
    yPos: number;
    outlineWidth: number;
    chunkMode: 'word' | 'short' | 'phrase';
    uppercase: boolean;
    replaceExisting: boolean;
    onProgress: (label: string, pct: number) => void;
    signal?: AbortSignal;
  }): Promise<{ srtText: string; count: number; empty: boolean }> => {
    const mode = params.mode ?? 'dsp';
    let audioBuffer: AudioBuffer;
    let targetAssetId: string | undefined;

    if (params.sourceMode === 'timeline') {
      const hasDecodedTimelineAudio = clips.some((c) =>
        Boolean(assetMap.get(c.assetId)?.audioBuffer)
      );
      if (!hasDecodedTimelineAudio) {
        const hasStreamed = clips.some((c) => Boolean(assetMap.get(c.assetId)?.streamingAudio));
        throw new Error(
          hasStreamed
            ? 'Les vidéos très longues (> 45 min / 500 Mo) sont lues en streaming sans décodage complet en RAM. Utilisez l’onglet Dictée synchronisée ou importez un fichier .SRT.'
            : 'Aucun média audio ou vidéo avec son n’est présent sur la timeline.'
        );
      }
      params.onProgress('Préparation de la piste audio…', 8);
      audioBuffer = await renderTimelineAudioMix(clips, assetMap, trackStates, 16000);
    } else {
      const asset = assetMap.get(params.sourceMode);
      if (!asset?.audioBuffer) {
        throw new Error(
          asset?.streamingAudio
            ? 'Vidéo longue en streaming direct (> 45 min / 500 Mo) : impossible de charger toute la piste audio en mémoire pour l’analyser. Utilisez la Dictée synchronisée ou importez un .SRT.'
            : 'Le média sélectionné ne contient aucune piste audio décodable.'
        );
      }
      audioBuffer = asset.audioBuffer;
      targetAssetId = asset.id;
    }

    let speechSegments: Array<{ start: number; end: number }> = [];
    try {
      params.onProgress('Analyse acoustique locale (DSP sans IA)…', 35);
      const cacheKey = targetAssetId ?? `__timeline_${Math.round(audioBuffer.duration * 10)}`;
      const feat = computeSpectralFeatures(cacheKey, audioBuffer, true);
      const effectiveParams: SilenceParams = {
        ...silenceParams,
        thresholdDb: silenceParams.adaptiveFloor
          ? feat.suggestedThresholdDb
          : silenceParams.thresholdDb,
      };
      speechSegments = detectSilencesFromFeatures(feat, effectiveParams).keepSegments;
    } catch {
      speechSegments = [];
    }

    const result =
      mode === 'dsp'
        ? (() => {
            params.onProgress('Création des blocs horodatés…', 80);
            const dspRes = generateDspSubtitleCues(speechSegments, audioBuffer.duration);
            params.onProgress('Terminé', 100);
            return dspRes;
          })()
        : await transcribeAudioBuffer(audioBuffer, {
            languageHint: params.languageHint,
            speechSegments,
            onProgress: params.onProgress,
            signal: params.signal,
          });

    if (result.empty || result.cues.length === 0) {
      showToast('Aucune parole détectée dans cet extrait.');
      return { srtText: '', count: 0, empty: true };
    }

    handleAddAnimatedCaptions({
      rawText: result.srtText,
      assetId: targetAssetId,
      style: params.style,
      accentColor: params.accentColor,
      fontSize: params.fontSize,
      yPos: params.yPos,
      outlineWidth: params.outlineWidth,
      chunkMode: mode === 'dsp' ? 'phrase' : params.chunkMode,
      alignToVoice: false,
      uppercase: mode === 'dsp' ? false : params.uppercase,
      replaceExisting: params.replaceExisting,
    });

    if (targetAssetId) {
      handleUpdateTranscript(targetAssetId, result.srtText);
    }

    return { srtText: result.srtText, count: result.cues.length, empty: false };
  };

  // Context menus
  const openClipContextMenu = (e: React.MouseEvent, clip: TimelineClip) => {
    e.preventDefault();
    e.stopPropagation();
    if (!selectedClipIds.includes(clip.id)) setSelectedClipIds([clip.id]);
    const isVideoTrack = clip.track.startsWith('video');
    const clipAsset = assetMap.get(clip.assetId);
    const canDetachAudio =
      isVideoTrack &&
      clipAsset &&
      clipAsset.kind !== 'image' &&
      Boolean(clipAsset.audioBuffer || (clipAsset.streamingAudio && clipAsset.url));

    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        ...(isVideoTrack
          ? [
              {
                label: clip.audioDetached
                  ? 'Réattacher l’audio à la vidéo'
                  : 'Détacher l’audio de la vidéo',
                disabled: !clip.audioDetached && !canDetachAudio,
                onClick: () => handleDetachAudio(clip),
              },
              {
                label: 'Cadre libre (déplacer / pivoter)',
                onClick: () => {
                  setSelectedClipIds([clip.id]);
                  setCanvasMode('transform');
                },
              },
              {
                label: 'Recadrer comme une photo',
                onClick: () => {
                  setSelectedClipIds([clip.id]);
                  setCanvasMode('crop');
                },
              },
            ]
          : []),
        {
          label: 'Raccorder les trous sur cette piste',
          dividerBefore: isVideoTrack,
          onClick: () => handleCloseGaps(clip.track),
        },
        ...(clipAsset && !clipAsset.audioBuffer && clipAsset.file && clipAsset.waveformStatus !== 'ready'
          ? [
              {
                label:
                  clipAsset.waveformStatus === 'analyzing'
                    ? `Arrêter l’extraction audio (${clipAsset.waveformProgress ?? 0}%)`
                    : 'Extraire la vraie forme d’onde (streaming)',
                onClick: () =>
                  clipAsset.waveformStatus === 'analyzing'
                    ? cancelStreamingWaveformAnalysis(clipAsset.id)
                    : startStreamingWaveformAnalysis(clipAsset),
              },
            ]
          : []),
        {
          label: 'Couper les silences (DSP immédiat)',
          onClick: () => runInstantSilenceCut(clip.assetId, clip.id),
        },
        {
          label: 'Configurer le spectre des silences...',
          onClick: () => {
            setSilenceTargetAssetId(clip.assetId);
            setActiveView('silences');
          },
        },
        {
          label: 'Étalonner ce plan (Roues & Courbes)',
          dividerBefore: true,
          onClick: () => setActiveView('color'),
        },
        {
          label: 'Détecter les temps forts (Auto-montage)',
          onClick: () => {
            setAutoTargetAssetId(clip.assetId);
            setActiveView('automontage');
          },
        },
        {
          label: 'Scinder à la tête de lecture',
          shortcut: shortcutBindings.split,
          dividerBefore: true,
          onClick: () => handleSplitAtTime(playhead, clip.id),
        },
        { label: 'Dupliquer le plan', onClick: () => handleDuplicateClip(clip) },
        { label: 'Réinitialiser les effets', onClick: () => handleUpdateClip(clip.id, { effects: cloneDefaultEffects() }) },
        {
          label: 'Supprimer avec raccord (Ripple)',
          danger: true,
          dividerBefore: true,
          shortcut: shortcutBindings.rippleDelete,
          onClick: handleRippleDeleteSelected,
        },
      ],
    });
  };

  const openAssetContextMenu = (e: React.MouseEvent, asset: MediaAsset) => {
    e.preventDefault();
    e.stopPropagation();
    const hasAudio =
      asset.kind !== 'image' && (Boolean(asset.audioBuffer) || Boolean(asset.streamingAudio));
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: 'Ajouter sur V1 / A1', onClick: () => handleAddAssetToTimeline(asset) },
        {
          label: 'Ajouter sur V2 (Multi-plan)',
          disabled: asset.kind === 'audio',
          onClick: () => handleAddAssetToTimeline(asset, 'video2'),
        },
        {
          label: 'Couper les silences et recoller (DSP)',
          disabled: !hasAudio,
          dividerBefore: true,
          onClick: () => runInstantSilenceCut(asset.id),
        },
        {
          label: 'Ouvrir dans l’analyseur spectral...',
          disabled: !hasAudio,
          onClick: () => {
            setSilenceTargetAssetId(asset.id);
            setActiveView('silences');
          },
        },
        {
          label: 'Supprimer du projet',
          danger: true,
          dividerBefore: true,
          onClick: () => handleDeleteAsset(asset.id),
        },
      ],
    });
  };

  // Dynamic shortcut dispatcher using customizable bindings
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || shortcutsOpen) return;
      const combo = formatEventToCombo(e);
      if (!combo) return;

      const match = (id: ShortcutActionId) => shortcutBindings[id].toLowerCase() === combo.toLowerCase();

      if (match('playPause') && activeView === 'editor') {
        e.preventDefault();
        handleTogglePlay();
      } else if (match('undo')) {
        e.preventDefault();
        handleUndo();
      } else if (match('redo')) {
        e.preventDefault();
        handleRedo();
      } else if (
        (match('split') || (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's')) &&
        activeView === 'editor'
      ) {
        e.preventDefault();
        handleSplitAtTime(playhead);
      } else if (match('selectTool')) {
        setTool('select');
      } else if (match('razorTool')) {
        setTool('razor');
      } else if (match('addMarker') && activeView === 'editor') {
        e.preventDefault();
        handleAddMarker();
      } else if (match('group') && activeView === 'editor') {
        e.preventDefault();
        handleGroupSelected();
      } else if (match('ungroup') && activeView === 'editor') {
        e.preventDefault();
        handleUngroupSelected();
      } else if (match('rippleDelete') && activeView === 'editor') {
        e.preventDefault();
        handleRippleDeleteSelected();
      } else if ((match('delete') || e.key === 'Delete' || e.key === 'Backspace') && activeView === 'editor') {
        e.preventDefault();
        handleDeleteSelected();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeView,
    playhead,
    shortcutsOpen,
    shortcutBindings,
    handleTogglePlay,
    handleUndo,
    handleRedo,
    handleSplitAtTime,
    handleAddMarker,
    handleGroupSelected,
    handleUngroupSelected,
    handleRippleDeleteSelected,
    handleDeleteSelected,
  ]);

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0c0e11] text-[#eef0f4] overflow-hidden">
      <TopBar
        activeView={activeView}
        onChangeView={(v) => {
          setIsPlaying(false);
          setCanvasMode('none');
          setActiveView(v);
        }}
        onOpenExport={() => {
          setIsPlaying(false);
          setExportOpen(true);
        }}
      />

      {activeView === 'editor' && (
        <main className="flex-1 min-h-0 flex flex-col">
          <div className="flex-1 min-h-0 flex">
            <MediaBin
              activeTab={leftTab}
              onTabChange={setLeftTab}
              assets={assets}
              importing={importing}
              selectedClip={selectedClip}
              visualizerMode={visualizerMode}
              onVisualizerModeChange={setVisualizerMode}
              onImportFiles={handleImportFiles}
              onImportXmlFile={handleImportXmlFile}
              onOpenCapture={() => setCaptureOpen(true)}
              onOpenScanUpload={() => setScanOpen(true)}
              onAddAssetToTimeline={handleAddAssetToTimeline}
              onDeleteAsset={handleDeleteAsset}
              onDeleteFolder={handleDeleteFolder}
              previewAssetId={previewAssetId}
              onPreviewAsset={(id) => {
                setIsPlaying(false);
                setPreviewAssetId(id);
              }}
              onOpenAssetContextMenu={openAssetContextMenu}
              onOpenSilenceForAsset={(id) => {
                setIsPlaying(false);
                setSilenceTargetAssetId(id);
                setActiveView('silences');
              }}
              onOpenAutoMontageForAsset={(id) => {
                setIsPlaying(false);
                setAutoTargetAssetId(id);
                setActiveView('automontage');
              }}
              onApplyEffectPreset={(patch) => {
                if (!selectedClip) return;
                handleUpdateClipEffects(selectedClip.id, patch);
                showToast('Effet appliqué au plan');
              }}
              onApplyLut={(lut: LutPresetId) => {
                if (!selectedClip) return;
                handleUpdateGrade(selectedClip.id, { lut, lutIntensity: 85 });
                showToast('LUT appliquée au plan');
              }}
              onResetEffects={() => {
                if (!selectedClip) return;
                handleUpdateClip(selectedClip.id, { effects: cloneDefaultEffects() });
              }}
              onApplyTransition={(transition: ClipTransition) => {
                if (!selectedClip) return;
                handleUpdateClip(selectedClip.id, { transitionIn: transition });
                showToast('Transition appliquée');
              }}
              onUpdateAudio={handleUpdateAudio}
              onNormalizeAudio={handleNormalizeAudio}
              onEnhanceAudio={handleEnhanceAudio}
              onRestoreOriginalAudio={handleRestoreOriginalAudio}
              selectedAssetEnhanced={Boolean(
                selectedClip && assetMap.get(selectedClip.assetId)?.audioEnhanced
              )}
              selectedAssetStreaming={Boolean(
                selectedClip && assetMap.get(selectedClip.assetId)?.streamingAudio
              )}
              onAutoSyncSelected={handleAutoSyncSelected}
              onToggleReverse={() => {
                if (!selectedClip) return;
                handleUpdateClip(selectedClip.id, { reversed: !selectedClip.reversed });
                showToast(selectedClip.reversed ? 'Lecture normale' : 'Lecture inversée (Reverse)');
              }}
              onDetachAudio={handleDetachAudio}
              onAddTextOverlay={handleAddTextOverlay}
              onAddAnimatedCaptions={handleAddAnimatedCaptions}
              onAutoTranscribe={handleAutoTranscribe}
              hasTimelineAudio={clips.some((c) => Boolean(assetMap.get(c.assetId)?.audioBuffer))}
              playheadTime={playhead}
              onImportTranscriptText={handleUpdateTranscript}
            />

            <div className="relative flex-1 min-w-0 min-h-0 flex flex-col">
              <PreviewStage
                playhead={playhead}
                previewTime={skimEnabled && skimTime !== null && !isPlaying ? skimTime : playhead}
                isSkimming={skimEnabled && skimTime !== null && !isPlaying}
                totalDuration={totalDuration}
                isPlaying={isPlaying}
                isLooping={isLooping}
                isMuted={isMuted}
                aspectRatio={aspectRatio}
                meterLevel={meter.rms}
                meterDb={meter.db}
                clips={clips}
                selectedClip={selectedClip}
                canvasMode={canvasMode}
                assets={assetMap}
                overlays={overlays}
                trackStates={trackStates}
                visualizerMode={visualizerMode}
                spectrumData={vizData.spectrum}
                waveformData={vizData.waveform}
                videoElements={videoElementsRef.current}
                imageElements={imageElementsRef.current}
                onCanvasModeChange={setCanvasMode}
                onSelectActiveAtPlayhead={handleSelectActiveAtPlayhead}
                onUpdateClipEffects={handleUpdateClipEffects}
                onTogglePlay={handleTogglePlay}
                onSeek={handleSeek}
                onToggleLoop={() => setIsLooping((l) => !l)}
                onToggleMute={() => setIsMuted((m) => !m)}
                onAspectChange={setAspectRatio}
              />
              {(() => {
                const activePreview = previewAssetId ? assetMap.get(previewAssetId) ?? null : null;
                if (!activePreview) return null;
                const targetFolder = activePreview.folderPath ?? '';
                const siblings = assets.filter((a) => (a.folderPath ?? '') === targetFolder);
                const idx = siblings.findIndex((a) => a.id === activePreview.id);
                return (
                  <SourcePreview
                    asset={activePreview}
                    onClose={() => setPreviewAssetId(null)}
                    onAddToTimeline={(asset, trackOverride) => {
                      handleAddAssetToTimeline(asset, trackOverride);
                    }}
                    canStepPrev={idx > 0}
                    canStepNext={idx >= 0 && idx < siblings.length - 1}
                    onStepAsset={(dir) => {
                      const next = siblings[idx + dir];
                      if (next) setPreviewAssetId(next.id);
                    }}
                  />
                );
              })()}
            </div>

            <InspectorPanel
              selectedClip={selectedClip}
              selectedOverlay={selectedOverlay}
              selectedCount={selectedClipIds.length}
              playhead={playhead}
              totalDuration={totalDuration}
              clipCount={clips.length}
              lastSilenceSaved={lastSilenceSaved}
              onUpdateClip={handleUpdateClip}
              onUpdateClipEffects={handleUpdateClipEffects}
              onAddKeyframe={handleAddKeyframe}
              onDeleteKeyframe={handleDeleteKeyframe}
              onSeek={handleSeek}
              onUpdateOverlay={(id, patch) =>
                setOverlays((prev) => prev.map((o) => (o.id === id ? { ...o, ...patch } : o)))
              }
              onDeleteOverlay={(id) => {
                commitTimeline(clips, overlays.filter((o) => o.id !== id));
                setSelectedOverlayId(null);
              }}
              onSplitAtPlayhead={() => handleSplitAtTime(playhead, selectedClip?.id)}
              onDuplicateClip={() => handleDuplicateClip()}
              onRippleDelete={handleRippleDeleteSelected}
              onDetachAudio={() => handleDetachAudio()}
              canvasMode={canvasMode}
              onCanvasModeChange={setCanvasMode}
              onOpenSilenceForClip={(clip) => {
                setIsPlaying(false);
                setSilenceTargetAssetId(clip.assetId);
                setActiveView('silences');
              }}
              onOpenAutoMontageForClip={(clip) => {
                setIsPlaying(false);
                setAutoTargetAssetId(clip.assetId);
                setActiveView('automontage');
              }}
              onOpenColorGrading={() => {
                setIsPlaying(false);
                setActiveView('color');
              }}
              onUpdateAudio={handleUpdateAudio}
              onNormalizeAudio={handleNormalizeAudio}
              onEnhanceAudio={handleEnhanceAudio}
              onRestoreOriginalAudio={handleRestoreOriginalAudio}
              selectedAssetEnhanced={Boolean(
                selectedClip && assetMap.get(selectedClip.assetId)?.audioEnhanced
              )}
              selectedAssetStreaming={Boolean(
                selectedClip && assetMap.get(selectedClip.assetId)?.streamingAudio
              )}
              onAutoSyncSelected={handleAutoSyncSelected}
              onToggleReverse={() => {
                if (!selectedClip) return;
                handleUpdateClip(selectedClip.id, { reversed: !selectedClip.reversed });
                showToast(selectedClip.reversed ? 'Lecture normale' : 'Lecture inversée (Reverse)');
              }}
            />
          </div>

          <Timeline
            clips={clips}
            overlays={overlays}
            markers={markers}
            assets={assetMap}
            trackStates={trackStates}
            extraTracks={extraTracks}
            playhead={playhead}
            totalDuration={totalDuration}
            selectedClipIds={selectedClipIds}
            selectedOverlayId={selectedOverlayId}
            tool={tool}
            zoom={zoom}
            snapEnabled={snapEnabled}
            skimEnabled={skimEnabled}
            skimTime={skimTime}
            lastEditedTrack={lastEditedTrack}
            canUndo={historyPast.length > 0}
            canRedo={historyFuture.length > 0}
            onToolChange={setTool}
            onZoomChange={setZoom}
            onToggleSnap={() => setSnapEnabled((s) => !s)}
            onToggleSkim={() => {
              setSkimEnabled((v) => {
                if (v) setSkimTime(null);
                return !v;
              });
            }}
            onSkimTime={setSkimTime}
            onToggleTrackState={(trackId, field) =>
              setTrackStates((prev) => {
                const cur = getTrackState(prev, trackId);
                return {
                  ...prev,
                  [trackId]: { ...cur, [field]: !cur[field] },
                };
              })
            }
            onAddTrackLane={(kind) => {
              const existing = [
                ...clips.map((c) => c.track),
                ...overlays.map((o) => o.track ?? 'text'),
                ...extraTracks,
              ].filter((t) => t.startsWith(kind));
              const maxOrd = existing.reduce((m, t) => Math.max(m, getTrackOrder(t)), 0);
              const nextOrd = maxOrd + 1;
              const newId: TrackId = nextOrd === 1 ? kind : `${kind}${nextOrd}`;
              setExtraTracks((prev) => (prev.includes(newId) ? prev : [...prev, newId]));
              showToast(
                `Piste ${kind === 'video' ? 'Vidéo' : kind === 'audio' ? 'Audio' : 'Titres'} ${nextOrd} ajoutée`
              );
            }}
            onUndo={handleUndo}
            onRedo={handleRedo}
            onSeek={handleSeek}
            onSelectClips={setSelectedClipIds}
            onSelectOverlay={setSelectedOverlayId}
            onSplitAtTime={handleSplitAtTime}
            onDropAssetAt={handleDropAssetAt}
            onDropFilesAt={handleDropFilesAt}
            onRippleDeleteSelected={handleRippleDeleteSelected}
            onCloseGaps={handleCloseGaps}
            onGroupSelected={handleGroupSelected}
            onUngroupSelected={handleUngroupSelected}
            onAddMarker={handleAddMarker}
            onRemoveMarker={(id) => {
              const target = markers.find((m) => m.id === id);
              setMarkers((prev) => prev.filter((m) => m.id !== id));
              if (target) showToast(`Marqueur « ${target.label} » supprimé`);
            }}
            onClearMarkers={() => {
              const count = markers.length;
              setMarkers([]);
              if (count > 0) showToast(`${count} marqueur${count > 1 ? 's' : ''} supprimé${count > 1 ? 's' : ''}`);
            }}
            onMoveClipsDelta={handleMoveClipsDelta}
            onTrimClip={handleTrimClip}
            onOpenClipContextMenu={openClipContextMenu}
            onOpenQuickSilence={() => {
              const targetId = selectedClip?.assetId ?? assets.find((a) => a.kind !== 'image')?.id ?? null;
              if (!targetId) {
                showToast('Importez d’abord une vidéo ou une piste audio.');
                return;
              }
              setSilenceTargetAssetId(targetId);
              setActiveView('silences');
            }}
            onOpenAutoMontage={() => {
              const targetId = selectedClip?.assetId ?? assets.find((a) => a.kind !== 'image')?.id ?? null;
              if (!targetId) {
                showToast('Importez d’abord une vidéo.');
                return;
              }
              setAutoTargetAssetId(targetId);
              setActiveView('automontage');
            }}
            onOpenShortcuts={() => setShortcutsOpen(true)}
          />
        </main>
      )}

      {activeView === 'silences' && (
        <SilenceAnalyzerView
          assets={assets}
          initialAssetId={silenceTargetAssetId}
          params={silenceParams}
          onParamsChange={setSilenceParams}
          onApplySilenceCut={(assetId, res) => applySilenceResultToTimeline(assetId, res)}
          onAttachAudioBuffer={(assetId, buffer, peaks) => {
            const ctrl = waveformAbortsRef.current.get(assetId);
            if (ctrl) {
              ctrl.abort();
              waveformAbortsRef.current.delete(assetId);
            }
            setAssets((prev) =>
              prev.map((a) =>
                a.id === assetId
                  ? {
                      ...a,
                      audioBuffer: buffer,
                      streamingAudio: false,
                      streamingFeatures: undefined,
                      waveformStatus: 'ready',
                      waveformProgress: 100,
                      peaks,
                      audioNote: undefined,
                    }
                  : a
              )
            );
            showToast('Piste audio décodée et attachée pour l’analyse STFT.');
          }}
          onStartStreamingAnalysis={(assetId) => {
            const target = assetMap.get(assetId);
            if (target) startStreamingWaveformAnalysis(target);
          }}
          onCancelStreamingAnalysis={cancelStreamingWaveformAnalysis}
          onOpenAutoMontageForAsset={(id) => {
            setAutoTargetAssetId(id);
            setActiveView('automontage');
          }}
          onBackToEditor={() => setActiveView('editor')}
        />
      )}

      {activeView === 'color' && (
        <ColorGradingView
          selectedClip={selectedClip}
          clips={clips}
          assets={assetMap}
          assetList={assets}
          playhead={playhead}
          trackStates={trackStates}
          videoElements={videoElementsRef.current}
          imageElements={imageElementsRef.current}
          onUpdateGrade={handleUpdateGrade}
          onComputeColorMatch={handleComputeColorMatch}
          onResetGrade={(clipId) =>
            handleUpdateGrade(clipId, {
              ...DEFAULT_COLOR_GRADE,
              lift: { ...DEFAULT_COLOR_GRADE.lift },
              gamma: { ...DEFAULT_COLOR_GRADE.gamma },
              gain: { ...DEFAULT_COLOR_GRADE.gain },
              curvePoints: DEFAULT_COLOR_GRADE.curvePoints.map((p) => ({ ...p })),
              hslReds: { ...DEFAULT_COLOR_GRADE.hslReds },
              hslSkin: { ...DEFAULT_COLOR_GRADE.hslSkin },
              hslGreens: { ...DEFAULT_COLOR_GRADE.hslGreens },
              hslBlues: { ...DEFAULT_COLOR_GRADE.hslBlues },
              colorMatchRefAssetId: undefined,
            })
          }
          onBackToEditor={() => setActiveView('editor')}
        />
      )}

      {activeView === 'automontage' && (
        <AutoMontageView
          assets={assets}
          initialAssetId={autoTargetAssetId}
          silenceParams={silenceParams}
          onUpdateAssetTranscript={handleUpdateTranscript}
          onBuildAutoMontage={handleBuildAutoMontage}
          onBackToEditor={() => setActiveView('editor')}
        />
      )}

      <ExportModal
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        clips={clips}
        overlays={overlays}
        markers={markers}
        assets={assetMap}
        trackStates={trackStates}
        visualizerMode={visualizerMode}
        aspectRatio={aspectRatio}
        silenceParams={silenceParams}
        totalDuration={totalDuration}
        videoElements={videoElementsRef.current}
        imageElements={imageElementsRef.current}
      />

      <ShortcutsModal
        open={shortcutsOpen}
        preset={shortcutPreset}
        bindings={shortcutBindings}
        onApplyPreset={(preset) => {
          setShortcutPreset(preset);
          setShortcutBindings({ ...SHORTCUT_PRESETS[preset].map });
        }}
        onUpdateBinding={(id, combo) =>
          setShortcutBindings((prev) => ({ ...prev, [id]: combo }))
        }
        onClose={() => setShortcutsOpen(false)}
      />

      <CaptureModal
        open={captureOpen}
        onClose={() => setCaptureOpen(false)}
        onCaptureComplete={handleCaptureComplete}
      />

      <ScanToUploadModal open={scanOpen} onClose={() => setScanOpen(false)} />

      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />

      {toast && (
        <div
          role="status"
          className="fixed bottom-[312px] left-1/2 -translate-x-1/2 z-40 px-4 py-2 rounded-md bg-[#181d26] border border-[#343d50] text-[12.5px] font-medium text-[#eef0f4] shadow-xl pointer-events-none"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
