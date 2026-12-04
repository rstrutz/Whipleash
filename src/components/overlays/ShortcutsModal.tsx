import { SHORTCUT_DEFINITIONS, type ShortcutDefinition } from '../../config/shortcuts';
import { useOverlay } from '../../context/OverlayContext';
import { Modal } from '../ui/Modal';

const CATEGORIES: Array<ShortcutDefinition['category']> = [
  'Navigation',
  'Song Workspace',
  'General',
];

export function ShortcutsModal() {
  const { shortcutsOpen, closeShortcuts } = useOverlay();

  if (!shortcutsOpen) return null;

  return (
    <Modal
      open={shortcutsOpen}
      onClose={closeShortcuts}
      title="Keyboard Shortcuts"
      size="md"
      mobileSheet
      modalId="shortcuts-modal"
      testId="shortcuts-modal"
      footer={
        <p className="text-[11px] text-zinc-400">
          Single-key shortcuts automatically pause while typing in inputs, notes, or sliders.
        </p>
      }
    >
      <div className="space-y-4">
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
                      <p className="mt-0.5 text-[11px] leading-snug text-zinc-400">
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
    </Modal>
  );
}
