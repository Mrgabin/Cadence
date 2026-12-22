import { useEffect, useRef } from 'react';
import type { ContextMenuState } from '../types/editor';

interface ContextMenuProps {
  menu: ContextMenuState | null;
  onClose: () => void;
}

export function ContextMenu({ menu, onClose }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKey);
    };
  }, [menu, onClose]);

  if (!menu) return null;

  const menuW = 264;
  const approxH = menu.items.length * 36 + 16;
  const left = Math.min(menu.x, window.innerWidth - menuW - 12);
  const top = Math.min(menu.y, window.innerHeight - approxH - 12);

  return (
    <div
      ref={ref}
      role="menu"
      style={{ left: Math.max(8, left), top: Math.max(8, top), width: menuW }}
      className="fixed z-50 rounded-md bg-[#181c23] border border-[#2e3543] shadow-2xl py-1.5 text-[13px] select-none"
    >
      {menu.items.map((item, idx) => (
        <div key={`${item.label}_${idx}`}>
          {item.dividerBefore && (
            <div className="my-1 border-t border-[#252b37]" />
          )}
          <button
            type="button"
            role="menuitem"
            disabled={item.disabled}
            onClick={() => {
              onClose();
              item.onClick();
            }}
            className={`w-full px-3 py-1.5 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
              item.danger
                ? 'text-[#e57373] hover:bg-[#3a1f22]'
                : 'text-[#e4e7ee] hover:bg-[#252b38]'
            }`}
          >
            <span className="truncate">{item.label}</span>
            {item.shortcut && (
              <span className="font-mono text-[11px] text-[#7c879b] shrink-0">
                {item.shortcut}
              </span>
            )}
          </button>
        </div>
      ))}
    </div>
  );
}
