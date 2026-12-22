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

export interface ImportedFileEntry {
  file: File;
  folderPath?: string;
}

const SUPPORTED_VIDEO_EXT = /\.(mp4|mov|webm|mkv|m4v|avi|ogv|3gp)$/i;
const SUPPORTED_AUDIO_EXT = /\.(mp3|wav|m4a|ogg|flac|aac|opus|weba)$/i;
const SUPPORTED_IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp|svg|avif|jfif)$/i;

export function normalizeFolderPath(raw?: string): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .replace(/\\/g, '/')
    .split('/')
    .map((seg) => seg.trim())
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
    .join('/');
  return cleaned.length > 0 ? cleaned : undefined;
}

export function extractFolderPathFromFile(file: File, explicitFolderPath?: string): string | undefined {
  if (explicitFolderPath !== undefined) {
    return normalizeFolderPath(explicitFolderPath);
  }
  const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
  if (!rel || !rel.includes('/')) return undefined;
  const parts = rel.replace(/\\/g, '/').split('/');
  parts.pop(); // remove filename
  return normalizeFolderPath(parts.join('/'));
}

export function isSupportedMediaFile(file: File): boolean {
  if (file.name.startsWith('.')) return false;
  const t = file.type || '';
  if (t.startsWith('video/') || t.startsWith('audio/') || t.startsWith('image/')) return true;
  return (
    SUPPORTED_VIDEO_EXT.test(file.name) ||
    SUPPORTED_AUDIO_EXT.test(file.name) ||
    SUPPORTED_IMAGE_EXT.test(file.name)
  );
}

interface WebkitFileEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (success: (f: File) => void, error?: (err: unknown) => void) => void;
  createReader?: () => {
    readEntries: (
      success: (entries: WebkitFileEntry[]) => void,
      error?: (err: unknown) => void
    ) => void;
  };
}

async function readAllDirectoryEntries(entry: WebkitFileEntry): Promise<WebkitFileEntry[]> {
  if (!entry.createReader) return [];
  const reader = entry.createReader();
  const all: WebkitFileEntry[] = [];
  while (true) {
    const batch = await new Promise<WebkitFileEntry[]>((resolve) => {
      reader.readEntries(
        (entries) => resolve(entries),
        () => resolve([])
      );
    });
    if (batch.length === 0) break;
    all.push(...batch);
  }
  return all;
}

async function traverseEntry(
  entry: WebkitFileEntry,
  parentPath: string,
  out: ImportedFileEntry[]
): Promise<void> {
  if (entry.isFile && entry.file) {
    const file = await new Promise<File | null>((resolve) => {
      entry.file!(
        (f) => resolve(f),
        () => resolve(null)
      );
    });
    if (file && isSupportedMediaFile(file)) {
      out.push({
        file,
        folderPath: normalizeFolderPath(parentPath),
      });
    }
    return;
  }
  if (entry.isDirectory) {
    const nextPath = parentPath ? `${parentPath}/${entry.name}` : entry.name;
    const children = await readAllDirectoryEntries(entry);
    for (const child of children) {
      await traverseEntry(child, nextPath, out);
    }
  }
}

export async function extractFilesFromDataTransfer(
  dataTransfer: DataTransfer
): Promise<ImportedFileEntry[]> {
  const items = dataTransfer.items;
  if (items && items.length > 0) {
    const entries: WebkitFileEntry[] = [];
    let hasEntryApi = false;
    for (const item of Array.from(items)) {
      if (item.kind !== 'file') continue;
      const getEntry = (item as DataTransferItem & { webkitGetAsEntry?: () => WebkitFileEntry | null })
        .webkitGetAsEntry;
      if (typeof getEntry === 'function') {
        hasEntryApi = true;
        const entry = getEntry.call(item);
        if (entry) entries.push(entry);
      }
    }
    if (hasEntryApi && entries.length > 0) {
      const collected: ImportedFileEntry[] = [];
      for (const entry of entries) {
        await traverseEntry(entry, '', collected);
      }
      return collected;
    }
  }

  return Array.from(dataTransfer.files)
    .filter(isSupportedMediaFile)
    .map((file) => ({
      file,
      folderPath: extractFolderPathFromFile(file),
    }));
}

export async function importLocalMediaFile(
  file: File,
  explicitFolderPath?: string
): Promise<MediaAsset> {
  const folderPath = extractFolderPathFromFile(file, explicitFolderPath);
  const url = URL.createObjectURL(file);
  const type = file.type;

  if (type.startsWith('image/') || SUPPORTED_IMAGE_EXT.test(file.name)) {
    const img = await loadImage(url);
    return {
      id: createId('asset_img'),
      name: file.name,
      folderPath,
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

  if (type.startsWith('audio/') || SUPPORTED_AUDIO_EXT.test(file.name)) {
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
      folderPath,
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
    folderPath,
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
