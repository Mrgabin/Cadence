import { Muxer as Mp4Muxer, ArrayBufferTarget as Mp4Target } from 'mp4-muxer';
import { Muxer as WebmMuxer, ArrayBufferTarget as WebmTarget } from 'webm-muxer';
import type {
  AspectRatioMode,
  AudioVisualizerMode,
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
import { clipDuration, formatShortTime } from '../utils/time';
import { renderTimelineAudioMix } from './audioExport';
import { TimelineAudioEngine } from './audioPlayback';
import { renderTimelineFrame } from './renderer';
import { exportCuesToSrt } from './transcriptEngine';

function toEven(value: number): number {
  const rounded = Math.round(value);
  return Math.max(2, rounded % 2 === 0 ? rounded : rounded + 1);
}

export function getResolutionForAspect(
  aspect: AspectRatioMode,
  quality: ExportQuality = '1080p',
  sourceAsset?: MediaAsset
): { width: number; height: number } {
  if (quality === 'source' && sourceAsset && sourceAsset.width > 0 && sourceAsset.height > 0) {
    const sw = sourceAsset.width;
    const sh = sourceAsset.height;
    const maxEdge = Math.max(sw, sh);
    const minEdge = Math.min(sw, sh);
    if (aspect === '9:16') {
      const h = Math.max(maxEdge, toEven((minEdge * 16) / 9));
      const w = toEven((h * 9) / 16);
      return { width: w, height: toEven(h) };
    }
    if (aspect === '1:1') {
      const s = toEven(maxEdge === sw ? sh : maxEdge);
      return { width: s, height: s };
    }
    if (aspect === '4:5') {
      const h = toEven(Math.max(sh, Math.round((sw * 5) / 4)));
      return { width: toEven((h * 4) / 5), height: h };
    }
    // 16:9 preserving full native resolution without downscaling
    if (Math.abs(sw / sh - 16 / 9) < 0.04) {
      return { width: toEven(sw), height: toEven(sh) };
    }
    const w = Math.max(sw, toEven((sh * 16) / 9));
    return { width: toEven(w), height: toEven((w * 9) / 16) };
  }

  const shortEdge =
    quality === '2160p' || quality === 'source'
      ? 2160
      : quality === '1440p'
        ? 1440
        : quality === '1080p'
          ? 1080
          : 720;

  if (aspect === '9:16') {
    return { width: toEven(shortEdge), height: toEven((shortEdge * 16) / 9) };
  }
  if (aspect === '1:1') {
    return { width: toEven(shortEdge), height: toEven(shortEdge) };
  }
  if (aspect === '4:5') {
    return { width: toEven((shortEdge * 4) / 5), height: toEven(shortEdge) };
  }
  return { width: toEven((shortEdge * 16) / 9), height: toEven(shortEdge) };
}

export function getRecommendedBitrateMbps(quality: ExportQuality, fps: number): number {
  const fpsFactor = fps >= 120 ? 1.5 : fps >= 60 ? 1.25 : 1;
  const base =
    quality === '2160p' || quality === 'source'
      ? 36
      : quality === '1440p'
        ? 20
        : quality === '1080p'
          ? 12
          : 5;
  return Math.min(60, Math.round(base * fpsFactor));
}

function getMimeCandidates(
  codec: ExportCodec,
  container: 'webm' | 'mp4' = 'webm',
  isHighSpec = false
): string[] {
  if (container === 'mp4') {
    if (isHighSpec) {
      return [
        'video/mp4;codecs=avc1.64003E,mp4a.40.2',
        'video/mp4;codecs=avc1.64003C,mp4a.40.2',
        'video/mp4;codecs=avc1.640034,mp4a.40.2',
        'video/mp4;codecs=avc1.640033,mp4a.40.2',
        'video/mp4;codecs=avc1,mp4a.40.2',
        'video/mp4',
      ];
    }
    return [
      'video/mp4;codecs=avc1.640033,mp4a.40.2',
      'video/mp4;codecs=avc1.640028,mp4a.40.2',
      'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
      'video/mp4;codecs=avc1,mp4a.40.2',
      'video/mp4',
    ];
  }
  if (codec === 'av1') {
    return [
      'video/webm;codecs=av01.0.12M.08,opus',
      'video/webm;codecs=av01.0.08M.08,opus',
      'video/webm;codecs=av01,opus',
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
    ];
  }
  if (codec === 'vp8') {
    return ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm'];
  }
  return [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp09.00.51.08,opus',
    'video/webm;codecs=vp09.00.10.08,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
}

export function isWebCodecsSupported(): boolean {
  return (
    typeof VideoEncoder !== 'undefined' &&
    typeof VideoFrame !== 'undefined'
  );
}

export function isNativeMp4Supported(): boolean {
  if (isWebCodecsSupported()) return true;
  if (typeof MediaRecorder === 'undefined') return false;
  return getMimeCandidates('vp9', 'mp4').some((m) => MediaRecorder.isTypeSupported(m));
}

function waitForVideoSeek(
  video: HTMLVideoElement,
  targetTime: number,
  timeoutMs = 1500,
  tolerance = 0.012
): Promise<void> {
  return new Promise((resolve) => {
    const safeMax =
      Number.isFinite(video.duration) && video.duration > 0
        ? Math.max(0, video.duration - 0.008)
        : targetTime;
    const safeTime = Math.max(0, Math.min(safeMax, targetTime));
    if (video.readyState >= 2 && Math.abs(video.currentTime - safeTime) <= tolerance && !video.seeking) {
      resolve();
      return;
    }
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      video.removeEventListener('seeked', done);
      video.removeEventListener('canplay', done);
      video.removeEventListener('error', done);
      window.clearTimeout(timer);
      resolve();
    };
    const timer = window.setTimeout(done, timeoutMs);
    video.addEventListener('seeked', done, { once: true });
    video.addEventListener('canplay', done, { once: true });
    video.addEventListener('error', done, { once: true });
    try {
      if (Math.abs(video.currentTime - safeTime) > 0.0005 || !video.seeking) {
        video.currentTime = safeTime;
      }
    } catch {
      done();
    }
  });
}

function createExportVideoElement(url: string): Promise<HTMLVideoElement> {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.src = url;
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      v.removeEventListener('loadeddata', done);
      v.removeEventListener('canplay', done);
      v.removeEventListener('error', done);
      window.clearTimeout(timer);
      resolve(v);
    };
    const timer = window.setTimeout(done, 4000);
    v.addEventListener('loadeddata', done, { once: true });
    v.addEventListener('canplay', done, { once: true });
    v.addEventListener('error', done, { once: true });
    v.load();
  });
}

