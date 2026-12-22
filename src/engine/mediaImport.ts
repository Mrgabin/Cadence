import type { MediaAsset } from '../types/editor';
import { createId } from '../utils/time';
import {
  createEmptyAudioBuffer,
  decodeAudioFromFile,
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
    const audioBuffer = await decodeAudioFromFile(file);
    const duration = audioBuffer?.duration ?? (await probeMediaDuration(url, 'audio'));
    const peaks = extractWaveformPeaks(audioBuffer, 640);
    return {
      id: createId('asset_aud'),
      name: file.name,
      kind: 'audio',
      duration: Math.max(0.5, duration),
      width: 1280,
      height: 720,
      sizeBytes: file.size,
      url,
      file,
      audioBuffer,
      peaks,
      thumbnails: [],
      transcript: [],
      createdAt: Date.now(),
    };
  }

  // Video file
  const meta = await probeVideoMeta(url);
  const decoded = await decodeAudioFromFile(file);
  const duration = Math.max(0.5, meta.duration || decoded?.duration || 5);
  const audioBuffer = decoded ?? createEmptyAudioBuffer(duration);
  const peaks = extractWaveformPeaks(audioBuffer, 720);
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
    audioBuffer,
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
    el.onloadedmetadata = () => resolve(Number.isFinite(el.duration) ? el.duration : 5);
    el.onerror = () => resolve(5);
    el.src = url;
    setTimeout(() => resolve(5), 2500);
  });
}

function probeVideoMeta(
  url: string
): Promise<{ duration: number; width: number; height: number }> {
  return new Promise((resolve) => {
    const el = document.createElement('video');
    el.preload = 'metadata';
    el.onloadedmetadata = () =>
      resolve({
        duration: Number.isFinite(el.duration) ? el.duration : 5,
        width: el.videoWidth || 1280,
        height: el.videoHeight || 720,
      });
    el.onerror = () => resolve({ duration: 5, width: 1280, height: 720 });
    el.src = url;
    setTimeout(() => resolve({ duration: 5, width: 1280, height: 720 }), 3000);
  });
}
