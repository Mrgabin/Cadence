import { formatSrtTime } from '../utils/time';
import { parseTranscriptText } from './transcriptEngine';
import type { TranscriptCue } from '../types/editor';

const TARGET_SAMPLE_RATE = 16000;
const MAX_CHUNK_SEC = 120; // ~3.8 MB mono 16-bit WAV per chunk

/**
 * Mixes down any AudioBuffer segment to mono 16 kHz Int16 PCM WAV.
 */
function encodeBufferSliceToCompactWav(
  buffer: AudioBuffer,
  startSec: number,
  endSec: number
): Uint8Array {
  const srcRate = buffer.sampleRate;
  const numChannels = Math.max(1, buffer.numberOfChannels);
  const startIdx = Math.max(0, Math.floor(startSec * srcRate));
  const endIdx = Math.min(buffer.length, Math.ceil(endSec * srcRate));
  const srcLen = Math.max(1, endIdx - startIdx);
  const sliceDuration = srcLen / srcRate;
  const outLen = Math.max(1, Math.floor(sliceDuration * TARGET_SAMPLE_RATE));

  const channels: Float32Array[] = [];
  for (let c = 0; c < numChannels; c++) {
    channels.push(buffer.getChannelData(c));
  }

  const ratio = srcLen / outLen;
  const dataSize = outLen * 2;
  const wav = new ArrayBuffer(44 + dataSize);
  const view = new DataView(wav);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, TARGET_SAMPLE_RATE, true);
  view.setUint32(28, TARGET_SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < outLen; i++) {
    const a = startIdx + Math.floor(i * ratio);
    const b = Math.min(endIdx, Math.max(a + 1, startIdx + Math.floor((i + 1) * ratio)));
    let sum = 0;
    let count = 0;
    // Average across window & channels to avoid aliasing during downsampling
    const step = Math.max(1, Math.floor((b - a) / 8));
    for (let j = a; j < b; j += step) {
      let chSum = 0;
      for (let c = 0; c < numChannels; c++) chSum += channels[c][j];
      sum += chSum / numChannels;
      count++;
    }
    const sample = Math.max(-1, Math.min(1, count > 0 ? sum / count : 0));
    view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
    offset += 2;
  }

  return new Uint8Array(wav);
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + chunk)));
  }
  return btoa(binary);
}

export interface AutoTranscribeResult {
  cues: TranscriptCue[];
  srtText: string;
  empty: boolean;
}

export async function transcribeAudioBuffer(
  audioBuffer: AudioBuffer,
  options: {
    languageHint?: string;
    speechSegments?: Array<{ start: number; end: number }>;
    onProgress?: (label: string, pct: number) => void;
    signal?: AbortSignal;
  } = {}
): Promise<AutoTranscribeResult> {
  const { languageHint, speechSegments, onProgress, signal } = options;
  const totalDuration = audioBuffer.duration;
  if (totalDuration < 0.2) {
    return { cues: [], srtText: '', empty: true };
  }

  const chunks: Array<{ start: number; end: number }> = [];
  for (let t = 0; t < totalDuration; t += MAX_CHUNK_SEC) {
    const end = Math.min(totalDuration, t + MAX_CHUNK_SEC);
    if (end - t >= 0.25) {
      chunks.push({ start: t, end });
    }
  }

  const allCues: TranscriptCue[] = [];

  for (let i = 0; i < chunks.length; i++) {
    const { start, end } = chunks[i];
    const chunkDur = end - start;
    const basePct = Math.round((i / chunks.length) * 90);
    const labelPrefix = chunks.length > 1 ? `(${i + 1}/${chunks.length}) ` : '';

    onProgress?.(`${labelPrefix}Extraction de l’audio…`, basePct + 5);
    const wavBytes = encodeBufferSliceToCompactWav(audioBuffer, start, end);
    const audioBase64 = uint8ToBase64(wavBytes);

    onProgress?.(`${labelPrefix}Détection des paroles…`, basePct + 18);
    const response = await fetch('/api/transcribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        audioBase64,
        mimeType: 'audio/wav',
        durationSec: chunkDur,
        languageHint,
      }),
    });

    const data = (await response.json().catch(() => ({}))) as {
      transcript?: string;
      empty?: boolean;
      error?: string;
    };

    if (!response.ok) {
      throw new Error(data.error || `Erreur serveur (${response.status})`);
    }

    if (data.empty || !data.transcript?.trim()) {
      continue;
    }

    const chunkSpeech = speechSegments
      ?.filter((seg) => seg.end > start && seg.start < end)
      .map((seg) => ({
        start: Math.max(0, seg.start - start),
        end: Math.min(chunkDur, seg.end - start),
      }))
      .filter((seg) => seg.end - seg.start > 0.05);

    const parsed = parseTranscriptText(data.transcript, chunkDur, chunkSpeech);
    for (const cue of parsed) {
      const shiftedStart = Math.max(0, start + cue.start);
      const shiftedEnd = Math.min(totalDuration, Math.max(shiftedStart + 0.25, start + cue.end));
      if (cue.text.trim()) {
        allCues.push({
          ...cue,
          start: shiftedStart,
          end: shiftedEnd,
          text: cue.text.trim(),
        });
      }
    }
  }

  onProgress?.('Mise en forme des sous-titres…', 95);

  if (allCues.length === 0) {
    return { cues: [], srtText: '', empty: true };
  }

  const srtText = allCues
    .map(
      (cue, idx) =>
        `${idx + 1}\n${formatSrtTime(cue.start)} --> ${formatSrtTime(cue.end)}\n${cue.text}`
    )
    .join('\n\n');

  onProgress?.('Terminé', 100);
  return { cues: allCues, srtText, empty: false };
}

/**
 * Pure DSP (zero AI, zero API) subtitle cue generator.
 * Converts acoustic voice-activity segments into readable, timestamped SRT cues
 * ready for inline text editing or aligning with a script.
 */
export function generateDspSubtitleCues(
  speechSegments: Array<{ start: number; end: number }>,
  totalDuration: number,
  options: { maxCueDuration?: number; minCueDuration?: number } = {}
): AutoTranscribeResult {
  const maxDur = options.maxCueDuration ?? 4.2;
  const minDur = options.minCueDuration ?? 0.25;
  const cues: TranscriptCue[] = [];
  let idx = 1;

  for (const seg of speechSegments) {
    const start = Math.max(0, seg.start);
    const end = Math.min(totalDuration, seg.end);
    const span = end - start;
    if (span < minDur) continue;

    if (span <= maxDur) {
      cues.push({
        id: `dsp_cue_${idx}`,
        start,
        end,
        text: `[Parole ${idx}]`,
      });
      idx++;
    } else {
      const parts = Math.max(2, Math.ceil(span / maxDur));
      const chunk = span / parts;
      for (let p = 0; p < parts; p++) {
        const cStart = start + p * chunk;
        const cEnd = p === parts - 1 ? end : start + (p + 1) * chunk;
        cues.push({
          id: `dsp_cue_${idx}`,
          start: cStart,
          end: cEnd,
          text: `[Parole ${idx}]`,
        });
        idx++;
      }
    }
  }

  if (cues.length === 0) {
    return { cues: [], srtText: '', empty: true };
  }

  const srtText = cues
    .map(
      (cue, i) =>
        `${i + 1}\n${formatSrtTime(cue.start)} --> ${formatSrtTime(cue.end)}\n${cue.text}`
    )
    .join('\n\n');

  return { cues, srtText, empty: false };
}
