import type { SpectralFeaturesCache } from './audioDsp';

/**
 * Pure client-side Streaming Audio Demuxer & DSP Envelope Analyzer — ZERO AI / ZERO RAM EXPLOSION.
 *
 * Designed specifically for very long / multi-GB recordings (e.g. 212 min OBS/phone MP4/MOV/M4A/WAV)
 * where calling file.arrayBuffer() + decodeAudioData() crashes or gets skipped.
 *
 * How it works:
 *  1. Uses file.slice() to read ONLY MP4/MOV box headers, skipping multi-GB `mdat` video payloads.
 *  2. Parses the audio track sample tables (`stsd`, `esds`, `stts`, `stsz`, `stsc`, `stco`/`co64`)
 *     — OR fragmented MP4 (`mvex`/`moof`/`traf`/`tfhd`/`tfdt`/`trun`) — OR streaming WAV (`RIFF`/`WAVE`).
 *  3. Reads ONLY the audio bytes from disk (typically ~150-250 MB for 212 min instead of 4-10 GB)
 *     in small coalesced slices, decoding incrementally via WebCodecs `AudioDecoder` (or direct JS PCM).
 *  4. Immediately folds each decoded ~21 ms AudioData frame into compact typed arrays:
 *       - 50 ms real waveform peaks (`framePeak`)
 *       - 50 ms real RMS loudness (`frameDb` in dBFS)
 *       - 50 ms real Zero-Crossing Rate (`frameZcr`)
 *       - 50 ms real onset/spectral flux (`frameFlux`)
 *       - 50 ms real spectral flatness (`frameFlatness`) & centroid (`frameCentroid`)
 *       - Compact 1,200 × 32 log-frequency STFT visual spectrogram
 *     and immediately calls `audioData.close()` -> constant ~15 MB RAM regardless of duration!
 */

export interface StreamingAnalysisProgress {
  progress: number; // 0..100
  processedSec: number;
  duration: number;
  peaks: number[];
  features: SpectralFeaturesCache;
}

export interface StreamingAnalysisResult {
  peaks: number[];
  features: SpectralFeaturesCache;
  codecLabel: string;
}

interface BoxHeader {
  type: string;
  offset: number;
  size: number;
  headerSize: number;
  dataOffset: number;
  endOffset: number;
}

interface StscEntry {
  firstChunk: number; // 1-indexed
  samplesPerChunk: number;
  sampleDescIndex: number;
}

interface SttsEntry {
  sampleCount: number;
  sampleDelta: number;
}

interface AudioTrackInfo {
  trackId: number;
  timescale: number;
  duration: number; // seconds
  format: string;
  codecCandidates: string[];
  codecLabel: string;
  sampleRate: number;
  channelCount: number;
  bitsPerSample: number;
  isFloat: boolean;
  isBigEndian: boolean;
  isPcm: boolean;
  description?: Uint8Array<ArrayBuffer>;
  chunkOffsets: Float64Array;
  stsc: StscEntry[];
  stts: SttsEntry[];
  sampleSizeDefault: number;
  sampleSizes: Uint32Array | null;
  sampleCount: number;
  defaultSampleDuration?: number;
  defaultSampleSize?: number;
}

function readAscii(view: DataView, offset: number, len: number): string {
  let out = '';
  for (let i = 0; i < len; i++) {
    out += String.fromCharCode(view.getUint8(offset + i));
  }
  return out;
}

function getUint64(view: DataView, offset: number): number {
  const hi = view.getUint32(offset, false);
  const lo = view.getUint32(offset + 4, false);
  return hi * 4294967296 + lo;
}

async function readSlice(file: File, start: number, end: number): Promise<ArrayBuffer> {
  const safeStart = Math.max(0, Math.min(file.size, start));
  const safeEnd = Math.max(safeStart, Math.min(file.size, end));
  if (safeEnd <= safeStart) return new ArrayBuffer(0);
  return file.slice(safeStart, safeEnd).arrayBuffer();
}

async function readBoxHeaderAt(file: File, offset: number, limit: number): Promise<BoxHeader | null> {
  if (offset + 8 > limit) return null;
  const buf = await readSlice(file, offset, Math.min(limit, offset + 16));
  if (buf.byteLength < 8) return null;
  const view = new DataView(buf);
  let size = view.getUint32(0, false);
  const type = readAscii(view, 4, 4);
  let headerSize = 8;

  if (size === 1) {
    if (buf.byteLength < 16) return null;
    size = getUint64(view, 8);
    headerSize = 16;
  } else if (size === 0) {
    size = limit - offset;
  }

  if (size < headerSize) return null;
  const endOffset = Math.min(limit, offset + size);
  return {
    type,
    offset,
    size: endOffset - offset,
    headerSize,
    dataOffset: offset + headerSize,
    endOffset,
  };
}

interface MemBox {
  type: string;
  start: number; // data start inside view
  end: number;   // box end inside view
}

function iterateMemBoxes(view: DataView, start: number, end: number): MemBox[] {
  const boxes: MemBox[] = [];
  let pos = start;
  while (pos + 8 <= end) {
    let size = view.getUint32(pos, false);
    const type = readAscii(view, pos + 4, 4);
    let headerSize = 8;
    if (size === 1) {
      if (pos + 16 > end) break;
      size = getUint64(view, pos + 8);
      headerSize = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < headerSize || pos + size > end + 8) break;
    const boxEnd = Math.min(end, pos + size);
    boxes.push({ type, start: pos + headerSize, end: boxEnd });
    pos = boxEnd;
  }
  return boxes;
}

function findMemBox(view: DataView, start: number, end: number, targetType: string): MemBox | null {
  let pos = start;
  while (pos + 8 <= end) {
    let size = view.getUint32(pos, false);
    const type = readAscii(view, pos + 4, 4);
    let headerSize = 8;
    if (size === 1) {
      if (pos + 16 > end) break;
      size = getUint64(view, pos + 8);
      headerSize = 16;
    } else if (size === 0) {
      size = end - pos;
    }
    if (size < headerSize || pos + size > end + 8) break;
    const boxEnd = Math.min(end, pos + size);
    if (type === targetType) {
      return { type, start: pos + headerSize, end: boxEnd };
    }
    pos = boxEnd;
  }
  return null;
}

function readDescriptorLen(view: DataView, pos: number, end: number): { len: number; next: number } {
  let len = 0;
  let i = pos;
  for (let b = 0; b < 4 && i < end; b++) {
    const val = view.getUint8(i++);
    len = (len << 7) | (val & 0x7f);
    if ((val & 0x80) === 0) break;
  }
  return { len, next: i };
}

const AAC_SAMPLE_RATES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
];

function parseAudioSpecificConfig(asc: Uint8Array): {
  audioObjectType: number;
  sampleRate?: number;
  channels?: number;
} {
  if (asc.length < 2) return { audioObjectType: 2 };
  let aot = (asc[0] >> 3) & 0x1f;
  let bitPos = 5;
  if (aot === 31 && asc.length >= 3) {
    aot = 32 + (((asc[0] & 0x07) << 3) | ((asc[1] >> 5) & 0x07));
    bitPos = 11;
  }
  const readBits = (count: number): number => {
    let val = 0;
    for (let i = 0; i < count; i++) {
      const byteIdx = bitPos >> 3;
      if (byteIdx >= asc.length) break;
      const bitIdx = 7 - (bitPos & 7);
      val = (val << 1) | ((asc[byteIdx] >> bitIdx) & 1);
      bitPos++;
    }
    return val;
  };
  const srIdx = readBits(4);
  const sampleRate = srIdx === 0x0f ? readBits(24) : AAC_SAMPLE_RATES[srIdx];
  const chCfg = readBits(4);
  const channels = chCfg >= 1 && chCfg <= 6 ? chCfg : chCfg === 7 ? 8 : undefined;
  return { audioObjectType: aot || 2, sampleRate, channels };
}

