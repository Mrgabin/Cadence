import { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Folder,
  Layers,
  Music,
  Pause,
  Play,
  Plus,
  Repeat,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { MediaAsset } from '../types/editor';
import { formatBytes, formatTimecode } from '../utils/time';

interface SourcePreviewProps {
  asset: MediaAsset;
  onClose: () => void;
  onAddToTimeline: (asset: MediaAsset, trackOverride?: 'video' | 'video2' | 'audio' | 'audio2') => void;
  onStepAsset?: (direction: -1 | 1) => void;
  canStepPrev?: boolean;
  canStepNext?: boolean;
}

export function SourcePreview({
  asset,
  onClose,
  onAddToTimeline,
  onStepAsset,
  canStepPrev = false,
  canStepNext = false,
}: SourcePreviewProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const waveCanvasRef = useRef<HTMLCanvasElement>(null);

  const [playing, setPlaying] = useState(false);
  const [loop, setLoop] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(0.9);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(Math.max(0.1, asset.duration || 0.1));

  const isVideo = asset.kind === 'video';
  const isAudio = asset.kind === 'audio';
  const isImage = asset.kind === 'image';
  const isPlayable = (isVideo || isAudio) && Boolean(asset.url);

  // Reset playback state cleanly whenever user clicks a different asset
  useEffect(() => {
    setCurrentTime(0);
    setDuration(Math.max(0.1, asset.duration || 0.1));
    setPlaying(false);

    if (!isPlayable) return;
    const el = isVideo ? videoRef.current : audioRef.current;
    if (!el) return;
    el.currentTime = 0;
    el.volume = volume;
    el.muted = muted;
    el.loop = loop;
    const p = el.play();
    if (p && typeof p.then === 'function') {
      p.then(() => setPlaying(true)).catch(() => setPlaying(false));
    }
    return () => {
      el.pause();
    };
    // Intentionally reset only when asset changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset.id, asset.url, isVideo, isPlayable]);

  // Keep media element volume/mute/loop synced
  useEffect(() => {
    const el = isVideo ? videoRef.current : audioRef.current;
    if (!el) return;
    el.volume = volume;
    el.muted = muted;
    el.loop = loop;
  }, [volume, muted, loop, isVideo]);

  // Escape closes source preview
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  // Draw real waveform for audio assets
  useEffect(() => {
    if (!isAudio) return;
    const canvas = waveCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = canvas.clientWidth || 640;
    const height = canvas.clientHeight || 160;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.clearRect(0, 0, width, height);

    const midY = height / 2;
    const progress = duration > 0 ? Math.min(1, Math.max(0, currentTime / duration)) : 0;
    const progressX = progress * width;

    // Subtle center baseline
    ctx.strokeStyle = '#252c38';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(width, midY);
    ctx.stroke();

    const realPeaks = asset.streamingFeatures?.framePeak;
    const hasRealPeaks = Boolean(realPeaks && realPeaks.length > 0);
    const peaks = asset.peaks;
    const srcLen = hasRealPeaks ? realPeaks!.length : peaks.length;

    if (srcLen === 0) {
      ctx.fillStyle = '#6f798e';
      ctx.font = '12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(
        asset.waveformStatus === 'analyzing'
          ? `Extraction réelle de la forme d’onde… ${asset.waveformProgress ?? 0}%`
          : 'Aperçu audio prêt',
        width / 2,
        midY - 12
      );
    } else {
      const barWidth = 3;
      const gap = 2;
      const step = barWidth + gap;
      const barCount = Math.max(1, Math.floor(width / step));

      for (let i = 0; i < barCount; i++) {
        const startIdx = Math.floor((i / barCount) * srcLen);
        const endIdx = Math.max(startIdx + 1, Math.floor(((i + 1) / barCount) * srcLen));
        let maxAmp = 0;
        if (hasRealPeaks) {
          for (let j = startIdx; j < endIdx && j < srcLen; j++) {
            const v = realPeaks![j];
            if (v > maxAmp) maxAmp = v;
          }
        } else {
          for (let j = startIdx; j < endIdx && j < srcLen; j++) {
            const v = peaks[j];
            if (v > maxAmp) maxAmp = v;
          }
        }
        const x = i * step;
        const barH = Math.max(2, Math.min(1, maxAmp) * (height * 0.84));
        ctx.fillStyle = x <= progressX ? '#e5a030' : '#356a66';
        ctx.fillRect(x, midY - barH / 2, barWidth, barH);
      }
    }

    // Playhead line
    ctx.strokeStyle = '#f2be63';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(progressX, 0);
    ctx.lineTo(progressX, height);
    ctx.stroke();
  }, [isAudio, asset.peaks, asset.streamingFeatures, asset.waveformStatus, asset.waveformProgress, currentTime, duration]);

  const togglePlay = () => {
    const el = isVideo ? videoRef.current : audioRef.current;
    if (!el) return;
    if (el.paused || el.ended) {
      if (el.ended) el.currentTime = 0;
      el.play()
        .then(() => setPlaying(true))
        .catch(() => setPlaying(false));
    } else {
      el.pause();
      setPlaying(false);
    }
  };

  const handleSeek = (nextTime: number) => {
    const clamped = Math.max(0, Math.min(duration, nextTime));
    setCurrentTime(clamped);
    const el = isVideo ? videoRef.current : audioRef.current;
    if (el) el.currentTime = clamped;
  };

  const handleWaveClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = (e.clientX - rect.left) / rect.width;
    handleSeek(ratio * duration);
  };

  const metaLabel = [
    asset.kind === 'video'
      ? 'Vidéo'
      : asset.kind === 'audio'
        ? 'Audio'
        : asset.kind === 'image'
          ? 'Image'
          : 'Scène démo',
    asset.kind !== 'audio' && asset.width > 0 && asset.height > 0
      ? `${asset.width}×${asset.height}`
      : '',
    asset.sizeBytes > 0 ? formatBytes(asset.sizeBytes) : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <div className="absolute inset-0 z-20 bg-[#0b0d12] flex flex-col min-h-0">
      {/* Top header */}
      <div className="h-[41px] px-3.5 bg-[#101318] border-b border-[#232833] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-[#f2be63] bg-[#e5a030]/15 border border-[#e5a030]/35 px-1.5 py-0.5 rounded shrink-0">
            Aperçu
          </span>
          <span className="text-[12.5px] font-medium text-[#eef0f4] truncate" title={asset.name}>
            {asset.name}
          </span>
          {asset.folderPath && (
            <span
              className="hidden md:inline-flex items-center gap-1 text-[10.5px] text-[#7f899d] truncate max-w-[180px]"
              title={asset.folderPath}
            >
              <Folder className="w-3 h-3 shrink-0" />
              <span className="truncate">{asset.folderPath.split('/').pop()}</span>
            </span>
          )}
          <span className="hidden sm:inline text-[10.5px] font-mono text-[#7f899d] shrink-0">
            {metaLabel}
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {onStepAsset && (
            <div className="flex items-center gap-0.5 mr-1">
              <button
                type="button"
                disabled={!canStepPrev}
                onClick={() => onStepAsset(-1)}
                title="Élément précédent"
                className="p-1 rounded bg-[#181c24] hover:bg-[#232936] border border-[#2a3140] text-[#dce0e8] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                disabled={!canStepNext}
                onClick={() => onStepAsset(1)}
                title="Élément suivant"
                className="p-1 rounded bg-[#181c24] hover:bg-[#232936] border border-[#2a3140] text-[#dce0e8] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
              >
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => onAddToTimeline(asset)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#e5a030] hover:bg-[#f0b144] text-[#111317] text-[11px] font-semibold cursor-pointer transition-colors"
          >
            <Plus className="w-3 h-3" />
            {isAudio ? 'A1' : 'V1'}
          </button>
          {!isAudio && (
            <button
              type="button"
              onClick={() => onAddToTimeline(asset, 'video2')}
              title="Ajouter sur la piste V2 (overlay / motion design)"
              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#1b2230] hover:bg-[#263044] border border-[#323d52] text-[#7dd3fc] text-[11px] font-medium cursor-pointer"
            >
              <Layers className="w-3 h-3" />
              V2
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            title="Retour à la timeline (Échap)"
            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#181c24] hover:bg-[#242a37] border border-[#2d3444] text-[#cfd5e0] text-[11px] cursor-pointer ml-1"
          >
            <X className="w-3.5 h-3.5" />
            Retour
          </button>
        </div>
      </div>

      {/* Main media viewport */}
      <div className="flex-1 min-h-0 flex items-center justify-center p-4 overflow-hidden bg-[#0a0c10]">
        {isImage && asset.url ? (
          <div
            className="relative max-w-full max-h-full rounded-md overflow-hidden border border-[#252b37] shadow-2xl flex items-center justify-center"
            style={{
              backgroundImage:
                'linear-gradient(45deg, #161a22 25%, transparent 25%), linear-gradient(-45deg, #161a22 25%, transparent 25%), linear-gradient(45deg, transparent 75%, #161a22 75%), linear-gradient(-45deg, transparent 75%, #161a22 75%)',
              backgroundSize: '18px 18px',
              backgroundPosition: '0 0, 0 9px, 9px -9px, -9px 0px',
              backgroundColor: '#101318',
            }}
          >
            <img
              src={asset.url}
              alt={asset.name}
              referrerPolicy="no-referrer"
              className="max-w-full max-h-[calc(100vh-380px)] object-contain block"
            />
          </div>
        ) : isVideo && asset.url ? (
          <video
            ref={videoRef}
            src={asset.url}
            playsInline
            onClick={togglePlay}
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration;
              if (Number.isFinite(d) && d > 0) setDuration(d);
            }}
            onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
            className="max-w-full max-h-full object-contain rounded-md border border-[#232833] bg-black shadow-2xl cursor-pointer"
          />
        ) : isAudio && asset.url ? (
          <div className="w-full max-w-[680px] rounded-lg bg-[#12161f] border border-[#252c38] p-5 space-y-4 shadow-xl">
            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-md bg-[#2f8b7d]/20 border border-[#54c4b6]/40 flex items-center justify-center shrink-0">
                <Music className="w-5 h-5 text-[#54c4b6]" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-[14px] font-medium text-[#eef0f4] truncate">{asset.name}</p>
                <p className="text-[11px] text-[#7f899d] font-mono tabular-nums">
                  {formatTimecode(currentTime)} / {formatTimecode(duration)}
                </p>
              </div>
            </div>
            <canvas
              ref={waveCanvasRef}
              onClick={handleWaveClick}
              title="Cliquer sur la forme d’onde pour avancer"
              className="w-full h-[150px] rounded bg-[#0c0f15] border border-[#1f2531] cursor-pointer block"
            />
            <audio
              ref={audioRef}
              src={asset.url}
              preload="auto"
              onLoadedMetadata={(e) => {
                const d = e.currentTarget.duration;
                if (Number.isFinite(d) && d > 0) setDuration(d);
              }}
              onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onEnded={() => setPlaying(false)}
            />
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3 text-center">
            {asset.thumbnails[0] ? (
              <img
                src={asset.thumbnails[0]}
                alt={asset.name}
                referrerPolicy="no-referrer"
                className="max-w-[480px] max-h-[270px] rounded-md border border-[#262c38] object-contain"
              />
            ) : null}
            <p className="text-[12px] text-[#8e98aa]">
              Ajoutez cet élément sur la timeline pour lire la scène complète.
            </p>
          </div>
        )}
      </div>

      {/* Bottom transport bar for playable media */}
      {isPlayable && (
        <div className="h-[52px] px-4 bg-[#101318] border-t border-[#232833] flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={togglePlay}
            aria-label={playing ? 'Pause' : 'Lecture'}
            className="w-8 h-8 rounded-full bg-[#e5a030] hover:bg-[#f0b144] text-[#111317] flex items-center justify-center shrink-0 cursor-pointer transition-colors"
          >
            {playing ? (
              <Pause className="w-4 h-4 fill-current" />
            ) : (
              <Play className="w-4 h-4 fill-current ml-0.5" />
            )}
          </button>

          <span className="text-[11px] font-mono text-[#eef0f4] tabular-nums shrink-0 w-[68px]">
            {formatTimecode(currentTime)}
          </span>

          <input
            type="range"
            min={0}
            max={Math.max(0.1, duration)}
            step={0.01}
            value={Math.min(currentTime, duration)}
            onChange={(e) => handleSeek(Number(e.target.value))}
            className="flex-1 studio-slider"
          />

          <span className="text-[11px] font-mono text-[#7f899d] tabular-nums shrink-0 w-[68px] text-right">
            {formatTimecode(duration)}
          </span>

          <button
            type="button"
            onClick={() => setLoop((v) => !v)}
            title="Lire en boucle"
            className={`p-1.5 rounded border cursor-pointer transition-colors ${
              loop
                ? 'bg-[#e5a030]/18 border-[#e5a030]/55 text-[#f2be63]'
                : 'bg-transparent border-transparent text-[#7f899d] hover:text-[#eef0f4]'
            }`}
          >
            <Repeat className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            title={muted ? 'Réactiver le son' : 'Couper le son'}
            className="p-1.5 rounded text-[#cfd5e0] hover:text-[#eef0f4] cursor-pointer"
          >
            {muted || volume === 0 ? (
              <VolumeX className="w-3.5 h-3.5 text-[#e08b8b]" />
            ) : (
              <Volume2 className="w-3.5 h-3.5" />
            )}
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.02}
            value={muted ? 0 : volume}
            onChange={(e) => {
              const v = Number(e.target.value);
              setVolume(v);
              if (v > 0 && muted) setMuted(false);
            }}
            className="w-[72px] studio-slider shrink-0 hidden sm:block"
          />
        </div>
      )}
    </div>
  );
}
