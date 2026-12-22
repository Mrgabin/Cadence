import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Download, FileCode2, Music, Video, X } from 'lucide-react';
import type {
  AspectRatioMode,
  AudioVisualizerMode,
  BatchExportProfile,
  ExportCodec,
  ExportQuality,
  MediaAsset,
  SilenceParams,
  TextOverlay,
  TimelineClip,
  TimelineMarker,
  TrackId,
  TrackState,
} from '../types/editor';
import {
  exportOverlaysToSrt,
  exportTimelineEdlJson,
  exportTimelineToWebM,
  formatChaptersYouTube,
  generateFfmpegCommand,
  getRecommendedBitrateMbps,
  getResolutionForAspect,
  isNativeMp4Supported,
  triggerFileDownload,
} from '../engine/exporter';
import { exportTimelineToMp3, exportTimelineToWav } from '../engine/audioExport';
import { exportTimelineToFcpXml } from '../engine/xmlExchange';
import { formatTimecode } from '../utils/time';

type ExportOutputFormat = 'mp4' | 'webm' | 'wav' | 'mp3';

interface ExportModalProps {
  open: boolean;
  onClose: () => void;
  clips: TimelineClip[];
  overlays: TextOverlay[];
  markers: TimelineMarker[];
  assets: Map<string, MediaAsset>;
  trackStates: Record<TrackId, TrackState>;
  visualizerMode: AudioVisualizerMode;
  aspectRatio: AspectRatioMode;
  silenceParams: SilenceParams;
  totalDuration: number;
  videoElements: Map<string, HTMLVideoElement>;
  imageElements: Map<string, HTMLImageElement>;
}

const DEFAULT_BATCH: BatchExportProfile[] = [
  { id: '4k120_16x9', label: 'Master 4K · 16:9 · 120 ips VP9', aspect: '16:9', quality: '2160p', fps: 120, codec: 'vp9', bitrateMbps: 54, enabled: false },
  { id: 'yt_1080p', label: 'YouTube 16:9 · 1080p · 60 ips VP9', aspect: '16:9', quality: '1080p', fps: 60, codec: 'vp9', bitrateMbps: 15, enabled: true },
  { id: 'shorts_9x16', label: 'Shorts / Reels 9:16 · 1080p · 60 ips VP9', aspect: '9:16', quality: '1080p', fps: 60, codec: 'vp9', bitrateMbps: 15, enabled: false },
  { id: 'feed_4x5', label: 'Feed Portrait 4:5 · 1080p · 30 ips VP9', aspect: '4:5', quality: '1080p', fps: 30, codec: 'vp9', bitrateMbps: 12, enabled: false },
];

