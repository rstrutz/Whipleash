import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { getBlurrableActiveElement } from '../config/shortcuts';

interface ModalEntry {
  id: string;
  onClose: () => void;
}

interface OverlayContextValue {
  hasBlockingModal: boolean;
  quickSearchOpen: boolean;
  openQuickSearch: () => void;
  closeQuickSearch: () => void;
  toggleQuickSearch: () => void;
  shortcutsOpen: boolean;
  openShortcuts: () => void;
  closeShortcuts: () => void;
  registerBlockingModal: (id: string, onClose: () => void) => () => void;
  registerPdfReader: (onClose: () => void) => () => void;
  /**
   * Deterministic Esc dismissal (strictly 1 layer per call, NEVER leaves song):
   * 1. Active <input>/<textarea>/<select>/contenteditable -> .blur()
   * 2. Top blocking modal/dialog (including Image Lightbox) -> close
   * 3. Quick Search overlay -> close
   * 4. Pop-Out PDF Side Reader (desktop pane or mobile modal) -> close
   * 5. Nothing open -> no-op
   */
  dismissTopLayer: () => boolean;
}

const OverlayContext = createContext<OverlayContextValue | null>(null);

export function OverlayProvider({ children }: { children: ReactNode }) {
  const [modalIds, setModalIds] = useState<string[]>([]);
  const [quickSearchOpen, setQuickSearchOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const modalStackRef = useRef<ModalEntry[]>([]);
  const quickSearchOpenRef = useRef(false);
  const pdfReaderCloseRef = useRef<(() => void) | null>(null);

  quickSearchOpenRef.current = quickSearchOpen;

  const registerBlockingModal = useCallback((id: string, onClose: () => void) => {
    modalStackRef.current = [
      ...modalStackRef.current.filter((m) => m.id !== id),
      { id, onClose },
    ];
    setModalIds(modalStackRef.current.map((m) => m.id));

    return () => {
      modalStackRef.current = modalStackRef.current.filter((m) => m.id !== id);
      setModalIds(modalStackRef.current.map((m) => m.id));
    };
  }, []);

  const registerPdfReader = useCallback((onClose: () => void) => {
    pdfReaderCloseRef.current = onClose;
    return () => {
      if (pdfReaderCloseRef.current === onClose) {
        pdfReaderCloseRef.current = null;
      }
    };
  }, []);

  const openQuickSearch = useCallback(() => setQuickSearchOpen(true), []);
  const closeQuickSearch = useCallback(() => setQuickSearchOpen(false), []);
  const toggleQuickSearch = useCallback(() => setQuickSearchOpen((v) => !v), []);

  const openShortcuts = useCallback(() => setShortcutsOpen(true), []);
  const closeShortcuts = useCallback(() => setShortcutsOpen(false), []);

  const dismissTopLayer = useCallback((): boolean => {
    // Layer 1: Active <input> / <textarea> / <select> / contenteditable -> .blur()
    const blurrable = getBlurrableActiveElement();
    if (blurrable) {
      blurrable.blur();
      return true;
    }

    // Layer 2: Blocking modal / dialog (LIFO) -> close modal
    if (modalStackRef.current.length > 0) {
      const top = modalStackRef.current[modalStackRef.current.length - 1];
      top.onClose();
      return true;
    }

    // Layer 3: Quick Search overlay -> close search
    if (quickSearchOpenRef.current) {
      setQuickSearchOpen(false);
      return true;
    }

    // Layer 4: Pop-Out PDF Side Reader (desktop pane or mobile modal) -> close reader
    if (pdfReaderCloseRef.current) {
      pdfReaderCloseRef.current();
      return true;
    }

    // Layer 5: Nothing open -> no-op
    return false;
  }, []);

  const hasBlockingModal = modalIds.length > 0;

  const value = useMemo<OverlayContextValue>(
    () => ({
      hasBlockingModal,
      quickSearchOpen,
      openQuickSearch,
      closeQuickSearch,
      toggleQuickSearch,
      shortcutsOpen,
      openShortcuts,
      closeShortcuts,
      registerBlockingModal,
      registerPdfReader,
      dismissTopLayer,
    }),
    [
      hasBlockingModal,
      quickSearchOpen,
      openQuickSearch,
      closeQuickSearch,
      toggleQuickSearch,
      shortcutsOpen,
      openShortcuts,
      closeShortcuts,
      registerBlockingModal,
      registerPdfReader,
      dismissTopLayer,
    ],
  );

  return <OverlayContext.Provider value={value}>{children}</OverlayContext.Provider>;
}

export function useOverlay(): OverlayContextValue {
  const ctx = useContext(OverlayContext);
  if (!ctx) {
    throw new Error('useOverlay must be used within OverlayProvider');
  }
  return ctx;
}

export function useRegisterBlockingModal(
  id: string,
  open: boolean,
  onClose: () => void,
): void {
  const { registerBlockingModal } = useOverlay();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    return registerBlockingModal(id, () => onCloseRef.current());
  }, [id, open, registerBlockingModal]);
}

export function useRegisterPdfReader(open: boolean, onClose: () => void): void {
  const { registerPdfReader } = useOverlay();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    return registerPdfReader(() => onCloseRef.current());
  }, [open, registerPdfReader]);
}