interface SupportedVideoConfig {
  container: 'mp4' | 'webm';
  config: VideoEncoderConfig;
  webmCodec?: 'V_VP9' | 'V_VP8' | 'V_AV1';
}

async function selectWebCodecsVideoConfig(
  container: 'mp4' | 'webm',
  codec: ExportCodec,
  width: number,
  height: number,
  fps: number,
  bitrateBps: number
): Promise<SupportedVideoConfig | null> {
  if (!isWebCodecsSupported()) return null;

  const h264Candidates = [
    'avc1.64003E', // High L6.2 (4K120)
    'avc1.64003C', // High L6.0 (4K60+)
    'avc1.640034', // High L5.2 (4K60)
    'avc1.640033', // High L5.1 (4K30 / 1080p120)
    'avc1.640032', // High L5.0
    'avc1.64002A', // High L4.2 (1080p60)
    'avc1.640029', // High L4.1
    'avc1.640028', // High L4.0
    'avc1.4D002A', // Main L4.2
    'avc1.42E028', // Constrained Baseline L4.0
    'avc1.42E01F', // Constrained Baseline L3.1
    'avc1.42001F',
  ];

  const webmCandidates: Array<{ codec: string; muxCodec: 'V_VP9' | 'V_VP8' | 'V_AV1' }> =
    codec === 'av1'
      ? [
          { codec: 'av01.0.12M.08', muxCodec: 'V_AV1' },
          { codec: 'av01.0.09M.08', muxCodec: 'V_AV1' },
          { codec: 'av01.0.08M.08', muxCodec: 'V_AV1' },
          { codec: 'av01.0.05M.08', muxCodec: 'V_AV1' },
          { codec: 'vp09.00.51.08', muxCodec: 'V_VP9' },
          { codec: 'vp09.00.41.08', muxCodec: 'V_VP9' },
          { codec: 'vp09.00.10.08', muxCodec: 'V_VP9' },
          { codec: 'vp8', muxCodec: 'V_VP8' },
        ]
      : codec === 'vp8'
        ? [
            { codec: 'vp8', muxCodec: 'V_VP8' },
            { codec: 'vp09.00.41.08', muxCodec: 'V_VP9' },
            { codec: 'vp09.00.10.08', muxCodec: 'V_VP9' },
          ]
        : [
            { codec: 'vp09.00.51.08', muxCodec: 'V_VP9' },
            { codec: 'vp09.00.41.08', muxCodec: 'V_VP9' },
            { codec: 'vp09.00.31.08', muxCodec: 'V_VP9' },
            { codec: 'vp09.00.10.08', muxCodec: 'V_VP9' },
            { codec: 'vp8', muxCodec: 'V_VP8' },
          ];

  const hwModes: HardwareAcceleration[] = ['prefer-hardware', 'no-preference', 'prefer-software'];

  const tryH264 = async (): Promise<SupportedVideoConfig | null> => {
    for (const hw of hwModes) {
      for (const avcCodec of h264Candidates) {
        const cfg: VideoEncoderConfig = {
          codec: avcCodec,
          width,
          height,
          bitrate: bitrateBps,
          framerate: fps,
          hardwareAcceleration: hw,
          bitrateMode: 'variable',
          latencyMode: 'quality',
          avc: { format: 'avc' },
        };
        try {
          const support = await VideoEncoder.isConfigSupported(cfg);
          if (support.supported && support.config) {
            return { container: 'mp4', config: { ...support.config, avc: { format: 'avc' } } };
          }
        } catch {
          // try next candidate
        }
      }
    }
    return null;
  };

  const tryWebm = async (): Promise<SupportedVideoConfig | null> => {
    for (const hw of hwModes) {
      for (const item of webmCandidates) {
        const cfg: VideoEncoderConfig = {
          codec: item.codec,
          width,
          height,
          bitrate: bitrateBps,
          framerate: fps,
          hardwareAcceleration: hw,
          latencyMode: 'quality',
        };
        try {
          const support = await VideoEncoder.isConfigSupported(cfg);
          if (support.supported && support.config) {
            return { container: 'webm', config: support.config, webmCodec: item.muxCodec };
          }
        } catch {
          // try next candidate
        }
      }
    }
    return null;
  };

  if (container === 'mp4') {
    return (await tryH264()) ?? (await tryWebm());
  }
  return await tryWebm();
}

