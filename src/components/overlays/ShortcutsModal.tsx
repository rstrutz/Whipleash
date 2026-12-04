import { useMemo } from 'react';
import { getShortcutDefinitions, type ShortcutDefinition } from '../../config/shortcuts';
import { useOverlay } from '../../context/OverlayContext';
import { Modal } from '../ui/Modal';

const CATEGORIES: Array<ShortcutDefinition['category']> = [
  'Navigation',
  'Song Workspace',
  'General',
];

export function ShortcutsModal() {
  const { shortcutsOpen, closeShortcuts } = useOverlay();
  const definitions = useMemo(() => getShortcutDefinitions(), []);

  if (!shortcutsOpen) return null;

  return (
    <Modal
      open={shortcutsOpen}
      onClose={closeShortcuts}
      title="Guide & Keyboard Shortcuts"
      size="md"
      mobileSheet
      modalId="shortcuts-modal"
      testId="shortcuts-modal"
      footer={
        <p className="text-[11px] text-ink-secondary">
          Single-key shortcuts automatically pause while typing in inputs, notes, or sliders.
        </p>
      }
    >
      <div className="space-y-4">
        {CATEGORIES.map((category) => {
          const items = definitions.filter((s) => s.category === category);
          return (
            <div key={category}>
              <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                {category}
              </h3>
              <div className="divide-y divide-border-subtle rounded-lg border border-border-subtle bg-canvas">
                {items.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-start justify-between gap-3 px-3 py-2.5"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-ink-primary">{item.label}</p>
                      <p className="mt-0.5 text-[11px] leading-snug text-ink-secondary">
                        {item.description}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                      {item.keys.map((keyLabel) => (
                        <kbd
                          key={keyLabel}
                          className="rounded border border-border-strong bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] font-medium text-accent"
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
