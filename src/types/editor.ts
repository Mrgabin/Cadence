export type MediaKind = 'video' | 'audio' | 'image' | 'demo';

export type AspectRatioMode = '16:9' | '9:16' | '1:1' | '4:5';

export type ExportQuality = 'source' | '720p' | '1080p' | '1440p' | '2160p';

export type ExportCodec = 'vp9' | 'vp8' | 'av1';

export type AppView = 'editor' | 'silences' | 'automontage' | 'color';

export type LeftTab = 'media' | 'effects' | 'transitions' | 'audio' | 'text';

export type TimelineTool = 'select' | 'razor';

export type MediaTrackId = 'video' | 'video2' | 'audio' | 'audio2' | (string & {});

export type TrackId = 'text' | MediaTrackId;

export type TransitionType =
  | 'none'
  | 'crossfade'
  | 'fade-black'
  | 'fade-white'
  | 'slide-left'
  | 'slide-right'
  | 'wipe-up'
  | 'zoom-in';

export type LutPresetId =
  | 'none'
  | 'teal-orange'
  | 'kodak-warm'
  | 'fuji-soft'
  | 'noir-cinema'
  | 'midnight-blue'
  | 'golden-sand'
  | 'emerald-film';

export type MaskShape = 'none' | 'rect' | 'circle' | 'ellipse' | 'diamond';

export type TrackMatteMode = 'none' | 'luma' | 'alpha-invert';

export type MultiLayoutMode =
  | 'full'
  | 'split-left'
  | 'split-right'
  | 'split-top'
  | 'split-bottom'
  | 'pip-br'
  | 'pip-tr'
  | 'grid-tl'
  | 'grid-tr'
  | 'grid-bl'
  | 'grid-br'
  | 'spatial-3d-left'
  | 'spatial-3d-right';

export type ClipAnimType =
  | 'none'
  | 'fade'
  | 'pop'
  | 'slide-up'
  | 'slide-left'
  | 'zoom-burst'
  | 'spin'
  | 'pulse'
  | 'float';

export type AudioVisualizerMode = 'none' | 'bars' | 'waveform' | 'circle';

export type KeyframeEasing = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out';

export type KeyframeProperty =
  | 'panX'
  | 'panY'
  | 'zoom'
  | 'rotation'
  | 'opacity'
  | 'yaw360'
  | 'pitch360'
  | 'fov360';

export interface Keyframe {
  id: string;
  time: number; // local seconds inside clip
  property: KeyframeProperty;
  value: number;
  easing: KeyframeEasing;
}

export interface ColorWheelValue {
  x: number; // -1..1 (chrominance U/red-cyan)
  y: number; // -1..1 (chrominance V/green-magenta)
  luma: number; // -1..1
}

export interface HslBandAdjustment {
  hue: number; // -30..30 deg
  sat: number; // -100..100
  lum: number; // -100..100
}

export interface ColorGrade {
  lift: ColorWheelValue; // shadows
  gamma: ColorWheelValue; // midtones
  gain: ColorWheelValue; // highlights
  curvePoints: Array<{ x: number; y: number }>; // normalized 0..1 polyline
  hslReds: HslBandAdjustment;
  hslSkin: HslBandAdjustment;
  hslGreens: HslBandAdjustment;
  hslBlues: HslBandAdjustment;
  lut: LutPresetId;
  lutIntensity: number; // 0..100
  colorMatchRefAssetId?: string;
  colorMatchStrength: number; // 0..100
}

export interface MaskSettings {
  shape: MaskShape;
  x: number; // 0..100 %
  y: number; // 0..100 %
  width: number; // 10..100 %
  height: number; // 10..100 %
  feather: number; // 0..60 px
  invert: boolean;
  chromaEnabled: boolean;
  chromaColor: string; // hex
  chromaTolerance: number; // 5..120
  chromaSmoothness: number; // 0..40
  trackMatte: TrackMatteMode;
}

export interface Transform360Settings {
  enabled: boolean;
  yaw: number; // -180..180 deg
  pitch: number; // -90..90 deg
  fov: number; // 45..130 deg
}

