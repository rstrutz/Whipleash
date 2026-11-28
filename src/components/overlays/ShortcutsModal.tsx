import { Keyboard, X } from 'lucide-react';
import { SHORTCUT_DEFINITIONS, type ShortcutDefinition } from '../../config/shortcuts';
import { useOverlay, useRegisterBlockingModal } from '../../context/OverlayContext';

const CATEGORIES: Array<ShortcutDefinition['category']> = [
  'Navigation',
  'Song Workspace',
  'General',
];

export function ShortcutsModal() {
  const { shortcutsOpen, closeShortcuts } = useOverlay();

  useRegisterBlockingModal('shortcuts-modal', shortcutsOpen, closeShortcuts);

  if (!shortcutsOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="shortcuts-modal-title"
      data-testid="shortcuts-modal"
      onClick={closeShortcuts}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[82dvh] w-full max-w-md flex-col overflow-hidden rounded-xl border border-zinc-800 bg-[#111113] shadow-2xl"
      >
        <div className="flex shrink-0 items-center justify-between border-b border-zinc-800/80 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <Keyboard className="h-4 w-4 text-amber-400" />
            <h2 id="shortcuts-modal-title" className="text-sm font-semibold text-zinc-100">
              Keyboard Shortcuts
            </h2>
          </div>
          <button
            type="button"
            onClick={closeShortcuts}
            aria-label="Close keyboard shortcuts"
            className="rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {CATEGORIES.map((category) => {
            const items = SHORTCUT_DEFINITIONS.filter((s) => s.category === category);
            return (
              <div key={category}>
                <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                  {category}
                </h3>
                <div className="divide-y divide-zinc-800/60 rounded-lg border border-zinc-800/80 bg-[#09090b]">
                  {items.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-start justify-between gap-3 px-3 py-2.5"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-zinc-100">{item.label}</p>
                        <p className="mt-0.5 text-[11px] leading-snug text-zinc-500">
                          {item.description}
                        </p>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                        {item.keys.map((keyLabel) => (
                          <kbd
                            key={keyLabel}
                            className="rounded border border-zinc-700/90 bg-[#18181b] px-1.5 py-0.5 font-mono text-[11px] font-medium text-amber-300"
                          >
                            {keyLabel}
                          </kbd>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>

        <div className="shrink-0 border-t border-zinc-800/80 bg-[#0d0d10] px-5 py-2.5 text-[11px] text-zinc-500">
          Single-key shortcuts automatically pause while typing in inputs, notes, or sliders.
        </div>
      </div>
    </div>
  );
}
