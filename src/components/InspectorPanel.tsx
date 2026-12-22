import { useState } from 'react';
import {
  Activity,
  AudioLines,
  Copy,
  Crop,
  Diamond,
  Loader2,
  Move,
  Palette,
  Scissors,
  Trash2,
  Unlink,
  Volume2,
  Wand2,
} from 'lucide-react';
import type { PreviewCanvasMode } from './PreviewStage';
import type { EnhancerStrength } from '../engine/audioEnhancer';
import type {
  AudioSettings,
  CaptionStylePreset,
  ClipAnimType,
  KeyframeEasing,
  KeyframeProperty,
  MaskShape,
  MultiLayoutMode,
  TextOverlay,
  TimelineClip,
  TrackMatteMode,
  TransitionType,
  VideoEffects,
} from '../types/editor';
import {
  ANIM_LABELS,
  CAPTION_STYLE_LABELS,
  LAYOUT_LABELS,
  TRANSITION_LABELS,
} from '../types/editor';
import { clipDuration, formatTimecode, gainToDb } from '../utils/time';

interface InspectorPanelProps {
  selectedClip: TimelineClip | null;
  selectedOverlay: TextOverlay | null;
  selectedCount: number;
  playhead: number;
  totalDuration: number;
  clipCount: number;
  lastSilenceSaved: number;
  onUpdateClip: (clipId: string, patch: Partial<TimelineClip>) => void;
  onUpdateClipEffects: (clipId: string, patch: Partial<VideoEffects>) => void;
  onAddKeyframe: (clipId: string, property: KeyframeProperty, value: number, easing: KeyframeEasing) => void;
  onDeleteKeyframe: (clipId: string, keyframeId: string) => void;
  onSeek: (time: number) => void;
  onUpdateOverlay: (overlayId: string, patch: Partial<TextOverlay>) => void;
  onDeleteOverlay: (overlayId: string) => void;
  onSplitAtPlayhead: () => void;
  onDuplicateClip: () => void;
  onRippleDelete: () => void;
  onDetachAudio: () => void;
  canvasMode: PreviewCanvasMode;
  onCanvasModeChange: (mode: PreviewCanvasMode) => void;
  onOpenSilenceForClip: (clip: TimelineClip) => void;
  onOpenAutoMontageForClip: (clip: TimelineClip) => void;
  onOpenColorGrading: () => void;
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
}

const KF_PROPS: Array<{ id: KeyframeProperty; label: string }> = [
  { id: 'zoom', label: 'Zoom (%)' },
  { id: 'panX', label: 'Position X (%)' },
  { id: 'panY', label: 'Position Y (%)' },
  { id: 'rotation', label: 'Rotation (°)' },
  { id: 'opacity', label: 'Opacité (%)' },
  { id: 'yaw360', label: '360° Yaw (°)' },
  { id: 'pitch360', label: '360° Pitch (°)' },
  { id: 'fov360', label: '360° FOV (°)' },
];