export interface VideoEffects {
  brightness: number; // 0 to 200 (100 neutral)
  contrast: number; // 0 to 200 (100 neutral)
  saturation: number; // 0 to 200 (100 neutral)
  hueRotate: number; // -180 to 180
  blur: number; // 0 to 20 px
  sepia: number; // 0 to 100
  grayscale: number; // 0 to 100
  invert: number; // 0 to 100
  vignette: number; // 0 to 100
  opacity: number; // 0 to 100
  zoom: number; // 50 to 250 %
  panX: number; // -100 to 100 %
  panY: number; // -100 to 100 %
  rotation: number; // -180 to 180 deg
  cropTop: number; // 0 to 45 %
  cropRight: number; // 0 to 45 %
  cropBottom: number; // 0 to 45 %
  cropLeft: number; // 0 to 45 %
  kenBurns: boolean;
  flipX: boolean;
  flipY: boolean;
  motionBlur: boolean;
  layout: MultiLayoutMode;
  animIn: ClipAnimType;
  animOut: ClipAnimType;
  animCombo: ClipAnimType;
  animDuration: number; // seconds
  mask: MaskSettings;
  vr360: Transform360Settings;
  grade: ColorGrade;
}

export interface AudioSettings {
  volume: number; // 0 to 2 (1 = 0 dB)
  muted: boolean;
  pan: number; // -1 to 1
  highpass: boolean; // 85 Hz voice low-cut
  eqBass: number; // -12 to 12 dB
  eqMid: number; // -12 to 12 dB
  eqTreble: number; // -12 to 12 dB
  fadeIn: number; // seconds
  fadeOut: number; // seconds
  duckingEnabled: boolean; // lower music when voice track is active
  duckingThresholdDb: number; // e.g. -30
  duckingAmountDb: number; // e.g. -14
}

export interface ClipTransition {
  type: TransitionType;
  duration: number; // seconds
}

export interface TrackState {
  locked: boolean;
  hidden: boolean;
  muted: boolean;
}

export interface TimelineMarker {
  id: string;
  time: number;
  label: string;
  color: string;
  isChapter: boolean;
}

export interface TranscriptCue {
  id: string;
  start: number;
  end: number;
  text: string;
}

export interface MediaAsset {
  id: string;
  name: string;
  folderPath?: string; // relative folder tree path (e.g. "Assets Vidéo/Sons"), undefined for root
  kind: MediaKind;
  duration: number;
  width: number;
  height: number;
  sizeBytes: number;
  url?: string;
  file?: File;
  audioBuffer?: AudioBuffer;
  streamingAudio?: boolean; // true when audio is streamed via native <video>/<audio> (e.g. very long files)
  audioNote?: string;
  audioEnhanced?: boolean; // true when pure-DSP voice/action cleanup has been applied non-destructively
  streamingFeatures?: {
    assetId: string;
    duration: number;
    sampleRate: number;
    hopSec: number;
    frameDb: Float32Array;
    framePeak?: Float32Array;
    frameZcr: Float32Array;
    frameFlux: Float32Array;
    frameFlatness: Float32Array;
    frameCentroid: Float32Array;
    spectrogram: Float32Array[];
    spectrogramHopSec?: number;
    freqBins: number;
    noiseFloorDb: number;
    suggestedThresholdDb: number;
    bandpassUsed: boolean;
    isPartial?: boolean;
  };
  waveformStatus?: 'idle' | 'analyzing' | 'ready' | 'unsupported';
  waveformProgress?: number; // 0..100
  waveformError?: string;
  peaks: number[]; // normalized 0..1 peak array for waveform rendering
  thumbnails: string[]; // data URLs for filmstrip preview
  transcript: TranscriptCue[];
  createdAt: number;
  demoSceneId?: string;
  colorStats?: {
    mean: [number, number, number];
    std: [number, number, number];
  };
}

export interface TimelineClip {
  id: string;
  assetId: string;
  name: string;
  track: MediaTrackId;
  startTime: number; // position on timeline (seconds)
  sourceStart: number; // offset inside source asset (seconds)
  sourceEnd: number; // end offset inside source asset (seconds)
  speed: number; // 0.25 to 4
  reversed: boolean;
  audioDetached?: boolean;
  groupId?: string; // links video+audio or multi-selected grouped clips
  effects: VideoEffects;
  audio: AudioSettings;
  transitionIn: ClipTransition;
  keyframes: Keyframe[];
  labelColor?: string;
  tag?: string;
}

