import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, Copy, Pause, Play, RotateCcw, Scissors, Upload, Wand2 } from 'lucide-react';
import type {
  MediaAsset,
  SilenceAnalysisResult,
  SilenceParams,
} from '../types/editor';
import { DEFAULT_SILENCE_PARAMS } from '../types/editor';
import {
  computeSpectralFeatures,
  decodeAudioFromFile,
  detectSilencesFromFeatures,
  extractWaveformPeaks,
  type SpectralFeaturesCache,
} from '../engine/audioDsp';
import { formatBytes, formatTimecode } from '../utils/time';

interface SilenceAnalyzerViewProps {
  assets: MediaAsset[];
  initialAssetId: string | null;
  params: SilenceParams;
  onParamsChange: (params: SilenceParams) => void;
  onApplySilenceCut: (assetId: string, result: SilenceAnalysisResult) => void;
  onAttachAudioBuffer: (assetId: string, buffer: AudioBuffer, peaks: number[]) => void;
  onStartStreamingAnalysis: (assetId: string) => void;
  onCancelStreamingAnalysis: (assetId: string) => void;
  onOpenAutoMontageForAsset: (assetId: string) => void;
  onBackToEditor: () => void;
}

/**
 * Maps normalized spectrogram magnitude [0..1] to an editorial dark-studio heatmap
 * (obsidian -> deep indigo -> teal -> amber -> ivory).
 */
function spectrogramColor(v: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, v));
  if (x < 0.25) {
    const t = x / 0.25;
    return [Math.round(10 + t * 18), Math.round(13 + t * 24), Math.round(20 + t * 48)];
  }
  if (x < 0.55) {
    const t = (x - 0.25) / 0.3;
    return [Math.round(28 + t * 18), Math.round(37 + t * 102), Math.round(68 + t * 62)];
  }
  if (x < 0.82) {
    const t = (x - 0.55) / 0.27;
    return [Math.round(46 + t * 183), Math.round(139 + t * 21), Math.round(130 - t * 82)];
  }
  const t = (x - 0.82) / 0.18;
  return [Math.round(229 + t * 22), Math.round(160 + t * 84), Math.round(48 + t * 164)];
}