export function InspectorPanel({
  selectedClip,
  selectedOverlay,
  selectedCount,
  playhead,
  totalDuration,
  clipCount,
  lastSilenceSaved,
  onUpdateClip,
  onUpdateClipEffects,
  onAddKeyframe,
  onDeleteKeyframe,
  onSeek,
  onUpdateOverlay,
  onDeleteOverlay,
  onSplitAtPlayhead,
  onDuplicateClip,
  onRippleDelete,
  onDetachAudio,
  canvasMode,
  onCanvasModeChange,
  onOpenSilenceForClip,
  onOpenAutoMontageForClip,
  onOpenColorGrading,
  onUpdateAudio,
  onNormalizeAudio,
  onEnhanceAudio,
  onRestoreOriginalAudio,
  selectedAssetEnhanced,
  selectedAssetStreaming,
  onAutoSyncSelected,
  onToggleReverse,
}: InspectorPanelProps) {
  const [tab, setTab] = useState<'image' | 'audio' | 'mask' | 'anim'>('image');
  const [kfProp, setKfProp] = useState<KeyframeProperty>('zoom');
  const [kfEasing, setKfEasing] = useState<KeyframeEasing>('ease-in-out');
  const [enhanceStrength, setEnhanceStrength] = useState<EnhancerStrength>('balanced');
  const [enhanceMidSide, setEnhanceMidSide] = useState(true);
  const [enhanceRemoveHum, setEnhanceRemoveHum] = useState(true);
  const [enhancing, setEnhancing] = useState(false);
  const [enhancePct, setEnhancePct] = useState(0);
  const [enhanceLabel, setEnhanceLabel] = useState('');

  const runEnhanceAudio = async () => {
    if (enhancing || selectedAssetStreaming) return;
    setEnhancing(true);
    setEnhancePct(2);
    setEnhanceLabel('Préparation…');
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

  const getCurrentPropValue = (clip: TimelineClip, prop: KeyframeProperty): number => {
    switch (prop) {
      case 'yaw360': return clip.effects.vr360.yaw;
      case 'pitch360': return clip.effects.vr360.pitch;
      case 'fov360': return clip.effects.vr360.fov;
      default: return clip.effects[prop];
    }
  };

  const isAudioClip = Boolean(selectedClip && selectedClip.track.startsWith('audio'));

  return (
    <aside className="w-[286px] shrink-0 bg-[#12151b] border-l border-[#232833] flex flex-col min-h-0 select-none">
      <div className="h-[41px] px-4 flex items-center justify-between border-b border-[#232833] bg-[#101318] shrink-0">
        <span className="text-[12.5px] font-medium text-[#dce0e8]">
          {selectedOverlay
            ? 'Propriétés du titre'
            : selectedCount > 1
              ? `${selectedCount} plans sélectionnés`
              : selectedClip
                ? 'Inspecteur'
                : 'Aperçu du projet'}
        </span>
        {isAudioClip && (
          <span className="text-[10.5px] font-medium text-[#54c4b6]">
            Son
          </span>
        )}
      </div>

      {selectedClip && !isAudioClip && (
        <div className="grid grid-cols-4 border-b border-[#232833] bg-[#101318] shrink-0">
          {(
            [
              { id: 'image', label: 'Image' },
              { id: 'audio', label: 'Son' },
              { id: 'mask', label: 'Masque' },
              { id: 'anim', label: 'Anim.' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`py-2 text-[11px] font-medium transition-colors cursor-pointer border-b-2 ${
                tab === t.id
                  ? 'border-[#e5a030] text-[#eef0f4] bg-[#161a22]'
                  : 'border-transparent text-[#848ea2] hover:text-[#dce0e8]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}

      <div className="flex-1 overflow-y-auto studio-scroll p-3.5 space-y-4 min-h-0">
        {selectedOverlay ? (
          <div className="space-y-3">
            <label className="block space-y-1 text-[11.5px] text-[#8e98aa]">
              <span>Texte (retour à la ligne = générique)</span>
              <textarea
                rows={3}
                value={selectedOverlay.text}
                onChange={(e) =>
                  onUpdateOverlay(selectedOverlay.id, { text: e.target.value })
                }
                className="w-full rounded-md bg-[#181c24] border border-[#2c3342] px-2.5 py-2 text-[12.5px] text-[#eef0f4] focus:outline-none focus:border-[#e5a030]"
              />
            </label>
            <div className="grid grid-cols-2 gap-2.5 text-[11px] text-[#8e98aa]">
              <label className="space-y-1">
                <span>Durée {selectedOverlay.duration.toFixed(1)}s</span>
                <input
                  type="range" min={0.5} max={25} step={0.1}
                  value={selectedOverlay.duration}
                  onChange={(e) => onUpdateOverlay(selectedOverlay.id, { duration: Number(e.target.value) })}
                  className="w-full studio-slider"
                />
              </label>
              <label className="space-y-1">
                <span>Taille {selectedOverlay.fontSize}px</span>
                <input
                  type="range" min={18} max={92}
                  value={selectedOverlay.fontSize}
                  onChange={(e) => onUpdateOverlay(selectedOverlay.id, { fontSize: Number(e.target.value) })}
                  className="w-full studio-slider"
                />
              </label>
              <label className="space-y-1">
                <span>Position X {selectedOverlay.x}%</span>
                <input
                  type="range" min={10} max={90}
                  value={selectedOverlay.x}
                  onChange={(e) => onUpdateOverlay(selectedOverlay.id, { x: Number(e.target.value) })}
                  className="w-full studio-slider"
                />
              </label>
              <label className="space-y-1">
                <span>Position Y {selectedOverlay.y}%</span>
                <input
                  type="range" min={8} max={94}
                  value={selectedOverlay.y}
                  onChange={(e) => onUpdateOverlay(selectedOverlay.id, { y: Number(e.target.value) })}
                  className="w-full studio-slider"
                />
              </label>
              <label className="space-y-1">
                <span>Perspective {selectedOverlay.perspectiveSkewX}°</span>
                <input
                  type="range" min={-35} max={35}
                  value={selectedOverlay.perspectiveSkewX}
                  onChange={(e) => onUpdateOverlay(selectedOverlay.id, { perspectiveSkewX: Number(e.target.value) })}
                  className="w-full studio-slider"
                />
              </label>
              <label className="space-y-1">
                <span>Inclinaison {selectedOverlay.perspectiveTilt}°</span>
                <input
                  type="range" min={-35} max={35}
                  value={selectedOverlay.perspectiveTilt}
                  onChange={(e) => onUpdateOverlay(selectedOverlay.id, { perspectiveTilt: Number(e.target.value) })}
                  className="w-full studio-slider"
                />
              </label>
            </div>
            <label className="block space-y-1 text-[11.5px] text-[#8e98aa]">
              <span>Style d’animation</span>
              <select
                value={selectedOverlay.captionStyle ?? 'classic'}
                onChange={(e) =>
                  onUpdateOverlay(selectedOverlay.id, {
                    captionStyle: e.target.value as CaptionStylePreset,
                  })
                }
                className="w-full rounded bg-[#181c24] border border-[#2d3544] px-2 py-1.5 text-[12px] text-[#eef0f4]"
              >
                {(Object.keys(CAPTION_STYLE_LABELS) as CaptionStylePreset[]).map((style) => (
                  <option key={style} value={style}>
                    {CAPTION_STYLE_LABELS[style]}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid grid-cols-2 gap-2.5">
              <label className="flex items-center justify-between text-[11.5px] text-[#cfd5e0]">
                <span>Couleur</span>
                <input
                  type="color"
                  value={selectedOverlay.color}
                  onChange={(e) => onUpdateOverlay(selectedOverlay.id, { color: e.target.value })}
                  className="w-7 h-6 rounded bg-transparent border border-[#343c4d] cursor-pointer"
                />
              </label>
              <label className="flex items-center justify-between text-[11.5px] text-[#cfd5e0]">
                <span>Accent</span>
                <input
                  type="color"
                  value={selectedOverlay.accentColor ?? '#6df2f2'}
                  onChange={(e) => onUpdateOverlay(selectedOverlay.id, { accentColor: e.target.value })}
                  className="w-7 h-6 rounded bg-transparent border border-[#343c4d] cursor-pointer"
                />
              </label>
            </div>
            <label className="block space-y-1 text-[11px] text-[#8e98aa]">
              <span>Contour {selectedOverlay.outlineWidth ?? 0}px</span>
              <input
                type="range"
                min={0}
                max={14}
                step={1}
                value={selectedOverlay.outlineWidth ?? 0}
                onChange={(e) =>
                  onUpdateOverlay(selectedOverlay.id, { outlineWidth: Number(e.target.value) })
                }
                className="w-full studio-slider"
              />
            </label>
            <label className="flex items-center justify-between text-[12px] text-[#cfd5e0] cursor-pointer">
              <span>Mot par mot</span>
              <input
                type="checkbox"
                checked={Boolean(selectedOverlay.wordByWord)}
                onChange={(e) => onUpdateOverlay(selectedOverlay.id, { wordByWord: e.target.checked })}
                className="accent-[#e5a030]"
              />
            </label>
            <label className="flex items-center justify-between text-[12px] text-[#cfd5e0] cursor-pointer">
              <span>Majuscules</span>
              <input
                type="checkbox"
                checked={Boolean(selectedOverlay.uppercase)}
                onChange={(e) => onUpdateOverlay(selectedOverlay.id, { uppercase: e.target.checked })}
                className="accent-[#e5a030]"
              />
            </label>
            <label className="flex items-center justify-between text-[12px] text-[#cfd5e0] cursor-pointer">
              <span>Bandeau de fond</span>
              <input
                type="checkbox"
                checked={selectedOverlay.background}
                onChange={(e) => onUpdateOverlay(selectedOverlay.id, { background: e.target.checked })}
                className="accent-[#e5a030]"
              />
            </label>
            <label className="flex items-center justify-between text-[12px] text-[#cfd5e0] cursor-pointer">
              <span>Générique défilant</span>
              <input
                type="checkbox"
                checked={selectedOverlay.rollingCredits}
                onChange={(e) => onUpdateOverlay(selectedOverlay.id, { rollingCredits: e.target.checked })}
                className="accent-[#e5a030]"
              />
            </label>
            <button
              type="button"
              onClick={() => onDeleteOverlay(selectedOverlay.id)}
              className="w-full py-2 rounded-md bg-[#2b1a1d] hover:bg-[#3a2024] border border-[#5a2b31] text-[12px] text-[#f08b8b] flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Supprimer ce titre
            </button>
          </div>
        ) : selectedClip ? (
          <>
            {/* Header info */}
            <div className="space-y-0.5">
              <div className="text-[12.5px] font-medium text-[#eef0f4] truncate" title={selectedClip.name}>
                {selectedClip.name}
              </div>
              <div className="flex items-center gap-1.5 text-[10.5px] font-mono text-[#7f899d]">
                <span>{formatTimecode(selectedClip.sourceStart)}</span>
                <span>→</span>
                <span>{formatTimecode(selectedClip.sourceEnd)}</span>
                <span className="text-[#cfd5e0]">
                  ({clipDuration(selectedClip.sourceStart, selectedClip.sourceEnd, selectedClip.speed).toFixed(2)}s)
                </span>
              </div>
            </div>

            {/* Quick actions */}
            <div className={`grid gap-1.5 pt-2 border-t border-[#232833] ${selectedClip.track.startsWith('video') ? 'grid-cols-4' : 'grid-cols-3'}`}>
              <button
                type="button"
                onClick={onSplitAtPlayhead}
                className="py-1.5 px-1 rounded bg-[#191d26] hover:bg-[#242a37] border border-[#2b3240] text-[10px] text-[#dce0e8] flex flex-col items-center gap-1 cursor-pointer"
              >
                <Scissors className="w-3 h-3" />
                Scinder
              </button>
              <button
                type="button"
                onClick={onDuplicateClip}
                className="py-1.5 px-1 rounded bg-[#191d26] hover:bg-[#242a37] border border-[#2b3240] text-[10px] text-[#dce0e8] flex flex-col items-center gap-1 cursor-pointer"
              >
                <Copy className="w-3 h-3" />
                Dupliquer
              </button>
              {selectedClip.track.startsWith('video') && (
                <button
                  type="button"
                  onClick={onDetachAudio}
                  title={
                    selectedClip.audioDetached
                      ? 'Réattacher la piste audio à cette vidéo'
                      : 'Extraire l’audio sur une piste séparée indépendante'
                  }
                  className={`py-1.5 px-1 rounded border text-[10px] flex flex-col items-center gap-1 cursor-pointer ${
                    selectedClip.audioDetached
                      ? 'bg-[#172826] hover:bg-[#1f3633] border-[#2e6b62] text-[#7de0d2]'
                      : 'bg-[#191d26] hover:bg-[#242a37] border-[#2b3240] text-[#dce0e8]'
                  }`}
                >
                  {selectedClip.audioDetached ? (
                    <Volume2 className="w-3 h-3" />
                  ) : (
                    <Unlink className="w-3 h-3" />
                  )}
                  {selectedClip.audioDetached ? 'Réattacher' : 'Détacher'}
                </button>
              )}
              <button
                type="button"
                onClick={onRippleDelete}
                className="py-1.5 px-1 rounded bg-[#27181b] hover:bg-[#351f23] border border-[#4a262b] text-[10px] text-[#ec8a8a] flex flex-col items-center gap-1 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                Raccord
              </button>
            </div>

            {/* TAB 1: IMAGE / TRANSFORM / 360 / LAYOUT / CROP */}
            {tab === 'image' && !isAudioClip && (
              <div className="space-y-3 pt-2 border-t border-[#232833]">
                <label className="block space-y-1 text-[11px] text-[#8e98aa]">
                  <span>Vitesse {selectedClip.speed.toFixed(2)}×</span>
                  <input
                    type="range" min={0.25} max={3} step={0.05}
                    value={selectedClip.speed}
                    onChange={(e) => onUpdateClip(selectedClip.id, { speed: Number(e.target.value) })}
                    className="w-full studio-slider"
                  />
                </label>

                {!selectedClip.track.startsWith('audio') && (
                  <>
                    {/* Multi-plan / split-screen layout */}
                    <label className="block space-y-1 text-[11.5px] text-[#9aa4b6]">
                      <span>Mise en page multi-plan</span>
                      <select
                        value={selectedClip.effects.layout}
                        onChange={(e) =>
                          onUpdateClipEffects(selectedClip.id, { layout: e.target.value as MultiLayoutMode })
                        }
                        className="w-full rounded bg-[#181c24] border border-[#2d3544] px-2 py-1.5 text-[12px] text-[#eef0f4]"
                      >
                        {(Object.keys(LAYOUT_LABELS) as MultiLayoutMode[]).map((k) => (
                          <option key={k} value={k}>
                            {LAYOUT_LABELS[k]}
                          </option>
                        ))}
                      </select>
                    </label>

                    {/* Interactive canvas transform & crop quick triggers */}
                    <div className="grid grid-cols-2 gap-1.5 pt-1 border-t border-[#1e232d]">
                      <button
                        type="button"
                        onClick={() => onCanvasModeChange(canvasMode === 'transform' ? 'none' : 'transform')}
                        className={`py-1.5 px-2 rounded border text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer ${
                          canvasMode === 'transform'
                            ? 'bg-[#e5a030] border-[#e5a030] text-[#111317]'
                            : 'bg-[#181c24] hover:bg-[#232936] border-[#2d3544] text-[#dce0e8]'
                        }`}
                      >
                        <Move className="w-3 h-3" />
                        Cadre libre
                      </button>
                      <button
                        type="button"
                        onClick={() => onCanvasModeChange(canvasMode === 'crop' ? 'none' : 'crop')}
                        className={`py-1.5 px-2 rounded border text-[11px] font-medium flex items-center justify-center gap-1.5 cursor-pointer ${
                          canvasMode === 'crop'
                            ? 'bg-[#54c4b6] border-[#54c4b6] text-[#111317]'
                            : 'bg-[#181c24] hover:bg-[#232936] border-[#2d3544] text-[#dce0e8]'
                        }`}
                      >
                        <Crop className="w-3 h-3" />
                        Recadrer
                      </button>
                    </div>

                    {/* Transform controls */}
                    <div className="grid grid-cols-2 gap-2.5 text-[11px] text-[#8e98aa] pt-1 border-t border-[#1e232d]">
                      <label className="space-y-1">
                        <span>Zoom {Math.round(selectedClip.effects.zoom)}%</span>
                        <input
                          type="range" min={20} max={300}
                          value={selectedClip.effects.zoom}
                          onChange={(e) => onUpdateClipEffects(selectedClip.id, { zoom: Number(e.target.value) })}
                          className="w-full studio-slider"
                        />
                      </label>
                      <label className="space-y-1">
                        <span>Rotation {Math.round(selectedClip.effects.rotation)}°</span>
                        <input
                          type="range" min={-180} max={180}
                          value={selectedClip.effects.rotation}
                          onChange={(e) => onUpdateClipEffects(selectedClip.id, { rotation: Number(e.target.value) })}
                          className="w-full studio-slider"
                        />
                      </label>
                      <label className="space-y-1">
                        <span>Pan X {Math.round(selectedClip.effects.panX)}%</span>
                        <input
                          type="range" min={-220} max={220}
                          value={selectedClip.effects.panX}
                          onChange={(e) => onUpdateClipEffects(selectedClip.id, { panX: Number(e.target.value) })}
                          className="w-full studio-slider"
                        />
                      </label>
                      <label className="space-y-1">
                        <span>Pan Y {Math.round(selectedClip.effects.panY)}%</span>
                        <input
                          type="range" min={-220} max={220}
                          value={selectedClip.effects.panY}
                          onChange={(e) => onUpdateClipEffects(selectedClip.id, { panY: Number(e.target.value) })}
                          className="w-full studio-slider"
                        />
                      </label>
                      <label className="space-y-1 col-span-2">
                        <span>Opacité {selectedClip.effects.opacity}%</span>
                        <input
                          type="range" min={0} max={100}
                          value={selectedClip.effects.opacity}
                          onChange={(e) => onUpdateClipEffects(selectedClip.id, { opacity: Number(e.target.value) })}
                          className="w-full studio-slider"
                        />
                      </label>
                    </div>

                    {/* Crop */}
                    <div className="space-y-1.5 pt-2 border-t border-[#1e232d]">
                      <div className="flex items-center justify-between text-[11.5px] font-medium text-[#cfd5e0]">
                        <span>Recadrage photo (%)</span>
                        {(selectedClip.effects.cropTop > 0 ||
                          selectedClip.effects.cropBottom > 0 ||
                          selectedClip.effects.cropLeft > 0 ||
                          selectedClip.effects.cropRight > 0) && (
                          <button
                            type="button"
                            onClick={() =>
                              onUpdateClipEffects(selectedClip.id, {
                                cropTop: 0,
                                cropBottom: 0,
                                cropLeft: 0,
                                cropRight: 0,
                              })
                            }
                            className="text-[10.5px] text-[#e5a030] hover:underline font-normal cursor-pointer"
                          >
                            Réinit.
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-2 gap-2 text-[10.5px] text-[#8e98aa]">
                        <label className="space-y-0.5">
                          <span>Haut {selectedClip.effects.cropTop}%</span>
                          <input type="range" min={0} max={85} value={selectedClip.effects.cropTop} onChange={(e) => onUpdateClipEffects(selectedClip.id, { cropTop: Number(e.target.value) })} className="w-full studio-slider" />
                        </label>
                        <label className="space-y-0.5">
                          <span>Bas {selectedClip.effects.cropBottom}%</span>
                          <input type="range" min={0} max={85} value={selectedClip.effects.cropBottom} onChange={(e) => onUpdateClipEffects(selectedClip.id, { cropBottom: Number(e.target.value) })} className="w-full studio-slider" />
                        </label>
                        <label className="space-y-0.5">
                          <span>Gauche {selectedClip.effects.cropLeft}%</span>
                          <input type="range" min={0} max={85} value={selectedClip.effects.cropLeft} onChange={(e) => onUpdateClipEffects(selectedClip.id, { cropLeft: Number(e.target.value) })} className="w-full studio-slider" />
                        </label>
                        <label className="space-y-0.5">
                          <span>Droite {selectedClip.effects.cropRight}%</span>
                          <input type="range" min={0} max={85} value={selectedClip.effects.cropRight} onChange={(e) => onUpdateClipEffects(selectedClip.id, { cropRight: Number(e.target.value) })} className="w-full studio-slider" />
                        </label>
                      </div>
                    </div>

                    {/* 360° Manual Mode */}
                    <div className="space-y-2 pt-2 border-t border-[#1e232d]">
                      <label className="flex items-center justify-between text-[11.5px] text-[#cfd5e0] cursor-pointer">
                        <span>Vidéo / photo 360° manuelle</span>
                        <input
                          type="checkbox"
                          checked={selectedClip.effects.vr360.enabled}
                          onChange={(e) =>
                            onUpdateClipEffects(selectedClip.id, {
                              vr360: { ...selectedClip.effects.vr360, enabled: e.target.checked },
                            })
                          }
                          className="accent-[#e5a030]"
                        />
                      </label>
                      {selectedClip.effects.vr360.enabled && (
                        <div className="grid grid-cols-3 gap-2 text-[10px] text-[#8e98aa]">
                          <label className="space-y-0.5">
                            <span>Yaw {selectedClip.effects.vr360.yaw}°</span>
                            <input type="range" min={-180} max={180} value={selectedClip.effects.vr360.yaw} onChange={(e) => onUpdateClipEffects(selectedClip.id, { vr360: { ...selectedClip.effects.vr360, yaw: Number(e.target.value) } })} className="w-full studio-slider" />
                          </label>
                          <label className="space-y-0.5">
                            <span>Pitch {selectedClip.effects.vr360.pitch}°</span>
                            <input type="range" min={-90} max={90} value={selectedClip.effects.vr360.pitch} onChange={(e) => onUpdateClipEffects(selectedClip.id, { vr360: { ...selectedClip.effects.vr360, pitch: Number(e.target.value) } })} className="w-full studio-slider" />
                          </label>
                          <label className="space-y-0.5">
                            <span>FOV {selectedClip.effects.vr360.fov}°</span>
                            <input type="range" min={45} max={130} value={selectedClip.effects.vr360.fov} onChange={(e) => onUpdateClipEffects(selectedClip.id, { vr360: { ...selectedClip.effects.vr360, fov: Number(e.target.value) } })} className="w-full studio-slider" />
                          </label>
                        </div>
                      )}
                    </div>

                    {/* Basic Color & Transition */}
                    <div className="space-y-2 pt-2 border-t border-[#1e232d]">
                      <div className="flex items-center justify-between">
                        <span className="text-[11.5px] font-medium text-[#cfd5e0]">Image</span>
                        <button
                          type="button"
                          onClick={onOpenColorGrading}
                          className="inline-flex items-center gap-1 text-[10.5px] text-[#e5a030] hover:underline cursor-pointer"
                        >
                          <Palette className="w-3 h-3" />
                          Roues &amp; Courbes
                        </button>
                      </div>
                      <div className="grid grid-cols-2 gap-2 text-[10.5px] text-[#8e98aa]">
                        <label className="space-y-0.5">
                          <span>Lum. {selectedClip.effects.brightness}%</span>
                          <input type="range" min={40} max={180} value={selectedClip.effects.brightness} onChange={(e) => onUpdateClipEffects(selectedClip.id, { brightness: Number(e.target.value) })} className="w-full studio-slider" />
                        </label>
                        <label className="space-y-0.5">
                          <span>Contraste {selectedClip.effects.contrast}%</span>
                          <input type="range" min={40} max={200} value={selectedClip.effects.contrast} onChange={(e) => onUpdateClipEffects(selectedClip.id, { contrast: Number(e.target.value) })} className="w-full studio-slider" />
                        </label>
                        <label className="space-y-0.5">
                          <span>Sat. {selectedClip.effects.saturation}%</span>
                          <input type="range" min={0} max={220} value={selectedClip.effects.saturation} onChange={(e) => onUpdateClipEffects(selectedClip.id, { saturation: Number(e.target.value) })} className="w-full studio-slider" />
                        </label>
                        <label className="space-y-0.5">
                          <span>Vignette {selectedClip.effects.vignette}%</span>
                          <input type="range" min={0} max={100} value={selectedClip.effects.vignette} onChange={(e) => onUpdateClipEffects(selectedClip.id, { vignette: Number(e.target.value) })} className="w-full studio-slider" />
                        </label>
                      </div>

                      <select
                        value={selectedClip.transitionIn.type}
                        onChange={(e) => {
                          const type = e.target.value as TransitionType;
                          onUpdateClip(selectedClip.id, {
                            transitionIn: { type, duration: type === 'none' ? 0 : Math.max(0.3, selectedClip.transitionIn.duration || 0.5) },
                          });
                        }}
                        className="w-full rounded bg-[#181c24] border border-[#2d3544] px-2 py-1.5 text-[11.5px] text-[#eef0f4]"
                      >
                        {(Object.keys(TRANSITION_LABELS) as TransitionType[]).map((key) => (
                          <option key={key} value={key}>
                            Transition : {TRANSITION_LABELS[key]}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => onOpenAutoMontageForClip(selectedClip)}
                        className="w-full py-1.5 px-3 rounded-md bg-[#1d222c] hover:bg-[#272e3b] border border-[#343c4d] text-[11.5px] font-medium text-[#e4e7ee] flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Wand2 className="w-3.5 h-3.5 text-[#e5a030]" />
                        Détecter les temps forts
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}

            {/* TAB 2: SON / NORMALISATION / DSP / MIXAGE & EQ */}
            {(tab === 'audio' || isAudioClip) && (
              <div className="space-y-3.5 pt-2 border-t border-[#232833]">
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

                {/* Volume & Pan */}
                <div className="space-y-2.5 pt-2 border-t border-[#1e232d]">
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11.5px]">
                      <span className="text-[#a3adc0]">Volume</span>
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
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11.5px]">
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
                  <div className="grid grid-cols-2 gap-2.5">
                    <label className="space-y-1 text-[11px] text-[#8e98aa]">
                      <span>Fondu E {selectedClip.audio.fadeIn.toFixed(1)}s</span>
                      <input
                        type="range"
                        min={0}
                        max={3}
                        step={0.1}
                        value={selectedClip.audio.fadeIn}
                        onChange={(e) => onUpdateAudio({ fadeIn: Number(e.target.value) })}
                        className="w-full studio-slider"
                      />
                    </label>
                    <label className="space-y-1 text-[11px] text-[#8e98aa]">
                      <span>Fondu S {selectedClip.audio.fadeOut.toFixed(1)}s</span>
                      <input
                        type="range"
                        min={0}
                        max={3}
                        step={0.1}
                        value={selectedClip.audio.fadeOut}
                        onChange={(e) => onUpdateAudio({ fadeOut: Number(e.target.value) })}
                        className="w-full studio-slider"
                      />
                    </label>
                  </div>
                  {isAudioClip && (
                    <label className="block space-y-1 text-[11px] text-[#8e98aa] pt-1">
                      <span>Vitesse {selectedClip.speed.toFixed(2)}×</span>
                      <input
                        type="range" min={0.25} max={3} step={0.05}
                        value={selectedClip.speed}
                        onChange={(e) => onUpdateClip(selectedClip.id, { speed: Number(e.target.value) })}
                        className="w-full studio-slider"
                      />
                    </label>
                  )}
                </div>

                {/* EQ 3 bands */}
                <div className="space-y-2 pt-2 border-t border-[#1e232d]">
                  <div className="text-[11.5px] font-medium text-[#cfd5e0]">
                    Égaliseur 3 bandes
                  </div>
                  {[
                    { key: 'eqBass' as const, label: 'Graves (220 Hz)', val: selectedClip.audio.eqBass },
                    { key: 'eqMid' as const, label: 'Médiums (1,2 kHz)', val: selectedClip.audio.eqMid },
                    { key: 'eqTreble' as const, label: 'Aigus (4,2 kHz)', val: selectedClip.audio.eqTreble },
                  ].map((band) => (
                    <div key={band.key} className="space-y-0.5">
                      <div className="flex justify-between text-[10.5px]">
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

                {/* Switches */}
                <div className="space-y-2 pt-2 border-t border-[#1e232d] text-[11.5px] text-[#cfd5e0]">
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
                    <div className="space-y-0.5">
                      <div className="flex justify-between text-[10.5px] text-[#8e98aa]">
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

                {/* Audio actions */}
                <div className="space-y-1.5 pt-2 border-t border-[#1e232d]">
                  <button
                    type="button"
                    onClick={() => onOpenSilenceForClip(selectedClip)}
                    className="w-full py-1.5 px-3 rounded-md bg-[#1d222c] hover:bg-[#272e3b] border border-[#343c4d] text-[11.5px] font-medium text-[#e4e7ee] flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Activity className="w-3.5 h-3.5 text-[#54c4b6]" />
                    Couper les silences (DSP)
                  </button>
                  {!isAudioClip && (
                    <button
                      type="button"
                      onClick={onDetachAudio}
                      className="w-full py-1.5 px-3 rounded-md bg-[#1d222c] hover:bg-[#272e3b] border border-[#343c4d] text-[11.5px] text-[#e4e7ee] cursor-pointer"
                    >
                      {selectedClip.audioDetached
                        ? 'Réattacher l’audio à la vidéo'
                        : 'Détacher l’audio de la vidéo'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onAutoSyncSelected}
                    className="w-full py-1.5 px-3 rounded-md bg-[#1d222c] hover:bg-[#272e3b] border border-[#343c4d] text-[11.5px] text-[#e4e7ee] cursor-pointer"
                  >
                    Auto-synchro audio (corrélation)
                  </button>
                </div>
              </div>
            )}

            {/* TAB 3: MASKS, CHROMA KEY & TRACK MATTE */}
            {tab === 'mask' && !isAudioClip && (
              <div className="space-y-3.5 pt-2 border-t border-[#232833]">
                <label className="block space-y-1 text-[11.5px] text-[#9aa4b6]">
                  <span>Masque géométrique</span>
                  <select
                    value={selectedClip.effects.mask.shape}
                    onChange={(e) =>
                      onUpdateClipEffects(selectedClip.id, {
                        mask: { ...selectedClip.effects.mask, shape: e.target.value as MaskShape },
                      })
                    }
                    className="w-full rounded bg-[#181c24] border border-[#2d3544] px-2 py-1.5 text-[12px] text-[#eef0f4]"
                  >
                    <option value="none">Aucun masque</option>
                    <option value="rect">Rectangle</option>
                    <option value="circle">Cercle</option>
                    <option value="ellipse">Ellipse</option>
                    <option value="diamond">Losange</option>
                  </select>
                </label>

                {selectedClip.effects.mask.shape !== 'none' && (
                  <div className="grid grid-cols-2 gap-2 text-[10.5px] text-[#8e98aa]">
                    <label className="space-y-0.5">
                      <span>Centre X {selectedClip.effects.mask.x}%</span>
                      <input type="range" min={0} max={100} value={selectedClip.effects.mask.x} onChange={(e) => onUpdateClipEffects(selectedClip.id, { mask: { ...selectedClip.effects.mask, x: Number(e.target.value) } })} className="w-full studio-slider" />
                    </label>
                    <label className="space-y-0.5">
                      <span>Centre Y {selectedClip.effects.mask.y}%</span>
                      <input type="range" min={0} max={100} value={selectedClip.effects.mask.y} onChange={(e) => onUpdateClipEffects(selectedClip.id, { mask: { ...selectedClip.effects.mask, y: Number(e.target.value) } })} className="w-full studio-slider" />
                    </label>
                    <label className="space-y-0.5">
                      <span>Largeur {selectedClip.effects.mask.width}%</span>
                      <input type="range" min={10} max={100} value={selectedClip.effects.mask.width} onChange={(e) => onUpdateClipEffects(selectedClip.id, { mask: { ...selectedClip.effects.mask, width: Number(e.target.value) } })} className="w-full studio-slider" />
                    </label>
                    <label className="space-y-0.5">
                      <span>Hauteur {selectedClip.effects.mask.height}%</span>
                      <input type="range" min={10} max={100} value={selectedClip.effects.mask.height} onChange={(e) => onUpdateClipEffects(selectedClip.id, { mask: { ...selectedClip.effects.mask, height: Number(e.target.value) } })} className="w-full studio-slider" />
                    </label>
                    <label className="space-y-0.5 col-span-2">
                      <span>Contour progressif {selectedClip.effects.mask.feather}px</span>
                      <input type="range" min={0} max={50} value={selectedClip.effects.mask.feather} onChange={(e) => onUpdateClipEffects(selectedClip.id, { mask: { ...selectedClip.effects.mask, feather: Number(e.target.value) } })} className="w-full studio-slider" />
                    </label>
                    <label className="flex items-center justify-between col-span-2 text-[11.5px] text-[#cfd5e0] cursor-pointer">
                      <span>Inverser le masque</span>
                      <input type="checkbox" checked={selectedClip.effects.mask.invert} onChange={(e) => onUpdateClipEffects(selectedClip.id, { mask: { ...selectedClip.effects.mask, invert: e.target.checked } })} className="accent-[#e5a030]" />
                    </label>
                  </div>
                )}

                <div className="pt-2 border-t border-[#1e232d] space-y-2">
                  <label className="flex items-center justify-between text-[11.5px] text-[#cfd5e0] cursor-pointer">
                    <span>Masque de couleur (Chroma Key)</span>
                    <input
                      type="checkbox"
                      checked={selectedClip.effects.mask.chromaEnabled}
                      onChange={(e) =>
                        onUpdateClipEffects(selectedClip.id, {
                          mask: { ...selectedClip.effects.mask, chromaEnabled: e.target.checked },
                        })
                      }
                      className="accent-[#e5a030]"
                    />
                  </label>
                  {selectedClip.effects.mask.chromaEnabled && (
                    <div className="space-y-2 text-[11px] text-[#8e98aa]">
                      <label className="flex items-center justify-between text-[#cfd5e0]">
                        <span>Couleur cible</span>
                        <input
                          type="color"
                          value={selectedClip.effects.mask.chromaColor}
                          onChange={(e) => onUpdateClipEffects(selectedClip.id, { mask: { ...selectedClip.effects.mask, chromaColor: e.target.value } })}
                          className="w-8 h-6 rounded bg-transparent border border-[#343c4d] cursor-pointer"
                        />
                      </label>
                      <label className="block space-y-0.5">
                        <span>Tolérance {selectedClip.effects.mask.chromaTolerance}</span>
                        <input type="range" min={10} max={130} value={selectedClip.effects.mask.chromaTolerance} onChange={(e) => onUpdateClipEffects(selectedClip.id, { mask: { ...selectedClip.effects.mask, chromaTolerance: Number(e.target.value) } })} className="w-full studio-slider" />
                      </label>
                      <label className="block space-y-0.5">
                        <span>Lissage bords {selectedClip.effects.mask.chromaSmoothness}</span>
                        <input type="range" min={0} max={45} value={selectedClip.effects.mask.chromaSmoothness} onChange={(e) => onUpdateClipEffects(selectedClip.id, { mask: { ...selectedClip.effects.mask, chromaSmoothness: Number(e.target.value) } })} className="w-full studio-slider" />
                      </label>
                    </div>
                  )}
                </div>

                <div className="pt-2 border-t border-[#1e232d] space-y-1.5">
                  <label className="block text-[11.5px] text-[#9aa4b6]">
                    Track Matte (piste V2 sur V1)
                  </label>
                  <select
                    value={selectedClip.effects.mask.trackMatte}
                    onChange={(e) =>
                      onUpdateClipEffects(selectedClip.id, {
                        mask: { ...selectedClip.effects.mask, trackMatte: e.target.value as TrackMatteMode },
                      })
                    }
                    className="w-full rounded bg-[#181c24] border border-[#2d3544] px-2 py-1.5 text-[12px] text-[#eef0f4]"
                  >
                    <option value="none">Normal (superposition)</option>
                    <option value="luma">Cache alpha (révèle V1)</option>
                    <option value="alpha-invert">Cache inversé (découpe V1)</option>
                  </select>
                </div>
              </div>
            )}

            {/* TAB 4: KEYFRAMES, MOTION BLUR & ANIMATIONS */}
            {tab === 'anim' && !isAudioClip && (
              <div className="space-y-3.5 pt-2 border-t border-[#232833]">
                <div className="space-y-2">
                  <div className="text-[11.5px] font-medium text-[#cfd5e0]">
                    Images clés (Keyframes)
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <select
                      value={kfProp}
                      onChange={(e) => setKfProp(e.target.value as KeyframeProperty)}
                      className="rounded bg-[#181c24] border border-[#2d3544] px-1.5 py-1 text-[11px] text-[#eef0f4]"
                    >
                      {KF_PROPS.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                    <select
                      value={kfEasing}
                      onChange={(e) => setKfEasing(e.target.value as KeyframeEasing)}
                      className="rounded bg-[#181c24] border border-[#2d3544] px-1.5 py-1 text-[11px] text-[#eef0f4]"
                    >
                      <option value="linear">Linéaire</option>
                      <option value="ease-in">Accéléré</option>
                      <option value="ease-out">Décéléré</option>
                      <option value="ease-in-out">Fluide</option>
                    </select>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      onAddKeyframe(
                        selectedClip.id,
                        kfProp,
                        getCurrentPropValue(selectedClip, kfProp),
                        kfEasing
                      )
                    }
                    className="w-full py-1.5 rounded bg-[#e5a030]/15 hover:bg-[#e5a030]/25 border border-[#e5a030]/50 text-[11.5px] font-medium text-[#f2be63] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Diamond className="w-3 h-3" />
                    Ajouter clé à {formatTimecode(Math.max(0, playhead - selectedClip.startTime))}
                  </button>

                  {selectedClip.keyframes.length > 0 && (
                    <div className="space-y-1 max-h-[120px] overflow-y-auto studio-scroll">
                      {[...selectedClip.keyframes]
                        .sort((a, b) => a.time - b.time)
                        .map((kf) => (
                          <div
                            key={kf.id}
                            className="flex items-center justify-between px-2 py-1 rounded bg-[#181c24] border border-[#252b37] text-[10.5px]"
                          >
                            <button
                              type="button"
                              onClick={() => onSeek(selectedClip.startTime + kf.time)}
                              className="text-left text-[#dce0e8] hover:text-[#e5a030] cursor-pointer truncate"
                            >
                              <span className="font-mono text-[#e5a030]">{kf.time.toFixed(2)}s</span>{' '}
                              {kf.property} = {Math.round(kf.value)}
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteKeyframe(selectedClip.id, kf.id)}
                              className="text-[#788296] hover:text-[#e06c6c] cursor-pointer ml-1"
                              aria-label="Supprimer image clé"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        ))}
                    </div>
                  )}

                  <label className="flex items-center justify-between text-[11.5px] text-[#cfd5e0] cursor-pointer pt-1">
                    <span>Flou de mouvement (Motion Blur)</span>
                    <input
                      type="checkbox"
                      checked={selectedClip.effects.motionBlur}
                      onChange={(e) =>
                        onUpdateClipEffects(selectedClip.id, { motionBlur: e.target.checked })
                      }
                      className="accent-[#e5a030]"
                    />
                  </label>
                </div>

                {/* Preset animations In / Out / Combo */}
                <div className="pt-2 border-t border-[#1e232d] space-y-2 text-[11.5px]">
                  <div className="font-medium text-[#cfd5e0]">Animations rapides</div>
                  {(
                    [
                      { key: 'animIn', label: 'Entrée' },
                      { key: 'animOut', label: 'Sortie' },
                      { key: 'animCombo', label: 'Combo continu' },
                    ] as const
                  ).map((item) => (
                    <label key={item.key} className="block space-y-1 text-[#8e98aa]">
                      <span>{item.label}</span>
                      <select
                        value={selectedClip.effects[item.key]}
                        onChange={(e) =>
                          onUpdateClipEffects(selectedClip.id, {
                            [item.key]: e.target.value as ClipAnimType,
                          })
                        }
                        className="w-full rounded bg-[#181c24] border border-[#2d3544] px-2 py-1 text-[11.5px] text-[#eef0f4]"
                      >
                        {(Object.keys(ANIM_LABELS) as ClipAnimType[]).map((a) => (
                          <option key={a} value={a}>
                            {ANIM_LABELS[a]}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                  <label className="block space-y-0.5 text-[10.5px] text-[#8e98aa]">
                    <span>Durée anim. {selectedClip.effects.animDuration.toFixed(1)}s</span>
                    <input
                      type="range" min={0.2} max={2.5} step={0.1}
                      value={selectedClip.effects.animDuration}
                      onChange={(e) => onUpdateClipEffects(selectedClip.id, { animDuration: Number(e.target.value) })}
                      className="w-full studio-slider"
                    />
                  </label>
                </div>
              </div>
            )}

          </>
        ) : (
          <div className="space-y-4">
            <div className="space-y-2.5 text-[12.5px]">
              <div className="flex justify-between py-1 border-b border-[#1f242e]">
                <span className="text-[#8e98aa]">Durée totale</span>
                <span className="font-mono text-[#eef0f4]">{formatTimecode(totalDuration)}</span>
              </div>
              <div className="flex justify-between py-1 border-b border-[#1f242e]">
                <span className="text-[#8e98aa]">Plans sur la timeline</span>
                <span className="font-mono text-[#eef0f4]">{clipCount}</span>
              </div>
              <div className="flex justify-between py-1 border-b border-[#1f242e]">
                <span className="text-[#8e98aa]">Silences coupés</span>
                <span className="font-mono text-[#54c4b6]">
                  {lastSilenceSaved > 0 ? `${lastSilenceSaved.toFixed(1)} s` : '—'}
                </span>
              </div>
            </div>
            <p className="text-[12px] text-[#7f899d] leading-relaxed">
              Sélectionnez un ou plusieurs plans pour régler les onglets Image, Son (normalisation &amp; nettoyage), Masque et Anim.
            </p>
          </div>
        )}
      </div>
    </aside>
  );
}