export type CaptionStylePreset =
  | 'classic'
  | 'neon-cyan'
  | 'word-pop'
  | 'typewriter'
  | 'impact-italic'
  | 'comic-highlight'
  | 'fade-glow';

export interface TextOverlay {
  id: string;
  track?: string;
  text: string;
  startTime: number;
  duration: number;
  x: number; // 0..100 %
  y: number; // 0..100 %
  fontSize: number; // px relative to 720p canvas
  color: string;
  accentColor?: string;
  captionStyle?: CaptionStylePreset;
  wordByWord?: boolean;
  outlineWidth?: number; // px relative to 720p canvas
  uppercase?: boolean;
  background: boolean;
  bold: boolean;
  perspectiveSkewX: number; // -35..35 deg
  perspectiveTilt: number; // -35..35 deg
  rollingCredits: boolean; // scrolls smoothly bottom -> top
}

export interface SilenceParams {
  thresholdDb: number;
  minSilenceDuration: number;
  minSpeechDuration: number;
  marginBefore: number;
  marginAfter: number;
  bandpassVoice: boolean;
  useSpectralZcr: boolean;
  adaptiveFloor: boolean;
}

export interface TimeRange {
  start: number;
  end: number;
}

export interface SilenceAnalysisResult {
  assetId: string;
  duration: number;
  sampleRate: number;
  hopSec: number;
  frameDb: Float32Array;
  frameZcr: Float32Array;
  frameFlux: Float32Array;
  frameFlatness: Float32Array;
  frameCentroid: Float32Array;
  spectrogram: Float32Array[];
  freqBins: number;
  noiseFloorDb: number;
  suggestedThresholdDb: number;
  rawActiveMask: Uint8Array;
  finalActiveMask: Uint8Array;
  keepSegments: TimeRange[];
  silenceSegments: TimeRange[];
  removedDuration: number;
  keptDuration: number;
  silenceCount: number;
}

export interface SceneCut {
  time: number;
  hsvDelta: number;
  adaptiveRatio: number;
}

export interface VisualAnalysisResult {
  assetId: string;
  sampleFps: number;
  times: number[];
  hsvDelta: Float32Array;
  motionEnergy: Float32Array;
  motionBurstRatio: Float32Array;
  cuts: SceneCut[];
}

export type EditorSegmentRole = 'intro' | 'context' | 'action' | 'reaction' | 'outro';

export interface AutoMontageWeights {
  audioEnergy: number;
  spectralFlux: number;
  motion: number;
  cutDensity: number;
  transcript: number;
  sensitivity: number;
  minClipDuration: number;
  maxClipDuration: number;
  removeSilencesInside: boolean;
  addTransitions: boolean;
  addCaptions: boolean;
  includeIntro?: boolean;
  editorRhythm?: boolean;
}

export interface ScoredCue extends TranscriptCue {
  tfidfScore: number;
  hookScore: number;
  pacingWpm: number;
  hasQuestion: boolean;
  hasExclamation: boolean;
  matchedHooks: string[];
  topKeywords: string[];
  pauseAfter: number;
}

export interface HighlightCandidate {
  id: string;
  start: number;
  peakTime: number;
  end: number;
  duration: number;
  totalScore: number;
  breakdown: {
    audioEnergy: number;
    spectralFlux: number;
    motion: number;
    cutDensity: number;
    transcript: number;
  };
  reasons: string[];
  hookText: string;
  selected: boolean;
  wpm: number;
  cutCount: number;
  role?: EditorSegmentRole;
  suggestedTransition?: TransitionType;
}

export interface AutoMontageResult {
  assetId: string;
  duration: number;
  stepSec: number;
  times: number[];
  energyCurve: Float32Array;
  fluxCurve: Float32Array;
  motionCurve: Float32Array;
  cutDensityCurve: Float32Array;
  transcriptCurve: Float32Array;
  compositeCurve: Float32Array;
  thresholdValue: number;
  scoredCues: ScoredCue[];
  cuts: SceneCut[];
  candidates: HighlightCandidate[];
}

