import { Mp3Encoder } from '@breezystack/lamejs';
import type { MediaAsset, TimelineClip, TrackId, TrackState } from '../types/editor';
import { clipDuration } from '../utils/time';

function reverseIntoOfflineBuffer(
  src: AudioBuffer,
  ctx: OfflineAudioContext
): AudioBuffer {
  const out = ctx.createBuffer(src.numberOfChannels, src.length, src.sampleRate);
  for (let ch = 0; ch < src.numberOfChannels; ch++) {
    const input = src.getChannelData(ch);
    const target = out.getChannelData(ch);
    for (let i = 0; i < input.length; i++) {
      target[i] = input[input.length - 1 - i];
    }
  }
  return out;
}

export async function renderTimelineAudioMix(
  clips: TimelineClip[],
  assets: Map<string, MediaAsset>,
  trackStates: Record<TrackId, TrackState>,
  sampleRate = 48000,
  onProgress?: (pct: number) => void
): Promise<AudioBuffer> {
  const totalDuration = clips.reduce(
    (max, c) =>
      Math.max(max, c.startTime + clipDuration(c.sourceStart, c.sourceEnd, c.speed)),
    0
  );
  if (totalDuration <= 0.05) {
    throw new Error('La timeline est vide.');
  }

  onProgress?.(10);
  const frameCount = Math.max(1, Math.ceil(totalDuration * sampleRate));
  const offline = new OfflineAudioContext(2, frameCount, sampleRate);
  const reversedCache = new Map<string, AudioBuffer>();

  const duckTriggers = clips.filter(
    (c) => (c.track === 'video' || c.track === 'audio') && !c.audio.muted && !c.audio.duckingEnabled
  );

  for (const clip of clips) {
    const asset = assets.get(clip.assetId);
    if (!asset?.audioBuffer || clip.audio.muted) continue;
    if (trackStates[clip.track]?.muted) continue;
    if (trackStates.audio?.muted && clip.track === 'audio') continue;
    if (trackStates.audio2?.muted && clip.track === 'audio2') continue;

    let buf = asset.audioBuffer;
    if (clip.reversed) {
      let cached = reversedCache.get(asset.id);
      if (!cached) {
        cached = reverseIntoOfflineBuffer(asset.audioBuffer, offline);
        reversedCache.set(asset.id, cached);
      }
      buf = cached;
    }

    const dur = clipDuration(clip.sourceStart, clip.sourceEnd, clip.speed);
    const clipEnd = clip.startTime + dur;
    const baseSrcOffset = clip.reversed
      ? Math.max(0, asset.duration - clip.sourceEnd)
      : clip.sourceStart;
    const sourceSpan = Math.min(buf.duration - baseSrcOffset, dur * clip.speed);
    if (sourceSpan <= 0.01) continue;

    const source = offline.createBufferSource();
    source.buffer = buf;
    source.playbackRate.value = Math.max(0.25, Math.min(4, clip.speed));

    let lastNode: AudioNode = source;

    if (clip.audio.highpass) {
      const hp = offline.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 85;
      lastNode.connect(hp);
      lastNode = hp;
    }

    if (Math.abs(clip.audio.eqBass) > 0.1) {
      const bass = offline.createBiquadFilter();
      bass.type = 'lowshelf';
      bass.frequency.value = 220;
      bass.gain.value = clip.audio.eqBass;
      lastNode.connect(bass);
      lastNode = bass;
    }

    if (Math.abs(clip.audio.eqMid) > 0.1) {
      const mid = offline.createBiquadFilter();
      mid.type = 'peaking';
      mid.frequency.value = 1200;
      mid.Q.value = 1.0;
      mid.gain.value = clip.audio.eqMid;
      lastNode.connect(mid);
      lastNode = mid;
    }

    if (Math.abs(clip.audio.eqTreble) > 0.1) {
      const treble = offline.createBiquadFilter();
      treble.type = 'highshelf';
      treble.frequency.value = 4200;
      treble.gain.value = clip.audio.eqTreble;
      lastNode.connect(treble);
      lastNode = treble;
    }

    if (typeof offline.createStereoPanner === 'function' && Math.abs(clip.audio.pan) > 0.01) {
      const panner = offline.createStereoPanner();
      panner.pan.value = Math.max(-1, Math.min(1, clip.audio.pan));
      lastNode.connect(panner);
      lastNode = panner;
    }

    const gain = offline.createGain();
    const baseVol = Math.max(0, Math.min(2, clip.audio.volume));
    const tStart = Math.max(0, clip.startTime);
    const tEnd = Math.min(totalDuration, clipEnd);
    const playDur = Math.max(0.02, tEnd - tStart);
    const fadeIn = Math.max(0.008, Math.min(playDur * 0.45, clip.audio.fadeIn));
    const fadeOut = Math.max(0.008, Math.min(playDur * 0.45, clip.audio.fadeOut));

    gain.gain.setValueAtTime(0.0001, tStart);
    gain.gain.linearRampToValueAtTime(baseVol, tStart + fadeIn);

    if (clip.audio.duckingEnabled && duckTriggers.length > 0) {
      const duckFactor = Math.pow(10, clip.audio.duckingAmountDb / 20);
      const duckedVol = Math.max(0.02, baseVol * duckFactor);
      for (const trig of duckTriggers) {
        if (trig.id === clip.id) continue;
        const tA = Math.max(tStart, trig.startTime);
        const tB = Math.min(
          tEnd,
          trig.startTime + clipDuration(trig.sourceStart, trig.sourceEnd, trig.speed)
        );
        if (tB - tA > 0.08) {
          gain.gain.setTargetAtTime(duckedVol, tA, 0.08);
          gain.gain.setTargetAtTime(baseVol, tB, 0.18);
        }
      }
    }

    if (tEnd - fadeOut > tStart + fadeIn) {
      gain.gain.setValueAtTime(baseVol, tEnd - fadeOut);
    }
    gain.gain.linearRampToValueAtTime(0.0001, tEnd);

    lastNode.connect(gain);
    gain.connect(offline.destination);

    source.start(tStart, baseSrcOffset, sourceSpan);
  }

  onProgress?.(35);
  const rendered = await offline.startRendering();
  onProgress?.(65);
  return rendered;
}

