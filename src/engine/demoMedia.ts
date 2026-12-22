import type { MediaAsset, TranscriptCue } from '../types/editor';
import { createId } from '../utils/time';
import { extractWaveformPeaks } from './audioDsp';

/**
 * Generates a realistic 48-second synthetic demo project so every user can immediately
 * test real STFT spectrogram silence removal, HSV scene-cut detection, motion scoring,
 * TF-IDF hook analysis, visual effects, transitions, and WebM export out of the box.
 */

const DEMO_DURATION = 48;

interface DemoSegment {
  start: number;
  end: number;
  energy: number; // 0.25..1.0
  pitchBase: number;
  style: 'speech' | 'action' | 'calm';
  text: string;
}

const DEMO_SCRIPT: DemoSegment[] = [
  {
    start: 0.4,
    end: 4.8,
    energy: 0.88,
    pitchBase: 148,
    style: 'action',
    text: 'Arrêtez de perdre 3 heures à couper vos blancs à la main !',
  },
  // Silence 1: 4.8 -> 7.2 (2.4s dead air)
  {
    start: 7.2,
    end: 12.1,
    energy: 0.56,
    pitchBase: 132,
    style: 'speech',
    text: 'Voici la méthode utilisée par les logiciels pros, sans intelligence artificielle.',
  },
  // Silence 2: 12.1 -> 14.3 (2.2s dead air)
  {
    start: 14.3,
    end: 19.6,
    energy: 0.62,
    pitchBase: 136,
    style: 'calm',
    text: 'On lit d’abord le spectrogramme audio pour isoler l’énergie RMS et le taux de passages par zéro.',
  },
  // Silence 3: 19.6 -> 22.8 (3.2s dead air)
  {
    start: 22.8,
    end: 28.4,
    energy: 0.96,
    pitchBase: 162,
    style: 'action',
    text: 'Et là, boom, l’impact ! Dès que le flux spectral et le mouvement explosent, la coupe se déclenche toute seule !',
  },
  // Silence 4: 28.4 -> 30.6 (2.2s dead air)
  {
    start: 30.6,
    end: 35.8,
    energy: 0.64,
    pitchBase: 134,
    style: 'speech',
    text: 'Mais quel est le vrai secret pour garder une respiration naturelle après chaque phrase ?',
  },
  // Silence 5: 35.8 -> 38.4 (2.6s dead air)
  {
    start: 38.4,
    end: 42.9,
    energy: 0.92,
    pitchBase: 156,
    style: 'action',
    text: 'On ajoute une marge de sécurité de 120 millisecondes et un filtre passe-haut à 85 hertz.',
  },
  // Silence 6: 42.9 -> 44.4 (1.5s dead air)
  {
    start: 44.4,
    end: 47.2,
    energy: 0.72,
    pitchBase: 142,
    style: 'speech',
    text: 'Résultat immédiat : un montage nerveux, net et prêt à exporter.',
  },
];

// Scene boundaries (genuine HSV color shifts for PySceneDetect ContentDetector!)
const SCENE_DEFS = [
  { start: 0, end: 7.0, label: 'Accroche studio', bgA: '#132136', bgB: '#26446b', accent: '#e5a030' },
  { start: 7.0, end: 14.1, label: 'Analyse spectrale', bgA: '#102424', bgB: '#1d4d4a', accent: '#54c4b6' },
  { start: 14.1, end: 22.6, label: 'Enveloppe RMS', bgA: '#1f192d', bgB: '#3a2d57', accent: '#b794f6' },
  { start: 22.6, end: 30.4, label: 'Pic d’action', bgA: '#361515', bgB: '#6e271f', accent: '#f59e0b' },
  { start: 30.4, end: 38.2, label: 'Marge & respiration', bgA: '#182433', bgB: '#2e4a5e', accent: '#7dd3fc' },
  { start: 38.2, end: 48.0, label: 'Export final', bgA: '#231e12', bgB: '#4c3a16', accent: '#fbbf24' },
];

export function getDemoTranscript(): TranscriptCue[] {
  return DEMO_SCRIPT.map((seg, i) => ({
    id: `demo_cue_${i}`,
    start: seg.start,
    end: seg.end,
    text: seg.text,
  }));
}

function getSceneAt(t: number) {
  return (
    SCENE_DEFS.find((s) => t >= s.start && t < s.end) ??
    SCENE_DEFS[SCENE_DEFS.length - 1]
  );
}

