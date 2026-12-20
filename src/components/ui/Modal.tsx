import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { X } from 'lucide-react';
import { useRegisterBlockingModal } from '../../context/OverlayContext';

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  size?: 'sm' | 'md' | 'lg';
  mobileSheet?: boolean;
  closeOnBackdrop?: boolean;
  initialFocusRef?: RefObject<HTMLElement | null>;
  footer?: ReactNode;
  children: ReactNode;
  modalId?: string;
  testId?: string;
}

const SIZE_CLASSES: Record<'sm' | 'md' | 'lg', string> = {
  sm: 'md:max-w-sm',
  md: 'md:max-w-md',
  lg: 'md:max-w-lg',
};

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const nodes = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return nodes.filter((el) => {
    if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
    }
    return true;
  });
}

interface ViewportMetrics {
  height: number;
  offsetTop: number;
}

function readViewportMetrics(): ViewportMetrics {
  if (typeof window === 'undefined') {
    return { height: 800, offsetTop: 0 };
  }
  const vv = window.visualViewport;
  if (vv) {
    return {
      height: Math.round(vv.height),
      offsetTop: Math.round(vv.offsetTop),
    };
  }
  return {
    height: window.innerHeight,
    offsetTop: 0,
  };
}

/**
 * Shared accessible modal primitive:
 * - Deterministic Tab / Shift+Tab focus trap & focus restoration on close
 * - Centralized Layer 1 LIFO Esc stack via OverlayContext (zero competing window Escape listeners)
 * - `window.visualViewport` soft-keyboard clamping so sticky footers never hide behind keyboards
 * - Optional `< 768px` mobile bottom-sheet presentation (`mobileSheet`)
 */
export function Modal({
  open,
  onClose,
  title,
  description,
  size = 'md',
  mobileSheet = false,
  closeOnBackdrop = true,
  initialFocusRef,
  footer,
  children,
  modalId,
  testId,
}: ModalProps) {
  const reactId = useId();
  const resolvedModalId = modalId ?? `modal-${reactId}`;
  const titleId = `${resolvedModalId}-title`;
  const descId = `${resolvedModalId}-desc`;

  const panelRef = useRef<HTMLDivElement>(null);
  const previousActiveRef = useRef<HTMLElement | null>(null);
  const [viewport, setViewport] = useState<ViewportMetrics>(readViewportMetrics);

  // Register on centralized Layer 1 LIFO Esc stack
  useRegisterBlockingModal(resolvedModalId, open, onClose);

  // Track visualViewport for soft-keyboard clamping while open
  useEffect(() => {
    if (!open || typeof window === 'undefined') return;

    const update = () => setViewport(readViewportMetrics());
    update();

    const vv = window.visualViewport;
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    return () => {
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [open]);

  // Capture trigger element, move focus into modal, and restore focus deterministically on close
  useEffect(() => {
    if (!open || typeof document === 'undefined') return;

    previousActiveRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const raf = window.requestAnimationFrame(() => {
      const target = initialFocusRef?.current;
      if (target && target.isConnected) {
        target.focus();
        return;
      }
      const panel = panelRef.current;
      if (!panel) return;
      try {
        panel.focus({ preventScroll: true });
      } catch {
        panel.focus();
      }
    });

    return () => {
      window.cancelAnimationFrame(raf);
      const prev = previousActiveRef.current;
      previousActiveRef.current = null;
      if (prev && prev.isConnected) {
        try {
          prev.focus({ preventScroll: true });
        } catch {
          prev.focus();
        }
      }
    };
  }, [open, initialFocusRef]);

  if (!open) return null;

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Tab') return;
    const panel = panelRef.current;
    if (!panel) return;

    const focusables = getFocusableElements(panel);
    if (focusables.length === 0) {
      e.preventDefault();
      panel.focus();
      return;
    }

    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement as HTMLElement | null;

    if (e.shiftKey) {
      if (!active || active === first || active === panel || !panel.contains(active)) {
        e.preventDefault();
        last.focus();
      }
    } else if (!active || active === last || active === panel || !panel.contains(active)) {
      e.preventDefault();
      first.focus();
    }
  };

  const maxPanelHeight = Math.max(220, viewport.height - (mobileSheet ? 20 : 32));

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      data-testid={testId}
      onKeyDown={handleKeyDown}
      onClick={() => {
        if (closeOnBackdrop) onClose();
      }}
      style={{
        top: `${viewport.offsetTop}px`,
        height: `${viewport.height}px`,
      }}
      className={`fixed inset-x-0 z-50 flex justify-center bg-scrim ${
        mobileSheet
          ? 'items-end p-0 md:items-center md:p-4'
          : 'items-center p-4'
      }`}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        style={{ maxHeight: `${maxPanelHeight}px` }}
        className={`modal-panel-enter flex w-full flex-col overflow-hidden border border-border-subtle bg-surface-1 text-ink-primary shadow-2xl focus:outline-none ${SIZE_CLASSES[size]} ${
          mobileSheet
            ? 'rounded-t-xl border-b-0 md:rounded-xl md:border-b'
            : 'rounded-xl'
        }`}
      >
        {/* Header */}
        <div className="shrink-0 border-b border-border-subtle px-4 py-3 sm:px-5">
          <div className="flex items-center justify-between gap-2">
            <h2
              id={titleId}
              className="min-w-0 text-balance truncate text-sm font-semibold text-ink-primary"
            >
              {title}
            </h2>
            <button
              type="button"
              onClick={onClose}
              aria-label={`Close ${title}`}
              className="flex h-11 w-11 shrink-0 select-none items-center justify-center rounded-lg text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:h-8 fine-md:w-8"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {description && (
            <p
              id={descId}
              className="mt-0.5 text-pretty text-xs leading-relaxed text-ink-secondary tabular-nums"
            >
              {description}
            </p>
          )}
        </div>

        {/* Scrollable Body */}
        <div
          className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5"
          style={
            !footer && mobileSheet
              ? { paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }
              : undefined
          }
        >
          {children}
        </div>

        {/* Sticky Footer */}
        {footer && (
          <div
            className="shrink-0 border-t border-border-subtle bg-inset px-4 py-3 sm:px-5"
            style={
              mobileSheet
                ? { paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }
                : undefined
            }
          >
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}