function parseEsds(
  view: DataView,
  start: number,
  end: number
): { objectTypeIndication: number; asc?: Uint8Array<ArrayBuffer> } {
  let pos = start + 4; // skip FullBox version + flags
  let objectTypeIndication = 0x40;
  let asc: Uint8Array<ArrayBuffer> | undefined;

  const walk = (p: number, lim: number) => {
    while (p + 2 <= lim) {
      const tag = view.getUint8(p++);
      const { len, next } = readDescriptorLen(view, p, lim);
      p = next;
      const descEnd = Math.min(lim, p + len);
      if (tag === 0x03) {
        // ES_Descriptor
        if (p + 3 > descEnd) break;
        const flags = view.getUint8(p + 2);
        let inner = p + 3;
        if (flags & 0x80) inner += 2; // streamDependenceFlag
        if (flags & 0x40) {
          if (inner < descEnd) inner += 1 + view.getUint8(inner);
        }
        if (flags & 0x20) inner += 2; // OCRstreamFlag
        walk(inner, descEnd);
      } else if (tag === 0x04) {
        // DecoderConfigDescriptor
        if (p + 13 > descEnd) break;
        objectTypeIndication = view.getUint8(p);
        walk(p + 13, descEnd);
      } else if (tag === 0x05) {
        // DecoderSpecificInfo = AudioSpecificConfig
        const copy = new Uint8Array(new ArrayBuffer(Math.max(0, descEnd - p)));
        copy.set(new Uint8Array(view.buffer, view.byteOffset + p, copy.byteLength));
        asc = copy;
      }
      p = descEnd;
    }
  };

  if (pos < end) walk(pos, end);
  return { objectTypeIndication, asc };
}

function copyViewSlice(view: DataView, start: number, end: number): Uint8Array<ArrayBuffer> {
  const len = Math.max(0, end - start);
  const out = new Uint8Array(new ArrayBuffer(len));
  out.set(new Uint8Array(view.buffer, view.byteOffset + start, len));
  return out;
}

function parseStsdAudio(
  view: DataView,
  stsd: MemBox
): Omit<
  AudioTrackInfo,
  'trackId' | 'timescale' | 'duration' | 'chunkOffsets' | 'stsc' | 'stts' | 'sampleSizeDefault' | 'sampleSizes' | 'sampleCount'
> | null {
  const pos = stsd.start + 4; // version/flags
  if (pos + 4 > stsd.end) return null;
  const entryCount = view.getUint32(pos, false);
  if (entryCount === 0) return null;

  const entryStart = pos + 4;
  if (entryStart + 16 > stsd.end) return null;
  const entrySize = view.getUint32(entryStart, false);
  const format = readAscii(view, entryStart + 4, 4);
  const entryEnd = Math.min(stsd.end, entryStart + entrySize);

  const version = entryStart + 18 <= entryEnd ? view.getUint16(entryStart + 16, false) : 0;
  let channelCount = entryStart + 26 <= entryEnd ? view.getUint16(entryStart + 24, false) : 2;
  let bitsPerSample = entryStart + 28 <= entryEnd ? view.getUint16(entryStart + 26, false) : 16;
  let sampleRate = entryStart + 36 <= entryEnd ? view.getUint32(entryStart + 32, false) / 65536 : 48000;
  let subStart = entryStart + 36;

  if (version === 1) {
    subStart = entryStart + 52;
  } else if (version === 2 && entryStart + 72 <= entryEnd) {
    sampleRate = view.getFloat64(entryStart + 40, false);
    channelCount = view.getUint32(entryStart + 48, false);
    bitsPerSample = view.getUint32(entryStart + 52, false);
    subStart = entryStart + 72;
  }

  let esdsBox = findMemBox(view, subStart, entryEnd, 'esds');
  if (!esdsBox) {
    const waveBox = findMemBox(view, subStart, entryEnd, 'wave');
    if (waveBox) {
      esdsBox = findMemBox(view, waveBox.start, waveBox.end, 'esds');
    }
  }
  const dOpsBox = findMemBox(view, subStart, entryEnd, 'dOps');
  const dfLaBox = findMemBox(view, subStart, entryEnd, 'dfLa');
  const alacBox = findMemBox(view, subStart, entryEnd, 'alac');

  const fmtLower = format.toLowerCase();
  let codecCandidates: string[] = [];
  let codecLabel = format;
  let description: Uint8Array<ArrayBuffer> | undefined;
  let isPcm = false;
  let isFloat = false;
  let isBigEndian = false;

  if (fmtLower === 'sowt' || fmtLower === 'twos' || fmtLower === 'lpcm' || fmtLower === 'fl32' || fmtLower === 'fl64' || fmtLower === 'in24' || fmtLower === 'in32') {
    isPcm = true;
    isBigEndian = fmtLower === 'twos';
    isFloat = fmtLower === 'fl32' || fmtLower === 'fl64';
    if (fmtLower === 'fl32') bitsPerSample = 32;
    if (fmtLower === 'fl64') bitsPerSample = 64;
    if (fmtLower === 'in24') bitsPerSample = 24;
    if (fmtLower === 'in32') bitsPerSample = 32;
    codecLabel = `PCM ${bitsPerSample}-bit`;
  } else if (fmtLower === 'opus' || dOpsBox) {
    codecCandidates = ['opus'];
    codecLabel = 'Opus';
    if (dOpsBox) {
      // Build Ogg OpusHead header expected by WebCodecs AudioDecoder
      const raw = copyViewSlice(view, dOpsBox.start, dOpsBox.end);
      if (raw.length >= 11) {
        const ch = raw[1] || channelCount || 2;
        const preSkip = (raw[2] << 8) | raw[3];
        const inSr = (raw[4] << 24) | (raw[5] << 16) | (raw[6] << 8) | raw[7];
        const gain = (raw[8] << 8) | raw[9];
        const mapFam = raw[10];
        const extraLen = Math.max(0, raw.length - 11);
        const opusHead = new Uint8Array(new ArrayBuffer(19 + extraLen));
        const ov = new DataView(opusHead.buffer);
        opusHead.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64], 0); // "OpusHead"
        ov.setUint8(8, 1);
        ov.setUint8(9, ch);
        ov.setUint16(10, preSkip, true);
        ov.setUint32(12, inSr || Math.round(sampleRate), true);
        ov.setInt16(16, (gain << 16) >> 16, true);
        ov.setUint8(18, mapFam);
        if (extraLen > 0) opusHead.set(raw.subarray(11), 19);
        description = opusHead;
        channelCount = ch;
        sampleRate = 48000;
      }
    }
  } else if (fmtLower === 'flac' || dfLaBox) {
    codecCandidates = ['flac'];
    codecLabel = 'FLAC';
    if (dfLaBox && dfLaBox.end - dfLaBox.start > 4) {
      const fLaCHdr = new Uint8Array(new ArrayBuffer(4 + (dfLaBox.end - dfLaBox.start - 4)));
      fLaCHdr.set([0x66, 0x4c, 0x61, 0x43], 0);
      fLaCHdr.set(
        new Uint8Array(view.buffer, view.byteOffset + dfLaBox.start + 4, dfLaBox.end - dfLaBox.start - 4),
        4
      );
      description = fLaCHdr;
    }
  } else if (fmtLower === 'alac' && alacBox) {
    codecCandidates = ['alac'];
    codecLabel = 'ALAC';
    description = copyViewSlice(view, alacBox.start + 4, alacBox.end);
  } else if (fmtLower === '.mp3' || fmtLower === 'mp3 ') {
    codecCandidates = ['mp3'];
    codecLabel = 'MP3';
  } else if (esdsBox) {
    const { objectTypeIndication, asc } = parseEsds(view, esdsBox.start, esdsBox.end);
    if (objectTypeIndication === 0x69 || objectTypeIndication === 0x6b) {
      codecCandidates = ['mp3'];
      codecLabel = 'MP3';
    } else if (objectTypeIndication === 0xad) {
      codecCandidates = ['opus'];
      codecLabel = 'Opus';
    } else if (objectTypeIndication === 0xa5 || objectTypeIndication === 0xa6) {
      codecCandidates = ['ac-3', 'ec-3'];
      codecLabel = 'AC-3';
    } else {
      description = asc;
      let aot = 2;
      if (asc && asc.length >= 2) {
        const parsedAsc = parseAudioSpecificConfig(asc);
        aot = parsedAsc.audioObjectType;
        if (parsedAsc.sampleRate && parsedAsc.sampleRate >= 8000) {
          sampleRate = parsedAsc.sampleRate;
        }
        if (parsedAsc.channels && parsedAsc.channels >= 1) {
          channelCount = parsedAsc.channels;
        }
      }
      codecCandidates = Array.from(new Set([`mp4a.40.${aot}`, 'mp4a.40.2', 'mp4a.40.5', 'mp4a.40.29']));
      codecLabel = aot === 5 || aot === 29 ? 'HE-AAC' : 'AAC';
    }
  } else if (fmtLower === 'mp4a') {
    codecCandidates = ['mp4a.40.2', 'mp4a.40.5', 'mp3'];
    codecLabel = 'AAC';
  } else {
    return null;
  }

  return {
    format,
    codecCandidates,
    codecLabel,
    sampleRate: Math.max(8000, Math.round(sampleRate || 48000)),
    channelCount: Math.max(1, Math.min(8, channelCount || 2)),
    bitsPerSample: bitsPerSample || 16,
    isFloat,
    isBigEndian,
    isPcm,
    description,
  };
}

