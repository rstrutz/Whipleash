import { useNavigate } from 'react-router-dom';
import { db } from '../../db';
import { DEMO_SONG_WAYFARING_ID } from '../../db/demoPack';
import { useOverlay } from '../../context/OverlayContext';
import { Modal } from '../ui/Modal';

export function WelcomeModal() {
  const navigate = useNavigate();
  const { welcomeOpen, dismissWelcome } = useOverlay();

  if (!welcomeOpen) return null;

  const handleExploreDemo = async () => {
    dismissWelcome();
    try {
      const sampleSong = await db.songs.get(DEMO_SONG_WAYFARING_ID);
      if (sampleSong && sampleSong.deletedAt === null && sampleSong.purgedAt == null) {
        navigate(`/songs/${DEMO_SONG_WAYFARING_ID}`);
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
      description="Modular songbook for musicians and bands, from demos to gigs."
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
            className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-surface-2 px-3.5 py-2 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover md:min-h-[36px]"
          >
            Connect Cloud Sync
          </button>

          <button
            type="button"
            data-testid="welcome-explore-demo-btn"
            onClick={() => void handleExploreDemo()}
            className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-accent-bg px-4 py-2 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover md:min-h-[36px]"
          >
            Open Sample Song
          </button>
        </div>
      }
    >
      <div className="divide-y divide-border-subtle rounded-lg border border-border-subtle bg-canvas">
        <div className="px-3.5 py-3">
          <h3 className="text-xs font-semibold text-ink-primary">Ready with 2 Sample Songs</h3>
          <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
            Explore <strong className="font-medium text-ink-primary">Wayfaring Stranger</strong>{' '}
            (band chords, backing track with A–B loops, PDF lead sheet),{' '}
            <strong className="font-medium text-ink-primary">Cello Suite No. 1</strong> (Drop D
            score &amp; tab), and <strong className="font-medium text-ink-primary">Rehearsal Setlist</strong>.
            Clear sample songs anytime in Settings.
          </p>
        </div>

        <div className="px-3.5 py-3">
          <h3 className="text-xs font-semibold text-ink-primary">Shortcuts &amp; Stage Mode</h3>
          <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
            Press <kbd className="font-mono text-accent">P</kbd> to pop out a chart,{' '}
            <kbd className="font-mono text-accent">M</kbd> for the metronome,{' '}
            <kbd className="font-mono text-accent">G</kbd> for Stage Mode with foot-pedal paging,
            or <kbd className="font-mono text-accent">?</kbd> for the full guide.
          </p>
        </div>

        <div data-testid="welcome-storage-disclosure" className="px-3.5 py-3">
          <h3 className="text-xs font-semibold text-ink-primary">Stored on This Device</h3>
          <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
            Your songs, charts, and audio live locally in this browser. Connect Dropbox or Google
            Drive, or export <code className="text-ink-primary">.zip</code> backups in Settings to
            sync across devices.
          </p>
        </div>
      </div>
    </Modal>
  );
}
