import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  AudioLines,
  ChevronDown,
  ChevronRight,
  Film,
  FileCode2,
  Folder,
  FolderOpen,
  FolderPlus,
  Layers,
  Loader2,
  Mic,
  MicOff,
  Music,
  Play,
  Plus,
  Search,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Subtitles,
  Trash2,
  Type,
  Upload,
  Video,
  Wand2,
  Waves,
  X,
} from 'lucide-react';
import type {
  AudioSettings,
  AudioVisualizerMode,
  CaptionStylePreset,
  ClipAnimType,
  ClipTransition,
  LeftTab,
  LutPresetId,
  MediaAsset,
  TimelineClip,
  TransitionType,
  VideoEffects,
} from '../types/editor';
import { ANIM_LABELS, CAPTION_STYLE_LABELS, LUT_LABELS, TRANSITION_LABELS } from '../types/editor';
import type { EnhancerStrength } from '../engine/audioEnhancer';
import {
  extractFilesFromDataTransfer,
  type ImportedFileEntry,
} from '../engine/mediaImport';
import { formatBytes, formatShortTime, formatSrtTime, gainToDb } from '../utils/time';

interface MediaBinProps {
  activeTab: LeftTab;
  onTabChange: (tab: LeftTab) => void;
  assets: MediaAsset[];
  importing: boolean;
  selectedClip: TimelineClip | null;
  visualizerMode: AudioVisualizerMode;
  onVisualizerModeChange: (mode: AudioVisualizerMode) => void;
  onImportFiles: (files: FileList | ImportedFileEntry[]) => void;
  onImportXmlFile: (xmlText: string) => void;
  onOpenCapture: () => void;
  onOpenScanUpload: () => void;
  onAddAssetToTimeline: (asset: MediaAsset, trackOverride?: 'video' | 'video2' | 'audio' | 'audio2') => void;
  onDeleteAsset: (assetId: string) => void;
  onDeleteFolder: (folderPath: string) => void;
  previewAssetId: string | null;
  onPreviewAsset: (assetId: string) => void;
  onOpenAssetContextMenu: (e: React.MouseEvent, asset: MediaAsset) => void;
  onOpenSilenceForAsset: (assetId: string) => void;
  onOpenAutoMontageForAsset: (assetId: string) => void;
  onApplyEffectPreset: (partial: Partial<VideoEffects>) => void;
  onApplyLut: (lut: LutPresetId) => void;
  onResetEffects: () => void;
  onApplyTransition: (transition: ClipTransition) => void;
  onUpdateAudio: (partial: Partial<AudioSettings>) => void;
  onNormalizeAudio: () => void;
  onEnhanceAudio: (options: {
    strength: EnhancerStrength;
    reduceStereoMusic: boolean;
    removeHum: boolean;
    onProgress?: (pct: number, label: string) => void;
  }) => Promise<void>;
  onRestoreOriginalAudio: () => void;
  selectedAssetEnhanced: boolean;
  selectedAssetStreaming: boolean;
  onAutoSyncSelected: () => void;
  onToggleReverse: () => void;
  onDetachAudio: () => void;
  onAddTextOverlay: (
    text: string,
    fontSize: number,
    yPos: number,
    bg: boolean,
    skewX: number,
    tilt: number,
    rollingCredits: boolean,
    captionStyle?: CaptionStylePreset,
    accentColor?: string
  ) => void;
  onAddAnimatedCaptions: (params: {
    rawText: string;
    assetId?: string;
    style: CaptionStylePreset;
    accentColor: string;
    fontSize: number;
    yPos: number;
    outlineWidth: number;
    chunkMode: 'word' | 'short' | 'phrase';
    alignToVoice: boolean;
    uppercase: boolean;
    replaceExisting?: boolean;
  }) => void;
  onAutoTranscribe: (params: {
    mode?: 'dsp' | 'api';
    sourceMode: 'timeline' | string;
    languageHint?: string;
    style: CaptionStylePreset;
    accentColor: string;
    fontSize: number;
    yPos: number;
    outlineWidth: number;
    chunkMode: 'word' | 'short' | 'phrase';
    uppercase: boolean;
    replaceExisting: boolean;
    onProgress: (label: string, pct: number) => void;
    signal?: AbortSignal;
  }) => Promise<{ srtText: string; count: number; empty: boolean }>;
  hasTimelineAudio: boolean;
  playheadTime: number;
  onImportTranscriptText: (assetId: string, rawText: string) => void;
}

const TABS: Array<{ id: LeftTab; label: string; title: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'media', label: 'Médias', title: 'Bibliothèque de médias', icon: Film },
  { id: 'effects', label: 'Image', title: 'Image : effets rapides et LUTs', icon: SlidersHorizontal },
  { id: 'audio', label: 'Son', title: 'Son : normalisation, nettoyage et mixage', icon: Music },
  { id: 'transitions', label: 'Anim.', title: 'Animations et transitions', icon: Waves },
  { id: 'text', label: 'Texte', title: 'Sous-titres et titres', icon: Type },
];

const EFFECT_PRESETS: Array<{
  name: string;
  desc: string;
  patch: Partial<VideoEffects>;
}> = [
  { name: 'Cinéma contrasté', desc: 'Contraste +20, vignette', patch: { contrast: 120, brightness: 95, saturation: 108, vignette: 35, grayscale: 0, sepia: 0 } },
  { name: 'Noir & Blanc', desc: 'Monochrome net', patch: { grayscale: 100, contrast: 128, sepia: 0, saturation: 0 } },
  { name: 'Argentique chaud', desc: 'Sépia doux', patch: { sepia: 45, contrast: 108, brightness: 103, vignette: 25, grayscale: 0 } },
  { name: 'Couleurs vives', desc: 'Saturation +40%', patch: { saturation: 140, contrast: 110, brightness: 104, grayscale: 0, sepia: 0 } },
  { name: 'Flou doux', desc: 'Arrière-plan flou', patch: { blur: 6, brightness: 98 } },
  { name: 'Ken Burns', desc: 'Travelling lent', patch: { kenBurns: true, zoom: 104 } },
  { name: 'Miroir H', desc: 'Gauche / droite', patch: { flipX: true } },
  { name: 'Miroir V', desc: 'Haut / bas', patch: { flipY: true } },
  { name: 'Négatif', desc: 'Inversion couleurs', patch: { invert: 100 } },
  { name: 'Virage froid', desc: 'Teinte -28°', patch: { hueRotate: -28, saturation: 112, contrast: 108 } },
];

const TRANSITION_LIST: Array<{ type: TransitionType; desc: string }> = [
  { type: 'none', desc: 'Coupe franche immédiate' },
  { type: 'crossfade', desc: 'Mélange progressif doux' },
  { type: 'fade-black', desc: 'Passage par écran noir' },
  { type: 'fade-white', desc: 'Flash blanc rapide' },
  { type: 'slide-left', desc: 'Entrée depuis la droite' },
  { type: 'slide-right', desc: 'Entrée depuis la gauche' },
  { type: 'wipe-up', desc: 'Ouverture verticale' },
  { type: 'zoom-in', desc: 'Avancée optique fluide' },
];

