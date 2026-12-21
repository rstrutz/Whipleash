import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { useRegisterBlockingModal } from '../../context/OverlayContext';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import {
  formatDraftRelativeTime,
  formatDraftSummaryMeta,
  type RecentTranscribeDraftRecord,
} from '../../transcribe/recentDraftsCache';
import { Modal } from '../ui/Modal';

interface RecentDraftsDrawerProps {
  open: boolean;
  drafts: readonly RecentTranscribeDraftRecord[];
  activeDraftId: string | null;
  onSelectDraft: (draft: RecentTranscribeDraftRecord) => void;
  onDeleteDraft: (id: string) => void;
  onClose: () => void;
}

/**
 * Collapsible `Recent` Drafts Drawer (`2D1`, zero Dexie):
 * - Desktop (`>= 1024px`): 300px right slide-over drawer with hairline border & `Esc` Layer 1 close
 * - Tablet & Mobile (`< 1024px`): Accessible bottom sheet via `<Modal mobileSheet>` (`>= 44x44px` rows)
 * - Focuses panel on mount (never auto-focuses Close `×`)
 */
export function RecentDraftsDrawer({
  open,
  drafts,
  activeDraftId,
  onSelectDraft,
  onDeleteDraft,
  onClose,
}: RecentDraftsDrawerProps) {
  const isWideDesktop = useMediaQuery('(min-width: 1024px)');
  const panelRef = useRef<HTMLDivElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);

  // Desktop slide-over registers on OverlayContext Layer 1 (Mobile uses <Modal> registration)
  useRegisterBlockingModal('audio-to-tab-recent-drawer', open && isWideDesktop, onClose);

  useEffect(() => {
    if (!open || !isWideDesktop || typeof document === 'undefined') return;
    prevFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const raf = window.requestAnimationFrame(() => {
      try {
        panelRef.current?.focus({ preventScroll: true });
      } catch {
        panelRef.current?.focus();
      }
    });
    return () => {
      window.cancelAnimationFrame(raf);
      const prev = prevFocusRef.current;
      prevFocusRef.current = null;
      if (prev && prev.isConnected) {
        try {
          prev.focus({ preventScroll: true });
        } catch {
          prev.focus();
        }
      }
    };
  }, [open, isWideDesktop]);

  if (!open) return null;

  const listContent =
    drafts.length === 0 ? (
      <div
        data-testid="recent-drafts-empty"
        className="px-4 py-8 text-center text-xs text-ink-secondary"
      >
        No recent drafts saved on this device.
      </div>
    ) : (
      <ul
        data-testid="recent-drafts-list"
        className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle bg-canvas lg:rounded-none lg:border-x-0 lg:border-t-0 lg:bg-transparent"
      >
        {drafts.map((draft) => {
          const isActive = draft.id === activeDraftId;
          return (
            <li
              key={draft.id}
              data-testid={`recent-draft-row-${draft.id}`}
              className={`flex items-center gap-1 transition-colors ${
                isActive ? 'bg-surface-2' : 'hover:bg-surface-2/60'
              }`}
            >
              <button
                type="button"
                data-testid={`recent-draft-open-${draft.id}`}
                onClick={() => onSelectDraft(draft)}
                className="flex min-h-[44px] min-w-0 flex-1 select-none flex-col justify-center px-3.5 py-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
              >
                <span className="truncate text-xs font-medium text-ink-primary">
                  {draft.title}
                </span>
                <span className="mt-0.5 truncate text-[11px] text-ink-secondary tabular-nums">
                  {formatDraftSummaryMeta(draft)} · {formatDraftRelativeTime(draft.updatedAt)}
                </span>
              </button>

              <button
                type="button"
                data-testid={`recent-draft-delete-${draft.id}`}
                aria-label={`Remove ${draft.title}`}
                title={`Remove ${draft.title}`}
                onClick={() => onDeleteDraft(draft.id)}
                className="mr-1.5 inline-flex h-11 w-11 shrink-0 select-none items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:h-8 fine-md:w-8"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ul>
    );

  if (!isWideDesktop) {
    return (
      <Modal
        open
        onClose={onClose}
        title="Recent drafts"
        size="sm"
        mobileSheet
        modalId="audio-to-tab-recent-drawer"
        testId="recent-drafts-drawer"
      >
        {listContent}
      </Modal>
    );
  }

  return (
    <div
      data-testid="recent-drafts-drawer"
      className="no-print fixed inset-0 z-50 flex justify-end"
    >
      {/* Calm backdrop scrim */}
      <div
        aria-hidden="true"
        data-testid="recent-drafts-backdrop"
        onClick={onClose}
        className="fixed inset-0 bg-scrim"
      />

      {/* Desktop 300px Right Slide-Over Panel */}
      <aside
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Recent drafts"
        tabIndex={-1}
        className="relative z-10 flex h-full w-[300px] shrink-0 flex-col border-l border-border-subtle bg-surface-1 text-ink-primary shadow-2xl focus:outline-none"
      >
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-border-subtle px-4">
          <div className="flex items-center gap-1.5">
            <h2 className="text-sm font-semibold text-ink-primary">Recent drafts</h2>
            <span className="text-xs text-ink-muted tabular-nums">({drafts.length})</span>
          </div>

          <button
            type="button"
            data-testid="recent-drafts-close-btn"
            aria-label="Close recent drafts"
            onClick={onClose}
            className="inline-flex h-9 w-9 shrink-0 select-none items-center justify-center rounded-lg text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">{listContent}</div>
      </aside>
    </div>
  );
}