async function selectWebCodecsAudioConfig(
  container: 'mp4' | 'webm',
  sampleRate: number,
  numberOfChannels: number
): Promise<AudioEncoderConfig | null> {
  if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') {
    return null;
  }
  const candidates: AudioEncoderConfig[] =
    container === 'mp4'
      ? [
          { codec: 'mp4a.40.2', sampleRate, numberOfChannels, bitrate: 192_000 },
          { codec: 'mp4a.40.2', sampleRate, numberOfChannels, bitrate: 128_000 },
        ]
      : [
          { codec: 'opus', sampleRate, numberOfChannels, bitrate: 192_000 },
          { codec: 'opus', sampleRate, numberOfChannels, bitrate: 128_000 },
        ];
  for (const cfg of candidates) {
    try {
      const support = await AudioEncoder.isConfigSupported(cfg);
      if (support.supported && support.config) {
        return support.config;
      }
    } catch {
      // try next
    }
  }
  return null;
}

function waitForEncoderQueue(
  encoder: { encodeQueueSize: number; addEventListener?: (t: string, fn: () => void, opts?: { once?: boolean }) => void; flush: () => Promise<void> },
  maxQueue: number
): Promise<void> {
  if (encoder.encodeQueueSize <= maxQueue) return Promise.resolve();
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    if (typeof encoder.addEventListener === 'function') {
      encoder.addEventListener('dequeue', finish, { once: true });
      window.setTimeout(() => {
        if (!settled) {
          encoder.flush().then(finish).catch(reject);
        }
      }, 2500);
    } else {
      encoder.flush().then(finish).catch(reject);
    }
  });
}

function sampleVisualizerFromBuffer(
  buffer: AudioBuffer | null,
  timeSec: number,
  mode: AudioVisualizerMode | undefined
): { spectrum?: Uint8Array; waveform?: Float32Array } {
  if (!buffer || !mode || mode === 'none') return {};
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
  const center = Math.floor(timeSec * buffer.sampleRate);
  const waveform = new Float32Array(64);
  const spectrum = new Uint8Array(32);

  for (let i = 0; i < 64; i++) {
    const idx = Math.max(0, Math.min(ch0.length - 1, center + (i - 32) * 16));
    const sample = 0.5 * (ch0[idx] + ch1[idx]);
    waveform[i] = Math.max(-1, Math.min(1, sample));
  }

  for (let b = 0; b < 32; b++) {
    let energy = 0;
    const span = 64;
    const start = center + b * 24 - 384;
    for (let k = 0; k < span; k += 4) {
      const idx = Math.max(0, Math.min(ch0.length - 1, start + k));
      const s = 0.5 * (ch0[idx] + ch1[idx]);
      energy += s * s;
    }
    const rms = Math.sqrt(energy / (span / 4));
    const scaled = Math.min(255, Math.round(rms * 520 * (1 - b / 48)));
    spectrum[b] = scaled;
  }

  return { spectrum, waveform };
}

