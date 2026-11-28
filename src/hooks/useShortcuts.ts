import { useEffect, useRef } from 'react';
import {
  isTypingTarget,
  matchShortcutAction,
  type ShortcutActionId,
} from '../config/shortcuts';
import { useOverlay } from '../context/OverlayContext';

export type ShortcutHandlers = Partial<Record<ShortcutActionId, () => void>>;

/**
 * Isolated keyboard shortcut listener hook.
 * Listens on window in capture phase so Escape cleanly unwinds Layer 1 (active input blur)
 * without race conditions against nested handlers, and enforces all typing/modifier/modal guards.
 */
export function useShortcuts(handlers: ShortcutHandlers): void {
  const { hasBlockingModal, quickSearchOpen } = useOverlay();

  const handlersRef = useRef<ShortcutHandlers>(handlers);
  const modalRef = useRef(hasBlockingModal);
  const searchOpenRef = useRef(quickSearchOpen);

  handlersRef.current = handlers;
  modalRef.current = hasBlockingModal;
  searchOpenRef.current = quickSearchOpen;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const isTyping =
        isTypingTarget(document.activeElement) || isTypingTarget(e.target);

      const action = matchShortcutAction(e, {
        isTyping,
        hasBlockingModal: modalRef.current,
        isQuickSearchOpen: searchOpenRef.current,
      });

      if (!action) return;

      const fn = handlersRef.current[action];
      if (!fn) return;

      if (action === 'QUICK_SEARCH') {
        e.preventDefault();
        e.stopPropagation();
        fn();
        return;
      }

      if (action === 'DISMISS_OVERLAY') {
        e.preventDefault();
        e.stopPropagation();
        fn();
        return;
      }

      e.preventDefault();
      fn();
    };

    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
    };
  }, []);
}