export function SilenceAnalyzerView({
  assets,
  initialAssetId,
  params,
  onParamsChange,
  onApplySilenceCut,
  onAttachAudioBuffer,
  onStartStreamingAnalysis,
  onCancelStreamingAnalysis,
  onOpenAutoMontageForAsset,
  onBackToEditor,
}: SilenceAnalyzerViewProps) {
  const audioAssets = useMemo(
    () => assets.filter((a) => a.kind !== 'image'),
    [assets]
  );
  const attachInputRef = useRef<HTMLInputElement>(null);
  const [attachingAudio, setAttachingAudio] = useState(false);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const [selectedAssetId, setSelectedAssetId] = useState<string>(
    initialAssetId && audioAssets.some((a) => a.id === initialAssetId)
      ? initialAssetId
      : audioAssets[0]?.id ?? ''
  );

  useEffect(() => {
    if (initialAssetId && audioAssets.some((a) => a.id === initialAssetId)) {
      setSelectedAssetId(initialAssetId);
    }
  }, [initialAssetId, audioAssets]);

  const selectedAsset = audioAssets.find((a) => a.id === selectedAssetId) ?? null;

  const [features, setFeatures] = useState<SpectralFeaturesCache | null>(null);
  const [computing, setComputing] = useState(false);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const previewCtxRef = useRef<AudioContext | null>(null);
  const previewSourcesRef = useRef<AudioBufferSourceNode[]>([]);

  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const previewRafRef = useRef<number>(0);

  const specCanvasRef = useRef<HTMLCanvasElement>(null);
  const rmsCanvasRef = useRef<HTMLCanvasElement>(null);
  const [draggingThreshold, setDraggingThreshold] = useState(false);

  // Compute STFT spectrogram from decoded AudioBuffer OR reuse compact real streamingFeatures directly!
  useEffect(() => {
    if (selectedAsset?.audioBuffer) {
      setComputing(true);
      const timer = setTimeout(() => {
        const f = computeSpectralFeatures(
          selectedAsset.id,
          selectedAsset.audioBuffer!,
          params.bandpassVoice
        );
        setFeatures(f);
        setComputing(false);
      }, 20);
      return () => clearTimeout(timer);
    }
    if (selectedAsset?.streamingFeatures) {
      setComputing(false);
      setFeatures(selectedAsset.streamingFeatures);
      return;
    }
    setComputing(false);
    setFeatures(null);
  }, [
    selectedAsset?.id,
    selectedAsset?.audioBuffer,
    selectedAsset?.streamingFeatures,
    selectedAsset?.waveformProgress,
    params.bandpassVoice,
  ]); // eslint-disable-line react-hooks/exhaustive-deps

  // Instantaneous thresholding & margin dilation on cached STFT/streaming features
  const analysis: SilenceAnalysisResult | null = useMemo(() => {
    if (!features) return null;
    return detectSilencesFromFeatures(features, params);
  }, [features, params, selectedAsset?.waveformProgress]); // eslint-disable-line react-hooks/exhaustive-deps

  // Draw real STFT Spectrogram canvas with red silence masks
  useEffect(() => {
    const canvas = specCanvasRef.current;
    if (!canvas || !analysis) return;
    const width = 1000;
    const height = 210;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const img = ctx.createImageData(width, height);
    const frames = analysis.spectrogram.length;
    const bins = analysis.freqBins;

    for (let x = 0; x < width; x++) {
      const fIdx = Math.min(frames - 1, Math.floor((x / width) * frames));
      const col = analysis.spectrogram[fIdx];
      const maskIdx = Math.min(
        analysis.finalActiveMask.length - 1,
        Math.floor((x / width) * analysis.finalActiveMask.length)
      );
      const isSilent = analysis.finalActiveMask[maskIdx] === 0;

      for (let y = 0; y < height; y++) {
        // Higher frequencies at top
        const bIdx = Math.min(bins - 1, Math.floor(((height - 1 - y) / height) * bins));
        const val = col[bIdx] ?? 0;
        let [r, g, b] = spectrogramColor(val);
        if (isSilent) {
          // Subtle crimson tint indicating silence region to be cut
          r = Math.min(255, Math.round(r * 0.55 + 95));
          g = Math.round(g * 0.35 + 14);
          b = Math.round(b * 0.35 + 14);
        }
        const idx = (y * width + x) * 4;
        img.data[idx] = r;
        img.data[idx + 1] = g;
        img.data[idx + 2] = b;
        img.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    // Draw silence cut vertical boundary lines
    ctx.strokeStyle = 'rgba(229, 160, 48, 0.72)';
    ctx.lineWidth = 1;
    for (const seg of analysis.keepSegments) {
      const x0 = (seg.start / analysis.duration) * width;
      const x1 = (seg.end / analysis.duration) * width;
      ctx.beginPath();
      ctx.moveTo(x0, 0);
      ctx.lineTo(x0, height);
      ctx.moveTo(x1, 0);
      ctx.lineTo(x1, height);
      ctx.stroke();
    }

    // Frequency axis labels
    ctx.font = '500 10px "JetBrains Mono", monospace';
    ctx.fillStyle = 'rgba(238,240,244,0.68)';
    ctx.fillText('7,5 kHz', 8, 14);
    ctx.fillText('1,5 kHz', 8, height * 0.44);
    ctx.fillText('85 Hz', 8, height - 8);
  }, [analysis]);

  // Draw RMS dBFS envelope + draggable threshold line
  useEffect(() => {
    const canvas = rmsCanvasRef.current;
    if (!canvas || !analysis) return;
    const width = 1000;
    const height = 160;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#0d1016';
    ctx.fillRect(0, 0, width, height);

    const dbToY = (db: number) => {
      const clamped = Math.max(-62, Math.min(-4, db));
      return ((clamped + 4) / -58) * height;
    };

    // dB horizontal guide lines
    ctx.strokeStyle = 'rgba(148,163,184,0.12)';
    ctx.lineWidth = 1;
    ctx.font = '500 10px "JetBrains Mono", monospace';
    ctx.fillStyle = 'rgba(148,163,184,0.55)';
    for (const dbMark of [-12, -24, -36, -48]) {
      const y = dbToY(dbMark);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
      ctx.fillText(`${dbMark} dB`, 6, y - 3);
    }

    // Silence segment shading
    ctx.fillStyle = 'rgba(209, 84, 84, 0.2)';
    for (const sil of analysis.silenceSegments) {
      const x0 = (sil.start / analysis.duration) * width;
      const w = ((sil.end - sil.start) / analysis.duration) * width;
      ctx.fillRect(x0, 0, w, height);
    }

    // RMS envelope curve
    const n = analysis.frameDb.length;
    ctx.beginPath();
    ctx.moveTo(0, height);
    for (let x = 0; x < width; x++) {
      const fIdx = Math.min(n - 1, Math.floor((x / width) * n));
      const y = dbToY(analysis.frameDb[fIdx]);
      ctx.lineTo(x, y);
    }
    ctx.lineTo(width, height);
    ctx.closePath();
    ctx.fillStyle = 'rgba(47, 139, 125, 0.36)';
    ctx.fill();

    ctx.beginPath();
    for (let x = 0; x < width; x++) {
      const fIdx = Math.min(n - 1, Math.floor((x / width) * n));
      const y = dbToY(analysis.frameDb[fIdx]);
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#54c4b6';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Noise floor line
    const nfY = dbToY(analysis.noiseFloorDb);
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = 'rgba(148,163,184,0.45)';
    ctx.beginPath();
    ctx.moveTo(0, nfY);
    ctx.lineTo(width, nfY);
    ctx.stroke();
    ctx.setLineDash([]);

    // Active threshold line
    const thY = dbToY(params.thresholdDb);
    ctx.strokeStyle = '#e5a030';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, thY);
    ctx.lineTo(width, thY);
    ctx.stroke();

    ctx.fillStyle = '#e5a030';
    ctx.fillRect(width - 96, Math.max(2, thY - 18), 90, 16);
    ctx.fillStyle = '#111317';
    ctx.font = '600 10px "JetBrains Mono", monospace';
    ctx.fillText(`Seuil ${params.thresholdDb} dB`, width - 90, Math.max(13, thY - 6));
  }, [analysis, params.thresholdDb]);

  const stopPreview = () => {
    for (const src of previewSourcesRef.current) {
      try {
        src.stop();
      } catch {
        // already stopped
      }
    }
    previewSourcesRef.current = [];
    if (previewRafRef.current) {
      cancelAnimationFrame(previewRafRef.current);
      previewRafRef.current = 0;
    }
    if (previewAudioRef.current) {
      previewAudioRef.current.pause();
      previewAudioRef.current.removeAttribute('src');
      previewAudioRef.current.load();
      previewAudioRef.current = null;
    }
    setPreviewPlaying(false);
  };

  useEffect(() => stopPreview, []);

  const toggleAuditionKeepSegments = () => {
    if (previewPlaying) {
      stopPreview();
      return;
    }
    if (!selectedAsset || !analysis || analysis.keepSegments.length === 0) return;

    // Native streaming audition for very long videos without decoded AudioBuffer
    if (!selectedAsset.audioBuffer && selectedAsset.url) {
      const el = new Audio(selectedAsset.url);
      previewAudioRef.current = el;
      const segs = analysis.keepSegments;
      let segIdx = 0;
      el.currentTime = segs[0].start;
      setPreviewPlaying(true);
      el.play().catch(() => setPreviewPlaying(false));

      const step = () => {
        if (!previewAudioRef.current) return;
        const cur = segs[segIdx];
        if (!cur) {
          stopPreview();
          return;
        }
        if (el.currentTime >= cur.end - 0.03) {
          segIdx += 1;
          if (segIdx >= segs.length) {
            stopPreview();
            return;
          }
          el.currentTime = segs[segIdx].start;
        }
        previewRafRef.current = requestAnimationFrame(step);
      };
      previewRafRef.current = requestAnimationFrame(step);
      return;
    }

    if (!selectedAsset.audioBuffer) return;

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (!previewCtxRef.current) previewCtxRef.current = new AudioCtx();
    const ctx = previewCtxRef.current;
    if (ctx.state === 'suspended') void ctx.resume();

    let offset = ctx.currentTime + 0.03;
    const sources: AudioBufferSourceNode[] = [];
    for (const seg of analysis.keepSegments) {
      const dur = seg.end - seg.start;
      if (dur < 0.03) continue;
      const src = ctx.createBufferSource();
      src.buffer = selectedAsset.audioBuffer;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.001, offset);
      g.gain.linearRampToValueAtTime(1, offset + Math.min(0.015, dur * 0.4));
      g.gain.setValueAtTime(1, offset + Math.max(0.015, dur - 0.015));
      g.gain.linearRampToValueAtTime(0.001, offset + dur);
      src.connect(g);
      g.connect(ctx.destination);
      src.start(offset, seg.start, dur);
      sources.push(src);
      offset += dur;
    }
    previewSourcesRef.current = sources;
    setPreviewPlaying(true);
    const last = sources[sources.length - 1];
    if (last) {
      last.onended = () => setPreviewPlaying(false);
    }
  };

  const updateThresholdFromPointer = (clientY: number) => {
    const canvas = rmsCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    const db = Math.round(-4 - ratio * 58);
    onParamsChange({ ...params, thresholdDb: Math.max(-58, Math.min(-6, db)) });
  };
  const updateThresholdRef = useRef(updateThresholdFromPointer);
  updateThresholdRef.current = updateThresholdFromPointer;

  useEffect(() => {
    if (!draggingThreshold) return;
    const onMove = (e: PointerEvent) => updateThresholdRef.current(e.clientY);
    const onUp = () => setDraggingThreshold(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [draggingThreshold]);

  const savedPercent =
    analysis && analysis.duration > 0
      ? Math.round((analysis.removedDuration / analysis.duration) * 100)
      : 0;

  return (
    <div className="flex-1 min-h-0 flex flex-col lg:flex-row bg-[#0c0e11] overflow-hidden">
      {/* Main spectrogram workbench */}
      <div className="flex-1 min-w-0 flex flex-col overflow-y-auto studio-scroll p-6 gap-5">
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
              Suppression des silences par signal audio
            </h1>
            <p className="text-[13px] text-[#8e98aa]">
              Analyse STFT locale (spectrogramme, RMS dBFS, taux de passages par zéro et entropie spectrale), sans aucune IA.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <select
              value={selectedAssetId}
              onChange={(e) => {
                stopPreview();
                setSelectedAssetId(e.target.value);
              }}
              className="rounded-md bg-[#161a22] border border-[#2d3544] px-3 py-2 text-[12.5px] text-[#eef0f4]"
            >
              {audioAssets.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Summary KPI strip */}
        {analysis && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 border-y border-[#1f242e] py-3.5">
            <div>
              <div className="text-[11.5px] text-[#848ea2]">Silences détectés</div>
              <div className="font-mono text-[20px] font-semibold text-[#eef0f4] mt-0.5">
                {analysis.silenceCount}
              </div>
            </div>
            <div>
              <div className="text-[11.5px] text-[#848ea2]">Temps coupé</div>
              <div className="font-mono text-[20px] font-semibold text-[#e5a030] mt-0.5">
                {analysis.removedDuration.toFixed(1)} s ({savedPercent}%)
              </div>
            </div>
            <div>
              <div className="text-[11.5px] text-[#848ea2]">Durée finale</div>
              <div className="font-mono text-[20px] font-semibold text-[#54c4b6] mt-0.5">
                {formatTimecode(analysis.keptDuration)}
              </div>
            </div>
            <div>
              <div className="text-[11.5px] text-[#848ea2]">Bruit de fond estimé</div>
              <div className="font-mono text-[20px] font-semibold text-[#eef0f4] mt-0.5">
                {analysis.noiseFloorDb} dB
              </div>
            </div>
          </div>
        )}

        {computing && (
          <div className="text-[13px] text-[#9aa4b6]">
            Calcul de la transformée de Fourier (STFT) en cours...
          </div>
        )}

        {!selectedAsset && (
          <div className="rounded-md bg-[#141820] border border-[#252b37] p-8 text-center text-[13px] text-[#8e98aa]">
            Importez une vidéo ou une piste audio pour lancer l’analyse spectrale.
          </div>
        )}

        {selectedAsset && !selectedAsset.audioBuffer && selectedAsset.waveformStatus === 'analyzing' && (
          <div className="rounded-md bg-[#131d21] border border-[#285a54] p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-3 text-[12.5px]">
              <span className="text-[#dff6f2] font-medium">
                Extraction streaming de la vraie forme d’onde &amp; des niveaux dBFS ({selectedAsset.waveformProgress ?? 0}%)
              </span>
              <button
                type="button"
                onClick={() => onCancelStreamingAnalysis(selectedAsset.id)}
                className="px-2.5 py-1 rounded bg-[#1d242e] hover:bg-[#2a3342] border border-[#3a4659] text-[11px] text-[#cfd5e0] cursor-pointer"
              >
                Arrêter
              </button>
            </div>
            <div className="h-1.5 rounded bg-[#0c1215] overflow-hidden">
              <div
                style={{ width: `${Math.max(2, selectedAsset.waveformProgress ?? 0)}%` }}
                className="h-full bg-[#4ec9b6] transition-all duration-300"
              />
            </div>
            <p className="text-[11.5px] text-[#98b4b0]">
              Lecture directe des paquets audio sans charger les gigaoctets de vidéo en RAM. Le spectrogramme et la courbe RMS ci-dessous se remplissent en direct.
            </p>
          </div>
        )}

        {selectedAsset && !selectedAsset.audioBuffer && !selectedAsset.streamingFeatures && selectedAsset.waveformStatus !== 'analyzing' && (
          <div className="rounded-md bg-[#141820] border border-[#2e384b] p-5 space-y-4">
            <div className="space-y-1.5">
              <h2 className="text-[15px] font-semibold text-[#eef0f4]">
                Audio non encore extrait ({formatTimecode(selectedAsset.duration)} · {formatBytes(selectedAsset.sizeBytes)})
              </h2>
              <p className="text-[12.5px] text-[#9aa4b6] leading-relaxed">
                {selectedAsset.waveformError
                  ? `Extraction streaming impossible : ${selectedAsset.waveformError}`
                  : 'Cliquez ci-dessous pour lire uniquement la piste audio en streaming (WebCodecs, zéro AI, mémoire constante) afin d’obtenir la vraie forme d’onde et couper les blancs.'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              {selectedAsset.file && (
                <button
                  type="button"
                  onClick={() => onStartStreamingAnalysis(selectedAsset.id)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#4ec9b6] hover:bg-[#62d6c4] text-[#0c1514] text-[12.5px] font-semibold cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Extraire la vraie forme d’onde (streaming)
                </button>
              )}
              {selectedAsset.kind === 'video' && (
                <button
                  type="button"
                  onClick={() => onOpenAutoMontageForAsset(selectedAsset.id)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#e5a030] hover:bg-[#f0b144] text-[#111317] text-[12.5px] font-semibold cursor-pointer"
                >
                  <Wand2 className="w-3.5 h-3.5" />
                  Ouvrir dans Auto-montage (mode visuel)
                </button>
              )}

              <input
                ref={attachInputRef}
                type="file"
                accept="audio/*"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file || !selectedAsset) return;
                  setAttachError(null);
                  setAttachingAudio(true);
                  try {
                    const buf = await decodeAudioFromFile(file);
                    if (!buf) {
                      setAttachError('Ce fichier audio dépasse la limite mémoire du navigateur (500 Mo / 45 min) ou son codec n’est pas supporté.');
                    } else {
                      const peaks = extractWaveformPeaks(buf, selectedAsset.peaks.length || 720);
                      onAttachAudioBuffer(selectedAsset.id, buf, peaks);
                    }
                  } finally {
                    setAttachingAudio(false);
                  }
                }}
              />
              <button
                type="button"
                disabled={attachingAudio}
                onClick={() => attachInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#1d232f] hover:bg-[#273041] border border-[#343e52] text-[12.5px] text-[#e6e9ef] cursor-pointer disabled:opacity-50"
              >
                <Upload className="w-3.5 h-3.5 text-[#54c4b6]" />
                {attachingAudio ? 'Décodage…' : 'Importer une piste audio (≤ 500 Mo / 45 min)'}
              </button>
            </div>

            {attachError && (
              <p className="text-[12px] text-[#f2a2a2]">{attachError}</p>
            )}

            <div className="pt-3 border-t border-[#232936] space-y-2">
              <div className="flex items-center justify-between gap-2 text-[12px]">
                <span className="text-[#cbd5e1] font-medium">
                  Solution rapide pour les fichiers de 212 min (FFmpeg local, sans IA ni limite RAM)
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const cmd = `ffmpeg -i "${selectedAsset.name}" -af "silencedetect=noise=${params.thresholdDb}dB:d=${params.minSilenceDuration.toFixed(2)}" -f null -`;
                    navigator.clipboard?.writeText(cmd).then(() => {
                      setCopiedCmd(true);
                      window.setTimeout(() => setCopiedCmd(false), 2000);
                    }).catch(() => undefined);
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#1d232f] hover:bg-[#283142] border border-[#343e52] text-[11px] text-[#dce0e8] cursor-pointer"
                >
                  {copiedCmd ? <Check className="w-3 h-3 text-[#54c4b6]" /> : <Copy className="w-3 h-3" />}
                  {copiedCmd ? 'Copié' : 'Copier'}
                </button>
              </div>
              <pre className="p-2.5 rounded bg-[#0c0e12] border border-[#232833] text-[11px] font-mono text-[#7de0d2] overflow-x-auto">
                {`ffmpeg -i "${selectedAsset.name}" -af "silencedetect=noise=${params.thresholdDb}dB:d=${params.minSilenceDuration.toFixed(2)}" -f null -`}
              </pre>
            </div>
          </div>
        )}

        {/* Spectrogram + RMS Canvas stack */}
        {analysis && (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[12px]">
                <span className="font-medium text-[#dce0e8]">
                  Spectrogramme STFT (zones rouges = blancs supprimés)
                </span>
                <span className="font-mono text-[11px] text-[#848ea2]">
                  Fenêtre 32 ms · Recouvrement 50% · Échelle log
                </span>
              </div>
              <div className="rounded-md overflow-hidden border border-[#262c38] bg-[#0a0c10]">
                <canvas
                  ref={specCanvasRef}
                  className="w-full h-[210px] block"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[12px]">
                <span className="font-medium text-[#dce0e8]">
                  Enveloppe d’énergie RMS (glissez la ligne ambre pour régler le seuil)
                </span>
                <button
                  type="button"
                  onClick={() =>
                    onParamsChange({
                      ...params,
                      thresholdDb: analysis.suggestedThresholdDb,
                    })
                  }
                  className="text-[11.5px] text-[#e5a030] hover:underline cursor-pointer"
                >
                  Appliquer seuil suggéré ({analysis.suggestedThresholdDb} dB)
                </button>
              </div>
              <div className="rounded-md overflow-hidden border border-[#262c38] bg-[#0d1016]">
                <canvas
                  ref={rmsCanvasRef}
                  onPointerDown={(e) => {
                    updateThresholdFromPointer(e.clientY);
                    setDraggingThreshold(true);
                  }}
                  className="w-full h-[160px] block cursor-ns-resize"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="button"
                onClick={toggleAuditionKeepSegments}
                disabled={analysis.keepSegments.length === 0}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#1a1f28] hover:bg-[#252c38] border border-[#323b4d] text-[13px] font-medium text-[#eef0f4] cursor-pointer disabled:opacity-40"
              >
                {previewPlaying ? (
                  <Pause className="w-4 h-4 text-[#e5a030]" />
                ) : (
                  <Play className="w-4 h-4 text-[#54c4b6]" />
                )}
                {previewPlaying ? 'Arrêter l’écoute' : 'Écouter le résultat sans blancs'}
              </button>

              <button
                type="button"
                onClick={() => {
                  stopPreview();
                  onApplySilenceCut(selectedAsset!.id, analysis);
                }}
                disabled={analysis.keepSegments.length === 0 || Boolean(features?.isPartial)}
                className="inline-flex items-center gap-2 px-5 py-2 rounded-md bg-[#e5a030] hover:bg-[#f0b144] text-[#111317] text-[13px] font-semibold cursor-pointer disabled:opacity-40"
              >
                <Scissors className="w-4 h-4" />
                {features?.isPartial
                  ? `Extraction en cours (${selectedAsset?.waveformProgress ?? 0}%)…`
                  : `Couper les ${analysis.silenceCount} blancs et recoller sur la timeline`}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Right DSP tuning sidebar */}
      <aside className="w-full lg:w-[300px] shrink-0 bg-[#12151b] border-t lg:border-t-0 lg:border-l border-[#232833] p-5 overflow-y-auto studio-scroll space-y-5">
        <div className="flex items-center justify-between">
          <h2 className="text-[13px] font-semibold text-[#eef0f4]">
            Paramètres DSP
          </h2>
          <button
            type="button"
            onClick={() => onParamsChange(DEFAULT_SILENCE_PARAMS)}
            className="inline-flex items-center gap-1 text-[11px] text-[#8e98aa] hover:text-[#eef0f4] cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            Défaut
          </button>
        </div>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <div className="flex justify-between text-[12px]">
              <span className="text-[#a3adc0]">Seuil de silence</span>
              <span className="font-mono text-[#e5a030]">{params.thresholdDb} dBFS</span>
            </div>
            <input
              type="range"
              min={-58}
              max={-8}
              step={1}
              value={params.thresholdDb}
              onChange={(e) =>
                onParamsChange({ ...params, thresholdDb: Number(e.target.value) })
              }
              className="w-full studio-slider"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex justify-between text-[12px]">
              <span className="text-[#a3adc0]">Durée minimale d’un blanc</span>
              <span className="font-mono text-[#eef0f4]">
                {Math.round(params.minSilenceDuration * 1000)} ms
              </span>
            </div>
            <input
              type="range"
              min={0.1}
              max={2.0}
              step={0.05}
              value={params.minSilenceDuration}
              onChange={(e) =>
                onParamsChange({
                  ...params,
                  minSilenceDuration: Number(e.target.value),
                })
              }
              className="w-full studio-slider"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex justify-between text-[12px]">
              <span className="text-[#a3adc0]">Marge avant parole</span>
              <span className="font-mono text-[#eef0f4]">
                {Math.round(params.marginBefore * 1000)} ms
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={0.5}
              step={0.02}
              value={params.marginBefore}
              onChange={(e) =>
                onParamsChange({ ...params, marginBefore: Number(e.target.value) })
              }
              className="w-full studio-slider"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex justify-between text-[12px]">
              <span className="text-[#a3adc0]">Marge après parole</span>
              <span className="font-mono text-[#eef0f4]">
                {Math.round(params.marginAfter * 1000)} ms
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={0.6}
              step={0.02}
              value={params.marginAfter}
              onChange={(e) =>
                onParamsChange({ ...params, marginAfter: Number(e.target.value) })
              }
              className="w-full studio-slider"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex justify-between text-[12px]">
              <span className="text-[#a3adc0]">Rejet clics / bruits courts</span>
              <span className="font-mono text-[#eef0f4]">
                {Math.round(params.minSpeechDuration * 1000)} ms
              </span>
            </div>
            <input
              type="range"
              min={0.04}
              max={0.4}
              step={0.02}
              value={params.minSpeechDuration}
              onChange={(e) =>
                onParamsChange({
                  ...params,
                  minSpeechDuration: Number(e.target.value),
                })
              }
              className="w-full studio-slider"
            />
          </div>
        </div>

        <div className="pt-3 border-t border-[#232833] space-y-3">
          <label className="flex items-start justify-between gap-3 text-[12px] text-[#cfd5e0] cursor-pointer">
            <span>
              Filtre passe-bande voix (85 Hz – 7,5 kHz)
              <span className="block text-[11px] text-[#7c879b] mt-0.5">
                Ignore les chocs sourds et le souffle aigu avant le calcul RMS.
              </span>
            </span>
            <input
              type="checkbox"
              checked={params.bandpassVoice}
              onChange={(e) =>
                onParamsChange({ ...params, bandpassVoice: e.target.checked })
              }
              className="accent-[#e5a030] mt-0.5"
            />
          </label>

          <label className="flex items-start justify-between gap-3 text-[12px] text-[#cfd5e0] cursor-pointer">
            <span>
              Protection consonnes (ZCR + entropie)
              <span className="block text-[11px] text-[#7c879b] mt-0.5">
                Préserve les sons « s », « f » et « ch » grâce au taux de passages par zéro.
              </span>
            </span>
            <input
              type="checkbox"
              checked={params.useSpectralZcr}
              onChange={(e) =>
                onParamsChange({ ...params, useSpectralZcr: e.target.checked })
              }
              className="accent-[#e5a030] mt-0.5"
            />
          </label>
        </div>

        <div className="pt-3 border-t border-[#232833] text-[11.5px] text-[#7f899d] leading-relaxed">
          Méthode identique à <span className="text-[#cfd5e0]">Auto-Editor</span> et au filtre <span className="font-mono text-[#cfd5e0]">silencedetect</span> de FFmpeg : fenêtrage court, seuil dBFS, lissage morphologique et dilatation des marges pour éviter les coupes robotiques.
        </div>
      </aside>
    </div>
  );
}