async function exportWithWebCodecs(params: {
  clips: TimelineClip[];
  assets: Map<string, MediaAsset>;
  overlays: TextOverlay[];
  trackStates: Record<TrackId, TrackState>;
  aspect: AspectRatioMode;
  quality: ExportQuality;
  fps: number;
  codec: ExportCodec;
  container: 'webm' | 'mp4';
  bitrateMbps: number;
  width: number;
  height: number;
  totalDuration: number;
  visualizerMode?: AudioVisualizerMode;
  videoElements: Map<string, HTMLVideoElement>;
  imageElements: Map<string, HTMLImageElement>;
  onProgress: (pct: number, currentTime: number) => void;
  signal?: AbortSignal;
}): Promise<Blob | null> {
  const {
    clips,
    assets,
    overlays,
    trackStates,
    fps,
    codec,
    container,
    bitrateMbps,
    width,
    height,
    totalDuration,
    visualizerMode,
    videoElements,
    imageElements,
    onProgress,
    signal,
  } = params;

  const targetBitrateBps = Math.min(60_000_000, Math.max(2, bitrateMbps) * 1_000_000);
  const selectedVideo = await selectWebCodecsVideoConfig(
    container,
    codec,
    width,
    height,
    fps,
    targetBitrateBps
  );
  if (!selectedVideo) return null;

  const actualContainer = selectedVideo.container;
  const hasAudioClips = clips.some((c) => {
    const a = assets.get(c.assetId);
    return Boolean(a?.audioBuffer) && !c.audio.muted && !trackStates[c.track]?.muted;
  });

  // Mix timeline audio offline first so video frames + audio share exact 0..totalDuration clock
  let audioBuffer: AudioBuffer | null = null;
  let audioConfig: AudioEncoderConfig | null = null;
  if (hasAudioClips) {
    audioConfig = await selectWebCodecsAudioConfig(actualContainer, 48000, 2);
    if (audioConfig) {
      onProgress(2, 0);
      try {
        audioBuffer = await renderTimelineAudioMix(
          clips,
          assets,
          trackStates,
          48000,
          (p) => onProgress(Math.round((p / 100) * 8), 0)
        );
      } catch {
        audioBuffer = null;
        audioConfig = null;
      }
    }
  }

  if (signal?.aborted) throw new Error('Export annulé.');

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas indisponible pour l’export.');

  // Dedicated paused export video elements for exact offline frame decoding
  const videoClips = clips.filter((c) => c.track.startsWith('video'));
  const perClipVideos = new Map<string, HTMLVideoElement>();
  const assetFallbackVideos = new Map<string, HTMLVideoElement>();
  const activeExportVideos = new Map<string, HTMLVideoElement>();
  const createdElements: HTMLVideoElement[] = [];

  const cleanupMedia = () => {
    createdElements.forEach((el) => {
      el.pause();
      el.removeAttribute('src');
      el.load();
    });
  };

  let videoEncoder: VideoEncoder | null = null;
  let audioEncoder: AudioEncoder | null = null;

  try {
    if (videoClips.length <= 16) {
      await Promise.all(
        videoClips.map(async (clip) => {
          const asset = assets.get(clip.assetId);
          if (!asset || asset.kind !== 'video' || !asset.url) return;
          const el = await createExportVideoElement(asset.url);
          createdElements.push(el);
          const initPos = clip.reversed ? clip.sourceEnd : clip.sourceStart;
          await waitForVideoSeek(el, initPos, 2000, 0.01);
          perClipVideos.set(clip.id, el);
          if (!assetFallbackVideos.has(asset.id)) assetFallbackVideos.set(asset.id, el);
        })
      );
    } else {
      const uniqueIds = Array.from(new Set(videoClips.map((c) => c.assetId)));
      await Promise.all(
        uniqueIds.map(async (aid) => {
          const asset = assets.get(aid);
          if (!asset || asset.kind !== 'video' || !asset.url) return;
          const el = await createExportVideoElement(asset.url);
          createdElements.push(el);
          const firstClip = videoClips.find((c) => c.assetId === aid);
          if (firstClip) {
            await waitForVideoSeek(
              el,
              firstClip.reversed ? firstClip.sourceEnd : firstClip.sourceStart,
              2000,
              0.01
            );
          }
          assetFallbackVideos.set(aid, el);
        })
      );
    }

    if (signal?.aborted) throw new Error('Export annulé.');

    let fatalError: Error | null = null;

    let mp4Target: Mp4Target | null = null;
    let mp4Muxer: Mp4Muxer<Mp4Target> | null = null;
    let webmTarget: WebmTarget | null = null;
    let webmMuxer: WebmMuxer<WebmTarget> | null = null;

    if (actualContainer === 'mp4') {
      mp4Target = new Mp4Target();
      mp4Muxer = new Mp4Muxer({
        target: mp4Target,
        video: { codec: 'avc', width, height },
        audio:
          audioBuffer && audioConfig
            ? {
                codec: 'aac',
                numberOfChannels: audioConfig.numberOfChannels,
                sampleRate: audioConfig.sampleRate,
              }
            : undefined,
        fastStart: 'in-memory',
        firstTimestampBehavior: 'offset',
      });
    } else {
      webmTarget = new WebmTarget();
      webmMuxer = new WebmMuxer({
        target: webmTarget,
        video: {
          codec: selectedVideo.webmCodec ?? 'V_VP9',
          width,
          height,
          frameRate: fps,
        },
        audio:
          audioBuffer && audioConfig
            ? {
                codec: 'A_OPUS',
                numberOfChannels: audioConfig.numberOfChannels,
                sampleRate: audioConfig.sampleRate,
              }
            : undefined,
        firstTimestampBehavior: 'offset',
      });
    }

    videoEncoder = new VideoEncoder({
      output: (chunk, meta) => {
        try {
          if (mp4Muxer) mp4Muxer.addVideoChunk(chunk, meta);
          else if (webmMuxer) webmMuxer.addVideoChunk(chunk, meta);
        } catch (err) {
          fatalError = err instanceof Error ? err : new Error('Erreur de muxage vidéo.');
        }
      },
      error: (err) => {
        fatalError = err instanceof Error ? err : new Error('Erreur d’encodage vidéo.');
      },
    });
    videoEncoder.configure(selectedVideo.config);

    if (audioBuffer && audioConfig) {
      audioEncoder = new AudioEncoder({
        output: (chunk, meta) => {
          try {
            if (mp4Muxer) mp4Muxer.addAudioChunk(chunk, meta);
            else if (webmMuxer) webmMuxer.addAudioChunk(chunk, meta);
          } catch (err) {
            fatalError = err instanceof Error ? err : new Error('Erreur de muxage audio.');
          }
        },
        error: (err) => {
          fatalError = err instanceof Error ? err : new Error('Erreur d’encodage audio.');
        },
      });
      audioEncoder.configure(audioConfig);
    }

    const totalFrames = Math.max(1, Math.round(totalDuration * fps));
    const keyframeInterval = Math.max(15, Math.min(fps * 2, 120));
    const seekTolerance = Math.min(0.018, Math.max(0.004, 0.48 / fps));
    let lastYieldWall = performance.now();

    let audioOffset = 0;
    const audioChunkSize = 4096;
    const drainAudioUpTo = async (targetTimeSec: number) => {
      if (!audioBuffer || !audioEncoder) return;
      const sampleRate = audioBuffer.sampleRate;
      const channels = Math.min(2, audioBuffer.numberOfChannels);
      const targetSample = Math.min(audioBuffer.length, Math.ceil(targetTimeSec * sampleRate));
      const ch0 = audioBuffer.getChannelData(0);
      const ch1 = channels > 1 ? audioBuffer.getChannelData(1) : ch0;

      while (audioOffset < targetSample) {
        if (signal?.aborted) throw new Error('Export annulé.');
        if (fatalError) throw fatalError;
        const frameCount = Math.min(audioChunkSize, audioBuffer.length - audioOffset);
        const planar = new Float32Array(frameCount * channels);
        planar.set(ch0.subarray(audioOffset, audioOffset + frameCount), 0);
        if (channels > 1) {
          planar.set(ch1.subarray(audioOffset, audioOffset + frameCount), frameCount);
        }
        const audioData = new AudioData({
          format: 'f32-planar',
          sampleRate,
          numberOfFrames: frameCount,
          numberOfChannels: channels,
          timestamp: Math.round((audioOffset * 1_000_000) / sampleRate),
          data: planar,
        });
        audioEncoder.encode(audioData);
        audioData.close();
        audioOffset += frameCount;
        if (audioEncoder.encodeQueueSize > 12) {
          await waitForEncoderQueue(audioEncoder, 6);
        }
      }
    };

    for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
      if (signal?.aborted) throw new Error('Export annulé.');
      if (fatalError) throw fatalError;

      const t = Math.min(totalDuration - 0.0001, frameIdx / fps);
      const timestampUs = Math.round((frameIdx * 1_000_000) / fps);
      const durationUs = Math.max(
        1,
        Math.round(((frameIdx + 1) * 1_000_000) / fps) - timestampUs
      );

      activeExportVideos.clear();
      const activeNow = videoClips.filter(
        (c) =>
          t >= c.startTime &&
          t < c.startTime + clipDuration(c.sourceStart, c.sourceEnd, c.speed)
      );

      // Seek every active video clip precisely to its source frame before drawing
      for (const clip of activeNow) {
        const asset = assets.get(clip.assetId);
        if (!asset || asset.kind !== 'video') continue;
        const el =
          perClipVideos.get(clip.id) ??
          assetFallbackVideos.get(clip.assetId) ??
          videoElements.get(clip.assetId);
        if (!el) continue;
        if (!el.paused) el.pause();
        activeExportVideos.set(clip.assetId, el);
        const local = t - clip.startTime;
        const target = clip.reversed
          ? Math.max(0, clip.sourceEnd - local * clip.speed)
          : Math.max(0, clip.sourceStart + local * clip.speed);
        await waitForVideoSeek(el, target, 1200, seekTolerance);
      }

      const viz = sampleVisualizerFromBuffer(audioBuffer, t, visualizerMode);

      renderTimelineFrame(ctx, {
        time: t,
        width,
        height,
        clips,
        assets,
        overlays,
        trackStates,
        videoElements: activeExportVideos.size > 0 ? activeExportVideos : videoElements,
        imageElements,
        visualizerMode,
        spectrumData: viz.spectrum,
        waveformData: viz.waveform,
      });

      const frame = new VideoFrame(canvas, {
        timestamp: timestampUs,
        duration: durationUs,
      });
      videoEncoder.encode(frame, { keyFrame: frameIdx % keyframeInterval === 0 });
      frame.close();

      await drainAudioUpTo(t + 1 / fps);

      if (videoEncoder.encodeQueueSize > 4) {
        await waitForEncoderQueue(videoEncoder, 2);
      }

      const now = performance.now();
      if (now - lastYieldWall > 32) {
        const basePct = hasAudioClips && audioBuffer ? 8 : 0;
        const spanPct = hasAudioClips && audioBuffer ? 88 : 96;
        onProgress(
          Math.min(96, Math.round(basePct + ((frameIdx + 1) / totalFrames) * spanPct)),
          t
        );
        await new Promise((r) => window.setTimeout(r, 0));
        lastYieldWall = performance.now();
      }
    }

    if (fatalError) throw fatalError;
    if (audioBuffer && audioEncoder) {
      await drainAudioUpTo(totalDuration + 1);
      if (fatalError) throw fatalError;
      await audioEncoder.flush();
      audioEncoder.close();
      audioEncoder = null;
    }
    await videoEncoder.flush();
    videoEncoder.close();
    videoEncoder = null;

    if (mp4Muxer && mp4Target) {
      mp4Muxer.finalize();
      onProgress(100, totalDuration);
      return new Blob([mp4Target.buffer], { type: 'video/mp4' });
    }
    if (webmMuxer && webmTarget) {
      webmMuxer.finalize();
      onProgress(100, totalDuration);
      return new Blob([webmTarget.buffer], { type: 'video/webm' });
    }
    return null;
  } finally {
    if (videoEncoder && videoEncoder.state !== 'closed') {
      try {
        videoEncoder.close();
      } catch {
        // ignore
      }
    }
    if (audioEncoder && audioEncoder.state !== 'closed') {
      try {
        audioEncoder.close();
      } catch {
        // ignore
      }
    }
    cleanupMedia();
  }
}