export interface BatchExportProfile {
  id: string;
  label: string;
  aspect: AspectRatioMode;
  quality: ExportQuality;
  fps: number;
  codec: ExportCodec;
  bitrateMbps?: number;
  enabled: boolean;
}

export interface ContextMenuState {
  x: number;
  y: number;
  items: ContextMenuItem[];
}

export interface ContextMenuItem {
  label: string;
  shortcut?: string;
  danger?: boolean;
  dividerBefore?: boolean;
  disabled?: boolean;
  onClick: () => void;
}

export const DEFAULT_COLOR_GRADE: ColorGrade = {
  lift: { x: 0, y: 0, luma: 0 },
  gamma: { x: 0, y: 0, luma: 0 },
  gain: { x: 0, y: 0, luma: 0 },
  curvePoints: [
    { x: 0, y: 0 },
    { x: 0.25, y: 0.25 },
    { x: 0.5, y: 0.5 },
    { x: 0.75, y: 0.75 },
    { x: 1, y: 1 },
  ],
  hslReds: { hue: 0, sat: 0, lum: 0 },
  hslSkin: { hue: 0, sat: 0, lum: 0 },
  hslGreens: { hue: 0, sat: 0, lum: 0 },
  hslBlues: { hue: 0, sat: 0, lum: 0 },
  lut: 'none',
  lutIntensity: 80,
  colorMatchStrength: 75,
};

export const DEFAULT_MASK_SETTINGS: MaskSettings = {
  shape: 'none',
  x: 50,
  y: 50,
  width: 72,
  height: 72,
  feather: 0,
  invert: false,
  chromaEnabled: false,
  chromaColor: '#00b140',
  chromaTolerance: 42,
  chromaSmoothness: 14,
  trackMatte: 'none',
};

export const DEFAULT_360_SETTINGS: Transform360Settings = {
  enabled: false,
  yaw: 0,
  pitch: 0,
  fov: 90,
};

export const DEFAULT_VIDEO_EFFECTS: VideoEffects = {
  brightness: 100,
  contrast: 100,
  saturation: 100,
  hueRotate: 0,
  blur: 0,
  sepia: 0,
  grayscale: 0,
  invert: 0,
  vignette: 0,
  opacity: 100,
  zoom: 100,
  panX: 0,
  panY: 0,
  rotation: 0,
  cropTop: 0,
  cropRight: 0,
  cropBottom: 0,
  cropLeft: 0,
  kenBurns: false,
  flipX: false,
  flipY: false,
  motionBlur: false,
  layout: 'full',
  animIn: 'none',
  animOut: 'none',
  animCombo: 'none',
  animDuration: 0.6,
  mask: { ...DEFAULT_MASK_SETTINGS },
  vr360: { ...DEFAULT_360_SETTINGS },
  grade: {
    ...DEFAULT_COLOR_GRADE,
    lift: { ...DEFAULT_COLOR_GRADE.lift },
    gamma: { ...DEFAULT_COLOR_GRADE.gamma },
    gain: { ...DEFAULT_COLOR_GRADE.gain },
    curvePoints: DEFAULT_COLOR_GRADE.curvePoints.map((p) => ({ ...p })),
    hslReds: { ...DEFAULT_COLOR_GRADE.hslReds },
    hslSkin: { ...DEFAULT_COLOR_GRADE.hslSkin },
    hslGreens: { ...DEFAULT_COLOR_GRADE.hslGreens },
    hslBlues: { ...DEFAULT_COLOR_GRADE.hslBlues },
  },
};

export const DEFAULT_AUDIO_SETTINGS: AudioSettings = {
  volume: 1,
  muted: false,
  pan: 0,
  highpass: false,
  eqBass: 0,
  eqMid: 0,
  eqTreble: 0,
  fadeIn: 0,
  fadeOut: 0,
  duckingEnabled: false,
  duckingThresholdDb: -28,
  duckingAmountDb: -12,
};

