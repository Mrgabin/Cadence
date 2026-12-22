import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, RotateCcw, Wand2 } from 'lucide-react';
import type {
  AutoMontageResult,
  AutoMontageWeights,
  HighlightCandidate,
  MediaAsset,
  SilenceParams,
  VisualAnalysisResult,
} from '../types/editor';
import { DEFAULT_AUTO_MONTAGE_WEIGHTS } from '../types/editor';
import {
  computeSpectralFeatures,
  detectSilencesFromFeatures,
} from '../engine/audioDsp';
import { runAutoMontageAnalysis } from '../engine/autoMontage';
import { analyzeVisualContent } from '../engine/videoAnalysis';
import { parseTranscriptText } from '../engine/transcriptEngine';
import { formatTimecode } from '../utils/time';

interface AutoMontageViewProps {
  assets: MediaAsset[];
  initialAssetId: string | null;
  silenceParams: SilenceParams;
  onUpdateAssetTranscript: (assetId: string, rawText: string) => void;
  onBuildAutoMontage: (
    asset: MediaAsset,
    candidates: HighlightCandidate[],
    weights: AutoMontageWeights
  ) => void;
  onBackToEditor: () => void;
}

export function AutoMontageView({
  assets,
  initialAssetId,
  silenceParams,
  onUpdateAssetTranscript,
  onBuildAutoMontage,
  onBackToEditor,
}: AutoMontageViewProps) {
  const usableAssets = useMemo(
    () => assets.filter((a) => a.kind !== 'image'),
    [assets]
  );

  const [selectedAssetId, setSelectedAssetId] = useState<string>(
    initialAssetId && usableAssets.some((a) => a.id === initialAssetId)
      ? initialAssetId
      : usableAssets[0]?.id ?? ''
  );

  useEffect(() => {
    if (initialAssetId && usableAssets.some((a) => a.id === initialAssetId)) {
      setSelectedAssetId(initialAssetId);
    }
  }, [initialAssetId, usableAssets]);

  const selectedAsset = usableAssets.find((a) => a.id === selectedAssetId) ?? null;

  const [weights, setWeights] = useState<AutoMontageWeights>(
    DEFAULT_AUTO_MONTAGE_WEIGHTS
  );
  const [analyzing, setAnalyzing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [visualData, setVisualData] = useState<VisualAnalysisResult | null>(null);
  const [audioData, setAudioData] = useState<ReturnType<typeof detectSilencesFromFeatures> | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [transcriptOpen, setTranscriptOpen] = useState(false);
  const [transcriptDraft, setTranscriptDraft] = useState('');

  const chartCanvasRef = useRef<HTMLCanvasElement>(null);

  // Run audio STFT (when decoded PCM fits in RAM) + real HSV/motion computer vision once per asset
  useEffect(() => {
    if (!selectedAsset) {
      setVisualData(null);
      setAudioData(null);
      return;
    }
    let cancelled = false;
    setAnalyzing(true);
    setProgress(8);

    const run = async () => {
      let silenceRes: ReturnType<typeof detectSilencesFromFeatures> | null = null;
      if (selectedAsset.audioBuffer) {
        const spectral = computeSpectralFeatures(
          selectedAsset.id,
          selectedAsset.audioBuffer,
          silenceParams.bandpassVoice
        );
        silenceRes = detectSilencesFromFeatures(spectral, silenceParams);
      } else if (selectedAsset.streamingFeatures) {
        silenceRes = detectSilencesFromFeatures(selectedAsset.streamingFeatures, silenceParams);
      }
      if (cancelled) return;
      setAudioData(silenceRes);
      setProgress(silenceRes ? 42 : 18);

      const visualRes = await analyzeVisualContent(
        selectedAsset,
        2.5,
        (pct) => {
          const base = silenceRes ? 42 : 18;
          if (!cancelled) setProgress(base + Math.round(pct * ((100 - base) / 100)));
        }
      );
      if (cancelled) return;
      setVisualData(visualRes);
      setAnalyzing(false);
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [selectedAsset?.id, selectedAsset?.waveformStatus]); // eslint-disable-line react-hooks/exhaustive-deps

  const result: AutoMontageResult | null = useMemo(() => {
    if (!selectedAsset || !visualData) return null;
    if (!audioData && selectedAsset.kind === 'audio') return null;
    return runAutoMontageAnalysis(selectedAsset, audioData, visualData, weights);
  }, [selectedAsset, audioData, visualData, weights]);

  // Select all candidates when fresh analysis arrives
  useEffect(() => {
    if (!result) return;
    setSelectedIds(new Set(result.candidates.map((c) => c.id)));
  }, [result?.assetId, result?.candidates.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Draw multi-signal composite chart
  useEffect(() => {
    const canvas = chartCanvasRef.current;
    if (!canvas || !result) return;
    const width = 1000;
    const height = 220;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#0d1016';
    ctx.fillRect(0, 0, width, height);

    const n = result.compositeCurve.length;
    const xOf = (idx: number) => (idx / Math.max(1, n - 1)) * width;
    const yOf = (val: number) => height - 18 - val * (height - 34);

    // Highlight candidate action arc windows
    for (const c of result.candidates) {
      const isSel = selectedIds.has(c.id);
      const x0 = (c.start / result.duration) * width;
      const w = ((c.end - c.start) / result.duration) * width;
      ctx.fillStyle = isSel
        ? 'rgba(229, 160, 48, 0.16)'
        : 'rgba(148, 163, 184, 0.06)';
      ctx.fillRect(x0, 0, w, height);
      if (isSel) {
        ctx.strokeStyle = 'rgba(229, 160, 48, 0.55)';
        ctx.lineWidth = 1;
        ctx.strokeRect(x0, 0, w, height);
      }
    }

    // Scene cuts vertical dashed markers
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = 'rgba(125, 211, 252, 0.35)';
    for (const cut of result.cuts) {
      const x = (cut.time / result.duration) * width;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    const drawCurve = (arr: Float32Array, stroke: string, lineWidth: number, alpha = 1) => {
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = lineWidth;
      ctx.beginPath();
      for (let i = 0; i < arr.length; i++) {
        const x = xOf(i);
        const y = yOf(arr[i]);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.restore();
    };

    drawCurve(result.energyCurve, '#54c4b6', 1.2, 0.72);
    drawCurve(result.fluxCurve, '#7dd3fc', 1.1, 0.6);
    drawCurve(result.motionCurve, '#c084fc', 1.1, 0.6);
    drawCurve(result.compositeCurve, '#e5a030', 2.4, 1);

    // Threshold line
    const ty = yOf(result.thresholdValue);
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = 'rgba(229, 160, 48, 0.75)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(0, ty);
    ctx.lineTo(width, ty);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = '#e5a030';
    ctx.font = '600 10px "JetBrains Mono", monospace';
    ctx.fillText(`Seuil ${Math.round(result.thresholdValue * 100)}`, 8, Math.max(12, ty - 4));

    // Peak markers
    for (const c of result.candidates) {
      const px = (c.peakTime / result.duration) * width;
      ctx.beginPath();
      ctx.arc(px, yOf(c.totalScore / 100), 4, 0, Math.PI * 2);
      ctx.fillStyle = selectedIds.has(c.id) ? '#e5a030' : '#64748b';
      ctx.fill();
    }
  }, [result, selectedIds]);

  const toggleCandidate = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectedCandidates =
    result?.candidates.filter((c) => selectedIds.has(c.id)) ?? [];

  const totalSelectedDur = selectedCandidates.reduce((s, c) => s + c.duration, 0);

  return (
    <div className="flex-1 min-h-0 flex flex-col lg:flex-row bg-[#0c0e11] overflow-hidden">
      <div className="flex-1 min-w-0 overflow-y-auto studio-scroll p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1 max-w-2xl">
            <button
              type="button"
              onClick={onBackToEditor}
              className="inline-flex items-center gap-1.5 text-[12px] text-[#8e98aa] hover:text-[#eef0f4] cursor-pointer"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Retour à l’éditeur
            </button>
            <h1 className="font-display text-[22px] font-bold tracking-tight text-[#eef0f4]">
              Auto-montage (mode monteur, sans IA)
            </h1>
            <p className="text-[13px] text-[#8e98aa] leading-relaxed">
              Construit un vrai montage narratif : intro, mise en place / explication, événement complet et réaction. Coupe les blancs, varie coupes franches et transitions occasionnelles, sans ajouter de son ni d’IA.
            </p>
          </div>

          <select
            value={selectedAssetId}
            onChange={(e) => setSelectedAssetId(e.target.value)}
            className="rounded-md bg-[#161a22] border border-[#2d3544] px-3 py-2 text-[12.5px] text-[#eef0f4]"
          >
            {usableAssets.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>

        {analyzing && (
          <div className="rounded-md bg-[#141820] border border-[#252b37] p-5 space-y-2">
            <div className="flex justify-between text-[12.5px] text-[#dce0e8]">
              <span>
                {selectedAsset?.audioBuffer
                  ? 'Extraction audio STFT & analyse des plans HSV...'
                  : 'Analyse visuelle des plans HSV & du mouvement (mode streaming)...'}
              </span>
              <span className="font-mono">{progress}%</span>
            </div>
            <div className="h-1.5 bg-[#232936] rounded overflow-hidden">
              <div
                className="h-full bg-[#e5a030] transition-all duration-150"
                style={{ width: `${progress}%` }}
              />
            </div>
          </div>
        )}

        {selectedAsset && !selectedAsset.audioBuffer && !selectedAsset.streamingFeatures && !analyzing && (
          <div className="rounded-md bg-[#151a22] border border-[#2f3b4d] px-4 py-2.5 text-[12px] text-[#b9c6d8] leading-relaxed">
            <strong className="text-[#54c4b6]">Mode vidéo longue / streaming actif :</strong>{' '}
            {selectedAsset.kind === 'audio'
              ? 'Lancez l’extraction streaming dans l’onglet Silences pour analyser cette piste audio longue sans limite mémoire.'
              : 'L’extraction audio réelle est en cours ou indisponible. La détection s’appuie sur le mouvement visuel, les coupes HSV (jusqu’à 240 échantillons répartis sur toute la vidéo) et votre transcription si importée.'}
          </div>
        )}

        {result && !analyzing && (
          <>
            {/* Multi-signal chart */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                <span className="font-medium text-[#dce0e8]">
                  Courbe de score composite et zones d’action détectées
                </span>
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#9aa4b6]">
                  <span className="text-[#e5a030]">— Score combiné</span>
                  <span className="text-[#54c4b6]">— Énergie RMS</span>
                  <span className="text-[#7dd3fc]">— Flux spectral</span>
                  <span className="text-[#c084fc]">— Mouvement</span>
                  <span className="text-[#7dd3fc]/80">┆ Coupes HSV ({result.cuts.length})</span>
                </div>
              </div>
              <div className="rounded-md overflow-hidden border border-[#262c38] bg-[#0d1016]">
                <canvas
                  ref={chartCanvasRef}
                  className="w-full h-[220px] block"
                />
              </div>
            </div>

            {/* Action bar */}
            <div className="flex flex-wrap items-center justify-between gap-3 py-3 border-y border-[#1f242e]">
              <div className="text-[12.5px] text-[#9aa4b6]">
                <span className="font-mono text-[#eef0f4]">{selectedCandidates.length}</span>{' '}
                séquences sélectionnées
                <span aria-hidden="true" className="mx-2">·</span>
                Durée estimée{' '}
                <span className="font-mono text-[#eef0f4]">
                  {formatTimecode(totalSelectedDur)}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setTranscriptOpen((v) => !v)}
                  className="px-3 py-1.5 rounded-md bg-[#181c24] hover:bg-[#232936] border border-[#2c3342] text-[12px] text-[#dce0e8] cursor-pointer"
                >
                  {transcriptOpen ? 'Masquer transcription' : 'Transcription texte'}
                </button>
                <button
                  type="button"
                  disabled={selectedCandidates.length === 0 || !selectedAsset}
                  onClick={() =>
                    selectedAsset &&
                    onBuildAutoMontage(selectedAsset, selectedCandidates, weights)
                  }
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-[#e5a030] hover:bg-[#f0b144] text-[#111317] text-[12.5px] font-semibold cursor-pointer disabled:opacity-40"
                >
                  <Wand2 className="w-3.5 h-3.5" />
                  Monter automatiquement sur la timeline
                </button>
              </div>
            </div>

            {transcriptOpen && selectedAsset && (
              <div className="rounded-md bg-[#13171f] border border-[#262c38] p-4 space-y-3">
                <div className="flex items-center justify-between text-[12px]">
                  <span className="font-medium text-[#e4e7ee]">
                    Transcription analysée ({result.scoredCues.length} segments)
                  </span>
                  <span className="text-[#7f899d]">
                    Format SRT, VTT ou texte brut
                  </span>
                </div>
                <textarea
                  rows={4}
                  value={transcriptDraft}
                  onChange={(e) => setTranscriptDraft(e.target.value)}
                  placeholder="Collez ici votre transcription (.srt, .vtt ou phrases brutes) pour recalculer instantanément les scores TF-IDF et accroches..."
                  className="w-full rounded-md bg-[#0e1116] border border-[#2c3342] px-3 py-2 text-[12px] font-mono text-[#dce0e8] focus:outline-none focus:border-[#e5a030]"
                />
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={!transcriptDraft.trim()}
                    onClick={() => {
                      const parsed = parseTranscriptText(
                        transcriptDraft,
                        selectedAsset.duration,
                        audioData?.keepSegments
                      );
                      if (parsed.length > 0) {
                        onUpdateAssetTranscript(selectedAsset.id, transcriptDraft);
                        setTranscriptDraft('');
                      }
                    }}
                    className="px-3.5 py-1.5 rounded-md bg-[#252c3a] hover:bg-[#313a4c] text-[12px] text-[#eef0f4] cursor-pointer disabled:opacity-40"
                  >
                    Mettre à jour la transcription
                  </button>
                </div>
              </div>
            )}

            {/* Candidate Action Arc Cards */}
            <div className="space-y-2.5">
              {result.candidates.length === 0 ? (
                <div className="rounded-md bg-[#141820] border border-[#252b37] p-6 text-center text-[13px] text-[#8e98aa]">
                  Aucun pic au-dessus du seuil actuel. Abaissez la sensibilité dans le panneau de droite pour détecter davantage de séquences.
                </div>
              ) : (
                result.candidates.map((cand, idx) => {
                  const active = selectedIds.has(cand.id);
                  return (
                    <div
                      key={cand.id}
                      onClick={() => toggleCandidate(cand.id)}
                      className={`rounded-md p-4 border transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#171c25] border-[#e5a030]/65'
                          : 'bg-[#12151c] border-[#242a36] opacity-70 hover:opacity-100'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-4">
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2 text-[13px]">
                            <span
                              className={`w-4 h-4 rounded-sm border flex items-center justify-center shrink-0 ${
                                active
                                  ? 'bg-[#e5a030] border-[#e5a030] text-[#111317]'
                                  : 'border-[#4a5366]'
                              }`}
                            >
                              {active && <Check className="w-3 h-3 stroke-[3]" />}
                            </span>
                            <span className="font-semibold text-[#eef0f4]">
                              {String(idx + 1).padStart(2, '0')}.{' '}
                              {cand.role === 'intro'
                                ? 'Intro / Accroche'
                                : cand.role === 'context'
                                  ? 'Explication / Contexte'
                                  : cand.role === 'outro'
                                    ? 'Conclusion'
                                    : cand.role === 'reaction'
                                      ? 'Fin / Réaction'
                                      : 'Événement / Action'}
                            </span>
                            <span className="font-mono text-[12px] text-[#a3adc0]">
                              {formatTimecode(cand.start)} → {formatTimecode(cand.end)}
                            </span>
                            <span className="text-[11.5px] text-[#7c879b]">
                              · {cand.duration.toFixed(1)} s
                            </span>
                            {cand.suggestedTransition && cand.suggestedTransition !== 'none' && (
                              <span className="text-[10.5px] font-mono text-[#54c4b6]">
                                · {cand.suggestedTransition === 'fade-black'
                                  ? 'Fondu noir'
                                  : cand.suggestedTransition === 'crossfade'
                                    ? 'Fondu enchaîné'
                                    : cand.suggestedTransition === 'zoom-in'
                                      ? 'Zoom'
                                      : cand.suggestedTransition === 'slide-left'
                                        ? 'Glissement'
                                        : cand.suggestedTransition}
                              </span>
                            )}
                          </div>
                          {cand.hookText && (
                            <p className="text-[12.5px] text-[#c7cdd9] leading-snug pt-0.5">
                              « {cand.hookText} »
                            </p>
                          )}
                          <div className="text-[11.5px] text-[#8e98aa]">
                            {cand.reasons.join(' · ')}
                            {cand.wpm > 0 ? ` · ${cand.wpm} mots/min` : ''}
                          </div>
                        </div>

                        <div className="text-right shrink-0">
                          <div className="font-mono text-[18px] font-semibold text-[#e5a030]">
                            {cand.totalScore}
                          </div>
                          <div className="text-[10.5px] text-[#7f899d]">
                            indice relatif
                          </div>
                        </div>
                      </div>

                      {/* Signal breakdown bars */}
                      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 mt-3 pt-2.5 border-t border-[#222834] text-[10.5px]">
                        {[
                          { label: 'Énergie', val: cand.breakdown.audioEnergy, color: '#54c4b6' },
                          { label: 'Flux spec.', val: cand.breakdown.spectralFlux, color: '#7dd3fc' },
                          { label: 'Mouvement', val: cand.breakdown.motion, color: '#c084fc' },
                          { label: 'Coupes HSV', val: cand.breakdown.cutDensity, color: '#94a3b8' },
                          { label: 'Texte TF-IDF', val: cand.breakdown.transcript, color: '#e5a030' },
                        ].map((bar) => (
                          <div key={bar.label} className="space-y-1">
                            <div className="flex justify-between text-[#8e98aa]">
                              <span>{bar.label}</span>
                              <span className="font-mono text-[#cfd5e0]">{bar.val}%</span>
                            </div>
                            <div className="h-1 bg-[#222836] rounded overflow-hidden">
                              <div
                                className="h-full"
                                style={{
                                  width: `${bar.val}%`,
                                  backgroundColor: bar.color,
                                }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </>
        )}
      </div>

      {/* Right tuning panel */}
      <aside className="w-full lg:w-[300px] shrink-0 bg-[#12151b] border-t lg:border-t-0 lg:border-l border-[#232833] p-5 overflow-y-auto studio-scroll space-y-5">
        <div className="flex items-center justify-between">
          <h2 className="text-[13px] font-semibold text-[#eef0f4]">
            Pondération des signaux
          </h2>
          <button
            type="button"
            onClick={() => setWeights(DEFAULT_AUTO_MONTAGE_WEIGHTS)}
            className="inline-flex items-center gap-1 text-[11px] text-[#8e98aa] hover:text-[#eef0f4] cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            Défaut
          </button>
        </div>

        <div className="space-y-3.5">
          {[
            { key: 'audioEnergy' as const, label: 'Énergie audio (RMS)' },
            { key: 'spectralFlux' as const, label: 'Flux spectral (impacts)' },
            { key: 'motion' as const, label: 'Mouvement visuel' },
            { key: 'cutDensity' as const, label: 'Densité de plans (HSV)' },
            { key: 'transcript' as const, label: 'Texte (TF-IDF / accroches)' },
          ].map((item) => (
            <div key={item.key} className="space-y-1">
              <div className="flex justify-between text-[12px]">
                <span className="text-[#a3adc0]">{item.label}</span>
                <span className="font-mono text-[#eef0f4]">
                  {Math.round(weights[item.key] * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={weights[item.key]}
                onChange={(e) =>
                  setWeights({ ...weights, [item.key]: Number(e.target.value) })
                }
                className="w-full studio-slider"
              />
            </div>
          ))}
        </div>

        <div className="pt-3 border-t border-[#232833] space-y-3.5">
          <div className="space-y-1">
            <div className="flex justify-between text-[12px]">
              <span className="text-[#a3adc0]">Seuil de sélection (σ)</span>
              <span className="font-mono text-[#e5a030]">
                {weights.sensitivity.toFixed(2)}
              </span>
            </div>
            <input
              type="range"
              min={0.1}
              max={1.6}
              step={0.05}
              value={weights.sensitivity}
              onChange={(e) =>
                setWeights({ ...weights, sensitivity: Number(e.target.value) })
              }
              className="w-full studio-slider"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-[#8e98aa]">Min</span>
                <span className="font-mono text-[#eef0f4]">
                  {weights.minClipDuration}s
                </span>
              </div>
              <input
                type="range"
                min={2}
                max={10}
                step={0.5}
                value={weights.minClipDuration}
                onChange={(e) =>
                  setWeights({
                    ...weights,
                    minClipDuration: Number(e.target.value),
                  })
                }
                className="w-full studio-slider"
              />
            </div>
            <div className="space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-[#8e98aa]">Max</span>
                <span className="font-mono text-[#eef0f4]">
                  {weights.maxClipDuration}s
                </span>
              </div>
              <input
                type="range"
                min={6}
                max={30}
                step={1}
                value={weights.maxClipDuration}
                onChange={(e) =>
                  setWeights({
                    ...weights,
                    maxClipDuration: Number(e.target.value),
                  })
                }
                className="w-full studio-slider"
              />
            </div>
          </div>
        </div>

        <div className="pt-3 border-t border-[#232833] space-y-2.5 text-[12px] text-[#cfd5e0]">
          <label className="flex items-center justify-between cursor-pointer">
            <span>Inclure l’intro &amp; le contexte</span>
            <input
              type="checkbox"
              checked={weights.includeIntro !== false}
              onChange={(e) =>
                setWeights({ ...weights, includeIntro: e.target.checked })
              }
              className="accent-[#e5a030]"
            />
          </label>
          <label className="flex items-center justify-between cursor-pointer">
            <span>Rythme monteur (zooms subtils, sans son)</span>
            <input
              type="checkbox"
              checked={weights.editorRhythm !== false}
              onChange={(e) =>
                setWeights({ ...weights, editorRhythm: e.target.checked })
              }
              className="accent-[#e5a030]"
            />
          </label>
          <label className="flex items-center justify-between cursor-pointer">
            <span>Couper les blancs dans chaque extrait</span>
            <input
              type="checkbox"
              checked={weights.removeSilencesInside}
              onChange={(e) =>
                setWeights({ ...weights, removeSilencesInside: e.target.checked })
              }
              className="accent-[#e5a030]"
            />
          </label>
          <label className="flex items-center justify-between cursor-pointer">
            <span>Transitions de temps en temps</span>
            <input
              type="checkbox"
              checked={weights.addTransitions}
              onChange={(e) =>
                setWeights({ ...weights, addTransitions: e.target.checked })
              }
              className="accent-[#e5a030]"
            />
          </label>
          <label className="flex items-center justify-between cursor-pointer">
            <span>Incruster les sous-titres alignés</span>
            <input
              type="checkbox"
              checked={weights.addCaptions}
              onChange={(e) =>
                setWeights({ ...weights, addCaptions: e.target.checked })
              }
              className="accent-[#e5a030]"
            />
          </label>
        </div>

        <div className="pt-3 border-t border-[#232833] text-[11.5px] text-[#7f899d] leading-relaxed">
          Comment font les logiciels sans IA ? PySceneDetect compare l’espace couleur HSV entre deux images pour repérer les coupes franches ; l’histogramme de mouvement et le flux spectral isolent l’action ; et le score TF-IDF + dictionnaires d’accroches + vitesse (mots/min) classe la transcription sans modèle de langage.
        </div>
      </aside>
    </div>
  );
}