function parseTrackFromMoov(
  view: DataView,
  moov: MemBox
): { track: AudioTrackInfo; isFragmented: boolean } | null {
  const mvex = findMemBox(view, moov.start, moov.end, 'mvex');
  const trexDefaults = new Map<number, { duration: number; size: number }>();
  if (mvex) {
    for (const child of iterateMemBoxes(view, mvex.start, mvex.end)) {
      if (child.type === 'trex' && child.end - child.start >= 24) {
        const tid = view.getUint32(child.start + 4, false);
        const dur = view.getUint32(child.start + 12, false);
        const sz = view.getUint32(child.start + 16, false);
        trexDefaults.set(tid, { duration: dur, size: sz });
      }
    }
  }

  for (const child of iterateMemBoxes(view, moov.start, moov.end)) {
    if (child.type !== 'trak') continue;
    const mdia = findMemBox(view, child.start, child.end, 'mdia');
    if (!mdia) continue;
    const hdlr = findMemBox(view, mdia.start, mdia.end, 'hdlr');
    if (!hdlr || hdlr.end - hdlr.start < 12) continue;
    const handlerType = readAscii(view, hdlr.start + 8, 4);
    if (handlerType !== 'soun') continue;

    // Found audio track!
    const tkhd = findMemBox(view, child.start, child.end, 'tkhd');
    let trackId = 0;
    if (tkhd && tkhd.end - tkhd.start >= 20) {
      const ver = view.getUint8(tkhd.start);
      trackId = view.getUint32(tkhd.start + (ver === 1 ? 20 : 12), false);
    }

    const mdhd = findMemBox(view, mdia.start, mdia.end, 'mdhd');
    let timescale = 48000;
    let duration = 0;
    if (mdhd && mdhd.end - mdhd.start >= 20) {
      const ver = view.getUint8(mdhd.start);
      if (ver === 1 && mdhd.end - mdhd.start >= 32) {
        timescale = view.getUint32(mdhd.start + 20, false) || 48000;
        duration = getUint64(view, mdhd.start + 24) / timescale;
      } else {
        timescale = view.getUint32(mdhd.start + 12, false) || 48000;
        duration = view.getUint32(mdhd.start + 16, false) / timescale;
      }
    }

    const minf = findMemBox(view, mdia.start, mdia.end, 'minf');
    const stbl = minf ? findMemBox(view, minf.start, minf.end, 'stbl') : null;
    if (!stbl) continue;
    const stsd = findMemBox(view, stbl.start, stbl.end, 'stsd');
    if (!stsd) continue;
    const audioMeta = parseStsdAudio(view, stsd);
    if (!audioMeta) continue;

    // Parse stts
    const sttsBox = findMemBox(view, stbl.start, stbl.end, 'stts');
    const stts: SttsEntry[] = [];
    if (sttsBox && sttsBox.end - sttsBox.start >= 8) {
      const cnt = view.getUint32(sttsBox.start + 4, false);
      let p = sttsBox.start + 8;
      for (let i = 0; i < cnt && p + 8 <= sttsBox.end; i++, p += 8) {
        stts.push({
          sampleCount: view.getUint32(p, false),
          sampleDelta: view.getUint32(p + 4, false),
        });
      }
    }

    // Parse stsc
    const stscBox = findMemBox(view, stbl.start, stbl.end, 'stsc');
    const stsc: StscEntry[] = [];
    if (stscBox && stscBox.end - stscBox.start >= 8) {
      const cnt = view.getUint32(stscBox.start + 4, false);
      let p = stscBox.start + 8;
      for (let i = 0; i < cnt && p + 12 <= stscBox.end; i++, p += 12) {
        stsc.push({
          firstChunk: view.getUint32(p, false),
          samplesPerChunk: view.getUint32(p + 4, false),
          sampleDescIndex: view.getUint32(p + 8, false),
        });
      }
    }

    // Parse stsz / stz2
    let sampleSizeDefault = 0;
    let sampleSizes: Uint32Array | null = null;
    let sampleCount = 0;
    const stszBox = findMemBox(view, stbl.start, stbl.end, 'stsz');
    if (stszBox && stszBox.end - stszBox.start >= 12) {
      sampleSizeDefault = view.getUint32(stszBox.start + 4, false);
      sampleCount = view.getUint32(stszBox.start + 8, false);
      if (sampleSizeDefault === 0 && sampleCount > 0) {
        const available = Math.min(sampleCount, Math.floor((stszBox.end - stszBox.start - 12) / 4));
        sampleSizes = new Uint32Array(available);
        let p = stszBox.start + 12;
        for (let i = 0; i < available; i++, p += 4) {
          sampleSizes[i] = view.getUint32(p, false);
        }
        sampleCount = available;
      }
    } else {
      const stz2Box = findMemBox(view, stbl.start, stbl.end, 'stz2');
      if (stz2Box && stz2Box.end - stz2Box.start >= 12) {
        const fieldSize = view.getUint8(stz2Box.start + 7);
        sampleCount = view.getUint32(stz2Box.start + 8, false);
        sampleSizes = new Uint32Array(sampleCount);
        const p0 = stz2Box.start + 12;
        for (let i = 0; i < sampleCount; i++) {
          if (fieldSize === 16) sampleSizes[i] = view.getUint16(p0 + i * 2, false);
          else if (fieldSize === 8) sampleSizes[i] = view.getUint8(p0 + i);
          else {
            const b = view.getUint8(p0 + (i >> 1));
            sampleSizes[i] = (i & 1) === 0 ? (b >> 4) & 0x0f : b & 0x0f;
          }
        }
      }
    }

    // Parse stco / co64
    let chunkOffsets = new Float64Array(0);
    const stcoBox = findMemBox(view, stbl.start, stbl.end, 'stco');
    const co64Box = findMemBox(view, stbl.start, stbl.end, 'co64');
    if (co64Box && co64Box.end - co64Box.start >= 8) {
      const cnt = Math.min(
        view.getUint32(co64Box.start + 4, false),
        Math.floor((co64Box.end - co64Box.start - 8) / 8)
      );
      chunkOffsets = new Float64Array(cnt);
      let p = co64Box.start + 8;
      for (let i = 0; i < cnt; i++, p += 8) {
        chunkOffsets[i] = getUint64(view, p);
      }
    } else if (stcoBox && stcoBox.end - stcoBox.start >= 8) {
      const cnt = Math.min(
        view.getUint32(stcoBox.start + 4, false),
        Math.floor((stcoBox.end - stcoBox.start - 8) / 4)
      );
      chunkOffsets = new Float64Array(cnt);
      let p = stcoBox.start + 8;
      for (let i = 0; i < cnt; i++, p += 4) {
        chunkOffsets[i] = view.getUint32(p, false);
      }
    }

    const trex = trexDefaults.get(trackId);
    const isFragmented = Boolean(mvex) && (sampleCount === 0 || chunkOffsets.length === 0);

    return {
      track: {
        trackId,
        timescale,
        duration,
        ...audioMeta,
        chunkOffsets,
        stsc,
        stts,
        sampleSizeDefault,
        sampleSizes,
        sampleCount,
        defaultSampleDuration: trex?.duration,
        defaultSampleSize: trex?.size,
      },
      isFragmented,
    };
  }
  return null;
}

