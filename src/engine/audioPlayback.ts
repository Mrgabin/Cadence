import type { MediaAsset, TimelineClip, TrackId, TrackState } from '../types/editor';
import { clipDuration } from '../utils/time';
import { reverseAudioBuffer } from './audioSync';

/**
 * Web Audio Multi-Track Mixer (V1/V2 audio + A1/A2):
 *  - Volume, pan, 85Hz highpass, 3-band EQ, smooth micro-fades
 *  - Real AudioBuffer reversal when clip.reversed = true
 *  - Track mute awareness
 *  - Sidechain-style Audio Ducking (lowers ducked clips when primary voice peaks)
 *  - Exposes live RMS VU meter + FFT spectrum & waveform arrays for Audio Visualizer
 */
export class TimelineAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private activeSources: AudioBufferSourceNode[] = [];
  private meterBuffer = new Float32Array(256);
  private spectrumBuffer = new Uint8Array(128);
  private muted = false;
  private reversedCache = new Map<string, AudioBuffer>();

  public ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.masterGain.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public setMuted(muted: boolean): void {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 1, this.ctx.currentTime, 0.02);
    }
  }

  public stop(): void {
    for (const src of this.activeSources) {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // already stopped
      }
    }
    this.activeSources = [];
  }

  public clearReversedCache(assetId?: string): void {
    if (assetId) {
      this.reversedCache.delete(assetId);
    } else {
      this.reversedCache.clear();
    }
  }

  private getBufferForClip(clip: TimelineClip, asset: MediaAsset, ctx: AudioContext): AudioBuffer | undefined {
    if (!asset.audioBuffer) return undefined;
    if (!clip.reversed) return asset.audioBuffer;
    const cached = this.reversedCache.get(asset.id);
    if (cached) return cached;
    const rev = reverseAudioBuffer(asset.audioBuffer, ctx);
    this.reversedCache.set(asset.id, rev);
    return rev;
  }

  public scheduleFrom(
    playhead: number,
    clips: TimelineClip[],
    assets: Map<string, MediaAsset>,
    trackStates?: Record<TrackId, TrackState>,
    destination?: AudioNode
  ): void {
    this.stop();
    const ctx = this.ensureContext();
    const target = destination ?? this.masterGain!;
    if (this.masterGain && !destination) {
      this.masterGain.gain.setValueAtTime(this.muted ? 0 : 1, ctx.currentTime);
    }
    const now = ctx.currentTime;

    // Collect voice activity ranges on V1/A1 for Audio Ducking
    const duckTriggers = clips.filter(
      (c) => (c.track === 'video' || c.track === 'audio') && !c.audio.muted && !c.audio.duckingEnabled
    );

    for (const clip of clips) {
      const asset = assets.get(clip.assetId);
      if (!asset?.audioBuffer || clip.audio.muted) continue;
      if (trackStates?.[clip.track]?.muted) continue;
      if (trackStates?.audio?.muted && clip.track === 'audio') continue;
      if (trackStates?.audio2?.muted && clip.track === 'audio2') continue;

      const buf = this.getBufferForClip(clip, asset, ctx);
      if (!buf) continue;

      const dur = clipDuration(clip.sourceStart, clip.sourceEnd, clip.speed);
      const clipEnd = clip.startTime + dur;
      if (clipEnd <= playhead) continue;

      const startDelay = Math.max(0, clip.startTime - playhead);
      const offsetIntoClip = Math.max(0, playhead - clip.startTime);

      const baseSrcOffset = clip.reversed
        ? Math.max(0, asset.duration - clip.sourceEnd)
        : clip.sourceStart;
      const srcOffset = baseSrcOffset + offsetIntoClip * clip.speed;
      const playDur = Math.max(0.02, clipEnd - Math.max(playhead, clip.startTime));
      const sourceSpan = Math.min(buf.duration - srcOffset, playDur * clip.speed);
      if (sourceSpan <= 0.01) continue;

      const source = ctx.createBufferSource();
      source.buffer = buf;
      source.playbackRate.value = Math.max(0.25, Math.min(4, clip.speed));

      let lastNode: AudioNode = source;

      if (clip.audio.highpass) {
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 85;
        lastNode.connect(hp);
        lastNode = hp;
      }

      if (Math.abs(clip.audio.eqBass) > 0.1) {
        const bass = ctx.createBiquadFilter();
        bass.type = 'lowshelf';
        bass.frequency.value = 220;
        bass.gain.value = clip.audio.eqBass;
        lastNode.connect(bass);
        lastNode = bass;
      }

      if (Math.abs(clip.audio.eqMid) > 0.1) {
        const mid = ctx.createBiquadFilter();
        mid.type = 'peaking';
        mid.frequency.value = 1200;
        mid.Q.value = 1.0;
        mid.gain.value = clip.audio.eqMid;
        lastNode.connect(mid);
        lastNode = mid;
      }

      if (Math.abs(clip.audio.eqTreble) > 0.1) {
        const treble = ctx.createBiquadFilter();
        treble.type = 'highshelf';
        treble.frequency.value = 4200;
        treble.gain.value = clip.audio.eqTreble;
        lastNode.connect(treble);
        lastNode = treble;
      }

      if (typeof ctx.createStereoPanner === 'function' && Math.abs(clip.audio.pan) > 0.01) {
        const panner = ctx.createStereoPanner();
        panner.pan.value = Math.max(-1, Math.min(1, clip.audio.pan));
        lastNode.connect(panner);
        lastNode = panner;
      }

      const gain = ctx.createGain();
      const baseVol = Math.max(0, Math.min(2, clip.audio.volume));
      const tStart = now + startDelay;
      const tEnd = tStart + playDur;
      const fadeIn = Math.max(0.012, Math.min(playDur * 0.45, clip.audio.fadeIn));
      const fadeOut = Math.max(0.012, Math.min(playDur * 0.45, clip.audio.fadeOut));

      gain.gain.setValueAtTime(0.0001, tStart);
      gain.gain.linearRampToValueAtTime(baseVol, tStart + fadeIn);

      // Apply Audio Ducking envelope when voice track overlaps this clip
      if (clip.audio.duckingEnabled && duckTriggers.length > 0) {
        const duckFactor = Math.pow(10, clip.audio.duckingAmountDb / 20);
        const duckedVol = Math.max(0.02, baseVol * duckFactor);
        const clipWinStart = Math.max(playhead, clip.startTime);
        for (const trig of duckTriggers) {
          if (trig.id === clip.id) continue;
          const tA = Math.max(clipWinStart, trig.startTime);
          const tB = Math.min(
            clipEnd,
            trig.startTime + clipDuration(trig.sourceStart, trig.sourceEnd, trig.speed)
          );
          if (tB - tA > 0.08) {
            const schedA = now + (tA - playhead);
            const schedB = now + (tB - playhead);
            gain.gain.setTargetAtTime(duckedVol, Math.max(tStart, schedA), 0.08);
            gain.gain.setTargetAtTime(baseVol, Math.min(tEnd, schedB), 0.18);
          }
        }
      }

      if (tEnd - fadeOut > tStart + fadeIn) {
        gain.gain.setValueAtTime(baseVol, tEnd - fadeOut);
      }
      gain.gain.linearRampToValueAtTime(0.0001, tEnd);

      lastNode.connect(gain);
      gain.connect(target);

      source.start(tStart, srcOffset, sourceSpan);
      this.activeSources.push(source);
    }
  }

  public getMeterLevel(): { rms: number; db: number } {
    if (!this.analyser || this.muted) return { rms: 0, db: -60 };
    this.analyser.getFloatTimeDomainData(this.meterBuffer);
    let sum = 0;
    for (let i = 0; i < this.meterBuffer.length; i++) {
      sum += this.meterBuffer[i] * this.meterBuffer[i];
    }
    const rms = Math.sqrt(sum / this.meterBuffer.length);
    const db = rms > 0.0001 ? 20 * Math.log10(rms) : -60;
    return {
      rms: Math.min(1, Math.max(0, (db + 54) / 54)),
      db: Math.max(-60, Math.round(db)),
    };
  }

  public getVisualizerData(): { spectrum: Uint8Array; waveform: Float32Array } {
    if (this.analyser && !this.muted) {
      this.analyser.getByteFrequencyData(this.spectrumBuffer);
      this.analyser.getFloatTimeDomainData(this.meterBuffer);
    } else {
      this.spectrumBuffer.fill(0);
      this.meterBuffer.fill(0);
    }
    return {
      spectrum: this.spectrumBuffer,
      waveform: this.meterBuffer,
    };
  }
}
