import { useEffect, useState } from 'react';
import { formatRoundedDownloadMb } from '../../transcribe/messages';
import {
  clearTranscriptionToolsStorage,
  getTranscriptionToolsStorageStats,
} from '../../transcribe/transcriptionStorage';
import {
  clearRecentDraftsCache,
  listRecentDrafts,
} from '../../transcribe/recentDraftsCache';
import { Modal } from '../ui/Modal';

const FEEDBACK_MAILTO_HREF =
  'mailto:support@whipleash.app?subject=Audio%20to%20Tab%20Feedback';

const INTRO_BULLETS = [
  {
    lead: 'Draft starting point:',
    body: 'Results are not 100% accurate. Use the live preview and Clean Up tools to refine notes by ear.',
  },
  {
    lead: 'Instruments:',
    body: 'Works with 6- or 7-string guitar, 4- or 5-string bass, ukulele, piano, drums, and vocals. Solo recordings work on any device, and desktop browsers can isolate instruments from full mixes.',
  },
  {
    lead: 'Trim to one section:',
    body: 'Selecting a single riff or section gives faster, cleaner results.',
  },
  {
    lead: 'Private on your device:',
    body: 'Your audio stays on your device and is never uploaded. Compact audio tools download once on demand (about 25 to 165 MB for mobile solo, 44 to 550 MB for desktop solo or full mix, and around 600 MB extra for optional desktop High detail) and stay cached offline.',
  },
] as const;

interface AudioToTabIntroModalProps {
  open: boolean;
  onClose: () => void;
  onClearedModels?: () => void;
  recentDraftsCount?: number;
  onClearedDrafts?: () => void;
}

/**
 * First-visit Intro Modal for Audio to Tab (reopenable anytime via ?):
 * - Uses shared accessible <Modal> (Layer 1 Esc stack, focuses panelRef on mount)
 * - Exact plain-musician guidance with hairline studio rack rows
 * - Quiet downloaded-models & recent-drafts cache controls (only queries Cache Storage when open)
 */
export function AudioToTabIntroModal({
  open,
  onClose,
  onClearedModels,
  recentDraftsCount,
  onClearedDrafts,
}: AudioToTabIntroModalProps) {
  const [cachedBytes, setCachedBytes] = useState(0);
  const [clearing, setClearing] = useState(false);
  const [draftsCount, setDraftsCount] = useState(recentDraftsCount ?? 0);
  const [clearingDrafts, setClearingDrafts] = useState(false);

  useEffect(() => {
    if (recentDraftsCount !== undefined) {
      setDraftsCount(recentDraftsCount);
    }
  }, [recentDraftsCount]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void getTranscriptionToolsStorageStats().then((stats) => {
      if (!cancelled) {
        setCachedBytes(stats.totalBytes);
      }
    });
    if (recentDraftsCount === undefined) {
      void listRecentDrafts().then((list) => {
        if (!cancelled) {
          setDraftsCount(list.length);
        }
      });
    }
    return () => {
      cancelled = true;
    };
  }, [open, recentDraftsCount]);

  const handleClearModels = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      await clearTranscriptionToolsStorage();
      setCachedBytes(0);
      onClearedModels?.();
    } finally {
      setClearing(false);
    }
  };

  const handleClearDrafts = async () => {
    if (clearingDrafts) return;
    setClearingDrafts(true);
    try {
      await clearRecentDraftsCache();
      setDraftsCount(0);
      onClearedDrafts?.();
    } finally {
      setClearingDrafts(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Audio to Tab"
      description="Turn a recording into a draft tab or score."
      size="md"
      mobileSheet
      modalId="audio-to-tab-intro"
      testId="audio-to-tab-intro-modal"
      footer={
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs leading-relaxed text-ink-secondary">
            <span>Audio to Tab is still in active development.</span>{' '}
            <a
              href={FEEDBACK_MAILTO_HREF}
              data-testid="audio-to-tab-feedback-link"
              className="inline-flex min-h-[44px] items-center font-medium text-accent underline decoration-accent-border underline-offset-2 transition-opacity hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-0"
            >
              Send feedback
            </a>
          </p>

          <button
            type="button"
            data-testid="audio-to-tab-intro-got-it"
            onClick={onClose}
            className="inline-flex min-h-[44px] shrink-0 select-none items-center justify-center rounded-lg bg-accent-bg px-4 py-2 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface-1 fine-md:min-h-[36px]"
          >
            Got it
          </button>
        </div>
      }
    >
      <div className="space-y-3">
        <ul
          data-testid="audio-to-tab-intro-bullets"
          className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle bg-canvas"
        >
          {INTRO_BULLETS.map((item) => (
            <li key={item.lead} className="px-3.5 py-3 text-xs leading-relaxed text-ink-secondary">
              <strong className="font-semibold text-ink-primary">{item.lead}</strong>{' '}
              <span>{item.body}</span>
            </li>
          ))}
        </ul>

        {(cachedBytes > 0 || draftsCount > 0) && (
          <>
            <div className="border-t border-border-subtle" aria-hidden="true" />
            <div className="divide-y divide-border-subtle">
              {cachedBytes > 0 && (
                <div
                  data-testid="audio-to-tab-cached-models-row"
                  className="flex flex-col gap-2 py-2 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="text-xs text-ink-secondary tabular-nums">
                    <span className="font-medium text-ink-primary">
                      Downloaded transcription tools
                    </span>
                    {' · '}
                    <span data-testid="audio-to-tab-cached-models-size">
                      {formatRoundedDownloadMb(cachedBytes)} MB
                    </span>
                  </div>

                  <button
                    type="button"
                    data-testid="audio-to-tab-clear-models-btn"
                    disabled={clearing}
                    onClick={() => void handleClearModels()}
                    className="inline-flex min-h-[44px] shrink-0 select-none items-center justify-center rounded-md border border-border-subtle bg-surface-2 px-3 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 fine-md:min-h-[32px]"
                  >
                    {clearing ? 'Clearing…' : 'Clear'}
                  </button>
                </div>
              )}

              {draftsCount > 0 && (
                <div
                  data-testid="audio-to-tab-recent-drafts-row"
                  className="flex flex-col gap-2 py-2 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="text-xs text-ink-secondary tabular-nums">
                    <span className="font-medium text-ink-primary">Recent drafts</span>{' '}
                    <span data-testid="audio-to-tab-recent-drafts-count">
                      ({draftsCount} {draftsCount === 1 ? 'draft' : 'drafts'})
                    </span>
                  </div>

                  <button
                    type="button"
                    data-testid="audio-to-tab-clear-drafts-btn"
                    disabled={clearingDrafts}
                    onClick={() => void handleClearDrafts()}
                    className="inline-flex min-h-[44px] shrink-0 select-none items-center justify-center rounded-md border border-border-subtle bg-surface-2 px-3 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 fine-md:min-h-[32px]"
                  >
                    {clearingDrafts ? 'Clearing…' : 'Clear recent drafts'}
                  </button>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