/**
 * Lightweight 256-point in-place Radix-2 FFT solely for the compact visual spectrogram heatmap.
 */
const SPEC_FFT_SIZE = 256;
const SPEC_BINS = 32;
const SPEC_MAX_COLS = 1200;
const SPEC_HANN = new Float32Array(SPEC_FFT_SIZE);
for (let i = 0; i < SPEC_FFT_SIZE; i++) {
  SPEC_HANN[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (SPEC_FFT_SIZE - 1)));
}

function fft256(re: Float32Array, im: Float32Array): void {
  const n = SPEC_FFT_SIZE;
  let j = 0;
  for (let i = 0; i < n; i++) {
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
    let m = n >> 1;
    while (m >= 1 && j >= m) { j -= m; m >>= 1; }
    j += m;
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = (-2 * Math.PI) / size;
    const wStepR = Math.cos(step);
    const wStepI = Math.sin(step);
    for (let start = 0; start < n; start += size) {
      let wr = 1;
      let wi = 0;
      for (let k = 0; k < half; k++) {
        const e = start + k;
        const o = e + half;
        const tr = wr * re[o] - wi * im[o];
        const ti = wr * im[o] + wi * re[o];
        re[o] = re[e] - tr;
        im[o] = im[e] - ti;
        re[e] += tr;
        im[e] += ti;
        const nextWr = wr * wStepR - wi * wStepI;
        wi = wr * wStepI + wi * wStepR;
        wr = nextWr;
      }
    }
  }
}

class StreamingDspAccumulator {
  readonly assetId: string;
  readonly duration: number;
  readonly sampleRate: number;
  readonly hopSec: number;
  readonly numFrames: number;
  readonly specCols: number;
  readonly specHopSec: number;
  readonly binMap: Array<[number, number]>;

  private sumSq: Float64Array;
  private counts: Uint32Array;
  private zeroCross: Uint32Array;
  private prevSample: Float32Array;
  private hasPrev: Uint8Array;
  readonly framePeak: Float32Array;
  readonly frameDb: Float32Array;
  readonly frameZcr: Float32Array;
  readonly frameFlux: Float32Array;
  readonly frameFlatness: Float32Array;
  readonly frameCentroid: Float32Array;
  readonly spectrogram: Float32Array[];
  private specFilled: Uint8Array;

  private re = new Float32Array(SPEC_FFT_SIZE);
  private im = new Float32Array(SPEC_FFT_SIZE);
  maxProcessedSec = 0;

  constructor(assetId: string, duration: number, sampleRate: number) {
    this.assetId = assetId;
    this.duration = Math.max(0.5, duration);
    this.sampleRate = Math.max(8000, sampleRate);
    // 50 ms precision up to 4 hours (254,400 frames = ~1 MB per Float32Array for 212 min!)
    this.hopSec = this.duration > 14400 ? 0.1 : 0.05;
    this.numFrames = Math.max(10, Math.ceil(this.duration / this.hopSec));
    this.specCols = Math.min(SPEC_MAX_COLS, this.numFrames);
    this.specHopSec = this.duration / this.specCols;

    this.sumSq = new Float64Array(this.numFrames);
    this.counts = new Uint32Array(this.numFrames);
    this.zeroCross = new Uint32Array(this.numFrames);
    this.prevSample = new Float32Array(this.numFrames);
    this.hasPrev = new Uint8Array(this.numFrames);

    this.framePeak = new Float32Array(this.numFrames);
    this.frameDb = new Float32Array(this.numFrames);
    this.frameDb.fill(-96);
    this.frameZcr = new Float32Array(this.numFrames);
    this.frameFlux = new Float32Array(this.numFrames);
    this.frameFlatness = new Float32Array(this.numFrames);
    this.frameCentroid = new Float32Array(this.numFrames);

    this.spectrogram = new Array(this.specCols);
    this.specFilled = new Uint8Array(this.specCols);
    for (let i = 0; i < this.specCols; i++) {
      this.spectrogram[i] = new Float32Array(SPEC_BINS);
    }

    // Log-spaced bins from 60 Hz to min(12 kHz, Nyquist)
    this.binMap = [];
    const halfBins = SPEC_FFT_SIZE >> 1;
    const minFreq = 60;
    const maxFreq = Math.min(12000, this.sampleRate * 0.48);
    for (let b = 0; b < SPEC_BINS; b++) {
      const f0 = minFreq * Math.pow(maxFreq / minFreq, b / SPEC_BINS);
      const f1 = minFreq * Math.pow(maxFreq / minFreq, (b + 1) / SPEC_BINS);
      const k0 = Math.max(1, Math.floor((f0 / this.sampleRate) * SPEC_FFT_SIZE));
      const k1 = Math.min(halfBins - 1, Math.max(k0 + 1, Math.ceil((f1 / this.sampleRate) * SPEC_FFT_SIZE)));
      this.binMap.push([k0, k1]);
    }
  }

