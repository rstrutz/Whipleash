import { useEffect, useRef } from 'react';
import {
  isSpaceInteractiveTarget,
  isTypingTarget,
  matchShortcutAction,
  type ShortcutActionId,
} from '../config/shortcuts';
import { useOverlay } from '../context/OverlayContext';

export type ShortcutHandler = () => boolean | void;
export type ShortcutHandlers = Partial<Record<ShortcutActionId, ShortcutHandler>>;

/**
 * Isolated keyboard shortcut listener hook.
 * Listens on window in capture phase so Escape cleanly unwinds the exact 7-layer stack
 * (Layer 1 Modal/Dropdown -> Layer 2 Blur -> Layer 3 Fullscreen -> Layer 4 Split Pane B
 * -> Layer 5 Side Reader -> Layer 6 Stage HUD -> Layer 7 Exit Stage) without race conditions.
 *
 * Handlers returning `false` (such as Step 5 of the Space playback resolver) preserve native
 * browser behavior by NOT calling `e.preventDefault()`.
 */
export function useShortcuts(handlers: ShortcutHandlers): void {
  const { hasBlockingModal, hasOpenLayer1, quickSearchOpen, stageModeActive } = useOverlay();

  const handlersRef = useRef<ShortcutHandlers>(handlers);
  const modalRef = useRef(hasBlockingModal);
  const layer1Ref = useRef(hasOpenLayer1);
  const searchOpenRef = useRef(quickSearchOpen);
  const stageModeRef = useRef(stageModeActive);

  handlersRef.current = handlers;
  modalRef.current = hasBlockingModal;
  layer1Ref.current = hasOpenLayer1;
  searchOpenRef.current = quickSearchOpen;
  stageModeRef.current = stageModeActive;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const isTyping =
        isTypingTarget(document.activeElement) || isTypingTarget(e.target);
      const isInteractiveForSpace =
        isSpaceInteractiveTarget(document.activeElement) ||
        isSpaceInteractiveTarget(e.target);

      const action = matchShortcutAction(e, {
        isTyping,
        isInteractiveForSpace,
        hasBlockingModal: modalRef.current,
        hasOpenLayer1: layer1Ref.current,
        isQuickSearchOpen: searchOpenRef.current,
        stageModeActive: stageModeRef.current,
      });

      if (!action) return;

      const fn = handlersRef.current[action];
      if (!fn) return;

      if (action === 'QUICK_SEARCH' || action === 'DISMISS_OVERLAY' || action === 'OPEN_SHORTCUTS') {
        e.preventDefault();
        e.stopPropagation();
        fn();
        return;
      }

      if (action === 'TOGGLE_PLAYBACK') {
        const handled = fn();
        if (handled !== false) {
          e.preventDefault();
        }
        return;
      }

      const handled = fn();
      if (handled !== false) {
        e.preventDefault();
      }
    };

    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown, { capture: true });
    };
  }, []);
}