export function encodeAudioBufferToWav(buffer: AudioBuffer): Blob {
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const length = buffer.length;
  const bytesPerSample = 2; // 16-bit PCM
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = length * blockAlign;
  const arrayBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(arrayBuffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const channels: Float32Array[] = [];
  for (let c = 0; c < numChannels; c++) {
    channels.push(buffer.getChannelData(c));
  }

  let offset = 44;
  for (let i = 0; i < length; i++) {
    for (let c = 0; c < numChannels; c++) {
      const s = Math.max(-1, Math.min(1, channels[c][i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([arrayBuffer], { type: 'audio/wav' });
}

function floatToInt16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

export async function encodeAudioBufferToMp3(
  buffer: AudioBuffer,
  kbps = 192,
  onProgress?: (pct: number) => void
): Promise<Blob> {
  const numChannels = Math.min(2, buffer.numberOfChannels);
  const left = floatToInt16(buffer.getChannelData(0));
  const right = numChannels === 2 ? floatToInt16(buffer.getChannelData(1)) : undefined;

  const encoder = new Mp3Encoder(numChannels, buffer.sampleRate, kbps);
  const chunks: Uint8Array[] = [];
  const blockSize = 1152;
  const totalBlocks = Math.ceil(left.length / blockSize);

  for (let i = 0, b = 0; i < left.length; i += blockSize, b++) {
    const leftSlice = left.subarray(i, i + blockSize);
    const mp3buf =
      numChannels === 2 && right
        ? encoder.encodeBuffer(leftSlice, right.subarray(i, i + blockSize))
        : encoder.encodeBuffer(leftSlice);
    if (mp3buf.length > 0) {
      chunks.push(new Uint8Array(mp3buf.buffer, mp3buf.byteOffset, mp3buf.byteLength));
    }
    if (b % 64 === 0) {
      onProgress?.(65 + Math.round((b / Math.max(1, totalBlocks)) * 33));
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  const endBuf = encoder.flush();
  if (endBuf.length > 0) {
    chunks.push(new Uint8Array(endBuf.buffer, endBuf.byteOffset, endBuf.byteLength));
  }

  onProgress?.(100);
  return new Blob(chunks as BlobPart[], { type: 'audio/mpeg' });
}

export async function exportTimelineToWav(
  clips: TimelineClip[],
  assets: Map<string, MediaAsset>,
  trackStates: Record<TrackId, TrackState>,
  onProgress?: (pct: number) => void
): Promise<Blob> {
  const mix = await renderTimelineAudioMix(clips, assets, trackStates, 48000, onProgress);
  const wav = encodeAudioBufferToWav(mix);
  onProgress?.(100);
  return wav;
}

export async function exportTimelineToMp3(
  clips: TimelineClip[],
  assets: Map<string, MediaAsset>,
  trackStates: Record<TrackId, TrackState>,
  kbps = 192,
  onProgress?: (pct: number) => void
): Promise<Blob> {
  const mix = await renderTimelineAudioMix(clips, assets, trackStates, 44100, onProgress);
  return encodeAudioBufferToMp3(mix, kbps, onProgress);
}