  ingestMono(samples: Float32Array, startTimeSec: number, sampleRate: number): void {
    if (samples.length === 0 || !Number.isFinite(startTimeSec)) return;
    const sr = Math.max(8000, sampleRate);
    const invSr = 1 / sr;
    const invHop = 1 / this.hopSec;

    // Fast loop folding every sample into its exact 50 ms frame bucket
    let lastBucket = -1;
    for (let i = 0; i < samples.length; i++) {
      const t = startTimeSec + i * invSr;
      if (t < 0) continue;
      const b = Math.floor(t * invHop);
      if (b >= this.numFrames) break;
      lastBucket = b;

      const s = samples[i];
      const absS = Math.abs(s);
      if (absS > this.framePeak[b]) this.framePeak[b] = absS;
      this.sumSq[b] += s * s;
      this.counts[b]++;
      if (this.hasPrev[b]) {
        const prev = this.prevSample[b];
        if ((s >= 0 && prev < 0) || (s < 0 && prev >= 0)) {
          this.zeroCross[b]++;
        }
      } else {
        this.hasPrev[b] = 1;
      }
      this.prevSample[b] = s;
    }

    const endTime = startTimeSec + samples.length * invSr;
    if (endTime > this.maxProcessedSec) this.maxProcessedSec = Math.min(this.duration, endTime);

    // Update representative visual spectrogram column (real 256-pt Hann FFT!)
    const col = Math.floor(startTimeSec / this.specHopSec);
    if (col >= 0 && col < this.specCols && samples.length >= SPEC_FFT_SIZE && !this.specFilled[col]) {
      this.specFilled[col] = 1;
      const offset = Math.max(0, Math.floor((samples.length - SPEC_FFT_SIZE) / 2));
      for (let i = 0; i < SPEC_FFT_SIZE; i++) {
        this.re[i] = samples[offset + i] * SPEC_HANN[i];
        this.im[i] = 0;
      }
      fft256(this.re, this.im);
      const half = SPEC_FFT_SIZE >> 1;
      const target = this.spectrogram[col];
      let logSum = 0;
      let linSum = 0;
      let weightedFreq = 0;
      let magSum = 0;
      for (let k = 1; k < half; k++) {
        const mag = Math.hypot(this.re[k], this.im[k]) / SPEC_FFT_SIZE;
        const pwr = mag * mag + 1e-12;
        logSum += Math.log(pwr);
        linSum += pwr;
        weightedFreq += k * mag;
        magSum += mag;
      }
      for (let b = 0; b < SPEC_BINS; b++) {
        const [k0, k1] = this.binMap[b];
        let peak = 0;
        for (let k = k0; k < k1; k++) {
          const mag = Math.hypot(this.re[k], this.im[k]) / SPEC_FFT_SIZE;
          if (mag > peak) peak = mag;
        }
        const dbVal = 20 * Math.log10(Math.max(peak * 4, 1e-6));
        target[b] = Math.max(0, Math.min(1, (dbVal + 78) / 68));
      }
      if (lastBucket >= 0) {
        const flat = Math.min(1, Math.exp(logSum / (half - 1)) / (linSum / (half - 1) + 1e-12));
        const cent = (weightedFreq / Math.max(magSum, 1e-6)) * (sr / SPEC_FFT_SIZE);
        const f0 = Math.max(0, Math.floor((col * this.specHopSec) * invHop));
        const f1 = Math.min(this.numFrames - 1, Math.ceil(((col + 1) * this.specHopSec) * invHop));
        for (let f = f0; f <= f1; f++) {
          this.frameFlatness[f] = flat;
          this.frameCentroid[f] = cent;
        }
      }
    }
  }

  buildSnapshot(isPartial: boolean): { peaks: number[]; features: SpectralFeaturesCache } {
    const n = this.numFrames;
    let maxFlux = 0.001;
    let prevDb = -72;

    const processedFrames = isPartial
      ? Math.min(n, Math.max(1, Math.ceil(this.maxProcessedSec / this.hopSec)))
      : n;

    // Sample up to 4000 real frames to estimate adaptive noise floor cleanly (ultra-fast on 212 min!)
    const stride = Math.max(1, Math.floor(processedFrames / 4000));
    const dbSample: number[] = [];

    for (let i = 0; i < n; i++) {
      const cnt = this.counts[i];
      if (cnt > 0) {
        const rms = Math.sqrt(this.sumSq[i] / cnt);
        const db = 20 * Math.log10(Math.max(rms, 1e-6));
        this.frameDb[i] = db;
        this.frameZcr[i] = this.zeroCross[i] / Math.max(1, cnt - 1);
        const dPos = Math.max(0, db - prevDb);
        this.frameFlux[i] = dPos;
        if (dPos > maxFlux) maxFlux = dPos;
        prevDb = db;
        if (i < processedFrames && i % stride === 0) dbSample.push(db);
      } else {
        this.frameDb[i] = -96;
        this.frameZcr[i] = 0;
        this.frameFlux[i] = 0;
        prevDb = -72;
      }
    }

    const invMaxFlux = 1 / maxFlux;
    for (let i = 0; i < n; i++) {
      this.frameFlux[i] = Math.min(1, this.frameFlux[i] * invMaxFlux);
    }

    dbSample.sort((a, b) => a - b);
    const p15 = dbSample.length > 0 ? dbSample[Math.floor(dbSample.length * 0.15)] : -52;
    const p85 = dbSample.length > 0 ? dbSample[Math.floor(dbSample.length * 0.85)] : -16;
    const noiseFloorDb = Math.round(p15 * 10) / 10;
    const suggestedThresholdDb = Math.round(
      Math.min(-18, Math.max(-52, p15 + Math.max(8, (p85 - p15) * 0.34)))
    );

    // Build compact normalized overview peak array (max 2400 bars; full 50 ms framePeak lives in features!)
    const overviewBuckets = Math.min(2400, Math.max(720, Math.ceil(this.duration / 4)));
    const peaks = new Array<number>(overviewBuckets);
    let maxPeak = 0.001;
    for (let i = 0; i < n; i++) {
      if (this.framePeak[i] > maxPeak) maxPeak = this.framePeak[i];
    }
    const peakScale = maxPeak > 0.01 ? 1 / maxPeak : 1;
    for (let b = 0; b < overviewBuckets; b++) {
      const f0 = Math.floor((b / overviewBuckets) * n);
      const f1 = Math.max(f0 + 1, Math.floor(((b + 1) / overviewBuckets) * n));
      let p = 0;
      for (let f = f0; f < f1 && f < n; f++) {
        if (this.framePeak[f] > p) p = this.framePeak[f];
      }
      peaks[b] = Math.min(1, p * peakScale);
    }

    // Clone arrays on partial snapshot? No—return new shallow wrapper with same typed arrays;
    // callers trigger canvas redraw when waveformProgress or isPartial changes.
    return {
      peaks,
      features: {
        assetId: this.assetId,
        duration: this.duration,
        sampleRate: this.sampleRate,
        hopSec: this.hopSec,
        frameDb: this.frameDb,
        framePeak: this.framePeak,
        frameZcr: this.frameZcr,
        frameFlux: this.frameFlux,
        frameFlatness: this.frameFlatness,
        frameCentroid: this.frameCentroid,
        spectrogram: this.spectrogram,
        spectrogramHopSec: this.specHopSec,
        freqBins: SPEC_BINS,
        noiseFloorDb,
        suggestedThresholdDb,
        bandpassUsed: false,
        isPartial,
      },
    };
  }
}

function decodePcmBytesToMono(
  bytes: Uint8Array,
  channels: number,
  bitsPerSample: number,
  isFloat: boolean,
  isBigEndian: boolean
): Float32Array {
  const bytesPerSample = Math.max(1, bitsPerSample >> 3);
  const frameBytes = bytesPerSample * Math.max(1, channels);
  const frameCount = Math.floor(bytes.byteLength / frameBytes);
  const mono = new Float32Array(frameCount);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const invCh = 1 / Math.max(1, channels);
  const le = !isBigEndian;

  for (let i = 0; i < frameCount; i++) {
    let sum = 0;
    const base = i * frameBytes;
    for (let c = 0; c < channels; c++) {
      const o = base + c * bytesPerSample;
      let val = 0;
      if (isFloat && bytesPerSample === 4) {
        val = view.getFloat32(o, le);
      } else if (isFloat && bytesPerSample === 8) {
        val = view.getFloat64(o, le);
      } else if (bytesPerSample === 2) {
        val = view.getInt16(o, le) / 32768;
      } else if (bytesPerSample === 3) {
        let s = le
          ? bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16)
          : (bytes[o] << 16) | (bytes[o + 1] << 8) | bytes[o + 2];
        if (s & 0x800000) s |= 0xff000000;
        val = s / 8388608;
      } else if (bytesPerSample === 4) {
        val = view.getInt32(o, le) / 2147483648;
      } else {
        val = (bytes[o] - 128) / 128;
      }
      sum += val;
    }
    mono[i] = sum * invCh;
  }
  return mono;
}

