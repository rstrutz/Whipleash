import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useRegisterDismissibleDropdown } from '../../context/OverlayContext';

export interface DropdownMenuItem {
  id: string;
  label: string;
  description?: string;
  icon?: ReactNode;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
  separatorBefore?: boolean;
  sectionLabel?: string;
  testId?: string;
}

interface DropdownMenuProps {
  trigger: (props: {
    open: boolean;
    toggle: () => void;
    ariaProps: {
      'aria-haspopup': 'menu';
      'aria-expanded': boolean;
      'aria-controls'?: string;
    };
  }) => ReactNode;
  items: DropdownMenuItem[];
  align?: 'left' | 'right';
  menuLabel?: string;
  menuWidthClass?: string;
  menuTestId?: string;
  containerClassName?: string;
  onOpenChange?: (open: boolean) => void;
}

/**
 * Accessible dropdown menu primitive registered on Layer 1 of OverlayContext's
 * centralized Esc unwind stack (zero ad-hoc window Escape listeners).
 */
export function DropdownMenu({
  trigger,
  items,
  align = 'right',
  menuLabel = 'Menu',
  menuWidthClass = 'w-56',
  menuTestId,
  containerClassName,
  onOpenChange,
}: DropdownMenuProps) {
  const [open, setOpen] = useState(false);
  const openRef = useRef(open);
  openRef.current = open;
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const containerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const reactId = useId();
  const menuId = `dropdown-menu-${reactId}`;

  const setOpenWithCallback = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    const resolved = typeof next === 'function' ? next(openRef.current) : next;
    if (resolved !== openRef.current) {
      openRef.current = resolved;
      setOpen(resolved);
      onOpenChangeRef.current?.(resolved);
    }
  }, []);

  useRegisterDismissibleDropdown(menuId, open, () => setOpenWithCallback(false));

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpenWithCallback(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open, setOpenWithCallback]);

  const handleMenuKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>(
        'button[role="menuitem"]:not([disabled])',
      ) ?? [],
    );
    if (buttons.length === 0) return;

    const currentIdx = buttons.findIndex((b) => b === document.activeElement);

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = currentIdx === -1 ? 0 : (currentIdx + 1) % buttons.length;
      buttons[next]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev =
        currentIdx === -1
          ? buttons.length - 1
          : (currentIdx - 1 + buttons.length) % buttons.length;
      buttons[prev]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      buttons[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      buttons[buttons.length - 1]?.focus();
    }
  };

  return (
    <div
      ref={containerRef}
      className={containerClassName ?? 'relative inline-flex shrink-0'}
    >
      {trigger({
        open,
        toggle: () => setOpenWithCallback((v) => !v),
        ariaProps: {
          'aria-haspopup': 'menu',
          'aria-expanded': open,
          'aria-controls': open ? menuId : undefined,
        },
      })}

      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={menuLabel}
          data-testid={menuTestId}
          onKeyDown={handleMenuKeyDown}
          className={`absolute top-full z-50 mt-1.5 ${menuWidthClass} max-h-[70dvh] overflow-y-auto rounded-xl border border-border-subtle bg-surface-1 py-1.5 shadow-2xl ${
            align === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          {items.map((item) => (
            <div key={item.id}>
              {item.separatorBefore && (
                <div role="separator" className="my-1 border-t border-border-subtle" />
              )}
              {item.sectionLabel && (
                <div className="px-3 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                  {item.sectionLabel}
                </div>
              )}
              <button
                type="button"
                role="menuitem"
                data-testid={item.testId}
                disabled={item.disabled}
                onClick={() => {
                  setOpenWithCallback(false);
                  item.onSelect();
                }}
                className={`flex min-h-[44px] w-full items-center gap-2.5 px-3 py-1.5 text-left text-xs font-medium transition-colors focus:outline-none disabled:cursor-not-allowed disabled:opacity-45 fine-md:min-h-[32px] ${
                  item.danger
                    ? 'text-danger hover:bg-danger-soft focus-visible:bg-danger-soft'
                    : 'text-ink-primary hover:bg-surface-2 focus-visible:bg-surface-2'
                }`}
              >
                {item.icon && <span className="shrink-0">{item.icon}</span>}
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{item.label}</span>
                  {item.description && (
                    <span className="block truncate text-[11px] font-normal text-ink-secondary">
                      {item.description}
                    </span>
                  )}
                </span>
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