function getScriptAt(t: number) {
  return DEMO_SCRIPT.find((s) => t >= s.start && t <= s.end);
}

/**
 * Deterministic Canvas frame renderer for the demo video clip.
 * Changes HSV palette cleanly across scenes and accelerates kinetic motion during action segments!
 */
export function renderDemoSceneFrame(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  time: number
): void {
  const scene = getSceneAt(time);
  const seg = getScriptAt(time);
  const isAction = seg?.style === 'action';
  const isSilence = !seg;

  // Background gradient with strong HSV shift at each scene cut
  const grad = ctx.createLinearGradient(0, 0, width, height);
  grad.addColorStop(0, scene.bgA);
  grad.addColorStop(1, scene.bgB);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  // Dynamic motion factor so frame-differencing & motion histogram spike on action beats
  const speed = isAction ? 4.2 : isSilence ? 0.25 : 1.15;
  const cx = width * 0.5;
  const cy = height * 0.48;

  // Subtle architectural grid moving slightly with camera
  const gridShift = (time * 18 * speed) % 64;
  ctx.save();
  ctx.strokeStyle = isAction ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.06)';
  ctx.lineWidth = Math.max(1, width / 640);
  const step = Math.max(24, width / 16);
  for (let x = -step + (gridShift % step); x < width; x += step) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
  for (let y = -step + ((gridShift * 0.5) % step); y < height; y += step) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }
  ctx.restore();

  // Moving kinetic shapes (provides authentic pixel motion for motion histogram!)
  const orbCount = isAction ? 9 : 4;
  for (let i = 0; i < orbCount; i++) {
    const angle = time * speed * (0.7 + i * 0.22) + i * 1.1;
    const radX = width * (isAction ? 0.34 : 0.24);
    const radY = height * (isAction ? 0.26 : 0.16);
    const ox = cx + Math.cos(angle) * radX * (0.55 + (i % 3) * 0.22);
    const oy = cy + Math.sin(angle * 1.3) * radY;
    const r = (width / (isAction ? 11 : 18)) * (0.7 + 0.35 * Math.sin(time * speed + i));

    ctx.beginPath();
    ctx.arc(ox, oy, Math.max(4, r), 0, Math.PI * 2);
    ctx.fillStyle = i % 2 === 0 ? scene.accent : 'rgba(255,255,255,0.22)';
    ctx.globalAlpha = isSilence ? 0.14 : isAction ? 0.36 : 0.22;
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // Stylized audio spectrum bars driven by simulated envelope
  if (width >= 180) {
    const bars = 28;
    const barW = (width * 0.56) / bars;
    const startX = width * 0.22;
    const baseY = height * 0.62;
    ctx.fillStyle = scene.accent;
    for (let i = 0; i < bars; i++) {
      const env = isSilence
        ? 0.04
        : seg.energy *
          (0.35 +
            0.65 *
              Math.abs(Math.sin(time * (isAction ? 14 : 7) + i * 0.52)));
      const bh = Math.max(2, env * height * 0.22);
      ctx.globalAlpha = isSilence ? 0.25 : 0.85;
      ctx.fillRect(
        startX + i * barW + 2,
        baseY - bh,
        Math.max(2, barW - 4),
        bh
      );
    }
    ctx.globalAlpha = 1;

    // Crisp editorial label inside frame
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.font = `700 ${Math.round(height * 0.068)}px Manrope, sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(scene.label, cx, height * 0.3);

    // Sub-state indicator (helps user visually verify silences & action spikes!)
    ctx.font = `500 ${Math.round(height * 0.032)}px "JetBrains Mono", monospace`;
    ctx.fillStyle = isSilence
      ? 'rgba(248, 113, 113, 0.92)'
      : isAction
        ? 'rgba(253, 224, 71, 0.95)'
        : 'rgba(226, 232, 240, 0.72)';
    const stateLabel = isSilence
      ? 'SILENCE · BLANC AUDIO'
      : isAction
        ? 'SÉQUENCE D’ACTION'
        : 'PAROLE CONTINUE';
    ctx.fillText(stateLabel, cx, height * 0.74);

    // Subtle film timecode bottom-right
    ctx.font = `500 ${Math.round(height * 0.028)}px "JetBrains Mono", monospace`;
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    const mins = Math.floor(time / 60);
    const secs = (time % 60).toFixed(2).padStart(5, '0');
    ctx.fillText(`${String(mins).padStart(2, '0')}:${secs}`, width - 20, height - 18);
  }
}

/**
 * Generates a realistic AudioBuffer containing formant-rich speech-like pulses,
 * crisp unvoiced consonants, room tone (~-49 dBFS), and dramatic impact hits on action lines.
 */
function buildDemoAudioBuffer(): AudioBuffer {
  const sampleRate = 22050;
  const totalSamples = Math.floor(DEMO_DURATION * sampleRate);
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext })
      .webkitAudioContext;
  const ctx = new AudioCtx();
  const buffer = ctx.createBuffer(1, totalSamples, sampleRate);
  const data = buffer.getChannelData(0);

  // Subtle room tone floor (~ -49 dBFS) so noise floor estimation is realistic
  let seed = 4219;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296 - 0.5;
  };

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    // Gentle 60Hz hum + soft pink-ish hiss
    data[i] = rand() * 0.0055 + Math.sin(2 * Math.PI * 58 * t) * 0.0018;
  }

  for (const seg of DEMO_SCRIPT) {
    const iStart = Math.floor(seg.start * sampleRate);
    const iEnd = Math.min(totalSamples, Math.floor(seg.end * sampleRate));

    for (let i = iStart; i < iEnd; i++) {
      const t = i / sampleRate;
      const localT = t - seg.start;
      const segDur = seg.end - seg.start;

      // Syllable amplitude envelope (3.8 - 5.2 Hz rhythm with tiny natural gaps)
      const sylRate = seg.style === 'action' ? 5.2 : 3.9;
      const sylPhase = localT * sylRate + Math.sin(localT * 1.7) * 0.4;
      const syl = Math.max(0, Math.sin(Math.PI * (sylPhase % 1)));
      const sylEnv = Math.pow(syl, 0.55);

      // Slight phrase edge smoothing
      const fadeIn = Math.min(1, localT / 0.06);
      const fadeOut = Math.min(1, (segDur - localT) / 0.09);

      // Pitch contour (rises on questions/exclamations)
      const f0 =
        seg.pitchBase *
        (1 + 0.14 * Math.sin(localT * 2.3) + (seg.style === 'action' ? 0.1 * Math.sin(localT * 5) : 0));

      // Multi-formant harmonic voice synthesis
      const voiced =
        0.55 * Math.sin(2 * Math.PI * f0 * t) +
        0.32 * Math.sin(2 * Math.PI * f0 * 2.02 * t) +
        0.22 * Math.sin(2 * Math.PI * f0 * 3.04 * t) +
        0.14 * Math.sin(2 * Math.PI * (f0 * 5.2 + 200) * t);

      // Soft unvoiced consonant bursts (high ZCR)
      const isConsonant = (sylPhase % 1) < 0.12;
      const consonant = isConsonant ? rand() * 0.28 : 0;

      // Action impact bass drop / transient at start of action scenes
      let impact = 0;
      if (seg.style === 'action' && localT < 0.45) {
        const dropEnv = Math.exp(-localT * 9);
        const dropFreq = 120 - localT * 140;
        impact = Math.sin(2 * Math.PI * Math.max(40, dropFreq) * localT) * dropEnv * 0.7;
      }

      const amp = seg.energy * 0.26;
      const sample = (voiced * sylEnv + consonant) * amp * fadeIn * fadeOut + impact * 0.35;
      data[i] = Math.max(-0.98, Math.min(0.98, data[i] + sample));
    }
  }

  ctx.close().catch(() => undefined);
  return buffer;
}

export function createDemoAsset(): MediaAsset {
  const audioBuffer = buildDemoAudioBuffer();
  const peaks = extractWaveformPeaks(audioBuffer, 720);

  // Pre-render crisp thumbnail strip from the scene canvas
  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.width = 160;
  thumbCanvas.height = 90;
  const tctx = thumbCanvas.getContext('2d');
  const thumbnails: string[] = [];
  if (tctx) {
    const count = 10;
    for (let i = 0; i < count; i++) {
      renderDemoSceneFrame(tctx, 160, 90, (i + 0.5) * (DEMO_DURATION / count));
      thumbnails.push(thumbCanvas.toDataURL('image/jpeg', 0.72));
    }
  }

  return {
    id: createId('asset_demo'),
    name: 'Démo studio — Silence & Action.mp4',
    kind: 'demo',
    duration: DEMO_DURATION,
    width: 1280,
    height: 720,
    sizeBytes: 0,
    audioBuffer,
    peaks,
    thumbnails,
    transcript: getDemoTranscript(),
    createdAt: Date.now(),
    demoSceneId: 'studio_demo_v1',
  };
}