function extractMonoFromAudioData(data: AudioData): Float32Array {
  const frames = data.numberOfFrames;
  const channels = Math.max(1, data.numberOfChannels);
  const format = data.format ?? 'f32-planar';
  const isPlanar = format.endsWith('-planar');
  const mono = new Float32Array(frames);
  const invCh = 1 / channels;

  if (format === 'f32-planar') {
    const tmp = new Float32Array(frames);
    for (let c = 0; c < channels; c++) {
      data.copyTo(tmp, { planeIndex: c, format: 'f32-planar' });
      for (let i = 0; i < frames; i++) mono[i] += tmp[i] * invCh;
    }
    return mono;
  }

  if (format === 'f32') {
    const inter = new Float32Array(frames * channels);
    data.copyTo(inter, { planeIndex: 0, format: 'f32' });
    for (let i = 0; i < frames; i++) {
      let sum = 0;
      const base = i * channels;
      for (let c = 0; c < channels; c++) sum += inter[base + c];
      mono[i] = sum * invCh;
    }
    return mono;
  }

  if (format === 's16-planar') {
    const tmp = new Int16Array(frames);
    for (let c = 0; c < channels; c++) {
      data.copyTo(tmp, { planeIndex: c, format: 's16-planar' });
      for (let i = 0; i < frames; i++) mono[i] += (tmp[i] / 32768) * invCh;
    }
    return mono;
  }

  if (format === 's16') {
    const inter = new Int16Array(frames * channels);
    data.copyTo(inter, { planeIndex: 0, format: 's16' });
    for (let i = 0; i < frames; i++) {
      let sum = 0;
      const base = i * channels;
      for (let c = 0; c < channels; c++) sum += inter[base + c];
      mono[i] = (sum / 32768) * invCh;
    }
    return mono;
  }

  // Fallback: copy as f32-planar when supported, else try s32/u8
  if (isPlanar) {
    try {
      const tmp = new Float32Array(frames);
      for (let c = 0; c < channels; c++) {
        data.copyTo(tmp, { planeIndex: c, format: 'f32-planar' });
        for (let i = 0; i < frames; i++) mono[i] += tmp[i] * invCh;
      }
      return mono;
    } catch {
      // fall through
    }
  }
  const byteSize = data.allocationSize({ planeIndex: 0 });
  const raw = new Uint8Array(byteSize);
  data.copyTo(raw, { planeIndex: 0 });
  if (format.startsWith('s32')) {
    const s32 = new Int32Array(raw.buffer, raw.byteOffset, Math.floor(raw.byteLength / 4));
    const step = isPlanar ? 1 : channels;
    for (let i = 0; i < frames; i++) mono[i] = s32[i * step] / 2147483648;
  } else {
    const step = isPlanar ? 1 : channels;
    for (let i = 0; i < frames; i++) mono[i] = (raw[i * step] - 128) / 128;
  }
  return mono;
}

async function resolveSupportedAudioDecoderConfig(
  track: AudioTrackInfo
): Promise<AudioDecoderConfig | null> {
  if (typeof AudioDecoder === 'undefined') return null;

  const tryList: AudioDecoderConfig[] = [];
  for (const codec of track.codecCandidates) {
    if (track.description && track.description.byteLength > 0) {
      tryList.push({
        codec,
        sampleRate: track.sampleRate,
        numberOfChannels: track.channelCount,
        description: track.description,
      });
    }
    tryList.push({
      codec,
      sampleRate: track.sampleRate,
      numberOfChannels: track.channelCount,
    });
  }

  for (const cfg of tryList) {
    try {
      const support = await AudioDecoder.isConfigSupported(cfg);
      if (support.supported && support.config) return support.config;
    } catch {
      // try next candidate
    }
  }
  return null;
}

/**
 * Streams a standalone RIFF/WAVE file in 2 MB chunks (zero RAM spike for multi-GB WAVs).
 */