export const DEFAULT_TRACK_STATES: Record<TrackId, TrackState> = {
  text: { locked: false, hidden: false, muted: false },
  video2: { locked: false, hidden: false, muted: false },
  video: { locked: false, hidden: false, muted: false },
  audio: { locked: false, hidden: false, muted: false },
  audio2: { locked: false, hidden: false, muted: false },
};

export function getTrackState(
  map: Record<string, TrackState>,
  trackId: string
): TrackState {
  return map[trackId] ?? { locked: false, hidden: false, muted: false };
}

export function getTrackKind(trackId: string): 'video' | 'audio' | 'text' {
  if (trackId.startsWith('audio')) return 'audio';
  if (trackId.startsWith('text')) return 'text';
  return 'video';
}

export function getTrackOrder(trackId: string): number {
  const m = trackId.match(/(\d+)$/);
  return m ? Number(m[1]) : 1;
}

export const DEFAULT_SILENCE_PARAMS: SilenceParams = {
  thresholdDb: -32,
  minSilenceDuration: 0.35,
  minSpeechDuration: 0.14,
  marginBefore: 0.1,
  marginAfter: 0.14,
  bandpassVoice: true,
  useSpectralZcr: true,
  adaptiveFloor: true,
};

export const DEFAULT_AUTO_MONTAGE_WEIGHTS: AutoMontageWeights = {
  audioEnergy: 0.32,
  spectralFlux: 0.22,
  motion: 0.2,
  cutDensity: 0.1,
  transcript: 0.16,
  sensitivity: 0.55,
  minClipDuration: 4,
  maxClipDuration: 20,
  removeSilencesInside: true,
  addTransitions: true,
  addCaptions: true,
  includeIntro: true,
  editorRhythm: true,
};

export const TRANSITION_LABELS: Record<TransitionType, string> = {
  none: 'Aucune',
  crossfade: 'Fondu enchaîné',
  'fade-black': 'Fondu au noir',
  'fade-white': 'Fondu au blanc',
  'slide-left': 'Glissement gauche',
  'slide-right': 'Glissement droite',
  'wipe-up': 'Balayage vertical',
  'zoom-in': 'Zoom avant',
};

export const LUT_LABELS: Record<LutPresetId, string> = {
  none: 'Aucune LUT',
  'teal-orange': 'Cinéma Bleu / Ambre',
  'kodak-warm': 'Kodak Portra',
  'fuji-soft': 'Fuji Eterna',
  'noir-cinema': 'Noir Argentique',
  'midnight-blue': 'Bleu Nuit',
  'golden-sand': 'Sable Doré',
  'emerald-film': 'Émeraude',
};

export const LAYOUT_LABELS: Record<MultiLayoutMode, string> = {
  full: 'Plein écran',
  'split-left': 'Écran partagé · Gauche',
  'split-right': 'Écran partagé · Droite',
  'split-top': 'Écran partagé · Haut',
  'split-bottom': 'Écran partagé · Bas',
  'pip-br': 'Incrustation · Bas droite',
  'pip-tr': 'Incrustation · Haut droite',
  'grid-tl': 'Grille 2×2 · Haut gauche',
  'grid-tr': 'Grille 2×2 · Haut droite',
  'grid-bl': 'Grille 2×2 · Bas gauche',
  'grid-br': 'Grille 2×2 · Bas droite',
  'spatial-3d-left': 'Spatial 3D · Volet gauche',
  'spatial-3d-right': 'Spatial 3D · Volet droit',
};

export const ANIM_LABELS: Record<ClipAnimType, string> = {
  none: 'Aucune',
  fade: 'Fondu',
  pop: 'Rebond (Pop)',
  'slide-up': 'Glissé haut',
  'slide-left': 'Glissé gauche',
  'zoom-burst': 'Zoom rapide',
  spin: 'Rotation',
  pulse: 'Pulsation',
  float: 'Flottement',
};

export const CAPTION_STYLE_LABELS: Record<CaptionStylePreset, string> = {
  classic: 'Classique',
  'neon-cyan': 'Néon lueur',
  'word-pop': 'Pop net',
  typewriter: 'Machine à écrire',
  'impact-italic': 'Impact italique',
  'comic-highlight': 'Karaoké contour',
  'fade-glow': 'Balayage fondu',
};
