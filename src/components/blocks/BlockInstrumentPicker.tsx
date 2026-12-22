import { useEffect, useId, useRef, type ReactNode } from 'react';
import { Check } from 'lucide-react';
import {
  INSTRUMENT_ROLE_IDS,
  INSTRUMENT_ROLE_LABELS,
  type InstrumentRoleId,
} from '../../db/schema';
import { useRegisterDismissibleDropdown } from '../../context/OverlayContext';
import { Modal } from '../ui/Modal';

interface DesktopInstrumentPopoverProps {
  blockId: string;
  selectedRoles: readonly InstrumentRoleId[];
  open: boolean;
  align?: 'left' | 'right';
  onClose: () => void;
  onToggleRole: (role: InstrumentRoleId) => void;
  onClear: () => void;
  trigger: (ariaProps: {
    'aria-haspopup': 'dialog';
    'aria-expanded': boolean;
    'aria-controls'?: string;
  }) => ReactNode;
}

/**
 * Desktop multi-select instrument checklist popover registered on Esc Layer 1.
 * Stays open while toggling checkboxes for fast multi-role assignment.
 */
export function DesktopInstrumentPopover({
  blockId,
  selectedRoles,
  open,
  align = 'right',
  onClose,
  onToggleRole,
  onClear,
  trigger,
}: DesktopInstrumentPopoverProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const reactId = useId();
  const popoverId = `block-instrument-popover-${reactId}`;

  useRegisterDismissibleDropdown(popoverId, open, onClose);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open, onClose]);

  const selectedSet = new Set<InstrumentRoleId>(selectedRoles);

  return (
    <div ref={containerRef} className="relative inline-flex min-w-0 shrink-0">
      {trigger({
        'aria-haspopup': 'dialog',
        'aria-expanded': open,
        'aria-controls': open ? popoverId : undefined,
      })}

      {open && (
        <div
          id={popoverId}
          role="dialog"
          aria-label="Assign instruments"
          data-testid={`block-instrument-popover-${blockId}`}
          className={`absolute top-full z-50 mt-1.5 w-52 rounded-xl border border-border-subtle bg-surface-1 p-1.5 shadow-2xl ${
            align === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          <div className="flex items-center justify-between px-2 pb-1 pt-0.5">
            <span className="text-[11px] font-medium text-ink-muted">Instruments</span>
            {selectedRoles.length > 0 && (
              <button
                type="button"
                data-testid={`block-instrument-clear-${blockId}`}
                onClick={onClear}
                className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md px-2 py-0.5 text-[11px] font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary fine-md:min-h-[24px] fine-md:min-w-0 fine-md:px-1.5"
              >
                Clear
              </button>
            )}
          </div>

          <div className="space-y-0.5">
            {INSTRUMENT_ROLE_IDS.map((role) => {
              const checked = selectedSet.has(role);
              return (
                <button
                  key={role}
                  type="button"
                  role="checkbox"
                  aria-checked={checked}
                  data-testid={`block-instrument-opt-${blockId}-${role}`}
                  onClick={() => onToggleRole(role)}
                  className={`flex min-h-[44px] w-full select-none items-center gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[32px] ${
                    checked
                      ? 'bg-surface-2 font-medium text-ink-primary'
                      : 'text-ink-secondary hover:bg-surface-2/70 hover:text-ink-primary'
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                      checked
                        ? 'border-border-strong bg-ink-primary text-canvas'
                        : 'border-border-strong bg-canvas'
                    }`}
                  >
                    {checked && <Check className="h-3 w-3 stroke-[2.5]" />}
                  </span>
                  <span className="truncate">{INSTRUMENT_ROLE_LABELS[role]}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

interface MobileInstrumentSheetProps {
  blockId: string;
  elementTitle: string;
  selectedRoles: readonly InstrumentRoleId[];
  onClose: () => void;
  onToggleRole: (role: InstrumentRoleId) => void;
  onClear: () => void;
}

/**
 * Conditionally mounted mobile bottom sheet for multi-select instrument assignment
 * (>= 44x44px checkbox rows, Esc Layer 1 via shared Modal).
 */
export function MobileInstrumentSheet({
  blockId,
  elementTitle,
  selectedRoles,
  onClose,
  onToggleRole,
  onClear,
}: MobileInstrumentSheetProps) {
  const selectedSet = new Set<InstrumentRoleId>(selectedRoles);

  return (
    <Modal
      open
      onClose={onClose}
      title="Assign instruments"
      description={elementTitle}
      size="sm"
      mobileSheet
      modalId={`block-instrument-sheet-${blockId}`}
      testId={`block-instrument-sheet-${blockId}`}
      footer={
        <div className="flex items-center justify-between gap-2">
          {selectedRoles.length > 0 ? (
            <button
              type="button"
              data-testid={`block-instrument-clear-${blockId}`}
              onClick={onClear}
              className="inline-flex min-h-[44px] select-none items-center rounded-lg px-3 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary"
            >
              Clear all
            </button>
          ) : (
            <span className="text-xs text-ink-muted">Select one or more roles</span>
          )}
          <button
            type="button"
            data-testid={`block-instrument-done-${blockId}`}
            onClick={onClose}
            className="inline-flex min-h-[44px] select-none items-center rounded-lg border border-border-strong bg-surface-2 px-4 text-xs font-semibold text-ink-primary transition-colors hover:bg-surface-hover"
          >
            Done
          </button>
        </div>
      }
    >
      <div className="divide-y divide-border-subtle rounded-lg border border-border-subtle bg-canvas">
        {INSTRUMENT_ROLE_IDS.map((role) => {
          const checked = selectedSet.has(role);
          return (
            <button
              key={role}
              type="button"
              role="checkbox"
              aria-checked={checked}
              data-testid={`block-instrument-opt-${blockId}-${role}`}
              onClick={() => onToggleRole(role)}
              className={`flex min-h-[44px] w-full select-none items-center gap-3 px-3.5 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${
                checked
                  ? 'bg-surface-2 font-medium text-ink-primary'
                  : 'text-ink-secondary hover:bg-surface-1 hover:text-ink-primary'
              }`}
            >
              <span
                aria-hidden="true"
                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                  checked
                    ? 'border-border-strong bg-ink-primary text-canvas'
                    : 'border-border-strong bg-surface-1'
                }`}
              >
                {checked && <Check className="h-3 w-3 stroke-[2.5]" />}
              </span>
              <span className="truncate">{INSTRUMENT_ROLE_LABELS[role]}</span>
            </button>
          );
        })}
      </div>
    </Modal>
  );
}
