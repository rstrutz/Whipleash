import { Modal } from '../ui/Modal';

const FEEDBACK_MAILTO_HREF =
  'mailto:support@whipleash.app?subject=Audio%20to%20Tab%20Feedback';

const INTRO_BULLETS = [
  {
    lead: 'Draft starting point:',
    body: 'Results are not 100% accurate. Use the live preview and Clean Up tools to refine notes by ear.',
  },
  {
    lead: 'Best with solo tracks:',
    body: 'Clean solo guitar or bass recordings work best. Full-band mixes and heavy distortion will be rougher.',
  },
  {
    lead: 'Trim to one section:',
    body: 'Selecting a single riff or section gives faster, cleaner results.',
  },
  {
    lead: 'Private on your device:',
    body: 'Your audio stays on your device and is never uploaded.',
  },
] as const;

interface AudioToTabIntroModalProps {
  open: boolean;
  onClose: () => void;
}

/**
 * First-visit Intro Modal for Audio to Tab:
 * - Uses shared accessible <Modal> (Layer 1 Esc stack, focuses panelRef on mount)
 * - Exact plain-musician guidance with hairline studio rack rows
 */
export function AudioToTabIntroModal({ open, onClose }: AudioToTabIntroModalProps) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Audio to Tab"
      description="Turn a guitar or bass recording into a draft tab."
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
              className="inline-flex min-h-[44px] items-center font-medium text-accent underline decoration-accent-border underline-offset-2 transition-opacity hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-0"
            >
              Send feedback
            </a>
          </p>

          <button
            type="button"
            data-testid="audio-to-tab-intro-got-it"
            onClick={onClose}
            className="inline-flex min-h-[44px] shrink-0 select-none items-center justify-center rounded-lg bg-accent-bg px-4 py-2 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface-1 md:min-h-[36px]"
          >
            Got it
          </button>
        </div>
      }
    >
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
    </Modal>
  );
}
