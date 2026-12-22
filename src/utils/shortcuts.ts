export type ShortcutActionId =
  | 'playPause'
  | 'split'
  | 'razorTool'
  | 'selectTool'
  | 'delete'
  | 'rippleDelete'
  | 'undo'
  | 'redo'
  | 'addMarker'
  | 'group'
  | 'ungroup';

export type ShortcutPresetName = 'cadence' | 'premiere' | 'resolve' | 'fcp';

export interface ShortcutBinding {
  id: ShortcutActionId;
  label: string;
  combo: string; // e.g. "Space", "Ctrl+B", "Delete"
}

export const SHORTCUT_LABELS: Record<ShortcutActionId, string> = {
  playPause: 'Lecture / Pause',
  split: 'Scinder le plan au curseur',
  razorTool: 'Outil Rasoir',
  selectTool: 'Outil Sélection',
  delete: 'Supprimer la sélection',
  rippleDelete: 'Supprimer avec raccord (Ripple)',
  undo: 'Annuler',
  redo: 'Rétablir',
  addMarker: 'Ajouter un marqueur / chapitre',
  group: 'Grouper les clips sélectionnés',
  ungroup: 'Dégrouper les clips',
};

export const SHORTCUT_PRESETS: Record<
  ShortcutPresetName,
  { name: string; map: Record<ShortcutActionId, string> }
> = {
  cadence: {
    name: 'Cadence (Défaut)',
    map: {
      playPause: 'Space',
      split: 'Ctrl+B',
      razorTool: 'C',
      selectTool: 'V',
      delete: 'Delete',
      rippleDelete: 'Shift+Delete',
      undo: 'Ctrl+Z',
      redo: 'Ctrl+Shift+Z',
      addMarker: 'M',
      group: 'Ctrl+G',
      ungroup: 'Ctrl+Shift+G',
    },
  },
  premiere: {
    name: 'Premiere Pro',
    map: {
      playPause: 'Space',
      split: 'Ctrl+K',
      razorTool: 'C',
      selectTool: 'V',
      delete: 'Delete',
      rippleDelete: 'Shift+Delete',
      undo: 'Ctrl+Z',
      redo: 'Ctrl+Shift+Z',
      addMarker: 'M',
      group: 'Ctrl+G',
      ungroup: 'Ctrl+Shift+G',
    },
  },
  resolve: {
    name: 'DaVinci Resolve',
    map: {
      playPause: 'Space',
      split: 'Ctrl+B',
      razorTool: 'B',
      selectTool: 'A',
      delete: 'Backspace',
      rippleDelete: 'Delete',
      undo: 'Ctrl+Z',
      redo: 'Ctrl+Shift+Z',
      addMarker: 'M',
      group: 'Ctrl+Alt+L',
      ungroup: 'Ctrl+Alt+U',
    },
  },
  fcp: {
    name: 'Final Cut Pro',
    map: {
      playPause: 'Space',
      split: 'Ctrl+B',
      razorTool: 'B',
      selectTool: 'A',
      delete: 'Backspace',
      rippleDelete: 'Delete',
      undo: 'Ctrl+Z',
      redo: 'Ctrl+Shift+Z',
      addMarker: 'M',
      group: 'Alt+G',
      ungroup: 'Ctrl+Shift+G',
    },
  },
};

export function formatEventToCombo(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');

  let key = e.key;
  if (e.code === 'Space') key = 'Space';
  else if (key === ' ') key = 'Space';
  else if (key.length === 1) key = key.toUpperCase();

  if (['Control', 'Meta', 'Shift', 'Alt'].includes(key)) return '';
  parts.push(key);
  return parts.join('+');
}

export function findShortcutConflicts(
  map: Record<ShortcutActionId, string>
): Array<{ combo: string; actions: ShortcutActionId[] }> {
  const buckets = new Map<string, ShortcutActionId[]>();
  (Object.keys(map) as ShortcutActionId[]).forEach((id) => {
    const combo = map[id].trim().toLowerCase();
    if (!combo) return;
    const list = buckets.get(combo) ?? [];
    list.push(id);
    buckets.set(combo, list);
  });
  return Array.from(buckets.entries())
    .filter(([, actions]) => actions.length > 1)
    .map(([combo, actions]) => ({ combo, actions }));
}