export function ExportModal({
  open,
  onClose,
  clips,
  overlays,
  markers,
  assets,
  trackStates,
  visualizerMode,
  aspectRatio,
  silenceParams,
  totalDuration,
  videoElements,
  imageElements,
}: ExportModalProps) {
  const [outputFormat, setOutputFormat] = useState<ExportOutputFormat>('mp4');
  const [exportAspect, setExportAspect] = useState<AspectRatioMode>(aspectRatio);
  const [quality, setQuality] = useState<ExportQuality>('source');
  const [fps, setFps] = useState<number>(60);
  const [codec, setCodec] = useState<ExportCodec>('vp9');
  const [bitrateMbps, setBitrateMbps] = useState<number>(36);
  const [mp3Bitrate, setMp3Bitrate] = useState<number>(192);
  const [batch, setBatch] = useState<BatchExportProfile[]>(DEFAULT_BATCH);
  const [exporting, setExporting] = useState(false);
  const [exportLabel, setExportLabel] = useState('');
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const mp4NativeOk = useMemo(() => isNativeMp4Supported(), []);
  const isAudioOnly = outputFormat === 'wav' || outputFormat === 'mp3';

  useEffect(() => {
    if (open) {
      setExportAspect(aspectRatio);
      setNotice(null);
      setError(null);
    }
  }, [open, aspectRatio]);

  const primaryAsset = useMemo(() => {
    const vClip = clips.find((c) => c.track.startsWith('video'));
    return vClip ? assets.get(vClip.assetId) : undefined;
  }, [clips, assets]);

  const outDims = useMemo(
    () => getResolutionForAspect(exportAspect, quality, primaryAsset),
    [exportAspect, quality, primaryAsset]
  );

  const ffmpegCmd = useMemo(
    () =>
      generateFfmpegCommand(clips, assets, silenceParams, {
        aspect: exportAspect,
        quality,
        fps,
        codec,
        bitrateMbps,
      }),
    [clips, assets, silenceParams, exportAspect, quality, fps, codec, bitrateMbps]
  );

  const chaptersText = useMemo(
    () => formatChaptersYouTube(markers),
    [markers]
  );

  if (!open) return null;

  const handleQualityChange = (next: ExportQuality) => {
    setQuality(next);
    setBitrateMbps(getRecommendedBitrateMbps(next, fps));
  };

  const handleFpsChange = (next: number) => {
    setFps(next);
    setBitrateMbps(getRecommendedBitrateMbps(quality, next));
  };

  const startSingleExport = async () => {
    setError(null);
    setNotice(null);
    setExporting(true);
    setProgress(0);
    abortRef.current = new AbortController();
    try {
      if (outputFormat === 'wav') {
        setExportLabel('Mixage audio sans perte (WAV 48 kHz · 16-bit)');
        const wavBlob = await exportTimelineToWav(clips, assets, trackStates, (pct) =>
          setProgress(pct)
        );
        triggerFileDownload(wavBlob, 'cadence_audio.wav');
        setNotice('Export WAV terminé (audio seul, sans perte).');
      } else if (outputFormat === 'mp3') {
        setExportLabel(`Encodage audio MP3 (${mp3Bitrate} kbps)`);
        const mp3Blob = await exportTimelineToMp3(
          clips,
          assets,
          trackStates,
          mp3Bitrate,
          (pct) => setProgress(pct)
        );
        triggerFileDownload(mp3Blob, `cadence_audio_${mp3Bitrate}kbps.mp3`);
        setNotice(`Export MP3 terminé (${mp3Bitrate} kbps).`);
      } else {
        setExportLabel(
          `Rendu ${outputFormat.toUpperCase()} · ${exportAspect} · ${outDims.width}×${outDims.height} · ${fps} ips`
        );
        const blob = await exportTimelineToWebM({
          clips,
          assets,
          overlays,
          trackStates,
          aspect: exportAspect,
          quality,
          fps,
          codec,
          container: outputFormat,
          bitrateMbps,
          sourceAsset: primaryAsset,
          visualizerMode,
          videoElements,
          imageElements,
          onProgress: (pct) => setProgress(pct),
          signal: abortRef.current.signal,
        });
        const actualExt = blob.type.includes('mp4') ? 'mp4' : 'webm';
        triggerFileDownload(
          blob,
          `cadence_${exportAspect.replace(':', 'x')}_${outDims.width}x${outDims.height}_${fps}fps.${actualExt}`
        );
        if (outputFormat === 'mp4' && actualExt !== 'mp4') {
          setNotice(
            'H.264 n’est pas disponible pour ce format sur ce navigateur : fichier enregistré en .webm indexé (modifiable/avançable). Utilisez la commande FFmpeg ci-dessous pour un .mp4 H.264 exact.'
          );
        } else {
          setNotice(
            `Export .${actualExt} terminé (${outDims.width}×${outDims.height} · ${fps} ips · durée et barre de lecture indexées).`
          );
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export impossible.');
    } finally {
      setExporting(false);
      abortRef.current = null;
    }
  };

  const startBatchExport = async () => {
    const activeProfiles = batch.filter((b) => b.enabled);
    if (activeProfiles.length === 0) return;
    setError(null);
    setNotice(null);
    setExporting(true);
    abortRef.current = new AbortController();
    try {
      for (let i = 0; i < activeProfiles.length; i++) {
        const p = activeProfiles[i];
        setExportLabel(`Lot ${i + 1}/${activeProfiles.length} · ${p.label}`);
        setProgress(0);
        const blob = await exportTimelineToWebM({
          clips,
          assets,
          overlays,
          trackStates,
          aspect: p.aspect,
          quality: p.quality,
          fps: p.fps,
          codec: p.codec,
          container: 'webm',
          bitrateMbps: p.bitrateMbps,
          sourceAsset: primaryAsset,
          visualizerMode,
          videoElements,
          imageElements,
          onProgress: (pct) => setProgress(pct),
          signal: abortRef.current.signal,
        });
        triggerFileDownload(
          blob,
          `cadence_${p.id}_${p.aspect.replace(':', 'x')}_${p.fps}fps.webm`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Export par lots interrompu.');
    } finally {
      setExporting(false);
      abortRef.current = null;
    }
  };

  const copyText = async (text: string, key: string) => {
    await navigator.clipboard.writeText(text).catch(() => undefined);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1600);
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
      onClick={() => !exporting && onClose()}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[660px] rounded-md bg-[#141820] border border-[#2c3342] shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-3.5 flex items-center justify-between border-b border-[#232833]">
          <h2 className="font-display text-[16px] font-bold text-[#eef0f4]">
            Export vidéo, audio (WAV / MP3 / MP4) &amp; XML
          </h2>
          <button
            type="button"
            disabled={exporting}
            onClick={onClose}
            aria-label="Fermer"
            className="text-[#8e98aa] hover:text-[#eef0f4] cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5 max-h-[82vh] overflow-y-auto studio-scroll">
          {/* Output file format selector */}
          <div className="space-y-1.5">
            <span className="text-[12px] text-[#a3adc0]">Format de fichier</span>
            <div className="grid grid-cols-4 gap-2">
              {(
                [
                  { id: 'mp4', label: 'MP4', desc: 'Vidéo + son', icon: Video },
                  { id: 'webm', label: 'WebM', desc: 'Vidéo + son', icon: Video },
                  { id: 'wav', label: 'WAV', desc: 'Audio sans perte', icon: Music },
                  { id: 'mp3', label: 'MP3', desc: 'Audio léger', icon: Music },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = outputFormat === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={exporting}
                    onClick={() => setOutputFormat(item.id)}
                    className={`px-2.5 py-2 rounded-md border text-left cursor-pointer transition-colors disabled:opacity-40 ${
                      active
                        ? 'bg-[#e5a030]/14 border-[#e5a030] text-[#f2be63]'
                        : 'bg-[#1b202a] border-[#2e3646] hover:border-[#455066] text-[#dce0e8]'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-mono text-[12.5px] font-semibold">
                      <Icon className="w-3.5 h-3.5" />
                      .{item.label}
                    </div>
                    <div className="text-[10px] text-[#8e98aa] truncate mt-0.5">{item.desc}</div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#9aa4b6]">
            <div className="flex items-center gap-3">
              {!isAudioOnly ? (
                <span>
                  Sortie{' '}
                  <strong className="font-mono text-[#eef0f4] tabular-nums">
                    {outDims.width} × {outDims.height} px
                  </strong>
                </span>
              ) : (
                <span>
                  Piste audio{' '}
                  <strong className="font-mono text-[#eef0f4]">
                    {outputFormat === 'wav' ? '48 kHz · 16-bit PCM' : `44,1 kHz · ${mp3Bitrate} kbps`}
                  </strong>
                </span>
              )}
              <span>·</span>
              <span>
                Durée <strong className="font-mono text-[#eef0f4]">{formatTimecode(totalDuration)}</strong>
              </span>
              <span>·</span>
              <span>
                Plans <strong className="font-mono text-[#eef0f4]">{clips.length}</strong>
              </span>
            </div>
            {!isAudioOnly && quality === 'source' && (
              <span className="font-mono text-[11px] text-[#54c4b6]">
                Résolution source préservée
              </span>
            )}
          </div>

          {/* Audio-only MP3 bitrate or WAV info */}
          {isAudioOnly ? (
            <div className="p-3.5 rounded-md bg-[#181c24] border border-[#262c38] space-y-2.5">
              {outputFormat === 'mp3' ? (
                <div className="flex items-center justify-between gap-4">
                  <span className="text-[12px] text-[#cfd5e0]">Qualité audio MP3</span>
                  <div className="flex items-center gap-1.5">
                    {[128, 192, 320].map((kbps) => (
                      <button
                        key={kbps}
                        type="button"
                        disabled={exporting}
                        onClick={() => setMp3Bitrate(kbps)}
                        className={`px-2.5 py-1 rounded text-[11.5px] font-mono border cursor-pointer ${
                          mp3Bitrate === kbps
                            ? 'bg-[#e5a030]/18 border-[#e5a030] text-[#f2be63]'
                            : 'bg-[#12151b] border-[#2d3544] text-[#9aa4b6]'
                        }`}
                      >
                        {kbps} kbps
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <p className="text-[12px] text-[#cfd5e0]">
                  Mixage stéréo hors ligne (toutes pistes audio et vidéo actives, effets EQ, panoramique, fondus et ducking inclus) enregistré en WAV PCM 16-bit sans compression.
                </p>
              )}
            </div>
          ) : (
            <>
              {/* Aspect ratio selector */}
              <div className="space-y-1.5">
                <span className="text-[12px] text-[#a3adc0]">Format d’image (ratio)</span>
                <div className="grid grid-cols-4 gap-2">
                  {(
                    [
                      { id: '16:9', desc: 'Paysage / YouTube' },
                      { id: '9:16', desc: 'Vertical / Shorts' },
                      { id: '1:1', desc: 'Carré' },
                      { id: '4:5', desc: 'Portrait / Feed' },
                    ] as Array<{ id: AspectRatioMode; desc: string }>
                  ).map((item) => {
                    const active = exportAspect === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        disabled={exporting}
                        onClick={() => setExportAspect(item.id)}
                        className={`px-2.5 py-2 rounded-md border text-left cursor-pointer transition-colors disabled:opacity-40 ${
                          active
                            ? 'bg-[#e5a030]/14 border-[#e5a030] text-[#f2be63]'
                            : 'bg-[#1b202a] border-[#2e3646] hover:border-[#455066] text-[#dce0e8]'
                        }`}
                      >
                        <div className="font-mono text-[12.5px] font-semibold">{item.id}</div>
                        <div className="text-[10px] text-[#8e98aa] truncate">{item.desc}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <label className="space-y-1 text-[12px] text-[#a3adc0]">
                  <span>Résolution</span>
                  <select
                    value={quality}
                    disabled={exporting}
                    onChange={(e) => handleQualityChange(e.target.value as ExportQuality)}
                    className="w-full rounded-md bg-[#1b202a] border border-[#2e3646] px-2.5 py-2 text-[#eef0f4]"
                  >
                    <option value="source">
                      Source native {primaryAsset?.width ? `(${primaryAsset.width}×${primaryAsset.height})` : '(sans perte)'}
                    </option>
                    <option value="2160p">4K UHD (2160p)</option>
                    <option value="1440p">2K QHD (1440p)</option>
                    <option value="1080p">Full HD (1080p)</option>
                    <option value="720p">HD (720p)</option>
                  </select>
                </label>
                <label className="space-y-1 text-[12px] text-[#a3adc0]">
                  <span>Cadence</span>
                  <select
                    value={fps}
                    disabled={exporting}
                    onChange={(e) => handleFpsChange(Number(e.target.value))}
                    className="w-full rounded-md bg-[#1b202a] border border-[#2e3646] px-2.5 py-2 text-[#eef0f4]"
                  >
                    <option value={24}>24 ips</option>
                    <option value={30}>30 ips</option>
                    <option value={60}>60 ips</option>
                    <option value={120}>120 ips</option>
                  </select>
                </label>
                <label className="space-y-1 text-[12px] text-[#a3adc0]">
                  <span>Codec</span>
                  <select
                    value={outputFormat === 'mp4' ? 'h264' : codec}
                    disabled={exporting || outputFormat === 'mp4'}
                    onChange={(e) => setCodec(e.target.value as ExportCodec)}
                    className="w-full rounded-md bg-[#1b202a] border border-[#2e3646] px-2.5 py-2 text-[#eef0f4] disabled:opacity-65"
                  >
                    {outputFormat === 'mp4' ? (
                      <option value="h264">H.264 / AAC</option>
                    ) : (
                      <>
                        <option value="vp9">VP9 (qualité)</option>
                        <option value="av1">AV1 (si supporté)</option>
                        <option value="vp8">VP8 (compatible)</option>
                      </>
                    )}
                  </select>
                </label>
              </div>

              <div className="space-y-1">
                <div className="flex justify-between text-[12px]">
                  <span className="text-[#a3adc0]">Débit vidéo cible</span>
                  <span className="font-mono text-[#eef0f4] tabular-nums">{bitrateMbps} Mbps</span>
                </div>
                <input
                  type="range"
                  min={4}
                  max={60}
                  step={2}
                  disabled={exporting}
                  value={bitrateMbps}
                  onChange={(e) => setBitrateMbps(Number(e.target.value))}
                  className="w-full studio-slider"
                />
                {outputFormat === 'mp4' && !mp4NativeOk && (
                  <p className="text-[11px] text-[#f2be63]">
                    Encodage MP4 natif absent sur ce navigateur : l’export basculera en WebM (copiez la commande FFmpeg ci-dessous pour un MP4 H.264 exact).
                  </p>
                )}
                <p className="text-[11px] text-[#808a9e]">
                  Rendu hors ligne image par image (sans perte de cadence ni flux direct) : durée totale et curseur de lecture garantis dans tous les lecteurs.
                </p>
              </div>
            </>
          )}

          {exporting && (
            <div className="space-y-1.5">
              <div className="flex justify-between text-[12px] text-[#cfd5e0]">
                <span>{exportLabel}</span>
                <span className="font-mono">{progress}%</span>
              </div>
              <div className="h-2 rounded bg-[#232936] overflow-hidden">
                <div
                  className="h-full bg-[#e5a030] transition-all duration-150"
                  style={{ width: `${progress}%` }}
                />
              </div>
              {!isAudioOnly && (
                <button
                  type="button"
                  onClick={() => abortRef.current?.abort()}
                  className="text-[11.5px] text-[#e06c6c] hover:underline cursor-pointer"
                >
                  Annuler l’export
                </button>
              )}
            </div>
          )}

          {error && <p className="text-[12.5px] text-[#e06c6c]">{error}</p>}
          {notice && <p className="text-[12px] text-[#7de0d2]">{notice}</p>}

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={exporting || clips.length === 0}
              onClick={startSingleExport}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#e5a030] hover:bg-[#f0b144] text-[#111317] text-[12.5px] font-semibold cursor-pointer disabled:opacity-40"
            >
              <Download className="w-4 h-4" />
              Exporter (.{outputFormat})
            </button>

            <button
              type="button"
              disabled={clips.length === 0}
              onClick={() => {
                const xml = exportTimelineToFcpXml(clips, assets, fps);
                triggerFileDownload(
                  new Blob([xml], { type: 'application/xml' }),
                  'cadence_timeline_fcp7.xml'
                );
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-md bg-[#1d222c] hover:bg-[#272e3b] border border-[#313a4b] text-[12px] text-[#dce0e8] cursor-pointer disabled:opacity-40"
            >
              <FileCode2 className="w-3.5 h-3.5" />
              Export FCP7 XML
            </button>

            <button
              type="button"
              disabled={clips.length === 0}
              onClick={() => {
                const json = exportTimelineEdlJson(clips, overlays, markers, assets);
                triggerFileDownload(
                  new Blob([json], { type: 'application/json' }),
                  'cadence_timeline.json'
                );
              }}
              className="px-3 py-2 rounded-md bg-[#1d222c] hover:bg-[#272e3b] border border-[#313a4b] text-[12px] text-[#dce0e8] cursor-pointer disabled:opacity-40"
            >
              EDL (.json)
            </button>

            <button
              type="button"
              disabled={overlays.length === 0}
              onClick={() => {
                const srt = exportOverlaysToSrt(overlays);
                triggerFileDownload(
                  new Blob([srt], { type: 'text/plain;charset=utf-8' }),
                  'cadence_soustitres.srt'
                );
              }}
              className="px-3 py-2 rounded-md bg-[#1d222c] hover:bg-[#272e3b] border border-[#313a4b] text-[12px] text-[#dce0e8] cursor-pointer disabled:opacity-40"
            >
              Sous-titres (.srt)
            </button>
          </div>

          {/* Batch Export */}
          <div className="pt-4 border-t border-[#232833] space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[12.5px] font-medium text-[#cfd5e0]">
                Export par lots (multi-formats)
              </span>
              <button
                type="button"
                disabled={exporting || clips.length === 0 || !batch.some((b) => b.enabled)}
                onClick={startBatchExport}
                className="text-[12px] text-[#e5a030] hover:underline cursor-pointer disabled:opacity-40"
              >
                Lancer le lot
              </button>
            </div>
            <div className="space-y-1.5">
              {batch.map((p) => (
                <label
                  key={p.id}
                  className="flex items-center justify-between px-3 py-2 rounded bg-[#181c24] border border-[#252b37] text-[12px] text-[#dce0e8] cursor-pointer"
                >
                  <span>{p.label}</span>
                  <input
                    type="checkbox"
                    disabled={exporting}
                    checked={p.enabled}
                    onChange={(e) =>
                      setBatch((prev) =>
                        prev.map((item) =>
                          item.id === p.id ? { ...item, enabled: e.target.checked } : item
                        )
                      )
                    }
                    className="accent-[#e5a030]"
                  />
                </label>
              ))}
            </div>
          </div>

          {/* Chapters from timeline markers */}
          <div className="pt-4 border-t border-[#232833] space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-medium text-[#cfd5e0]">
                Chapitres vidéo (issus des marqueurs · touche M)
              </span>
              <button
                type="button"
                onClick={() => copyText(chaptersText, 'chap')}
                className="inline-flex items-center gap-1 text-[11.5px] text-[#e5a030] hover:underline cursor-pointer"
              >
                {copiedKey === 'chap' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedKey === 'chap' ? 'Copié' : 'Copier'}
              </button>
            </div>
            <pre className="rounded-md bg-[#0c0e12] border border-[#232833] p-2.5 text-[11px] font-mono text-[#9aa4b6] whitespace-pre-wrap">
              {chaptersText}
            </pre>
          </div>

          {/* FFmpeg command */}
          <div className="pt-4 border-t border-[#232833] space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-medium text-[#cfd5e0]">
                Commande FFmpeg MP4 sans perte ({outDims.width}×{outDims.height} · {fps} ips)
              </span>
              <button
                type="button"
                onClick={() => copyText(ffmpegCmd, 'ffmpeg')}
                className="inline-flex items-center gap-1 text-[11.5px] text-[#e5a030] hover:underline cursor-pointer"
              >
                {copiedKey === 'ffmpeg' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedKey === 'ffmpeg' ? 'Copié' : 'Copier'}
              </button>
            </div>
            <pre className="rounded-md bg-[#0c0e12] border border-[#232833] p-3 text-[10.5px] font-mono text-[#9aa4b6] overflow-x-auto whitespace-pre-wrap break-all max-h-[140px] studio-scroll">
              {ffmpegCmd}
            </pre>
          </div>
        </div>
      </div>
    </div>
  );
}