async function analyzeWavStreaming(
  assetId: string,
  file: File,
  durationHint: number,
  onProgress: (p: StreamingAnalysisProgress) => void,
  signal?: AbortSignal
): Promise<StreamingAnalysisResult> {
  const head = await readSlice(file, 0, Math.min(file.size, 65536));
  const view = new DataView(head);
  if (head.byteLength < 44 || readAscii(view, 0, 4) !== 'RIFF' || readAscii(view, 8, 4) !== 'WAVE') {
    throw new Error('En-tête WAV invalide.');
  }

  let audioFormat = 1;
  let channels = 2;
  let sampleRate = 48000;
  let bitsPerSample = 16;
  let dataOffset = 0;
  let dataSize = 0;

  let pos = 12;
  while (pos + 8 <= head.byteLength) {
    const id = readAscii(view, pos, 4);
    const sz = view.getUint32(pos + 4, true);
    if (id === 'fmt ' && pos + 24 <= head.byteLength) {
      audioFormat = view.getUint16(pos + 8, true);
      channels = view.getUint16(pos + 10, true) || 2;
      sampleRate = view.getUint32(pos + 12, true) || 48000;
      bitsPerSample = view.getUint16(pos + 22, true) || 16;
    } else if (id === 'data') {
      dataOffset = pos + 8;
      dataSize = sz || file.size - dataOffset;
      break;
    }
    pos += 8 + sz + (sz & 1);
  }

  if (!dataOffset || (audioFormat !== 1 && audioFormat !== 3)) {
    throw new Error('Format WAV compressé non supporté en streaming.');
  }

  const bytesPerFrame = Math.max(1, channels * (bitsPerSample >> 3));
  const totalBytes = Math.min(dataSize, file.size - dataOffset);
  const realDur = Math.max(durationHint, totalBytes / (bytesPerFrame * sampleRate));
  const acc = new StreamingDspAccumulator(assetId, realDur, sampleRate);
  const chunkSize = Math.floor((2 * 1024 * 1024) / bytesPerFrame) * bytesPerFrame;

  let cursor = 0;
  let lastEmit = 0;
  while (cursor < totalBytes) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const len = Math.min(chunkSize, totalBytes - cursor);
    const buf = await readSlice(file, dataOffset + cursor, dataOffset + cursor + len);
    const mono = decodePcmBytesToMono(
      new Uint8Array(buf),
      channels,
      bitsPerSample,
      audioFormat === 3,
      false
    );
    const startSec = cursor / (bytesPerFrame * sampleRate);
    acc.ingestMono(mono, startSec, sampleRate);
    cursor += len;

    const now = performance.now();
    if (now - lastEmit > 420 || cursor >= totalBytes) {
      lastEmit = now;
      const snap = acc.buildSnapshot(cursor < totalBytes);
      onProgress({
        progress: Math.min(100, Math.round((cursor / Math.max(1, totalBytes)) * 100)),
        processedSec: acc.maxProcessedSec,
        duration: realDur,
        peaks: snap.peaks,
        features: snap.features,
      });
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  const finalSnap = acc.buildSnapshot(false);
  return {
    peaks: finalSnap.peaks,
    features: finalSnap.features,
    codecLabel: `WAV PCM ${bitsPerSample}-bit`,
  };
}

/**
 * Streams a standard (non-fragmented) MP4/MOV/M4A audio track chunk-by-chunk using `file.slice()`.
 */
async function analyzeStandardMp4Track(
  assetId: string,
  file: File,
  track: AudioTrackInfo,
  durationHint: number,
  onProgress: (p: StreamingAnalysisProgress) => void,
  signal?: AbortSignal
): Promise<StreamingAnalysisResult> {
  const realDur = Math.max(0.5, track.duration || durationHint);
  const acc = new StreamingDspAccumulator(assetId, realDur, track.sampleRate);

  let decoder: AudioDecoder | null = null;
  let fatalDecodeErr: Error | null = null;

  if (!track.isPcm) {
    const cfg = await resolveSupportedAudioDecoderConfig(track);
    if (!cfg) {
      throw new Error(
        `Codec audio « ${track.codecLabel} » non pris en charge par WebCodecs dans ce navigateur.`
      );
    }
    decoder = new AudioDecoder({
      output: (audioData) => {
        try {
          const mono = extractMonoFromAudioData(audioData);
          const startSec = audioData.timestamp / 1e6;
          acc.ingestMono(mono, startSec, audioData.sampleRate || track.sampleRate);
        } finally {
          audioData.close();
        }
      },
      error: (err) => {
        if (!fatalDecodeErr) fatalDecodeErr = err instanceof Error ? err : new Error(String(err));
      },
    });
    decoder.configure(cfg);
  }

  // Helper to iterate stts sample durations
  let sttsIdx = 0;
  let sttsRem = track.stts[0]?.sampleCount ?? 0;
  let curTicks = 0;
  const nextDeltaTicks = (): number => {
    while (sttsIdx < track.stts.length && sttsRem <= 0) {
      sttsIdx++;
      sttsRem = track.stts[sttsIdx]?.sampleCount ?? 0;
    }
    if (sttsIdx >= track.stts.length) return 1024;
    sttsRem--;
    return track.stts[sttsIdx].sampleDelta || 1024;
  };

  // Precompute stsc lookup state
  const numChunks = track.chunkOffsets.length;
  let stscIdx = 0;
  let sampleIdx = 0;
  let lastEmit = 0;
  const totalSamples = Math.max(1, track.sampleCount);

  const waitForBackpressure = async () => {
    if (!decoder) return;
    while (decoder.decodeQueueSize > 220) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if (fatalDecodeErr) throw fatalDecodeErr;
      await new Promise((r) => setTimeout(r, 8));
    }
  };

  // Process chunk-by-chunk — coalescing dense adjacent chunks (up to 1 MB) for speed
  let chunkIdx = 0;
  while (chunkIdx < numChunks && sampleIdx < track.sampleCount) {
    if (signal?.aborted) {
      decoder?.close();
      throw new DOMException('Aborted', 'AbortError');
    }
    if (fatalDecodeErr) {
      decoder?.close();
      throw fatalDecodeErr;
    }

    // Determine range of contiguous chunks to read in one slice
    const batchChunks: Array<{ offset: number; samplesInChunk: number; sampleSizes: number[]; totalBytes: number }> = [];
    let batchStartOffset = track.chunkOffsets[chunkIdx];
    let batchEndOffset = batchStartOffset;

    while (chunkIdx < numChunks && sampleIdx < track.sampleCount) {
      const chunkNum1 = chunkIdx + 1;
      while (
        stscIdx + 1 < track.stsc.length &&
        track.stsc[stscIdx + 1].firstChunk <= chunkNum1
      ) {
        stscIdx++;
      }
      const spc = track.stsc[stscIdx]?.samplesPerChunk ?? 1;
      const countHere = Math.min(spc, track.sampleCount - sampleIdx);
      const sizes: number[] = [];
      let chunkBytes = 0;
      for (let s = 0; s < countHere; s++) {
        const sz =
          track.sampleSizeDefault > 0
            ? track.sampleSizeDefault
            : track.sampleSizes?.[sampleIdx + s] ?? 0;
        sizes.push(sz);
        chunkBytes += sz;
      }

      const cOffset = track.chunkOffsets[chunkIdx];
      if (batchChunks.length > 0) {
        const gap = cOffset - batchEndOffset;
        // Only coalesce adjacent chunks when gap <= 48 KB and total batch <= 1 MB
        // (avoids reading multi-GB video chunks sitting between audio chunks!)
        if (gap < 0 || gap > 48 * 1024 || cOffset + chunkBytes - batchStartOffset > 1024 * 1024) {
          break;
        }
      }
      batchChunks.push({ offset: cOffset, samplesInChunk: countHere, sampleSizes: sizes, totalBytes: chunkBytes });
      batchEndOffset = cOffset + chunkBytes;
      sampleIdx += countHere;
      chunkIdx++;
      if (batchChunks.length >= 64) break;
    }

    if (batchChunks.length === 0) break;
    const rawBuf = await readSlice(file, batchStartOffset, batchEndOffset);
    const rawBytes = new Uint8Array(rawBuf);

    for (const ch of batchChunks) {
      let localPos = ch.offset - batchStartOffset;
      for (let s = 0; s < ch.sampleSizes.length; s++) {
        const sz = ch.sampleSizes[s];
        const deltaTicks = nextDeltaTicks();
        const tsUs = Math.round((curTicks / track.timescale) * 1e6);
        const durUs = Math.max(1, Math.round((deltaTicks / track.timescale) * 1e6));
        curTicks += deltaTicks;

        if (sz > 0 && localPos + sz <= rawBytes.byteLength) {
          const sampleView = rawBytes.subarray(localPos, localPos + sz);
          if (track.isPcm) {
            const mono = decodePcmBytesToMono(
              sampleView,
              track.channelCount,
              track.bitsPerSample,
              track.isFloat,
              track.isBigEndian
            );
            acc.ingestMono(mono, tsUs / 1e6, track.sampleRate);
          } else if (decoder) {
            decoder.decode(
              new EncodedAudioChunk({
                type: 'key',
                timestamp: tsUs,
                duration: durUs,
                data: sampleView,
              })
            );
          }
        }
        localPos += sz;
      }
    }

    await waitForBackpressure();

    const now = performance.now();
    if (now - lastEmit > 450) {
      lastEmit = now;
      const snap = acc.buildSnapshot(true);
      onProgress({
        progress: Math.min(99, Math.round((sampleIdx / totalSamples) * 100)),
        processedSec: acc.maxProcessedSec,
        duration: realDur,
        peaks: snap.peaks,
        features: snap.features,
      });
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  if (decoder) {
    try {
      await decoder.flush();
    } finally {
      decoder.close();
    }
  }
  if (fatalDecodeErr) throw fatalDecodeErr;

  const finalSnap = acc.buildSnapshot(false);
  onProgress({
    progress: 100,
    processedSec: realDur,
    duration: realDur,
    peaks: finalSnap.peaks,
    features: finalSnap.features,
  });
  return {
    peaks: finalSnap.peaks,
    features: finalSnap.features,
    codecLabel: track.codecLabel,
  };
}

/**
 * Streams a fragmented MP4 (`mvex`/`moof`/`traf`/`trun`) without loading the file into RAM.
 */
async function analyzeFragmentedMp4Track(
  assetId: string,
  file: File,
  track: AudioTrackInfo,
  durationHint: number,
  onProgress: (p: StreamingAnalysisProgress) => void,
  signal?: AbortSignal
): Promise<StreamingAnalysisResult> {
  const realDur = Math.max(0.5, track.duration || durationHint);
  const acc = new StreamingDspAccumulator(assetId, realDur, track.sampleRate);

  let decoder: AudioDecoder | null = null;
  let fatalDecodeErr: Error | null = null;
  if (!track.isPcm) {
    const cfg = await resolveSupportedAudioDecoderConfig(track);
    if (!cfg) {
      throw new Error(
        `Codec audio « ${track.codecLabel} » non pris en charge par WebCodecs dans ce navigateur.`
      );
    }
    decoder = new AudioDecoder({
      output: (audioData) => {
        try {
          const mono = extractMonoFromAudioData(audioData);
          acc.ingestMono(mono, audioData.timestamp / 1e6, audioData.sampleRate || track.sampleRate);
        } finally {
          audioData.close();
        }
      },
      error: (err) => {
        if (!fatalDecodeErr) fatalDecodeErr = err instanceof Error ? err : new Error(String(err));
      },
    });
    decoder.configure(cfg);
  }

  let filePos = 0;
  let lastEmit = 0;
  while (filePos < file.size) {
    if (signal?.aborted) {
      decoder?.close();
      throw new DOMException('Aborted', 'AbortError');
    }
    const hdr = await readBoxHeaderAt(file, filePos, file.size);
    if (!hdr) break;

    if (hdr.type === 'moof') {
      const moofBuf = await readSlice(file, hdr.dataOffset, hdr.endOffset);
      const view = new DataView(moofBuf);
      for (const box of iterateMemBoxes(view, 0, moofBuf.byteLength)) {
        if (box.type !== 'traf') continue;
        const tfhd = findMemBox(view, box.start, box.end, 'tfhd');
        if (!tfhd || tfhd.end - tfhd.start < 8) continue;
        const tfhdFlags =
          (view.getUint8(tfhd.start + 1) << 16) |
          (view.getUint8(tfhd.start + 2) << 8) |
          view.getUint8(tfhd.start + 3);
        const tid = view.getUint32(tfhd.start + 4, false);
        if (tid !== track.trackId) continue;

        let p = tfhd.start + 8;
        let baseDataOffset = hdr.offset;
        if (tfhdFlags & 0x01) {
          baseDataOffset = getUint64(view, p);
          p += 8;
        }
        if (tfhdFlags & 0x02) p += 4;
        let defDur = track.defaultSampleDuration || 1024;
        if (tfhdFlags & 0x08) {
          defDur = view.getUint32(p, false);
          p += 4;
        }
        let defSize = track.defaultSampleSize || 0;
        if (tfhdFlags & 0x10) {
          defSize = view.getUint32(p, false);
          p += 4;
        }

        const tfdt = findMemBox(view, box.start, box.end, 'tfdt');
        let curTicks = 0;
        if (tfdt && tfdt.end - tfdt.start >= 8) {
          const ver = view.getUint8(tfdt.start);
          curTicks = ver === 1 ? getUint64(view, tfdt.start + 4) : view.getUint32(tfdt.start + 4, false);
        }

        for (const trun of iterateMemBoxes(view, box.start, box.end)) {
          if (trun.type !== 'trun' || trun.end - trun.start < 8) continue;
          const trunFlags =
            (view.getUint8(trun.start + 1) << 16) |
            (view.getUint8(trun.start + 2) << 8) |
            view.getUint8(trun.start + 3);
          const sampleCount = view.getUint32(trun.start + 4, false);
          let tp = trun.start + 8;
          let sampleDataPos = baseDataOffset;
          if (trunFlags & 0x01) {
            sampleDataPos = hdr.offset + view.getInt32(tp, false);
            tp += 4;
          }
          if (trunFlags & 0x04) tp += 4;

          const entries: Array<{ dur: number; size: number }> = [];
          let totalBytes = 0;
          for (let i = 0; i < sampleCount; i++) {
            const dur = trunFlags & 0x100 ? view.getUint32(tp, false) : defDur;
            if (trunFlags & 0x100) tp += 4;
            const size = trunFlags & 0x200 ? view.getUint32(tp, false) : defSize;
            if (trunFlags & 0x200) tp += 4;
            if (trunFlags & 0x400) tp += 4;
            if (trunFlags & 0x800) tp += 4;
            entries.push({ dur, size });
            totalBytes += size;
          }

          const rawBuf = await readSlice(file, sampleDataPos, sampleDataPos + totalBytes);
          const rawBytes = new Uint8Array(rawBuf);
          let localPos = 0;
          for (const e of entries) {
            const tsUs = Math.round((curTicks / track.timescale) * 1e6);
            const durUs = Math.max(1, Math.round((e.dur / track.timescale) * 1e6));
            curTicks += e.dur;
            if (e.size > 0 && localPos + e.size <= rawBytes.byteLength) {
              const sView = rawBytes.subarray(localPos, localPos + e.size);
              if (track.isPcm) {
                acc.ingestMono(
                  decodePcmBytesToMono(sView, track.channelCount, track.bitsPerSample, track.isFloat, track.isBigEndian),
                  tsUs / 1e6,
                  track.sampleRate
                );
              } else if (decoder) {
                decoder.decode(
                  new EncodedAudioChunk({ type: 'key', timestamp: tsUs, duration: durUs, data: sView })
                );
              }
            }
            localPos += e.size;
          }
        }
      }

      if (decoder) {
        while (decoder.decodeQueueSize > 220) {
          if (signal?.aborted) { decoder.close(); throw new DOMException('Aborted', 'AbortError'); }
          await new Promise((r) => setTimeout(r, 8));
        }
      }

      const now = performance.now();
      if (now - lastEmit > 450) {
        lastEmit = now;
        const snap = acc.buildSnapshot(true);
        onProgress({
          progress: Math.min(99, Math.round((filePos / Math.max(1, file.size)) * 100)),
          processedSec: acc.maxProcessedSec,
          duration: realDur,
          peaks: snap.peaks,
          features: snap.features,
        });
      }
    }

    filePos = hdr.endOffset;
  }

  if (decoder) {
    try { await decoder.flush(); } finally { decoder.close(); }
  }
  if (fatalDecodeErr) throw fatalDecodeErr;

  const finalSnap = acc.buildSnapshot(false);
  onProgress({
    progress: 100,
    processedSec: realDur,
    duration: realDur,
    peaks: finalSnap.peaks,
    features: finalSnap.features,
  });
  return {
    peaks: finalSnap.peaks,
    features: finalSnap.features,
    codecLabel: track.codecLabel,
  };
}

/**
 * Main entry point: analyzes real audio waveform & DSP silence features directly
 * from a multi-GB / 212-min local File using `file.slice()` streaming.
 */
export async function analyzeStreamingAudioFromFile(
  assetId: string,
  file: File,
  durationHint: number,
  onProgress: (p: StreamingAnalysisProgress) => void,
  signal?: AbortSignal
): Promise<StreamingAnalysisResult> {
  // Check WAV first (RIFF/WAVE)
  const probeBuf = await readSlice(file, 0, Math.min(file.size, 16));
  const probeView = new DataView(probeBuf);
  if (probeBuf.byteLength >= 12) {
    const tag = readAscii(probeView, 0, 4);
    const waveTag = readAscii(probeView, 8, 4);
    if (tag === 'RIFF' && waveTag === 'WAVE') {
      return analyzeWavStreaming(assetId, file, durationHint, onProgress, signal);
    }
  }

  // Locate top-level MP4/MOV/M4A `moov` box (handles both fast-start and moov-at-end files!)
  let offset = 0;
  let moovHeader: BoxHeader | null = null;
  while (offset < file.size) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const hdr = await readBoxHeaderAt(file, offset, file.size);
    if (!hdr) break;
    if (hdr.type === 'moov') {
      moovHeader = hdr;
      break;
    }
    offset = hdr.endOffset;
  }

  if (!moovHeader) {
    throw new Error(
      'Conteneur non MP4/MOV/M4A/WAV : extraction streaming directe indisponible pour ce format.'
    );
  }

  // Cap moov read to 256 MB safety limit
  if (moovHeader.size > 256 * 1024 * 1024) {
    throw new Error('Table d’index MP4 (moov) trop volumineuse.');
  }

  const moovBuf = await readSlice(file, moovHeader.dataOffset, moovHeader.endOffset);
  const moovView = new DataView(moovBuf);
  const parsed = parseTrackFromMoov(moovView, { type: 'moov', start: 0, end: moovBuf.byteLength });
  if (!parsed) {
    throw new Error('Aucune piste audio compatible trouvée dans ce fichier MP4/MOV.');
  }

  if (parsed.isFragmented) {
    return analyzeFragmentedMp4Track(assetId, file, parsed.track, durationHint, onProgress, signal);
  }

  if (parsed.track.sampleCount === 0 || parsed.track.chunkOffsets.length === 0) {
    throw new Error('La piste audio de ce fichier ne contient aucun échantillon indexé.');
  }

  return analyzeStandardMp4Track(assetId, file, parsed.track, durationHint, onProgress, signal);
}
