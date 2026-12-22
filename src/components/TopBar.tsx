import { Download } from 'lucide-react';
import type { AppView } from '../types/editor';

interface TopBarProps {
  activeView: AppView;
  onChangeView: (view: AppView) => void;
  onOpenExport: () => void;
}

const NAV_ITEMS: Array<{ id: AppView; label: string }> = [
  { id: 'editor', label: 'Éditeur' },
  { id: 'silences', label: 'Silences' },
  { id: 'color', label: 'Étalonnage' },
  { id: 'automontage', label: 'Auto-montage' },
];

export function TopBar({ activeView, onChangeView, onOpenExport }: TopBarProps) {
  return (
    <header className="h-12 px-5 flex items-center justify-between gap-8 bg-[#101318] border-b border-[#232833] shrink-0 select-none">
      {/* Zone 1: Single text wordmark */}
      <button
        type="button"
        onClick={() => onChangeView('editor')}
        className="font-display text-[17px] font-bold tracking-tight text-[#eef0f4] whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#e5a030]/60 rounded"
      >
        Cadence
      </button>

      {/* Zone 2: Clean single-line navigation links */}
      <nav className="flex items-center gap-6" aria-label="Espaces de travail">
        {NAV_ITEMS.map((item) => {
          const active = activeView === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onChangeView(item.id)}
              className={`relative py-3 text-[13px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#e5a030]/60 ${
                active
                  ? 'text-[#eef0f4]'
                  : 'text-[#8e98aa] hover:text-[#d8dde6]'
              }`}
            >
              {item.label}
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute bottom-0 left-0 right-0 h-[2px] bg-[#e5a030]"
                />
              )}
            </button>
          );
        })}
      </nav>

      {/* Zone 3: Single primary action */}
      <button
        type="button"
        onClick={onOpenExport}
        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-[#e5a030] hover:bg-[#f0b144] text-[#111317] text-[13px] font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#e5a030]/70"
      >
        <Download className="w-3.5 h-3.5" />
        Exporter
      </button>
    </header>
  );
}
