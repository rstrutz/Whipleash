import { useNavigate } from 'react-router-dom';
import {
  Cloud,
  Columns2,
  HardDrive,
  Headphones,
  Library,
  Sparkles,
} from 'lucide-react';
import { db } from '../../db';
import { DEMO_SONG_MIDNIGHT_ID } from '../../db/demoPack';
import { useOverlay } from '../../context/OverlayContext';
import { Modal } from '../ui/Modal';
import { WhipleashMarkSvg } from '../WhipleashLogo';

const HIGHLIGHTS = [
  {
    icon: Library,
    title: 'Offline-First Songbook',
    description:
      'ChordPro lyrics, live transposition, chord charts, ASCII tabs, PDFs (with Night Paper), and Markdown notes.',
  },
  {
    icon: Headphones,
    title: 'Scores, Loops & Click',
    description:
      'Interactive Guitar Pro / MusicXML scores, pitch-locked audio speed with Saved A–B Loops, and a built-in metronome.',
  },
  {
    icon: Columns2,
    title: 'Rehearsal & Stage Ready',
    description:
      'Resizable Side Reader & Dual Split panes, Setlists with tuning alerts, Bluetooth foot-pedal Stage Mode, and print gig sheets.',
  },
  {
    icon: Cloud,
    title: 'Optional Zero-Server Sync',
    description:
      'Sync directly from your browser to your own Dropbox or Google Drive — no Whipleash account or server required.',
  },
] as const;

export function WelcomeModal() {
  const navigate = useNavigate();
  const { welcomeOpen, dismissWelcome } = useOverlay();

  if (!welcomeOpen) return null;

  const handleExploreDemo = async () => {
    dismissWelcome();
    try {
      const demoSong = await db.songs.get(DEMO_SONG_MIDNIGHT_ID);
      if (demoSong && demoSong.deletedAt === null && demoSong.purgedAt == null) {
        navigate(`/songs/${DEMO_SONG_MIDNIGHT_ID}`);
        return;
      }
    } catch {
      // Fall back to library route
    }
    navigate('/library');
  };

  const handleConnectSync = () => {
    dismissWelcome();
    navigate('/settings');
  };

  return (
    <Modal
      open={welcomeOpen}
      onClose={dismissWelcome}
      title="Welcome to Whipleash"
      description="Offline-first songbook, score reader, and setlist studio for musicians."
      size="md"
      mobileSheet
      modalId="welcome-modal"
      testId="welcome-modal"
      footer={
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <button
            type="button"
            data-testid="welcome-connect-sync-btn"
            onClick={handleConnectSync}
            className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-surface-2 px-3.5 py-2 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover md:min-h-[36px]"
          >
            <Cloud className="h-3.5 w-3.5 text-accent" />
            <span>Connect Cloud Sync</span>
          </button>

          <button
            type="button"
            data-testid="welcome-explore-demo-btn"
            onClick={() => void handleExploreDemo()}
            className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-accent-bg px-4 py-2 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover md:min-h-[36px]"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>Explore Demo Song</span>
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Pure LED-free Brand Header */}
        <div className="flex items-center gap-3 rounded-xl border border-border-subtle bg-canvas p-3">
          <span
            data-testid="welcome-brand-mark"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-border-subtle bg-surface-2"
          >
            <WhipleashMarkSvg className="h-7 w-7" />
          </span>
          <div className="min-w-0">
            <p className="text-xs font-semibold text-ink-primary">
              Ready out of the box with 2 Demo Songs &amp; a Sample Setlist
            </p>
            <p className="mt-0.5 text-[11.5px] leading-snug text-ink-secondary">
              Try transpose, A–B audio loops, PDF charts, and an 8-bar Drop D score — then clear the
              demo pack anytime in Settings or the Guide (<kbd className="font-mono text-accent">?</kbd>).
            </p>
          </div>
        </div>

        {/* 4 Concise Feature Highlights */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {HIGHLIGHTS.map(({ icon: Icon, title, description }) => (
            <div
              key={title}
              className="rounded-lg border border-border-subtle bg-canvas p-3"
            >
              <div className="flex items-center gap-2">
                <Icon className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                <h3 className="text-xs font-semibold text-ink-primary">{title}</h3>
              </div>
              <p className="mt-1 text-[11.5px] leading-relaxed text-ink-secondary">
                {description}
              </p>
            </div>
          ))}
        </div>

        {/* Honest Local-First Storage Disclosure */}
        <div
          data-testid="welcome-storage-disclosure"
          className="flex items-start gap-2.5 rounded-lg border border-accent-border bg-accent-soft p-3 text-[11.5px] leading-relaxed text-ink-secondary"
        >
          <HardDrive className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
          <p>
            <strong className="font-semibold text-ink-primary">Local-first storage:</strong> Your
            songs, PDFs, and audio are stored locally in this browser&apos;s IndexedDB — Whipleash
            has no servers or accounts. Connect{' '}
            <strong className="text-ink-primary">Dropbox</strong> or{' '}
            <strong className="text-ink-primary">Google Drive</strong>, or export{' '}
            <code className="text-ink-primary">.zip</code> backups in Settings to keep your
            repertoire safe across devices.
          </p>
        </div>
      </div>
    </Modal>
  );
}
