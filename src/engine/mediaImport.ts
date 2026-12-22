import type { MediaAsset } from '../types/editor';
import { createId } from '../utils/time';
import {
  MAX_DECODE_AUDIO_BYTES,
  MAX_DECODE_AUDIO_DURATION_SEC,
  decodeAudioFromFile,
  extractStreamingWaveformPeaks,
  extractWaveformPeaks,
} from './audioDsp';
import { extractVideoThumbnails } from './videoAnalysis';

export async function importLocalMediaFile(file: File): Promise<MediaAsset> {
  const url = URL.createObjectURL(file);
  const type = file.type;

  if (type.startsWith('image/')) {
    const img = await loadImage(url);
    return {
      id: createId('asset_img'),
      name: file.name,
      kind: 'image',
      duration: 5,
      width: img.naturalWidth || 1280,
      height: img.naturalHeight || 720,
      sizeBytes: file.size,
      url,
      file,
      peaks: Array(200).fill(0),
      thumbnails: [url],
      transcript: [],
      createdAt: Date.now(),
    };
  }

  if (type.startsWith('audio/') || /\.(mp3|wav|m4a|ogg|flac)$/i.test(file.name)) {
    const probedDuration = await probeMediaDuration(url, 'audio');
    const audioBuffer = await decodeAudioFromFile(file, probedDuration);
    const streamingAudio = !audioBuffer;
    const duration = Math.max(0.5, audioBuffer?.duration ?? probedDuration);
    const peaks = audioBuffer
      ? extractWaveformPeaks(audioBuffer, 640)
      : extractStreamingWaveformPeaks();
    const audioNote = streamingAudio
      ? file.size > MAX_DECODE_AUDIO_BYTES || probedDuration > MAX_DECODE_AUDIO_DURATION_SEC
        ? 'Audio long en streaming direct · extraction réelle de la forme d’onde'
        : 'Audio lu en streaming direct'
      : undefined;
    return {
      id: createId('asset_aud'),
      name: file.name,
      kind: 'audio',
      duration,
      width: 1280,
      height: 720,
      sizeBytes: file.size,
      url,
      file,
      audioBuffer,
      streamingAudio,
      waveformStatus: streamingAudio ? 'idle' : 'ready',
      waveformProgress: streamingAudio ? 0 : 100,
      audioNote,
      peaks,
      thumbnails: [],
      transcript: [],
      createdAt: Date.now(),
    };
  }

  // Video file: probe metadata FIRST so huge files (e.g. 212 min) are never fully read into RAM
  const meta = await probeVideoMeta(url);
  const decoded = await decodeAudioFromFile(file, meta.duration);
  const streamingAudio = !decoded;
  const duration = Math.max(0.5, meta.duration || decoded?.duration || 5);
  const peaks = decoded
    ? extractWaveformPeaks(decoded, 720)
    : extractStreamingWaveformPeaks();
  const audioNote = streamingAudio
    ? file.size > MAX_DECODE_AUDIO_BYTES || duration > MAX_DECODE_AUDIO_DURATION_SEC
      ? 'Vidéo longue en streaming direct · extraction réelle de la forme d’onde'
      : 'Audio lu en streaming direct via le lecteur vidéo du navigateur'
    : undefined;
  const thumbnails = await extractVideoThumbnails(url, duration, 8).catch(() => []);

  return {
    id: createId('asset_vid'),
    name: file.name,
    kind: 'video',
    duration,
    width: meta.width || 1280,
    height: meta.height || 720,
    sizeBytes: file.size,
    url,
    file,
    audioBuffer: decoded,
    streamingAudio,
    waveformStatus: streamingAudio ? 'idle' : 'ready',
    waveformProgress: streamingAudio ? 0 : 100,
    audioNote,
    peaks,
    thumbnails,
    transcript: [],
    createdAt: Date.now(),
  };
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(img);
    img.src = url;
  });
}

function probeMediaDuration(url: string, kind: 'audio' | 'video'): Promise<number> {
  return new Promise((resolve) => {
    const el = document.createElement(kind);
    el.preload = 'metadata';
    const done = (val: number) => {
      el.onloadedmetadata = null;
      el.onerror = null;
      el.removeAttribute('src');
      el.load();
      resolve(val);
    };
    const timer = window.setTimeout(() => done(5), 15000);
    el.onloadedmetadata = () => {
      window.clearTimeout(timer);
      done(Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 5);
    };
    el.onerror = () => {
      window.clearTimeout(timer);
      done(5);
    };
    el.src = url;
  });
}

function probeVideoMeta(
  url: string
): Promise<{ duration: number; width: number; height: number }> {
  return new Promise((resolve) => {
    const el = document.createElement('video');
    el.preload = 'metadata';
    const done = (res: { duration: number; width: number; height: number }) => {
      el.onloadedmetadata = null;
      el.onerror = null;
      el.removeAttribute('src');
      el.load();
      resolve(res);
    };
    const timer = window.setTimeout(
      () => done({ duration: 5, width: 1280, height: 720 }),
      15000
    );
    el.onloadedmetadata = () => {
      window.clearTimeout(timer);
      done({
        duration: Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 5,
        width: el.videoWidth || 1280,
        height: el.videoHeight || 720,
      });
    };
    el.onerror = () => {
      window.clearTimeout(timer);
      done({ duration: 5, width: 1280, height: 720 });
    };
    el.src = url;
  });
}