export function MediaBin({
  activeTab,
  onTabChange,
  assets,
  importing,
  selectedClip,
  visualizerMode,
  onVisualizerModeChange,
  onImportFiles,
  onImportXmlFile,
  onOpenCapture,
  onOpenScanUpload,
  onAddAssetToTimeline,
  onDeleteAsset,
  onDeleteFolder,
  previewAssetId,
  onPreviewAsset,
  onOpenAssetContextMenu,
  onOpenSilenceForAsset,
  onOpenAutoMontageForAsset,
  onApplyEffectPreset,
  onApplyLut,
  onResetEffects,
  onApplyTransition,
  onUpdateAudio,
  onNormalizeAudio,
  onEnhanceAudio,
  onRestoreOriginalAudio,
  selectedAssetEnhanced,
  selectedAssetStreaming,
  onAutoSyncSelected,
  onToggleReverse,
  onDetachAudio,
  onAddTextOverlay,
  onAddAnimatedCaptions,
  onAutoTranscribe,
  hasTimelineAudio,
  playheadTime,
  onImportTranscriptText,
}: MediaBinProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const xmlInputRef = useRef<HTMLInputElement>(null);
  const srtInputRef = useRef<HTMLInputElement>(null);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);
  const transcribeAbortRef = useRef<AbortController | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [currentFolder, setCurrentFolder] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [transDur, setTransDur] = useState(0.5);
  const [imageSubTab, setImageSubTab] = useState<'presets' | 'luts'>('presets');
  const [audioSubTab, setAudioSubTab] = useState<'normalize' | 'mix'>('normalize');
  const [animSubTab, setAnimSubTab] = useState<'transitions' | 'animations'>('transitions');
  const [textSubTab, setTextSubTab] = useState<'captions' | 'titles'>('captions');
  const [newText, setNewText] = useState('Titre principal');
  const [newFontSize, setNewFontSize] = useState(44);
  const [newYPos, setNewYPos] = useState(82);
  const [newBg, setNewBg] = useState(true);
  const [newSkewX, setNewSkewX] = useState(0);
  const [newTilt, setNewTilt] = useState(0);
  const [titleStyle, setTitleStyle] = useState<CaptionStylePreset>('classic');
  // Animated subtitles state
  const [capStyle, setCapStyle] = useState<CaptionStylePreset>('impact-italic');
  const [capAccent, setCapAccent] = useState('#5ce1ff');
  const [capFontSize, setCapFontSize] = useState(64);
  const [capYPos, setCapYPos] = useState(50);
  const [capOutline, setCapOutline] = useState(7);
  const [capChunkMode, setCapChunkMode] = useState<'word' | 'short' | 'phrase'>('word');
  const [capAlignVoice, setCapAlignVoice] = useState(true);
  const [capUppercase, setCapUppercase] = useState(true);
  const [capReplaceExisting, setCapReplaceExisting] = useState(true);
  const [capLang, setCapLang] = useState<string>('français');
  const [capMode, setCapMode] = useState<'dsp' | 'dictate' | 'api'>('dsp');
  const [autoSourceMode, setAutoSourceMode] = useState<string>('timeline');
  const [transcribing, setTranscribing] = useState(false);
  const [transcribeLabel, setTranscribeLabel] = useState('');
  const [transcribePct, setTranscribePct] = useState(0);
  const [transcribeError, setTranscribeError] = useState<string | null>(null);
  const [showManualSrt, setShowManualSrt] = useState(false);
  const [dictating, setDictating] = useState(false);
  const [transcriptDraft, setTranscriptDraft] = useState('');
  const [transcriptTargetId, setTranscriptTargetId] = useState<string>('');
  // Pure-DSP Voice & Action Enhancer state
  const [enhanceStrength, setEnhanceStrength] = useState<EnhancerStrength>('balanced');
  const [enhanceMidSide, setEnhanceMidSide] = useState<boolean>(true);
  const [enhanceRemoveHum, setEnhanceRemoveHum] = useState<boolean>(true);
  const [enhancing, setEnhancing] = useState<boolean>(false);
  const [enhancePct, setEnhancePct] = useState<number>(0);
  const [enhanceLabel, setEnhanceLabel] = useState<string>('');
  const playheadTimeRef = useRef<number>(playheadTime);
  const dictateCueStartRef = useRef<number>(0);
  const dictateCueIndexRef = useRef<number>(1);
  playheadTimeRef.current = playheadTime;

  const runEnhanceAudio = async () => {
    if (enhancing || !selectedClip) return;
    setEnhancing(true);
    setEnhancePct(4);
    setEnhanceLabel('Préparation DSP…');
    try {
      await onEnhanceAudio({
        strength: enhanceStrength,
        reduceStereoMusic: enhanceMidSide,
        removeHum: enhanceRemoveHum,
        onProgress: (pct, label) => {
          setEnhancePct(pct);
          setEnhanceLabel(label);
        },
      });
    } finally {
      setEnhancing(false);
      setEnhancePct(0);
      setEnhanceLabel('');
    }
  };

  const audioCapableAssets = assets.filter(
    (a) => a.kind !== 'image' && (Boolean(a.audioBuffer) || Boolean(a.streamingAudio))
  );
  const decodedAudioAssets = assets.filter((a) => a.kind !== 'image' && Boolean(a.audioBuffer));

  const runAutoTranscribe = async () => {
    if (transcribing) {
      transcribeAbortRef.current?.abort();
      transcribeAbortRef.current = null;
      setTranscribing(false);
      setTranscribeLabel('');
      setTranscribePct(0);
      return;
    }

    const effectiveSource =
      autoSourceMode === 'timeline' && hasTimelineAudio
        ? 'timeline'
        : decodedAudioAssets.some((a) => a.id === autoSourceMode)
          ? autoSourceMode
          : hasTimelineAudio
            ? 'timeline'
            : decodedAudioAssets[0]?.id ?? audioCapableAssets[0]?.id;

    if (!effectiveSource) {
      setTranscribeError('Importez d’abord une vidéo ou un audio contenant de la voix.');
      return;
    }

    const controller = new AbortController();
    transcribeAbortRef.current = controller;
    setTranscribeError(null);
    setTranscribing(true);
    setTranscribeLabel(capMode === 'dsp' ? 'Analyse acoustique locale…' : 'Démarrage…');
    setTranscribePct(5);

    try {
      const res = await onAutoTranscribe({
        mode: capMode === 'api' ? 'api' : 'dsp',
        sourceMode: effectiveSource,
        languageHint: capLang === 'auto' ? undefined : capLang,
        style: capStyle,
        accentColor: capAccent,
        fontSize: capFontSize,
        yPos: capYPos,
        outlineWidth: capOutline,
        chunkMode: capChunkMode,
        uppercase: capUppercase,
        replaceExisting: capReplaceExisting,
        signal: controller.signal,
        onProgress: (label, pct) => {
          setTranscribeLabel(label);
          setTranscribePct(pct);
        },
      });
      if (res.srtText) {
        setTranscriptDraft(res.srtText);
        setShowManualSrt(true);
      }
      if (res.empty) {
        setTranscribeError('Aucune parole intelligible n’a été détectée dans cette piste audio.');
      }
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        setTranscribeError(
          err instanceof Error ? err.message : 'Erreur lors de la détection des paroles.'
        );
      }
    } finally {
      transcribeAbortRef.current = null;
      setTranscribing(false);
      setTranscribeLabel('');
      setTranscribePct(0);
    }
  };

  const speechRecAvailable =
    typeof window !== 'undefined' &&
    ('SpeechRecognition' in window || 'webkitSpeechRecognition' in window);

  const toggleDictation = () => {
    if (dictating) {
      recognitionRef.current?.stop();
      recognitionRef.current = null;
      setDictating(false);
      return;
    }
    const SR =
      (window as unknown as { SpeechRecognition?: new () => Record<string, unknown>; webkitSpeechRecognition?: new () => Record<string, unknown> })
        .SpeechRecognition ??
      (window as unknown as { webkitSpeechRecognition?: new () => Record<string, unknown> })
        .webkitSpeechRecognition;
    if (!SR) {
      setTranscribeError('La dictée vocale n’est pas supportée par ce navigateur. Utilisez Chrome/Edge ou le mode DSP local.');
      return;
    }
    try {
      setTranscribeError(null);
      setShowManualSrt(true);
      dictateCueStartRef.current = Math.max(0, playheadTimeRef.current);
      const existingBlocks = transcriptDraft.match(/-->/g)?.length ?? 0;
      dictateCueIndexRef.current = existingBlocks + 1;

      const rec = new SR() as {
        lang: string;
        continuous: boolean;
        interimResults: boolean;
        onresult: ((ev: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
        onerror: ((ev: { error?: string }) => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
      rec.lang =
        capLang === 'english' ? 'en-US' : capLang === 'español' ? 'es-ES' : 'fr-FR';
      rec.continuous = true;
      rec.interimResults = false;
      rec.onresult = (ev) => {
        const newBlocks: string[] = [];
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          if (ev.results[i].isFinal) {
            const phrase = ev.results[i][0].transcript.trim();
            if (!phrase) continue;
            const words = phrase.split(/\s+/).filter(Boolean).length;
            const estDur = Math.max(0.9, words * 0.38);
            const start = Math.max(0, dictateCueStartRef.current);
            const currentPh = playheadTimeRef.current;
            const end = currentPh > start + 0.5 ? currentPh : start + estDur;
            const idx = dictateCueIndexRef.current++;
            newBlocks.push(
              `${idx}\n${formatSrtTime(start)} --> ${formatSrtTime(end)}\n${phrase}`
            );
            dictateCueStartRef.current = end;
          }
        }
        if (newBlocks.length > 0) {
          setTranscriptDraft((prev) =>
            `${prev.trim() ? `${prev.trim()}\n\n` : ''}${newBlocks.join('\n\n')}`
          );
        }
      };
      rec.onerror = (ev) => {
        if (ev?.error && ev.error !== 'no-speech' && ev.error !== 'aborted') {
          setTranscribeError(`Dictée micro interrompue (${ev.error}).`);
        }
        setDictating(false);
      };
      rec.onend = () => setDictating(false);
      recognitionRef.current = rec;
      rec.start();
      setDictating(true);
    } catch {
      setDictating(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (
      (e.dataTransfer.items && e.dataTransfer.items.length > 0) ||
      (e.dataTransfer.files && e.dataTransfer.files.length > 0)
    ) {
      void extractFilesFromDataTransfer(e.dataTransfer).then((entries) => {
        if (entries.length > 0) {
          onImportFiles(entries);
        }
      });
    }
  };

  const libraryView = useMemo(() => {
    const hasFolders = assets.some((a) => Boolean(a.folderPath));
    const q = searchQuery.trim().toLowerCase();

    if (q) {
      const matched = assets.filter(
        (a) =>
          a.name.toLowerCase().includes(q) ||
          (a.folderPath && a.folderPath.toLowerCase().includes(q))
      );
      return {
        hasFolders,
        isSearching: true,
        breadcrumbs: [] as Array<{ label: string; path: string }>,
        childFolders: [] as Array<{
          name: string;
          path: string;
          fileCount: number;
          subfolderCount: number;
          previewThumb?: string;
          videoCount: number;
          audioCount: number;
          imageCount: number;
        }>,
        visibleAssets: matched,
      };
    }

    const prefix = currentFolder ? `${currentFolder}/` : '';
    const folderMap = new Map<
      string,
      {
        name: string;
        path: string;
        fileCount: number;
        subfolders: Set<string>;
        previewThumb?: string;
        videoCount: number;
        audioCount: number;
        imageCount: number;
      }
    >();
    const directAssets: MediaAsset[] = [];

    for (const asset of assets) {
      const fp = asset.folderPath ?? '';
      if (fp === currentFolder) {
        directAssets.push(asset);
        continue;
      }
      if (currentFolder === '' ? fp.length > 0 : fp.startsWith(prefix)) {
        const rest = currentFolder === '' ? fp : fp.slice(prefix.length);
        const parts = rest.split('/');
        const childName = parts[0];
        const childPath = currentFolder ? `${currentFolder}/${childName}` : childName;
        let entry = folderMap.get(childPath);
        if (!entry) {
          entry = {
            name: childName,
            path: childPath,
            fileCount: 0,
            subfolders: new Set<string>(),
            previewThumb: undefined,
            videoCount: 0,
            audioCount: 0,
            imageCount: 0,
          };
          folderMap.set(childPath, entry);
        }
        entry.fileCount += 1;
        if (parts.length > 1) {
          entry.subfolders.add(parts[1]);
        }
        if (!entry.previewThumb && asset.thumbnails[0]) {
          entry.previewThumb = asset.thumbnails[0];
        }
        if (asset.kind === 'audio') entry.audioCount += 1;
        else if (asset.kind === 'image') entry.imageCount += 1;
        else entry.videoCount += 1;
      }
    }

    const childFolders = Array.from(folderMap.values())
      .map((f) => ({
        name: f.name,
        path: f.path,
        fileCount: f.fileCount,
        subfolderCount: f.subfolders.size,
        previewThumb: f.previewThumb,
        videoCount: f.videoCount,
        audioCount: f.audioCount,
        imageCount: f.imageCount,
      }))
      .sort((a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true }));

    const breadcrumbs: Array<{ label: string; path: string }> = [];
    if (currentFolder) {
      const segs = currentFolder.split('/');
      let acc = '';
      for (const seg of segs) {
        acc = acc ? `${acc}/${seg}` : seg;
        breadcrumbs.push({ label: seg, path: acc });
      }
    }

    return {
      hasFolders,
      isSearching: false,
      breadcrumbs,
      childFolders,
      visibleAssets: directAssets,
    };
  }, [assets, currentFolder, searchQuery]);

  // Step back automatically if the active folder was removed
  useEffect(() => {
    if (!currentFolder) return;
    const prefix = `${currentFolder}/`;
    const exists = assets.some(
      (a) => a.folderPath === currentFolder || Boolean(a.folderPath?.startsWith(prefix))
    );
    if (!exists) {
      const parts = currentFolder.split('/');
      let fallback = '';
      for (let len = parts.length - 1; len > 0; len--) {
        const candidate = parts.slice(0, len).join('/');
        const candidatePrefix = `${candidate}/`;
        if (
          assets.some(
            (a) => a.folderPath === candidate || Boolean(a.folderPath?.startsWith(candidatePrefix))
          )
        ) {
          fallback = candidate;
          break;
        }
      }
      setCurrentFolder(fallback);
    }
  }, [assets, currentFolder]);

  return (
    <aside className="w-[292px] shrink-0 bg-[#12151b] border-r border-[#232833] flex flex-col min-h-0 select-none">
      {/* Category tabs */}
      <div className="grid grid-cols-5 border-b border-[#232833] bg-[#101318]">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              title={tab.title}
              onClick={() => onTabChange(tab.id)}
              className={`py-2.5 flex flex-col items-center gap-1 text-[10.5px] font-medium transition-colors cursor-pointer border-b-2 ${
                active
                  ? 'border-[#e5a030] text-[#eef0f4] bg-[#161a22]'
                  : 'border-transparent text-[#7d8799] hover:text-[#cfd5e0]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span className="whitespace-nowrap">{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab content */}
      <div className="flex-1 overflow-y-auto studio-scroll p-3.5 space-y-3 min-h-0">
        {activeTab === 'media' && (
          <>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="video/*,audio/*,image/*,.mp4,.mov,.webm,.mkv,.mp3,.wav,.m4a"
              className="hidden"
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  onImportFiles(e.target.files);
                  e.target.value = '';
                }
              }}
            />
            <input
              ref={folderInputRef}
              type="file"
              multiple
              className="hidden"
              {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  onImportFiles(e.target.files);
                  e.target.value = '';
                }
              }}
            />
            <input
              ref={xmlInputRef}
              type="file"
              accept=".xml"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) {
                  f.text().then(onImportXmlFile);
                  e.target.value = '';
                }
              }}
            />
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') fileInputRef.current?.click();
              }}
              className={`rounded-md border border-dashed px-3 py-3.5 flex flex-col items-center justify-center gap-1.5 text-center cursor-pointer transition-colors ${
                dragOver
                  ? 'border-[#e5a030] bg-[#e5a030]/10 text-[#f3f5f8]'
                  : 'border-[#313847] bg-[#171b23] hover:border-[#4b556b] text-[#9aa4b6]'
              }`}
            >
              <Upload className="w-4 h-4 text-[#e5a030]" />
              <span className="text-[12.5px] font-medium text-[#e4e7ee]">
                {importing ? 'Import en cours...' : 'Importer fichiers ou dossiers'}
              </span>
              <span className="text-[10.5px] text-[#788296]">
                Glissez vidéos, sons, images ou un dossier complet
              </span>
            </div>

            {/* Quick import mode row: Files / Folder */}
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="py-1.5 px-2 rounded bg-[#181c24] hover:bg-[#232936] border border-[#2a3140] text-[11px] font-medium text-[#e4e7ee] flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5 text-[#e5a030]" />
                Fichiers
              </button>
              <button
                type="button"
                onClick={() => folderInputRef.current?.click()}
                title="Importer un dossier entier avec son arborescence"
                className="py-1.5 px-2 rounded bg-[#181c24] hover:bg-[#232936] border border-[#e5a030]/40 text-[11px] font-medium text-[#f2be63] flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <FolderPlus className="w-3.5 h-3.5 text-[#e5a030]" />
                Dossier
              </button>
            </div>

            {/* Capture / Scan to Upload / XML import actions */}
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={onOpenCapture}
                title="Enregistrer écran, webcam ou micro"
                className="py-1.5 px-1 rounded bg-[#181c24] hover:bg-[#232936] border border-[#2a3140] text-[10.5px] text-[#dce0e8] flex flex-col items-center gap-1 cursor-pointer"
              >
                <Video className="w-3.5 h-3.5 text-[#e5a030]" />
                Capture
              </button>
              <button
                type="button"
                onClick={onOpenScanUpload}
                title="Scan to Upload depuis le téléphone"
                className="py-1.5 px-1 rounded bg-[#181c24] hover:bg-[#232936] border border-[#2a3140] text-[10.5px] text-[#dce0e8] flex flex-col items-center gap-1 cursor-pointer"
              >
                <Smartphone className="w-3.5 h-3.5 text-[#54c4b6]" />
                Mobile QR
              </button>
              <button
                type="button"
                onClick={() => xmlInputRef.current?.click()}
                title="Importer une timeline Final Cut Pro 7 XML"
                className="py-1.5 px-1 rounded bg-[#181c24] hover:bg-[#232936] border border-[#2a3140] text-[10.5px] text-[#dce0e8] flex flex-col items-center gap-1 cursor-pointer"
              >
                <FileCode2 className="w-3.5 h-3.5 text-[#9aa4b6]" />
                Import XML
              </button>
            </div>

            <div className="flex items-center justify-between pt-1">
              <span className="text-[12px] font-medium text-[#a3adc0]">
                Bibliothèque ({assets.length})
              </span>
              {currentFolder && !libraryView.isSearching && (
                <button
                  type="button"
                  onClick={() => {
                    const parts = currentFolder.split('/');
                    parts.pop();
                    setCurrentFolder(parts.join('/'));
                  }}
                  className="inline-flex items-center gap-1 text-[10.5px] text-[#e5a030] hover:underline cursor-pointer"
                >
                  <ArrowLeft className="w-3 h-3" />
                  Retour
                </button>
              )}
            </div>

            {/* Search bar when library has items */}
            {assets.length > 0 && (
              <div className="relative">
                <Search className="w-3 h-3 text-[#6f798e] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Rechercher un fichier ou dossier…"
                  className="w-full pl-7 pr-7 py-1.5 rounded bg-[#0f1218] border border-[#252b37] text-[11px] text-[#e6e9ef] placeholder-[#656f84] focus:outline-none focus:border-[#e5a030]/70"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Effacer la recherche"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[#6f798e] hover:text-[#eef0f4] cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            )}

            {/* Breadcrumbs when folders exist */}
            {!libraryView.isSearching && (libraryView.hasFolders || currentFolder) && (
              <div className="flex items-center flex-wrap gap-1 px-2 py-1.5 rounded bg-[#0f1218] border border-[#222835] text-[10.5px]">
                <button
                  type="button"
                  onClick={() => setCurrentFolder('')}
                  className={`inline-flex items-center gap-1 cursor-pointer hover:text-[#f2be63] ${
                    currentFolder === '' ? 'text-[#eef0f4] font-medium' : 'text-[#848ea2]'
                  }`}
                >
                  <FolderOpen className="w-3 h-3 text-[#e5a030]" />
                  Racine
                </button>
                {libraryView.breadcrumbs.map((crumb, idx) => {
                  const isLast = idx === libraryView.breadcrumbs.length - 1;
                  return (
                    <span key={crumb.path} className="inline-flex items-center gap-1 min-w-0">
                      <ChevronRight className="w-3 h-3 text-[#596275] shrink-0" />
                      <button
                        type="button"
                        onClick={() => setCurrentFolder(crumb.path)}
                        className={`truncate max-w-[115px] cursor-pointer hover:text-[#f2be63] ${
                          isLast ? 'text-[#f2be63] font-medium' : 'text-[#848ea2]'
                        }`}
                        title={crumb.path}
                      >
                        {crumb.label}
                      </button>
                    </span>
                  );
                })}
              </div>
            )}

            {assets.length === 0 && (
              <p className="text-[11px] text-[#737e93] leading-relaxed py-2">
                Importez vos vidéos, sons, photos ou un dossier entier d’assets pour retrouver toute votre arborescence ici.
              </p>
            )}

            {/* Subfolders */}
            {libraryView.childFolders.length > 0 && (
              <div className="space-y-1.5">
                {libraryView.childFolders.map((folder) => {
                  const breakdown = [
                    folder.videoCount > 0 ? `${folder.videoCount} vid.` : '',
                    folder.audioCount > 0 ? `${folder.audioCount} son${folder.audioCount > 1 ? 's' : ''}` : '',
                    folder.imageCount > 0 ? `${folder.imageCount} img.` : '',
                  ]
                    .filter(Boolean)
                    .join(' · ');
                  return (
                    <div
                      key={folder.path}
                      onClick={() => setCurrentFolder(folder.path)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setCurrentFolder(folder.path);
                        }
                      }}
                      title={`Ouvrir le dossier « ${folder.path} »`}
                      className="group rounded-md bg-[#161b24] hover:bg-[#1e2431] border border-[#2a3140] hover:border-[#e5a030]/55 px-2.5 py-2 flex items-center gap-2.5 cursor-pointer transition-colors"
                    >
                      <div className="w-9 h-9 rounded bg-[#e5a030]/12 border border-[#e5a030]/30 shrink-0 flex items-center justify-center overflow-hidden relative">
                        {folder.previewThumb ? (
                          <>
                            <img
                              src={folder.previewThumb}
                              alt=""
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover opacity-45"
                            />
                            <Folder className="w-4 h-4 text-[#f2be63] absolute drop-shadow" />
                          </>
                        ) : (
                          <Folder className="w-4 h-4 text-[#e5a030]" />
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="text-[12px] font-medium text-[#eef0f4] truncate">
                          {folder.name}
                        </div>
                        <div className="text-[10px] text-[#848ea2] truncate">
                          {folder.fileCount} fichier{folder.fileCount > 1 ? 's' : ''}
                          {folder.subfolderCount > 0
                            ? ` · ${folder.subfolderCount} dossier${folder.subfolderCount > 1 ? 's' : ''}`
                            : ''}
                          {breakdown ? ` · ${breakdown}` : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteFolder(folder.path);
                        }}
                        aria-label={`Supprimer le dossier ${folder.name}`}
                        title={`Supprimer le dossier « ${folder.name} » et son contenu`}
                        className="opacity-0 group-hover:opacity-100 text-[#697387] hover:text-[#e06c6c] cursor-pointer p-1 transition-opacity"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                      <ChevronRight className="w-3.5 h-3.5 text-[#697387] group-hover:text-[#f2be63] shrink-0" />
                    </div>
                  );
                })}
              </div>
            )}

            {libraryView.isSearching && libraryView.visibleAssets.length === 0 && (
              <p className="text-[11px] text-[#737e93] py-2">
                Aucun fichier ne correspond à « {searchQuery} ».
              </p>
            )}

            <div className="space-y-2">
              {libraryView.visibleAssets.map((asset) => {
                const isPreviewing = previewAssetId === asset.id;
                return (
                <div
                  key={asset.id}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData('application/x-cadence-asset', asset.id);
                    e.dataTransfer.setData('text/plain', asset.id);
                    e.dataTransfer.effectAllowed = 'copy';
                  }}
                  onContextMenu={(e) => onOpenAssetContextMenu(e, asset)}
                  title="Cliquer pour prévisualiser · Glisser-déposer sur la timeline"
                  className={`group rounded-md border transition-colors overflow-hidden cursor-grab active:cursor-grabbing ${
                    isPreviewing
                      ? 'bg-[#1d222d] border-[#e5a030] ring-1 ring-[#e5a030]/35'
                      : 'bg-[#181c24] border-[#262c38] hover:border-[#3c4558]'
                  }`}
                >
                  <div
                    role="button"
                    tabIndex={0}
                    onClick={() => onPreviewAsset(asset.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onPreviewAsset(asset.id);
                      }
                    }}
                    className="flex items-stretch cursor-pointer"
                  >
                    <div className="w-[70px] h-[50px] bg-[#0e1116] shrink-0 overflow-hidden relative flex items-center justify-center">
                      {asset.thumbnails[0] ? (
                        <img
                          src={asset.thumbnails[0]}
                          alt={asset.name}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Music className="w-4 h-4 text-[#2f8b7d]" />
                      )}
                      {asset.kind !== 'image' && (
                        <span
                          className={`absolute inset-0 flex items-center justify-center bg-black/35 transition-opacity ${
                            isPreviewing ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                          }`}
                        >
                          <span className="w-6 h-6 rounded-full bg-[#e5a030]/90 text-[#111317] flex items-center justify-center shadow">
                            <Play className="w-3 h-3 fill-current ml-0.5" />
                          </span>
                        </span>
                      )}
                      <span className="absolute bottom-0.5 right-0.5 bg-black/75 px-1 rounded text-[10px] font-mono text-[#eef0f4]">
                        {formatShortTime(asset.duration)}
                      </span>
                    </div>
                    <div className="flex-1 min-w-0 px-2.5 py-1.5 flex flex-col justify-between">
                      <p className={`text-[12px] font-medium truncate ${isPreviewing ? 'text-[#f2be63]' : 'text-[#e6e9ef]'}`} title={asset.name}>
                        {asset.name}
                      </p>
                      {libraryView.isSearching && asset.folderPath && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSearchQuery('');
                            setCurrentFolder(asset.folderPath ?? '');
                          }}
                          className="inline-flex items-center gap-1 text-[9.5px] text-[#e5a030] hover:underline truncate text-left cursor-pointer max-w-full"
                          title={`Ouvrir ${asset.folderPath}`}
                        >
                          <Folder className="w-2.5 h-2.5 shrink-0" />
                          <span className="truncate">{asset.folderPath.replace(/\//g, ' / ')}</span>
                        </button>
                      )}
                      <div className="flex items-center gap-1.5 text-[10.5px] text-[#7f899d] truncate">
                        <span>
                          {asset.kind === 'demo'
                            ? 'Démo'
                            : asset.kind === 'video'
                              ? 'Vidéo'
                              : asset.kind === 'audio'
                                ? 'Audio'
                                : 'Photo'}
                        </span>
                        {asset.kind !== 'audio' && asset.width > 0 && asset.height > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono text-[10px] text-[#9aa4b6] tabular-nums">
                              {asset.width}×{asset.height}
                            </span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{formatBytes(asset.sizeBytes)}</span>
                        {asset.streamingAudio && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span
                              title={asset.waveformError ?? asset.audioNote ?? 'Audio lu en streaming direct'}
                              className={
                                asset.waveformStatus === 'analyzing'
                                  ? 'text-[#f2be63] font-mono tabular-nums'
                                  : asset.waveformStatus === 'unsupported'
                                    ? 'text-[#e08b8b]'
                                    : 'text-[#54c4b6]'
                              }
                            >
                              {asset.waveformStatus === 'analyzing'
                                ? `Onde ${asset.waveformProgress ?? 0}%`
                                : asset.waveformStatus === 'ready'
                                  ? 'Onde réelle'
                                  : asset.waveformStatus === 'unsupported'
                                    ? 'Sans onde'
                                    : 'Stream'}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-1 px-2 py-1 border-t border-[#222733] bg-[#141820]">
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onAddAssetToTimeline(asset)}
                        title={
                          asset.kind === 'audio'
                            ? 'Ajouter sur la piste audio A1 (ou glisser sur la timeline)'
                            : 'Ajouter sur la piste vidéo V1 (ou glisser sur la timeline)'
                        }
                        className="inline-flex items-center gap-0.5 text-[10.5px] text-[#cfd5e0] hover:text-[#e5a030] cursor-pointer px-1 py-0.5 whitespace-nowrap"
                      >
                        <Plus className="w-3 h-3" />
                        {asset.kind === 'audio' ? 'A1' : 'V1'}
                      </button>
                      {asset.kind !== 'audio' && (
                        <button
                          type="button"
                          onClick={() => onAddAssetToTimeline(asset, 'video2')}
                          title="Ajouter sur la piste V2 (Multi-plan / PiP / Track Matte)"
                          className="inline-flex items-center gap-0.5 text-[10.5px] text-[#9aa4b6] hover:text-[#7dd3fc] cursor-pointer px-1 py-0.5 whitespace-nowrap"
                        >
                          <Layers className="w-3 h-3" />
                          V2
                        </button>
                      )}
                    </div>
                    {asset.kind !== 'image' && (
                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => onOpenSilenceForAsset(asset.id)}
                          title="Couper les silences par spectrogramme DSP"
                          className="inline-flex items-center gap-0.5 text-[10.5px] text-[#9aa4b6] hover:text-[#eef0f4] cursor-pointer px-1 py-0.5 rounded hover:bg-[#232936]"
                        >
                          <Activity className="w-3 h-3" />
                          DSP
                        </button>
                        <button
                          type="button"
                          onClick={() => onOpenAutoMontageForAsset(asset.id)}
                          title="Détecter les temps forts sans IA"
                          className="inline-flex items-center gap-0.5 text-[10.5px] text-[#9aa4b6] hover:text-[#e5a030] cursor-pointer px-1 py-0.5 rounded hover:bg-[#232936]"
                        >
                          <Wand2 className="w-3 h-3" />
                          Auto
                        </button>
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => onDeleteAsset(asset.id)}
                      aria-label={`Supprimer ${asset.name}`}
                      className="text-[#697387] hover:text-[#e06c6c] cursor-pointer p-0.5"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>
                );
              })}
            </div>
          </>
        )}

        {activeTab === 'effects' && (
          <div className="space-y-3.5">
            <div className="grid grid-cols-2 gap-1 p-0.5 rounded-md bg-[#0e1116] border border-[#242a36]">
              <button
                type="button"
                onClick={() => setImageSubTab('presets')}
                className={`py-1.5 rounded text-[11px] font-medium cursor-pointer transition-colors ${
                  imageSubTab === 'presets'
                    ? 'bg-[#232936] text-[#eef0f4]'
                    : 'text-[#848ea2] hover:text-[#dce0e8]'
                }`}
              >
                Effets rapides
              </button>
              <button
                type="button"
                onClick={() => setImageSubTab('luts')}
                className={`py-1.5 rounded text-[11px] font-medium cursor-pointer transition-colors ${
                  imageSubTab === 'luts'
                    ? 'bg-[#232936] text-[#eef0f4]'
                    : 'text-[#848ea2] hover:text-[#dce0e8]'
                }`}
              >
                LUTs couleur
              </button>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] text-[#9aa4b6] truncate">
                {selectedClip ? selectedClip.name : 'Sélectionnez un plan vidéo ou photo'}
              </span>
              {selectedClip && !selectedClip.track.startsWith('audio') && (
                <button
                  type="button"
                  onClick={onResetEffects}
                  className="text-[11px] text-[#e5a030] hover:underline cursor-pointer shrink-0"
                >
                  Réinit.
                </button>
              )}
            </div>

            {imageSubTab === 'presets' ? (
              <div className="grid grid-cols-2 gap-2">
                {EFFECT_PRESETS.map((preset) => (
                  <button
                    key={preset.name}
                    type="button"
                    disabled={!selectedClip || selectedClip.track.startsWith('audio')}
                    onClick={() => onApplyEffectPreset(preset.patch)}
                    className="p-2 rounded-md bg-[#181c24] border border-[#262c38] hover:border-[#e5a030]/60 text-left transition-colors cursor-pointer disabled:opacity-40"
                  >
                    <div className="text-[11.5px] font-medium text-[#e6e9ef] leading-tight">
                      {preset.name}
                    </div>
                    <div className="text-[10px] text-[#7f899d] mt-0.5 leading-tight">
                      {preset.desc}
                    </div>
                  </button>
                ))}
              </div>
            ) : (
              <div className="space-y-1.5">
                {(Object.keys(LUT_LABELS) as LutPresetId[]).map((lut) => {
                  const active = selectedClip?.effects.grade.lut === lut;
                  return (
                    <button
                      key={lut}
                      type="button"
                      disabled={!selectedClip || selectedClip.track.startsWith('audio')}
                      onClick={() => onApplyLut(lut)}
                      className={`w-full px-2.5 py-2 rounded border text-left text-[12px] cursor-pointer disabled:opacity-40 ${
                        active
                          ? 'bg-[#e5a030]/14 border-[#e5a030] text-[#f2be63]'
                          : 'bg-[#181c24] border-[#262c38] hover:border-[#3d465a] text-[#dce0e8]'
                      }`}
                    >
                      {LUT_LABELS[lut]}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {activeTab === 'transitions' && (
          <div className="space-y-3.5">
            <div className="grid grid-cols-2 gap-1 p-0.5 rounded-md bg-[#0e1116] border border-[#242a36]">
              <button
                type="button"
                onClick={() => setAnimSubTab('transitions')}
                className={`py-1.5 rounded text-[11px] font-medium cursor-pointer transition-colors ${
                  animSubTab === 'transitions'
                    ? 'bg-[#232936] text-[#eef0f4]'
                    : 'text-[#848ea2] hover:text-[#dce0e8]'
                }`}
              >
                Transitions
              </button>
              <button
                type="button"
                onClick={() => setAnimSubTab('animations')}
                className={`py-1.5 rounded text-[11px] font-medium cursor-pointer transition-colors ${
                  animSubTab === 'animations'
                    ? 'bg-[#232936] text-[#eef0f4]'
                    : 'text-[#848ea2] hover:text-[#dce0e8]'
                }`}
              >
                Animations
              </button>
            </div>

            {animSubTab === 'transitions' ? (
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="text-[#9aa4b6]">Durée d’entrée</span>
                    <span className="font-mono text-[#eef0f4]">{transDur.toFixed(1)} s</span>
                  </div>
                  <input
                    type="range"
                    min={0.1}
                    max={2.0}
                    step={0.1}
                    value={transDur}
                    onChange={(e) => setTransDur(Number(e.target.value))}
                    className="w-full studio-slider"
                  />
                </div>

                <div className="space-y-1.5">
                  {TRANSITION_LIST.map((t) => {
                    const isActive = selectedClip?.transitionIn.type === t.type;
                    return (
                      <button
                        key={t.type}
                        type="button"
                        disabled={!selectedClip || selectedClip.track.startsWith('audio')}
                        onClick={() =>
                          onApplyTransition({
                            type: t.type,
                            duration: t.type === 'none' ? 0 : transDur,
                          })
                        }
                        className={`w-full px-3 py-2 rounded-md border text-left transition-colors cursor-pointer disabled:opacity-40 ${
                          isActive
                            ? 'bg-[#e5a030]/12 border-[#e5a030] text-[#eef0f4]'
                            : 'bg-[#181c24] border-[#262c38] hover:border-[#3d465a] text-[#dce0e8]'
                        }`}
                      >
                        <div className="text-[12.5px] font-medium">
                          {TRANSITION_LABELS[t.type]}
                        </div>
                        <div className="text-[11px] text-[#808a9e]">{t.desc}</div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="space-y-3.5">
                {!selectedClip || selectedClip.track.startsWith('audio') ? (
                  <p className="text-[12px] text-[#808a9e]">
                    Sélectionnez un plan vidéo ou photo pour appliquer une animation d’entrée, de sortie ou continue.
                  </p>
                ) : (
                  <>
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[12px]">
                        <span className="text-[#9aa4b6]">Durée d’animation</span>
                        <span className="font-mono text-[#eef0f4]">
                          {selectedClip.effects.animDuration.toFixed(1)} s
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.2}
                        max={2.0}
                        step={0.1}
                        value={selectedClip.effects.animDuration}
                        onChange={(e) =>
                          onApplyEffectPreset({ animDuration: Number(e.target.value) })
                        }
                        className="w-full studio-slider"
                      />
                    </div>

                    {(
                      [
                        { field: 'animIn' as const, label: 'Animation d’entrée', current: selectedClip.effects.animIn },
                        { field: 'animOut' as const, label: 'Animation de sortie', current: selectedClip.effects.animOut },
                        { field: 'animCombo' as const, label: 'Mouvement continu', current: selectedClip.effects.animCombo },
                      ]
                    ).map((grp) => (
                      <div key={grp.field} className="space-y-1.5 pt-2 border-t border-[#232833]">
                        <div className="text-[11.5px] font-medium text-[#cfd5e0]">
                          {grp.label}
                        </div>
                        <div className="grid grid-cols-2 gap-1.5">
                          {(Object.keys(ANIM_LABELS) as ClipAnimType[]).map((anim) => {
                            const active = grp.current === anim;
                            return (
                              <button
                                key={anim}
                                type="button"
                                onClick={() => onApplyEffectPreset({ [grp.field]: anim })}
                                className={`px-2 py-1.5 rounded border text-left text-[11px] cursor-pointer transition-colors ${
                                  active
                                    ? 'bg-[#e5a030]/14 border-[#e5a030] text-[#f2be63]'
                                    : 'bg-[#181c24] border-[#262c38] hover:border-[#3d465a] text-[#dce0e8]'
                                }`}
                              >
                                {ANIM_LABELS[anim]}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>
        )}

        {activeTab === 'audio' && (
          <div className="space-y-3.5">
            <div className="grid grid-cols-2 gap-1 p-0.5 rounded-md bg-[#0e1116] border border-[#242a36]">
              <button
                type="button"
                onClick={() => setAudioSubTab('normalize')}
                className={`py-1.5 rounded text-[11px] font-medium cursor-pointer transition-colors ${
                  audioSubTab === 'normalize'
                    ? 'bg-[#232936] text-[#eef0f4]'
                    : 'text-[#848ea2] hover:text-[#dce0e8]'
                }`}
              >
                Normaliser
              </button>
              <button
                type="button"
                onClick={() => setAudioSubTab('mix')}
                className={`py-1.5 rounded text-[11px] font-medium cursor-pointer transition-colors ${
                  audioSubTab === 'mix'
                    ? 'bg-[#232936] text-[#eef0f4]'
                    : 'text-[#848ea2] hover:text-[#dce0e8]'
                }`}
              >
                Mixage &amp; EQ
              </button>
            </div>

            {!selectedClip ? (
              <p className="text-[12px] text-[#808a9e]">
                Sélectionnez un plan sur la timeline pour normaliser, nettoyer ou mixer son audio.
              </p>
            ) : audioSubTab === 'normalize' ? (
              <div className="space-y-3">
                <button
                  type="button"
                  onClick={onNormalizeAudio}
                  disabled={selectedAssetStreaming}
                  className="w-full py-2 px-3 rounded-md bg-[#e5a030] hover:bg-[#f0b144] text-[#111317] font-semibold text-[12px] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
                >
                  Normaliser le volume (-16 LUFS)
                </button>

                <div className="space-y-1.5 rounded-md bg-[#12161e] border border-[#262d3b] p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11.5px] font-medium text-[#e4e7ee]">
                      Nettoyage voix &amp; actions (DSP)
                    </span>
                    <span className="text-[10px] font-mono text-[#54c4b6]">
                      Sans IA
                    </span>
                  </div>
                  <p className="text-[10.5px] text-[#7e889b] leading-snug">
                    Réduit la musique de fond et les bruits gênants tout en gardant la voix et les actions nettes (-16 LUFS).
                  </p>
                  <div className="grid grid-cols-3 gap-1 pt-0.5">
                    {(
                      [
                        { id: 'soft', label: 'Doux' },
                        { id: 'balanced', label: 'Équilibré' },
                        { id: 'strong', label: 'Fort' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={enhancing}
                        onClick={() => setEnhanceStrength(opt.id)}
                        className={`py-1 rounded text-[10.5px] border cursor-pointer transition-colors disabled:opacity-50 ${
                          enhanceStrength === opt.id
                            ? 'bg-[#2f8b7d]/20 border-[#54c4b6] text-[#7de0d2]'
                            : 'bg-[#181c24] border-[#262c38] text-[#8e98aa] hover:text-[#cfd5e0]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  <div className="space-y-1 pt-0.5 text-[11px] text-[#b8c0cf]">
                    <label className="flex items-center justify-between cursor-pointer">
                      <span>Réduire musique stéréo (Mid-Side)</span>
                      <input
                        type="checkbox"
                        checked={enhanceMidSide}
                        disabled={enhancing}
                        onChange={(e) => setEnhanceMidSide(e.target.checked)}
                        className="accent-[#54c4b6]"
                      />
                    </label>
                    <label className="flex items-center justify-between cursor-pointer">
                      <span>Coupe-ronflette 50/60 Hz</span>
                      <input
                        type="checkbox"
                        checked={enhanceRemoveHum}
                        disabled={enhancing}
                        onChange={(e) => setEnhanceRemoveHum(e.target.checked)}
                        className="accent-[#54c4b6]"
                      />
                    </label>
                  </div>
                  <button
                    type="button"
                    disabled={enhancing || selectedAssetStreaming}
                    onClick={() => void runEnhanceAudio()}
                    className="w-full py-1.5 px-3 rounded bg-[#2f8b7d] hover:bg-[#38a393] text-[#0c1211] font-semibold text-[11.5px] flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed transition-colors"
                  >
                    {enhancing ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        {enhanceLabel || 'Traitement…'} ({enhancePct}%)
                      </>
                    ) : (
                      <>
                        <AudioLines className="w-3.5 h-3.5" />
                        Nettoyer &amp; Normaliser (DSP)
                      </>
                    )}
                  </button>
                  {enhancing && (
                    <div className="w-full h-1.5 rounded-full bg-[#1d232f] overflow-hidden">
                      <div
                        className="h-full bg-[#54c4b6] transition-all duration-150"
                        style={{ width: `${Math.max(4, enhancePct)}%` }}
                      />
                    </div>
                  )}
                  {selectedAssetStreaming && (
                    <p className="text-[10px] text-[#e5a030]/90 leading-snug">
                      Média long en streaming (&gt; 45 min / 500 Mo) : traitement PCM complet non disponible en RAM.
                    </p>
                  )}
                  {selectedAssetEnhanced && !enhancing && (
                    <button
                      type="button"
                      onClick={onRestoreOriginalAudio}
                      className="w-full py-1 px-2.5 rounded bg-[#181c24] hover:bg-[#222835] border border-[#2f3748] text-[10.5px] text-[#cfd5e0] cursor-pointer"
                    >
                      Restaurer l’audio original
                    </button>
                  )}
                </div>

                <div className="pt-2 border-t border-[#232833] space-y-2">
                  <div className="text-[11.5px] font-medium text-[#cfd5e0]">
                    Actions rapides
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenSilenceForAsset(selectedClip.assetId)}
                    className="w-full py-1.5 px-3 rounded bg-[#e5a030]/14 hover:bg-[#e5a030]/22 border border-[#e5a030]/45 text-[11.5px] font-medium text-[#f2be63] cursor-pointer"
                  >
                    Analyser &amp; couper les silences
                  </button>
                  {selectedClip.track.startsWith('video') && (
                    <button
                      type="button"
                      onClick={onDetachAudio}
                      className="w-full py-1.5 px-3 rounded bg-[#1d222c] hover:bg-[#272e3b] border border-[#323a4b] text-[11.5px] text-[#e6e9ef] cursor-pointer"
                    >
                      {selectedClip.audioDetached
                        ? 'Réattacher l’audio à la vidéo'
                        : 'Détacher l’audio de la vidéo'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onAutoSyncSelected}
                    className="w-full py-1.5 px-3 rounded bg-[#1d222c] hover:bg-[#272e3b] border border-[#323a4b] text-[11.5px] text-[#e6e9ef] cursor-pointer"
                  >
                    Auto-synchro audio (corrélation)
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="space-y-1.5">
                  <div className="flex justify-between text-[12px]">
                    <span className="text-[#a3adc0]">Gain</span>
                    <span className="font-mono text-[#eef0f4]">
                      {Math.round(selectedClip.audio.volume * 100)}% ({gainToDb(selectedClip.audio.volume)})
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={2}
                    step={0.02}
                    value={selectedClip.audio.volume}
                    onChange={(e) => onUpdateAudio({ volume: Number(e.target.value) })}
                    className="w-full studio-slider"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex justify-between text-[12px]">
                    <span className="text-[#a3adc0]">Panoramique</span>
                    <span className="font-mono text-[#eef0f4]">
                      {selectedClip.audio.pan === 0
                        ? 'Centre'
                        : selectedClip.audio.pan < 0
                          ? `G ${Math.round(Math.abs(selectedClip.audio.pan) * 100)}%`
                          : `D ${Math.round(selectedClip.audio.pan * 100)}%`}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-1}
                    max={1}
                    step={0.05}
                    value={selectedClip.audio.pan}
                    onChange={(e) => onUpdateAudio({ pan: Number(e.target.value) })}
                    className="w-full studio-slider"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2.5 pt-1">
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-[#8e98aa]">Fondu E</span>
                      <span className="font-mono text-[#e4e7ee]">
                        {selectedClip.audio.fadeIn.toFixed(1)}s
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={3}
                      step={0.1}
                      value={selectedClip.audio.fadeIn}
                      onChange={(e) => onUpdateAudio({ fadeIn: Number(e.target.value) })}
                      className="w-full studio-slider"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-[#8e98aa]">Fondu S</span>
                      <span className="font-mono text-[#e4e7ee]">
                        {selectedClip.audio.fadeOut.toFixed(1)}s
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={3}
                      step={0.1}
                      value={selectedClip.audio.fadeOut}
                      onChange={(e) => onUpdateAudio({ fadeOut: Number(e.target.value) })}
                      className="w-full studio-slider"
                    />
                  </div>
                </div>

                <div className="pt-2 border-t border-[#232833] space-y-2">
                  <div className="text-[12px] font-medium text-[#cfd5e0]">
                    Égaliseur 3 bandes
                  </div>
                  {[
                    { key: 'eqBass' as const, label: 'Graves (220 Hz)', val: selectedClip.audio.eqBass },
                    { key: 'eqMid' as const, label: 'Médiums (1,2 kHz)', val: selectedClip.audio.eqMid },
                    { key: 'eqTreble' as const, label: 'Aigus (4,2 kHz)', val: selectedClip.audio.eqTreble },
                  ].map((band) => (
                    <div key={band.key} className="space-y-1">
                      <div className="flex justify-between text-[11px]">
                        <span className="text-[#8e98aa]">{band.label}</span>
                        <span className="font-mono text-[#e4e7ee]">
                          {band.val >= 0 ? `+${band.val}` : band.val} dB
                        </span>
                      </div>
                      <input
                        type="range"
                        min={-12}
                        max={12}
                        step={1}
                        value={band.val}
                        onChange={(e) =>
                          onUpdateAudio({ [band.key]: Number(e.target.value) })
                        }
                        className="w-full studio-slider"
                      />
                    </div>
                  ))}
                </div>

                <div className="pt-2 border-t border-[#232833] space-y-2 text-[12px] text-[#cfd5e0]">
                  <label className="flex items-center justify-between cursor-pointer">
                    <span>Coupe-bas voix (85 Hz)</span>
                    <input
                      type="checkbox"
                      checked={selectedClip.audio.highpass}
                      onChange={(e) => onUpdateAudio({ highpass: e.target.checked })}
                      className="accent-[#e5a030]"
                    />
                  </label>
                  <label className="flex items-center justify-between cursor-pointer">
                    <span>Audio Ducking (sous la voix)</span>
                    <input
                      type="checkbox"
                      checked={selectedClip.audio.duckingEnabled}
                      onChange={(e) => onUpdateAudio({ duckingEnabled: e.target.checked })}
                      className="accent-[#e5a030]"
                    />
                  </label>
                  {selectedClip.audio.duckingEnabled && (
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px] text-[#8e98aa]">
                        <span>Atténuation</span>
                        <span className="font-mono text-[#e4e7ee]">
                          {selectedClip.audio.duckingAmountDb} dB
                        </span>
                      </div>
                      <input
                        type="range"
                        min={-24}
                        max={-3}
                        step={1}
                        value={selectedClip.audio.duckingAmountDb}
                        onChange={(e) =>
                          onUpdateAudio({ duckingAmountDb: Number(e.target.value) })
                        }
                        className="w-full studio-slider"
                      />
                    </div>
                  )}
                  <label className="flex items-center justify-between cursor-pointer">
                    <span>Lecture inversée (Reverse)</span>
                    <input
                      type="checkbox"
                      checked={selectedClip.reversed}
                      onChange={onToggleReverse}
                      className="accent-[#e5a030]"
                    />
                  </label>
                </div>

                <div className="space-y-1.5 pt-2 border-t border-[#232833]">
                  <div className="text-[12px] font-medium text-[#cfd5e0]">
                    Visualiseur audio sur la vidéo
                  </div>
                  <div className="grid grid-cols-4 gap-1">
                    {(['none', 'bars', 'waveform', 'circle'] as AudioVisualizerMode[]).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => onVisualizerModeChange(m)}
                        className={`py-1 rounded text-[10.5px] border cursor-pointer ${
                          visualizerMode === m
                            ? 'bg-[#e5a030]/15 border-[#e5a030] text-[#f2be63]'
                            : 'bg-[#181c24] border-[#262c38] text-[#8e98aa]'
                        }`}
                      >
                        {m === 'none' ? 'Off' : m === 'bars' ? 'Barres' : m === 'waveform' ? 'Onde' : 'Cercle'}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {activeTab === 'text' && (
          <div className="space-y-3.5">
            {/* Sub-tab switch: Animated Subtitles vs Titles */}
            <div className="grid grid-cols-2 gap-1 p-0.5 rounded-md bg-[#0e1116] border border-[#242a36]">
              <button
                type="button"
                onClick={() => setTextSubTab('captions')}
                className={`py-1.5 rounded text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer transition-colors ${
                  textSubTab === 'captions'
                    ? 'bg-[#232936] text-[#eef0f4]'
                    : 'text-[#848ea2] hover:text-[#dce0e8]'
                }`}
              >
                <Subtitles className="w-3.5 h-3.5 text-[#5ce1ff]" />
                Sous-titres
              </button>
              <button
                type="button"
                onClick={() => setTextSubTab('titles')}
                className={`py-1.5 rounded text-[11px] font-medium flex items-center justify-center gap-1 cursor-pointer transition-colors ${
                  textSubTab === 'titles'
                    ? 'bg-[#232936] text-[#eef0f4]'
                    : 'text-[#848ea2] hover:text-[#dce0e8]'
                }`}
              >
                <Type className="w-3.5 h-3.5 text-[#e5a030]" />
                Titres
              </button>
            </div>

            {textSubTab === 'captions' ? (
              <div className="space-y-3">
                {/* 2x3 visual style picker modeled directly on reference shots */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11.5px]">
                    <span className="text-[#a3adc0] font-medium">Style animé</span>
                    <span className="text-[10px] text-[#7de0d2]">{CAPTION_STYLE_LABELS[capStyle]}</span>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { id: 'neon-cyan', label: 'Néon lueur' },
                        { id: 'word-pop', label: 'Pop net' },
                        { id: 'typewriter', label: 'Machine à écrire' },
                        { id: 'impact-italic', label: 'Impact italique' },
                        { id: 'comic-highlight', label: 'Karaoké contour' },
                        { id: 'fade-glow', label: 'Balayage fondu' },
                      ] as Array<{ id: CaptionStylePreset; label: string }>
                    ).map((preset) => {
                      const active = capStyle === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => {
                            setCapStyle(preset.id);
                            if (preset.id === 'typewriter') {
                              setCapChunkMode('phrase');
                              setCapUppercase(false);
                              setCapFontSize(46);
                              setCapOutline(0);
                            } else if (preset.id === 'impact-italic') {
                              setCapChunkMode('word');
                              setCapUppercase(true);
                              setCapFontSize(64);
                              setCapOutline(7);
                            } else if (preset.id === 'comic-highlight') {
                              setCapChunkMode('short');
                              setCapUppercase(true);
                              setCapFontSize(54);
                              setCapOutline(6);
                            } else if (preset.id === 'fade-glow') {
                              setCapChunkMode('short');
                              setCapUppercase(true);
                              setCapFontSize(52);
                              setCapOutline(0);
                            } else {
                              setCapUppercase(true);
                              setCapFontSize(56);
                              setCapOutline(preset.id === 'word-pop' ? 0 : 0);
                            }
                          }}
                          title={preset.label}
                          className={`h-14 rounded-md bg-[#23252a] border-2 flex items-center justify-center px-1.5 overflow-hidden cursor-pointer transition-all ${
                            active
                              ? 'border-[#f5f7fa] shadow-[0_0_0_1px_rgba(255,255,255,0.2)]'
                              : 'border-[#30343d] hover:border-[#555c6c]'
                          }`}
                        >
                          {preset.id === 'neon-cyan' && (
                            <span
                              className="text-[16px] font-extrabold tracking-wide uppercase"
                              style={{
                                fontFamily: '"Plus Jakarta Sans", Manrope, sans-serif',
                                color: '#e8fdff',
                                textShadow: `0 0 8px ${capAccent}, 0 0 16px ${capAccent}`,
                              }}
                            >
                              MOTION
                            </span>
                          )}
                          {preset.id === 'word-pop' && (
                            <span
                              className="text-[16px] font-extrabold tracking-wide uppercase text-white"
                              style={{
                                fontFamily: '"Plus Jakarta Sans", Manrope, sans-serif',
                                textShadow: '0 2px 6px rgba(0,0,0,0.85)',
                              }}
                            >
                              LIFE
                            </span>
                          )}
                          {preset.id === 'typewriter' && (
                            <span
                              className="text-[12.5px] font-bold text-white flex items-center gap-0.5"
                              style={{ fontFamily: '"Plus Jakarta Sans", sans-serif' }}
                            >
                              life in moti
                              <span className="inline-block w-1.5 h-3.5 bg-white ml-0.5" />
                            </span>
                          )}
                          {preset.id === 'impact-italic' && (
                            <span
                              className="text-[20px] font-black italic uppercase leading-none text-white"
                              style={{
                                fontFamily: '"Barlow Condensed", "Anton", Impact, sans-serif',
                                transform: 'skewX(-6deg)',
                                WebkitTextStroke: '1.5px #050608',
                                paintOrder: 'stroke fill',
                                textShadow: '0 3px 8px rgba(0,0,0,0.95)',
                              }}
                            >
                              MOTION
                            </span>
                          )}
                          {preset.id === 'comic-highlight' && (
                            <span
                              className="text-[13px] font-black italic uppercase leading-none whitespace-nowrap"
                              style={{
                                fontFamily: '"Bangers", "Barlow Condensed", Impact, sans-serif',
                                letterSpacing: '0.03em',
                                WebkitTextStroke: '1px #050608',
                                paintOrder: 'stroke fill',
                                textShadow: '0 2px 5px rgba(0,0,0,0.9)',
                              }}
                            >
                              <span className="text-white">LIFE IN </span>
                              <span style={{ color: capAccent }}>MOTION</span>
                            </span>
                          )}
                          {preset.id === 'fade-glow' && (
                            <span
                              className="text-[11px] font-extrabold uppercase leading-tight text-center tracking-wide"
                              style={{
                                fontFamily: '"Plus Jakarta Sans", sans-serif',
                                background: 'linear-gradient(90deg, rgba(255,255,255,0.95) 0%, rgba(255,255,255,0.35) 55%, rgba(255,255,255,0.08) 100%)',
                                WebkitBackgroundClip: 'text',
                                color: 'transparent',
                              }}
                            >
                              THE LIFE
                              <br />
                              IN MOTION
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Cadence / word chunking */}
                <div className="space-y-1">
                  <span className="text-[11px] text-[#8e98aa]">Affichage / rythme</span>
                  <div className="grid grid-cols-3 gap-1">
                    {(
                      [
                        { id: 'word', label: '1 mot' },
                        { id: 'short', label: '2–3 mots' },
                        { id: 'phrase', label: 'Phrase' },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setCapChunkMode(m.id)}
                        className={`py-1 rounded text-[11px] border cursor-pointer ${
                          capChunkMode === m.id
                            ? 'bg-[#e5a030]/15 border-[#e5a030] text-[#f2be63]'
                            : 'bg-[#181c24] border-[#262c38] text-[#9aa4b6]'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Accent color swatches */}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[#8e98aa]">Couleur d’accent</span>
                  <div className="flex items-center gap-1.5">
                    {['#5ce1ff', '#f5b83d', '#4ade80', '#ff5fa2', '#c084fc', '#ffffff'].map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        onClick={() => setCapAccent(hex)}
                        aria-label={`Couleur ${hex}`}
                        style={{ backgroundColor: hex }}
                        className={`w-4.5 h-4.5 rounded-full cursor-pointer transition-transform ${
                          capAccent === hex ? 'ring-2 ring-white ring-offset-1 ring-offset-[#12151b] scale-110' : 'opacity-80 hover:opacity-100'
                        }`}
                      />
                    ))}
                  </div>
                </div>

                {/* Size, Outline & Vertical Position */}
                <div className="grid grid-cols-2 gap-2.5">
                  <label className="space-y-1 text-[10.5px] text-[#8e98aa]">
                    <span>Taille {capFontSize}px</span>
                    <input
                      type="range"
                      min={28}
                      max={96}
                      value={capFontSize}
                      onChange={(e) => setCapFontSize(Number(e.target.value))}
                      className="w-full studio-slider"
                    />
                  </label>
                  <label className="space-y-1 text-[10.5px] text-[#8e98aa]">
                    <span>Contour {capOutline}px</span>
                    <input
                      type="range"
                      min={0}
                      max={14}
                      value={capOutline}
                      onChange={(e) => setCapOutline(Number(e.target.value))}
                      className="w-full studio-slider"
                    />
                  </label>
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[10.5px] text-[#8e98aa]">
                    <span>Position Y {capYPos}%</span>
                    <div className="flex items-center gap-1">
                      {[
                        { label: 'Haut', y: 18 },
                        { label: 'Centre', y: 50 },
                        { label: 'Bas', y: 80 },
                      ].map((p) => (
                        <button
                          key={p.label}
                          type="button"
                          onClick={() => setCapYPos(p.y)}
                          className={`px-1.5 py-0.5 rounded text-[9.5px] cursor-pointer ${
                            capYPos === p.y
                              ? 'bg-[#2a3140] text-[#eef0f4]'
                              : 'text-[#7e889b] hover:text-[#cfd5e0]'
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <input
                    type="range"
                    min={12}
                    max={90}
                    value={capYPos}
                    onChange={(e) => setCapYPos(Number(e.target.value))}
                    className="w-full studio-slider"
                  />
                </div>

                {/* PRIMARY: Subtitle generation modes (DSP local sans IA, Dictée navigateur, API optionnel) */}
                <div className="pt-2 border-t border-[#232833] space-y-2.5">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-[11.5px] font-semibold text-[#eef0f4] flex items-center gap-1.5">
                      <AudioLines className="w-3.5 h-3.5 text-[#5ce1ff]" />
                      Sous-titres depuis l’audio
                    </span>
                    <label className="flex items-center gap-1 text-[10px] text-[#9aa4b6] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={capUppercase}
                        onChange={(e) => setCapUppercase(e.target.checked)}
                        className="accent-[#e5a030]"
                      />
                      MAJ.
                    </label>
                  </div>

                  {/* Mode selector: DSP (zero AI) / Dictation (no key) / API (optional) */}
                  <div className="grid grid-cols-3 gap-1 p-0.5 rounded-md bg-[#0e1116] border border-[#242a36]">
                    {(
                      [
                        { id: 'dsp', label: 'DSP local' },
                        { id: 'dictate', label: 'Dictée' },
                        { id: 'api', label: 'API' },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          setCapMode(m.id);
                          setTranscribeError(null);
                        }}
                        className={`py-1 rounded text-[10.5px] font-medium cursor-pointer transition-colors ${
                          capMode === m.id
                            ? 'bg-[#232936] text-[#eef0f4]'
                            : 'text-[#848ea2] hover:text-[#dce0e8]'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>

                  {capMode !== 'dictate' && (
                    <div className="grid grid-cols-[1fr_92px] gap-1.5">
                      <select
                        value={
                          autoSourceMode === 'timeline' && hasTimelineAudio
                            ? 'timeline'
                            : audioCapableAssets.some((a) => a.id === autoSourceMode)
                              ? autoSourceMode
                              : hasTimelineAudio
                                ? 'timeline'
                                : decodedAudioAssets[0]?.id ?? audioCapableAssets[0]?.id ?? ''
                        }
                        onChange={(e) => setAutoSourceMode(e.target.value)}
                        disabled={!hasTimelineAudio && audioCapableAssets.length === 0}
                        className="rounded-md bg-[#181c24] border border-[#2c3342] px-2 py-1.5 text-[11px] text-[#e4e7ee] truncate"
                      >
                        {hasTimelineAudio && (
                          <option value="timeline">Timeline complète</option>
                        )}
                        {audioCapableAssets.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}{a.streamingAudio ? ' (Stream)' : ''}
                          </option>
                        ))}
                        {!hasTimelineAudio && audioCapableAssets.length === 0 && (
                          <option value="">Aucune vidéo avec son</option>
                        )}
                      </select>

                      <select
                        value={capLang}
                        onChange={(e) => setCapLang(e.target.value)}
                        aria-label="Langue détectée"
                        className="rounded-md bg-[#181c24] border border-[#2c3342] px-1.5 py-1.5 text-[11px] text-[#e4e7ee]"
                      >
                        <option value="auto">Auto</option>
                        <option value="français">Français</option>
                        <option value="english">English</option>
                        <option value="español">Español</option>
                      </select>
                    </div>
                  )}

                  {capMode === 'dictate' && (
                    <select
                      value={capLang}
                      onChange={(e) => setCapLang(e.target.value)}
                      aria-label="Langue de dictée"
                      className="w-full rounded-md bg-[#181c24] border border-[#2c3342] px-2 py-1.5 text-[11px] text-[#e4e7ee]"
                    >
                      <option value="français">Français (fr-FR)</option>
                      <option value="english">English (en-US)</option>
                      <option value="español">Español (es-ES)</option>
                    </select>
                  )}

                  <label className="flex items-center justify-between text-[10.5px] text-[#8e98aa] cursor-pointer">
                    <span>Remplacer les anciens sous-titres</span>
                    <input
                      type="checkbox"
                      checked={capReplaceExisting}
                      onChange={(e) => setCapReplaceExisting(e.target.checked)}
                      className="accent-[#e5a030]"
                    />
                  </label>

                  {capMode === 'dictate' ? (
                    <button
                      type="button"
                      onClick={toggleDictation}
                      className={`w-full py-2.5 px-3 rounded-md text-[12px] font-semibold flex items-center justify-center gap-2 cursor-pointer transition-colors ${
                        dictating
                          ? 'bg-[#3b1c20] hover:bg-[#4a2228] border border-[#e06c6c] text-[#f49b9b]'
                          : 'bg-[#e5a030] hover:bg-[#f0b144] text-[#111317]'
                      }`}
                    >
                      {dictating ? (
                        <>
                          <MicOff className="w-3.5 h-3.5" />
                          <span>Arrêter la dictée</span>
                        </>
                      ) : (
                        <>
                          <Mic className="w-3.5 h-3.5" />
                          <span>Démarrer la dictée horodatée</span>
                        </>
                      )}
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={!transcribing && !hasTimelineAudio && audioCapableAssets.length === 0}
                      onClick={runAutoTranscribe}
                      className={`w-full py-2.5 px-3 rounded-md text-[12px] font-semibold flex items-center justify-center gap-2 cursor-pointer transition-colors disabled:opacity-40 ${
                        transcribing
                          ? 'bg-[#2a2f3c] hover:bg-[#363d4e] border border-[#444c61] text-[#eef0f4]'
                          : 'bg-[#e5a030] hover:bg-[#f0b144] text-[#111317]'
                      }`}
                    >
                      {transcribing ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#5ce1ff]" />
                          <span>Annuler ({transcribePct}%)</span>
                        </>
                      ) : (
                        <>
                          {capMode === 'dsp' ? (
                            <Activity className="w-3.5 h-3.5" />
                          ) : (
                            <Sparkles className="w-3.5 h-3.5" />
                          )}
                          <span>
                            {capMode === 'dsp'
                              ? 'Découper les paroles (DSP sans IA)'
                              : 'Transcrire via API'}
                          </span>
                        </>
                      )}
                    </button>
                  )}

                  {capMode === 'dsp' && !transcribing && (
                    <p className="text-[10px] text-[#7f899d] leading-snug">
                      Sans IA ni clé API : détecte les segments de voix localement et génère des blocs horodatés .SRT à compléter ou à aligner avec un texte.
                    </p>
                  )}
                  {capMode === 'dictate' && (
                    <p className="text-[10px] text-[#7f899d] leading-snug">
                      Sans clé API : utilise la dictée micro du navigateur et horodate chaque phrase sur la position de la tête de lecture.
                    </p>
                  )}
                  {capMode === 'api' && !transcribing && (
                    <p className="text-[10px] text-[#7f899d] leading-snug">
                      Optionnel : nécessite <span className="font-mono text-[#cfd5e0]">GEMINI_API_KEY</span> dans Settings &gt; Secrets.
                    </p>
                  )}

                  {transcribing && (
                    <div className="space-y-1">
                      <div className="h-1.5 rounded-full bg-[#1a1f29] overflow-hidden">
                        <div
                          className="h-full bg-[#5ce1ff] transition-all duration-300"
                          style={{ width: `${Math.max(4, transcribePct)}%` }}
                        />
                      </div>
                      <p className="text-[10.5px] text-[#7de0d2] text-center">{transcribeLabel}</p>
                    </div>
                  )}

                  {transcribeError && (
                    <div className="rounded-md bg-[#2a171a] border border-[#5d2b32] px-2.5 py-2 text-[10.5px] text-[#f3a3a3] leading-snug">
                      {transcribeError}
                    </div>
                  )}

                  {!hasTimelineAudio && audioCapableAssets.length === 0 && capMode !== 'dictate' && (
                    <p className="text-[10.5px] text-[#7f899d] leading-snug">
                      Importez une vidéo ou un audio dans <strong>Médias</strong> pour générer des sous-titres.
                    </p>
                  )}
                </div>

                {/* SECONDARY (collapsed by default): Edit generated text / Manual SRT / Dictation */}
                <input
                  ref={srtInputRef}
                  type="file"
                  accept=".srt,.vtt,.txt"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) {
                      f.text().then((txt) => {
                        setTranscriptDraft(txt);
                        setShowManualSrt(true);
                      });
                      e.target.value = '';
                    }
                  }}
                />
                <div className="pt-1.5 border-t border-[#1e232d]">
                  <button
                    type="button"
                    onClick={() => setShowManualSrt((v) => !v)}
                    className="w-full py-1.5 flex items-center justify-between text-[11px] text-[#848ea2] hover:text-[#dce0e8] cursor-pointer"
                  >
                    <span>Corriger le texte ou importer un .SRT</span>
                    <ChevronDown
                      className={`w-3.5 h-3.5 transition-transform ${showManualSrt ? 'rotate-180' : ''}`}
                    />
                  </button>

                  {showManualSrt && (
                    <div className="space-y-2 pt-1.5">
                      <div className="flex items-center justify-end gap-1">
                        <button
                          type="button"
                          onClick={() => srtInputRef.current?.click()}
                          className="px-2 py-0.5 rounded bg-[#1b202a] hover:bg-[#252b38] border border-[#2f3748] text-[10px] text-[#dce0e8] cursor-pointer"
                        >
                          Importer .SRT
                        </button>
                        {speechRecAvailable && (
                          <button
                            type="button"
                            onClick={toggleDictation}
                            title="Dicter vos sous-titres avec le micro"
                            className={`inline-flex items-center gap-0.5 px-2 py-0.5 rounded border text-[10px] cursor-pointer ${
                              dictating
                                ? 'bg-[#3b1c20] border-[#e06c6c] text-[#f49b9b]'
                                : 'bg-[#1b202a] hover:bg-[#252b38] border-[#2f3748] text-[#dce0e8]'
                            }`}
                          >
                            {dictating ? <MicOff className="w-3 h-3" /> : <Mic className="w-3 h-3" />}
                            {dictating ? 'Stop' : 'Dictée'}
                          </button>
                        )}
                      </div>

                      {assets.length > 0 && (
                        <select
                          value={transcriptTargetId || assets[0]?.id || ''}
                          onChange={(e) => setTranscriptTargetId(e.target.value)}
                          className="w-full rounded-md bg-[#181c24] border border-[#2c3342] px-2 py-1 text-[11px] text-[#e4e7ee]"
                        >
                          {assets.map((a) => (
                            <option key={a.id} value={a.id}>
                              Synchro : {a.name}
                            </option>
                          ))}
                        </select>
                      )}

                      <textarea
                        rows={4}
                        value={transcriptDraft}
                        onChange={(e) => setTranscriptDraft(e.target.value)}
                        placeholder={'Le texte détecté apparaîtra ici pour correction.\nVous pouvez aussi coller un texte ou .SRT.'}
                        className="w-full rounded-md bg-[#181c24] border border-[#2c3342] px-2.5 py-2 text-[11px] font-mono text-[#dce0e8] focus:outline-none focus:border-[#e5a030]"
                      />

                      <label className="flex items-center gap-1.5 text-[10.5px] text-[#9aa4b6] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={capAlignVoice}
                          onChange={(e) => setCapAlignVoice(e.target.checked)}
                          className="accent-[#e5a030]"
                        />
                        Caler sur la voix (DSP)
                      </label>

                      <button
                        type="button"
                        disabled={!transcriptDraft.trim()}
                        onClick={() => {
                          const targetId = transcriptTargetId || assets[0]?.id;
                          onAddAnimatedCaptions({
                            rawText: transcriptDraft,
                            assetId: targetId,
                            style: capStyle,
                            accentColor: capAccent,
                            fontSize: capFontSize,
                            yPos: capYPos,
                            outlineWidth: capOutline,
                            chunkMode: capChunkMode,
                            alignToVoice: capAlignVoice,
                            uppercase: capUppercase,
                            replaceExisting: capReplaceExisting,
                          });
                          if (targetId) onImportTranscriptText(targetId, transcriptDraft);
                        }}
                        className="w-full py-1.5 rounded-md bg-[#1d222c] hover:bg-[#272e3b] border border-[#323a4b] text-[#eef0f4] text-[11.5px] font-medium cursor-pointer disabled:opacity-40"
                      >
                        Appliquer ce texte
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <label className="block text-[12px] text-[#a3adc0]">
                  Titre / texte de perspective
                </label>
                <textarea
                  rows={2}
                  value={newText}
                  onChange={(e) => setNewText(e.target.value)}
                  className="w-full rounded-md bg-[#181c24] border border-[#2c3342] px-2.5 py-2 text-[12.5px] text-[#eef0f4] focus:outline-none focus:border-[#e5a030]"
                  placeholder="Votre texte..."
                />
                <label className="block space-y-1 text-[11px] text-[#8e98aa]">
                  <span>Style d’animation</span>
                  <select
                    value={titleStyle}
                    onChange={(e) => setTitleStyle(e.target.value as CaptionStylePreset)}
                    className="w-full rounded-md bg-[#181c24] border border-[#2c3342] px-2 py-1.5 text-[11.5px] text-[#eef0f4]"
                  >
                    {(Object.keys(CAPTION_STYLE_LABELS) as CaptionStylePreset[]).map((k) => (
                      <option key={k} value={k}>
                        {CAPTION_STYLE_LABELS[k]}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="grid grid-cols-2 gap-2.5">
                  <label className="space-y-1 text-[10.5px] text-[#8e98aa]">
                    <span>Taille {newFontSize}px</span>
                    <input
                      type="range"
                      min={20}
                      max={88}
                      value={newFontSize}
                      onChange={(e) => setNewFontSize(Number(e.target.value))}
                      className="w-full studio-slider"
                    />
                  </label>
                  <label className="space-y-1 text-[10.5px] text-[#8e98aa]">
                    <span>Position Y {newYPos}%</span>
                    <input
                      type="range"
                      min={10}
                      max={92}
                      value={newYPos}
                      onChange={(e) => setNewYPos(Number(e.target.value))}
                      className="w-full studio-slider"
                    />
                  </label>
                  <label className="space-y-1 text-[10.5px] text-[#8e98aa]">
                    <span>Perspective {newSkewX}°</span>
                    <input
                      type="range"
                      min={-30}
                      max={30}
                      value={newSkewX}
                      onChange={(e) => setNewSkewX(Number(e.target.value))}
                      className="w-full studio-slider"
                    />
                  </label>
                  <label className="space-y-1 text-[10.5px] text-[#8e98aa]">
                    <span>Inclinaison {newTilt}°</span>
                    <input
                      type="range"
                      min={-25}
                      max={25}
                      value={newTilt}
                      onChange={(e) => setNewTilt(Number(e.target.value))}
                      className="w-full studio-slider"
                    />
                  </label>
                </div>
                <label className="flex items-center justify-between text-[12px] text-[#cfd5e0] cursor-pointer">
                  <span>Bandeau de fond lisible</span>
                  <input
                    type="checkbox"
                    checked={newBg}
                    onChange={(e) => setNewBg(e.target.checked)}
                    className="accent-[#e5a030]"
                  />
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={!newText.trim()}
                    onClick={() =>
                      onAddTextOverlay(
                        newText.trim(),
                        newFontSize,
                        newYPos,
                        newBg,
                        newSkewX,
                        newTilt,
                        false,
                        titleStyle,
                        capAccent
                      )
                    }
                    className="py-2 rounded-md bg-[#e5a030] hover:bg-[#f0b144] text-[#111317] text-[12px] font-semibold cursor-pointer disabled:opacity-40"
                  >
                    Insérer titre
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onAddTextOverlay(
                        'RÉALISATION\nAtelier Cadence\n\nMONTAGE & SON\nTraitement du signal\n\nMERCI D’AVOIR REGARDÉ',
                        36,
                        50,
                        false,
                        0,
                        0,
                        true,
                        'classic'
                      )
                    }
                    className="py-2 rounded-md bg-[#1d222c] hover:bg-[#272e3b] border border-[#323a4b] text-[12px] text-[#eef0f4] cursor-pointer"
                  >
                    Générique
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
