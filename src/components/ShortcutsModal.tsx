import { useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import type {
  ShortcutActionId,
  ShortcutPresetName,
} from '../utils/shortcuts';
import {
  SHORTCUT_LABELS,
  SHORTCUT_PRESETS,
  findShortcutConflicts,
  formatEventToCombo,
} from '../utils/shortcuts';

interface ShortcutsModalProps {
  open: boolean;
  preset: ShortcutPresetName;
  bindings: Record<ShortcutActionId, string>;
  onApplyPreset: (preset: ShortcutPresetName) => void;
  onUpdateBinding: (id: ShortcutActionId, combo: string) => void;
  onClose: () => void;
}

export function ShortcutsModal({
  open,
  preset,
  bindings,
  onApplyPreset,
  onUpdateBinding,
  onClose,
}: ShortcutsModalProps) {
  const [capturingId, setCapturingId] = useState<ShortcutActionId | null>(null);

  useEffect(() => {
    if (!open || !capturingId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setCapturingId(null);
        return;
      }
      const combo = formatEventToCombo(e);
      if (combo) {
        onUpdateBinding(capturingId, combo);
        setCapturingId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, capturingId, onUpdateBinding]);

  if (!open) return null;

  const conflicts = findShortcutConflicts(bindings);
  const conflictedIds = new Set(conflicts.flatMap((c) => c.actions));

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[560px] rounded-md bg-[#141820] border border-[#2c3342] shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-3.5 flex items-center justify-between border-b border-[#232833]">
          <h2 className="font-display text-[16px] font-bold text-[#eef0f4]">
            Gestionnaire de raccourcis
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="text-[#8e98aa] hover:text-[#eef0f4] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[75vh] overflow-y-auto studio-scroll">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12px] text-[#9aa4b6]">Préréglage :</span>
            {(Object.keys(SHORTCUT_PRESETS) as ShortcutPresetName[]).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => onApplyPreset(p)}
                className={`px-2.5 py-1 rounded text-[11.5px] border cursor-pointer transition-colors ${
                  preset === p
                    ? 'bg-[#e5a030]/15 border-[#e5a030] text-[#f2be63]'
                    : 'bg-[#1a1f28] border-[#2c3342] text-[#cfd5e0] hover:border-[#414c61]'
                }`}
              >
                {SHORTCUT_PRESETS[p].name}
              </button>
            ))}
          </div>

          {conflicts.length > 0 && (
            <div className="rounded-md bg-[#331f1f] border border-[#6e3535] px-3 py-2 text-[12px] text-[#f2a2a2] flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                {conflicts.length} conflit{conflicts.length > 1 ? 's' : ''} détecté
                {conflicts.length > 1 ? 's' : ''} :{' '}
                {conflicts.map((c) => c.combo).join(', ')}
              </span>
            </div>
          )}

          <div className="divide-y divide-[#1f242e] border border-[#232833] rounded-md overflow-hidden">
            {(Object.keys(SHORTCUT_LABELS) as ShortcutActionId[]).map((id) => {
              const isCapturing = capturingId === id;
              const isConflict = conflictedIds.has(id);
              return (
                <div
                  key={id}
                  className="px-3.5 py-2.5 flex items-center justify-between gap-3 bg-[#12161d]"
                >
                  <span className="text-[12.5px] text-[#dce0e8]">
                    {SHORTCUT_LABELS[id]}
                  </span>
                  <button
                    type="button"
                    onClick={() => setCapturingId(isCapturing ? null : id)}
                    className={`px-2.5 py-1 rounded font-mono text-[11.5px] border cursor-pointer min-w-[116px] text-center ${
                      isCapturing
                        ? 'bg-[#e5a030] border-[#e5a030] text-[#111317] font-semibold'
                        : isConflict
                          ? 'bg-[#3a1f22] border-[#d15454] text-[#f59d9d]'
                          : 'bg-[#1a1f28] border-[#2e3646] text-[#eef0f4] hover:border-[#4b556b]'
                    }`}
                  >
                    {isCapturing ? 'Appuyez...' : bindings[id]}
                  </button>
                </div>
              );
            })}
          </div>

          <p className="text-[11.5px] text-[#7f899d]">
            Cliquez sur une touche pour la modifier. Appuyez sur Échap pour annuler.
          </p>
        </div>
      </div>
    </div>
  );
}