async function exportWithMediaRecorderFallback(params: {
  clips: TimelineClip[];
  assets: Map<string, MediaAsset>;
  overlays: TextOverlay[];
  trackStates: Record<TrackId, TrackState>;
  fps: number;
  codec: ExportCodec;
  container: 'webm' | 'mp4';
  bitrateMbps: number;
  width: number;
  height: number;
  totalDuration: number;
  visualizerMode?: AudioVisualizerMode;
  videoElements: Map<string, HTMLVideoElement>;
  imageElements: Map<string, HTMLImageElement>;
  onProgress: (pct: number, currentTime: number) => void;
  signal?: AbortSignal;
}): Promise<Blob> {
  const { width, height, totalDuration, clips, assets, overlays, trackStates } = params;
  const videoClips = clips.filter((c) => c.track.startsWith('video'));
  const isHighSpec = width >= 2560 || height >= 1440 || params.fps > 60;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas indisponible pour l’export.');

  const createdElements: HTMLVideoElement[] = [];
  const activeExportVideos = new Map<string, HTMLVideoElement>();
  const assetFallbackVideos = new Map<string, HTMLVideoElement>();

  try {
    const uniqueIds = Array.from(new Set(videoClips.map((c) => c.assetId)));
    await Promise.all(
      uniqueIds.map(async (aid) => {
        const asset = assets.get(aid);
        if (!asset || asset.kind !== 'video' || !asset.url) return;
        const el = await createExportVideoElement(asset.url);
        createdElements.push(el);
        const firstClip = videoClips.find((c) => c.assetId === aid);
        if (firstClip) {
          await waitForVideoSeek(el, firstClip.reversed ? firstClip.sourceEnd : firstClip.sourceStart, 1500);
        }
        assetFallbackVideos.set(aid, el);
      })
    );
  } catch {
    // fallback to preview elements
  }

  const mapVideosForTime = (t: number, playing: boolean) => {
    activeExportVideos.clear();
    const activeNow = videoClips.filter(
      (c) => t >= c.startTime && t < c.startTime + clipDuration(c.sourceStart, c.sourceEnd, c.speed)
    );
    for (const clip of activeNow) {
      const el = assetFallbackVideos.get(clip.assetId) ?? params.videoElements.get(clip.assetId);
      if (!el) continue;
      activeExportVideos.set(clip.assetId, el);
      const local = t - clip.startTime;
      const target = clip.reversed
        ? Math.max(0, clip.sourceEnd - local * clip.speed)
        : Math.max(0, clip.sourceStart + local * clip.speed);
      if (!el.seeking && Math.abs(el.currentTime - target) > 0.5) {
        try {
          el.currentTime = target;
        } catch {
          // ignore
        }
      }
      el.playbackRate = Math.max(0.25, Math.min(4, clip.speed));
      if (playing && !clip.reversed && el.paused) {
        el.play().catch(() => undefined);
      } else if ((!playing || clip.reversed) && !el.paused) {
        el.pause();
      }
    }
  };

  mapVideosForTime(0, false);
  renderTimelineFrame(ctx, {
    time: 0,
    width,
    height,
    clips,
    assets,
    overlays,
    trackStates,
    videoElements: activeExportVideos.size > 0 ? activeExportVideos : params.videoElements,
    imageElements: params.imageElements,
    visualizerMode: params.visualizerMode,
  });

  const effectiveCaptureFps = Math.min(60, Math.max(24, params.fps));
  const canvasStream = canvas.captureStream(effectiveCaptureFps);
  const videoTrack = canvasStream.getVideoTracks()[0] as
    | (MediaStreamTrack & { requestFrame?: () => void })
    | undefined;

  const audioEngine = new TimelineAudioEngine();
  const audioCtx = audioEngine.ensureContext();
  const dest = audioCtx.createMediaStreamDestination();
  audioEngine.scheduleFrom(0, clips, assets, trackStates, dest);

  const combinedStream = new MediaStream([
    ...canvasStream.getVideoTracks(),
    ...dest.stream.getAudioTracks(),
  ]);

  const preferred =
    params.container === 'mp4'
      ? [
          ...getMimeCandidates(params.codec, 'mp4', isHighSpec),
          ...getMimeCandidates('vp9', 'webm', isHighSpec),
        ]
      : getMimeCandidates(params.codec, 'webm', isHighSpec);
  const mimeType =
    preferred.find((m) => MediaRecorder.isTypeSupported(m)) ?? 'video/webm';

  const safeBitrateBps = Math.min(45_000_000, Math.max(2, params.bitrateMbps) * 1_000_000);
  const recorder = new MediaRecorder(combinedStream, {
    mimeType,
    videoBitsPerSecond: safeBitrateBps,
    audioBitsPerSecond: 192_000,
  });

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  return new Promise<Blob>((resolve, reject) => {
    let rafId = 0;
    const startWall = performance.now();

    const cleanupMedia = () => {
      createdElements.forEach((el) => {
        el.pause();
        el.removeAttribute('src');
        el.load();
      });
    };

    const finish = () => {
      cancelAnimationFrame(rafId);
      audioEngine.stop();
      if (recorder.state !== 'inactive') recorder.stop();
    };

    params.signal?.addEventListener('abort', () => {
      finish();
      cleanupMedia();
      reject(new Error('Export annulé.'));
    });

    recorder.onstop = () => {
      cleanupMedia();
      resolve(new Blob(chunks, { type: recorder.mimeType || mimeType }));
    };
    recorder.onerror = () => {
      audioEngine.stop();
      cleanupMedia();
      reject(new Error('Erreur pendant l’encodage vidéo.'));
    };

    recorder.start(100);
    mapVideosForTime(0, true);

    const tick = () => {
      if (params.signal?.aborted) return;
      const elapsed = (performance.now() - startWall) / 1000;
      const t = Math.min(totalDuration, elapsed);

      mapVideosForTime(t, true);

      const viz = audioEngine.getVisualizerData();
      renderTimelineFrame(ctx, {
        time: t,
        width,
        height,
        clips,
        assets,
        overlays,
        trackStates,
        videoElements: activeExportVideos.size > 0 ? activeExportVideos : params.videoElements,
        imageElements: params.imageElements,
        visualizerMode: params.visualizerMode,
        spectrumData: viz.spectrum,
        waveformData: viz.waveform,
      });
      if (videoTrack && typeof videoTrack.requestFrame === 'function') {
        try {
          videoTrack.requestFrame();
        } catch {
          // ignore
        }
      }

      params.onProgress(Math.min(99, Math.round((t / totalDuration) * 100)), t);

      if (elapsed >= totalDuration) {
        params.onProgress(100, totalDuration);
        finish();
      } else {
        rafId = requestAnimationFrame(tick);
      }
    };

    rafId = requestAnimationFrame(tick);
  });
}

export async function exportTimelineToWebM(params: {
  clips: TimelineClip[];
  assets: Map<string, MediaAsset>;
  overlays: TextOverlay[];
  trackStates: Record<TrackId, TrackState>;
  aspect: AspectRatioMode;
  quality: ExportQuality;
  fps: number;
  codec?: ExportCodec;
  container?: 'webm' | 'mp4';
  bitrateMbps?: number;
  sourceAsset?: MediaAsset;
  visualizerMode?: AudioVisualizerMode;
  videoElements: Map<string, HTMLVideoElement>;
  imageElements: Map<string, HTMLImageElement>;
  onProgress: (pct: number, currentTime: number) => void;
  signal?: AbortSignal;
}): Promise<Blob> {
  const totalDuration = params.clips.reduce(
    (max, c) =>
      Math.max(max, c.startTime + clipDuration(c.sourceStart, c.sourceEnd, c.speed)),
    0
  );
  if (totalDuration <= 0.1) {
    throw new Error('La timeline est vide.');
  }

  const videoClips = params.clips.filter((c) => c.track.startsWith('video'));
  const primaryAsset =
    params.sourceAsset ?? params.assets.get(videoClips[0]?.assetId ?? '');
  const { width, height } = getResolutionForAspect(params.aspect, params.quality, primaryAsset);
  const fps = Math.max(15, Math.min(120, Math.round(params.fps)));
  const codec = params.codec ?? 'vp9';
  const container = params.container ?? 'mp4';
  const bitrateMbps = params.bitrateMbps ?? getRecommendedBitrateMbps(params.quality, fps);

  if (isWebCodecsSupported()) {
    try {
      const encoded = await exportWithWebCodecs({
        clips: params.clips,
        assets: params.assets,
        overlays: params.overlays,
        trackStates: params.trackStates,
        aspect: params.aspect,
        quality: params.quality,
        fps,
        codec,
        container,
        bitrateMbps,
        width,
        height,
        totalDuration,
        visualizerMode: params.visualizerMode,
        videoElements: params.videoElements,
        imageElements: params.imageElements,
        onProgress: params.onProgress,
        signal: params.signal,
      });
      if (encoded) return encoded;
    } catch (err) {
      if (params.signal?.aborted) throw err;
      // Only fall back to MediaRecorder if encoder init/hardware failed unexpectedly
      console.warn('WebCodecs export unavailable, falling back to MediaRecorder:', err);
    }
  }

  return exportWithMediaRecorderFallback({
    clips: params.clips,
    assets: params.assets,
    overlays: params.overlays,
    trackStates: params.trackStates,
    fps,
    codec,
    container,
    bitrateMbps,
    width,
    height,
    totalDuration,
    visualizerMode: params.visualizerMode,
    videoElements: params.videoElements,
    imageElements: params.imageElements,
    onProgress: params.onProgress,
    signal: params.signal,
  });
}

export function formatChaptersYouTube(markers: TimelineMarker[]): string {
  const chapters = [...markers]
    .filter((m) => m.isChapter)
    .sort((a, b) => a.time - b.time);
  if (chapters.length === 0) return '00:00 Introduction';
  const lines = chapters.map((m) => `${formatShortTime(m.time)} ${m.label}`);
  if (chapters[0].time > 1) {
    lines.unshift('0:00 Introduction');
  }
  return lines.join('\n');
}

export function generateFfmpegCommand(
  clips: TimelineClip[],
  assets: Map<string, MediaAsset>,
  silenceParams: SilenceParams,
  options?: {
    aspect?: AspectRatioMode;
    quality?: ExportQuality;
    fps?: number;
    codec?: ExportCodec;
    bitrateMbps?: number;
  }
): string {
  const vClips = clips
    .filter((c) => c.track.startsWith('video'))
    .sort((a, b) => a.startTime - b.startTime);
  if (vClips.length === 0) return '# Ajoutez des clips sur la timeline.';

  const firstAsset = assets.get(vClips[0].assetId);
  const safeInput = (firstAsset?.name ?? 'input.mp4').replace(/"/g, '');
  const aspect = options?.aspect ?? '16:9';
  const quality = options?.quality ?? 'source';
  const fps = options?.fps ?? 60;
  const { width, height } = getResolutionForAspect(aspect, quality, firstAsset);
  const crf = quality === 'source' || quality === '2160p' ? 12 : 16;

  const filterParts: string[] = [];
  const concatInputs: string[] = [];
  const hasAnyAudio = vClips.some((c) => !c.audio.muted && !c.audioDetached);
  const scaleFilter =
    quality === 'source' && aspect === '16:9' && firstAsset && Math.abs(firstAsset.width / Math.max(1, firstAsset.height) - 16 / 9) < 0.04
      ? ''
      : `,scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`;

  vClips.forEach((c, idx) => {
    const s = c.sourceStart.toFixed(2);
    const e = c.sourceEnd.toFixed(2);
    const spd = c.speed.toFixed(2);
    const revV = c.reversed ? ',reverse' : '';
    const revA = c.reversed ? ',areverse' : '';
    filterParts.push(
      `[0:v]trim=start=${s}:end=${e},setpts=(PTS-STARTPTS)/${spd}${revV}${scaleFilter}[v${idx}]`
    );
    if (hasAnyAudio) {
      const vol = c.audio.muted || c.audioDetached ? '0.00' : c.audio.volume.toFixed(2);
      filterParts.push(
        `[0:a]atrim=start=${s}:end=${e},asetpts=PTS-STARTPTS${revA},volume=${vol}[a${idx}]`
      );
      concatInputs.push(`[v${idx}][a${idx}]`);
    } else {
      concatInputs.push(`[v${idx}]`);
    }
  });

  const filterComplex = hasAnyAudio
    ? `${filterParts.join(';')};${concatInputs.join('')}concat=n=${vClips.length}:v=1:a=1[outv][outa]`
    : `${filterParts.join(';')};${concatInputs.join('')}concat=n=${vClips.length}:v=1:a=0[outv]`;

  const audioMap = hasAnyAudio ? '-map "[outa]" -c:a aac -b:a 320k' : '-an';
  const resolutionComment =
    quality === 'source'
      ? `résolution source conservée (${width}×${height})`
      : `${width}×${height} (${quality})`;
  const bitrateFlag = options?.bitrateMbps ? ` -b:v ${options.bitrateMbps}M -maxrate ${options.bitrateMbps}M -bufsize ${options.bitrateMbps * 2}M` : '';

  return [
    `# Export exact ${resolutionComment} · ${aspect} · ${fps} ips · sans perte visuelle (CRF ${crf})`,
    `ffmpeg -i "${safeInput}" -filter_complex "${filterComplex}" -map "[outv]" ${audioMap} -r ${fps} -c:v libx264 -preset slow -crf ${crf}${bitrateFlag} -pix_fmt yuv420p -movflags +faststart output_cadence_${width}x${height}_${fps}fps.mp4`,
    '',
    `# Équivalent suppression des silences directe (seuil ${silenceParams.thresholdDb} dB, marge ${silenceParams.marginBefore}s / ${silenceParams.marginAfter}s)`,
    `auto-editor "${safeInput}" --edit audio:${silenceParams.thresholdDb}dB --margin ${silenceParams.marginBefore}sec,${silenceParams.marginAfter}sec`,
  ].join('\n');
}

export function triggerFileDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function exportTimelineEdlJson(
  clips: TimelineClip[],
  overlays: TextOverlay[],
  markers: TimelineMarker[],
  assets: Map<string, MediaAsset>
): string {
  const payload = {
    application: 'Cadence',
    exportedAt: new Date().toISOString(),
    chapters: markers.filter((m) => m.isChapter),
    clips: clips.map((c) => ({
      id: c.id,
      assetName: assets.get(c.assetId)?.name ?? c.name,
      track: c.track,
      audioDetached: c.audioDetached,
      groupId: c.groupId,
      timelineStart: Number(c.startTime.toFixed(3)),
      duration: Number(clipDuration(c.sourceStart, c.sourceEnd, c.speed).toFixed(3)),
      sourceStart: Number(c.sourceStart.toFixed(3)),
      sourceEnd: Number(c.sourceEnd.toFixed(3)),
      speed: c.speed,
      reversed: c.reversed,
      transitionIn: c.transitionIn,
      keyframes: c.keyframes,
      effects: c.effects,
      audio: c.audio,
      tag: c.tag,
    })),
    textOverlays: overlays,
  };
  return JSON.stringify(payload, null, 2);
}

export function exportOverlaysToSrt(overlays: TextOverlay[]): string {
  return exportCuesToSrt(
    overlays.map((o) => ({
      id: o.id,
      start: o.startTime,
      end: o.startTime + o.duration,
      text: o.text,
    }))
  );
}
