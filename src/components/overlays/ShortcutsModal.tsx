import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  BookOpen,
  Footprints,
  HardDrive,
  Keyboard,
  Loader2,
  Music2,
  RotateCcw,
  ShieldCheck,
  Smartphone,
  Trash2,
} from 'lucide-react';
import { getShortcutDefinitions, type ShortcutDefinition } from '../../config/shortcuts';
import { useOverlay } from '../../context/OverlayContext';
import { DEMO_SONG_MIDNIGHT_ID } from '../../db/demoPack';
import { useDemoContentSummary } from '../../db/hooks';
import {
  clearDemoContent,
  hasSyncedDemoContent,
  restoreDemoContent,
} from '../../db/seed';
import { formatUserError } from '../../utils/errors';
import { Modal } from '../ui/Modal';

type GuideTab = 'quick-start' | 'shortcuts' | 'storage';

const CATEGORIES: Array<ShortcutDefinition['category']> = [
  'Navigation',
  'Song Workspace',
  'General',
];

const TABS: Array<{ id: GuideTab; label: string; icon: typeof BookOpen }> = [
  { id: 'quick-start', label: 'Quick Start', icon: BookOpen },
  { id: 'shortcuts', label: 'Shortcuts & Pedals', icon: Keyboard },
  { id: 'storage', label: 'Storage & Privacy', icon: ShieldCheck },
];

export function ShortcutsModal() {
  const navigate = useNavigate();
  const { shortcutsOpen, closeShortcuts } = useOverlay();
  const definitions = useMemo(() => getShortcutDefinitions(), []);
  const demoSummary = useDemoContentSummary(shortcutsOpen);

  const [activeTab, setActiveTab] = useState<GuideTab>('quick-start');
  const [demoBusy, setDemoBusy] = useState<'clear' | 'restore' | null>(null);
  const [confirmSyncedClear, setConfirmSyncedClear] = useState(false);
  const [demoNotice, setDemoNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(
    null,
  );

  if (!shortcutsOpen) return null;

  const executeClearDemo = async () => {
    setDemoBusy('clear');
    setDemoNotice(null);
    setConfirmSyncedClear(false);
    try {
      const res = await clearDemoContent();
      const totalCleared =
        res.hardDeletedSongs +
        res.hardDeletedFolders +
        res.hardDeletedSetlists +
        res.tombstonedSongs +
        res.tombstonedFolders +
        res.tombstonedSetlists;

      if (totalCleared === 0) {
        setDemoNotice({ kind: 'success', text: 'No demo items left to clear.' });
      } else if (res.hadSyncedItems) {
        setDemoNotice({
          kind: 'success',
          text: 'Cleared demo content and queued cloud-sync removal tombstones.',
        });
      } else {
        setDemoNotice({
          kind: 'success',
          text: 'Cleared demo songs, folder, setlist, and demo media cleanly (Bin untouched).',
        });
      }
    } catch (err) {
      setDemoNotice({
        kind: 'error',
        text: formatUserError(err, 'Could not clear demo content.'),
      });
    } finally {
      setDemoBusy(null);
    }
  };

  const handleClearDemoClick = async () => {
    if (demoBusy) return;
    const synced = await hasSyncedDemoContent();
    if (synced && !confirmSyncedClear) {
      setConfirmSyncedClear(true);
      return;
    }
    await executeClearDemo();
  };

  const handleRestoreDemo = async () => {
    if (demoBusy) return;
    setDemoBusy('restore');
    setDemoNotice(null);
    setConfirmSyncedClear(false);
    try {
      const res = await restoreDemoContent();
      setDemoNotice({
        kind: 'success',
        text:
          res.offlineMediaPending > 0
            ? 'Restored Demo Repertoire. Demo media will download automatically on your next online visit.'
            : 'Restored Demo Repertoire (2 demo songs, folder, setlist, and media).',
      });
    } catch (err) {
      setDemoNotice({
        kind: 'error',
        text: formatUserError(err, 'Could not restore demo songs.'),
      });
    } finally {
      setDemoBusy(null);
    }
  };

  return (
    <Modal
      open={shortcutsOpen}
      onClose={closeShortcuts}
      title="Guide & Keyboard Shortcuts"
      size="lg"
      mobileSheet
      modalId="shortcuts-modal"
      testId="shortcuts-modal"
      footer={
        <p className="text-[11px] text-ink-secondary">
          {activeTab === 'shortcuts'
            ? 'Single-key shortcuts pause automatically while typing in inputs, notes, or sliders. Esc never stops the Metronome.'
            : activeTab === 'storage'
              ? 'Whipleash runs 100% client-side with zero telemetry, zero ads, and optional BYOC cloud sync.'
              : 'Press ? anytime on desktop, or open Tools → Guide & Shortcuts on mobile.'}
        </p>
      }
    >
      <div className="space-y-4">
        {/* 3-Tab Switcher */}
        <div
          role="tablist"
          aria-label="Guide sections"
          data-testid="guide-tablist"
          className="grid grid-cols-3 gap-1 rounded-lg border border-border-subtle bg-canvas p-1"
        >
          {TABS.map(({ id, label, icon: Icon }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`guide-tab-${id}`}
                onClick={() => setActiveTab(id)}
                className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium transition-colors md:min-h-[34px] ${
                  active
                    ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                    : 'text-ink-secondary hover:bg-surface-2 hover:text-ink-primary'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate">{label}</span>
              </button>
            );
          })}
        </div>

        {/* Tab 1: Quick Start + Demo Pack Controls */}
        {activeTab === 'quick-start' && (
          <div data-testid="guide-panel-quick-start" className="space-y-4">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="rounded-lg border border-border-subtle bg-canvas p-3">
                <h3 className="text-xs font-semibold text-ink-primary">
                  1. Build Modular Songs
                </h3>
                <p className="mt-1 text-[11.5px] leading-relaxed text-ink-secondary">
                  Stack Lyrics (ChordPro), Chords, ASCII Tab, Interactive Scores (`.gp`/`.mxl`),
                  PDFs, Audio tracks with Saved A–B Loops, YouTube references, and Notes. New
                  elements insert at the top and auto-focus.
                </p>
              </div>
              <div className="rounded-lg border border-border-subtle bg-canvas p-3">
                <h3 className="text-xs font-semibold text-ink-primary">
                  2. Pop-Out &amp; Dual Split
                </h3>
                <p className="mt-1 text-[11.5px] leading-relaxed text-ink-secondary">
                  Press <kbd className="font-mono text-accent">P</kbd> or tap{' '}
                  <strong className="text-ink-primary">Pop Out</strong> on any element to pin it to
                  the resizable Side Reader, compare two charts side-by-side in Dual Split, or swap
                  panes without interrupting playback.
                </p>
              </div>
              <div className="rounded-lg border border-border-subtle bg-canvas p-3">
                <h3 className="text-xs font-semibold text-ink-primary">
                  3. Setlists, Stage Mode &amp; Print
                </h3>
                <p className="mt-1 text-[11.5px] leading-relaxed text-ink-secondary">
                  Assemble gig setlists with live tuning-change alerts, tap{' '}
                  <kbd className="font-mono text-accent">G</kbd> for distraction-free Stage Mode
                  with Screen Wake Lock and foot-pedal paging, or print crisp B&amp;W Gig Sheets.
                </p>
              </div>
              <div className="rounded-lg border border-border-subtle bg-canvas p-3">
                <h3 className="text-xs font-semibold text-ink-primary">
                  4. Share &amp; Back Up Anytime
                </h3>
                <p className="mt-1 text-[11.5px] leading-relaxed text-ink-secondary">
                  Export individual songs, folders, or setlists as portable{' '}
                  <code className="text-ink-primary">.whipleash.zip</code> bundles, drag-and-drop to
                  import, or sync to your own Dropbox / Google Drive.
                </p>
              </div>
            </div>

            {/* Demo Repertoire Management */}
            <div
              data-testid="guide-demo-controls"
              className="rounded-xl border border-border-subtle bg-canvas p-3.5"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="text-xs font-semibold text-ink-primary">Demo Repertoire</h3>
                  <p className="mt-0.5 text-[11.5px] text-ink-secondary">
                    {demoSummary?.hasDemoContent
                      ? `${demoSummary.demoSongCount} demo ${demoSummary.demoSongCount === 1 ? 'song' : 'songs'} currently in your library. Clearing removes demo items without touching your own songs or Bin.`
                      : 'Demo songs have been cleared. You can restore the sample repertoire anytime.'}
                  </p>
                </div>
                {demoSummary?.hasAllDemoSongs && (
                  <button
                    type="button"
                    onClick={() => {
                      closeShortcuts();
                      navigate(`/songs/${DEMO_SONG_MIDNIGHT_ID}`);
                    }}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-2.5 py-1 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover md:min-h-[30px]"
                  >
                    <Music2 className="h-3.5 w-3.5 text-accent" />
                    <span>Open Demo Song</span>
                  </button>
                )}
              </div>

              {confirmSyncedClear && (
                <div
                  role="alert"
                  className="mt-3 flex flex-col gap-2 rounded-lg border border-accent-border bg-accent-soft p-2.5 text-xs text-ink-primary sm:flex-row sm:items-center sm:justify-between"
                >
                  <span className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                    <span>
                      These demo items were previously synced to your cloud. Clearing will also
                      remove them from synced devices on your next sync.
                    </span>
                  </span>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setConfirmSyncedClear(false)}
                      className="min-h-[44px] rounded-md bg-surface-2 px-2.5 py-1 text-xs font-medium text-ink-secondary md:min-h-[30px]"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      data-testid="guide-confirm-clear-demo-btn"
                      onClick={() => void executeClearDemo()}
                      className="min-h-[44px] rounded-md bg-rose-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-rose-500 md:min-h-[30px]"
                    >
                      Confirm Clear
                    </button>
                  </div>
                </div>
              )}

              <div className="mt-3 flex flex-wrap items-center gap-2">
                {demoSummary?.hasDemoContent && (
                  <button
                    type="button"
                    data-testid="guide-clear-demo-btn"
                    disabled={demoBusy !== null}
                    onClick={() => void handleClearDemoClick()}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover hover:text-danger disabled:opacity-50 md:min-h-[34px]"
                  >
                    {demoBusy === 'clear' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" />
                    )}
                    <span>Clear Demo Content</span>
                  </button>
                )}

                {(!demoSummary || !demoSummary.hasAllDemoSongs) && (
                  <button
                    type="button"
                    data-testid="guide-restore-demo-btn"
                    disabled={demoBusy !== null}
                    onClick={() => void handleRestoreDemo()}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-accent-soft px-3 py-1.5 text-xs font-semibold text-accent ring-1 ring-accent-border transition-colors hover:opacity-90 disabled:opacity-50 md:min-h-[34px]"
                  >
                    {demoBusy === 'restore' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RotateCcw className="h-3.5 w-3.5" />
                    )}
                    <span>Restore Demo Songs</span>
                  </button>
                )}
              </div>

              {demoNotice && (
                <p
                  role={demoNotice.kind === 'error' ? 'alert' : 'status'}
                  className={`mt-2.5 text-xs ${
                    demoNotice.kind === 'error' ? 'text-danger' : 'text-success'
                  }`}
                >
                  {demoNotice.text}
                </p>
              )}
            </div>
          </div>
        )}

        {/* Tab 2: Keyboard Shortcuts & Bluetooth Foot Pedals */}
        {activeTab === 'shortcuts' && (
          <div data-testid="guide-panel-shortcuts" className="space-y-4">
            {/* Bluetooth Foot Pedals (Stage Mode) */}
            <div className="rounded-xl border border-accent-border bg-accent-soft p-3.5">
              <div className="flex items-center gap-2">
                <Footprints className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                <h3 className="text-xs font-semibold text-ink-primary">
                  Bluetooth Foot Pedals (Stage Mode)
                </h3>
              </div>
              <p className="mt-1.5 text-[11.5px] leading-relaxed text-ink-secondary">
                Enter Stage Mode (<kbd className="font-mono text-accent">G</kbd>) to enable
                hands-free pedal input across all 3 standard hardware profiles (AirTurn, PageFlip,
                Donner, etc.):
              </p>
              <div className="mt-2.5 grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                <div className="rounded-lg border border-border-subtle bg-surface-1 px-3 py-2">
                  <p className="font-medium text-ink-primary">Supported Key Profiles</p>
                  <p className="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-ink-secondary">
                    <kbd className="rounded border border-border-strong bg-surface-2 px-1.5 py-0.5 font-mono text-accent">
                      PgUp / PgDn
                    </kbd>
                    <kbd className="rounded border border-border-strong bg-surface-2 px-1.5 py-0.5 font-mono text-accent">
                      ← / →
                    </kbd>
                    <kbd className="rounded border border-border-strong bg-surface-2 px-1.5 py-0.5 font-mono text-accent">
                      ↑ / ↓
                    </kbd>
                  </p>
                </div>
                <div className="rounded-lg border border-border-subtle bg-surface-1 px-3 py-2">
                  <p className="font-medium text-ink-primary">Stage HUD Pedal Modes</p>
                  <p className="mt-1 text-[11px] leading-snug text-ink-secondary">
                    Switch between <strong className="text-ink-primary">Scroll Page</strong> (~82%
                    viewport jump on active/popped-out pane) and{' '}
                    <strong className="text-ink-primary">Prev / Next Song</strong> in the Stage HUD.
                  </p>
                </div>
              </div>
            </div>

            {CATEGORIES.map((category) => {
              const items = definitions.filter((s) => s.category === category);
              return (
                <div key={category}>
                  <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                    {category}
                  </h3>
                  <div className="divide-y divide-border-subtle rounded-lg border border-border-subtle bg-canvas">
                    {items.map((item) => (
                      <div
                        key={item.id}
                        className="flex items-start justify-between gap-3 px-3 py-2.5"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-medium text-ink-primary">{item.label}</p>
                          <p className="mt-0.5 text-[11px] leading-snug text-ink-secondary">
                            {item.description}
                          </p>
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                          {item.keys.map((keyLabel) => (
                            <kbd
                              key={keyLabel}
                              className="rounded border border-border-strong bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] font-medium text-accent"
                            >
                              {keyLabel}
                            </kbd>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Tab 3: Storage & Privacy (incl. iOS 7-day Safari eviction tip) */}
        {activeTab === 'storage' && (
          <div data-testid="guide-panel-storage" className="space-y-3.5">
            <div className="rounded-xl border border-border-subtle bg-canvas p-3.5">
              <div className="flex items-center gap-2">
                <HardDrive className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
                <h3 className="text-xs font-semibold text-ink-primary">
                  Local-First, Zero-Server Architecture
                </h3>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-ink-secondary">
                Whipleash stores your entire songbook, PDFs, scores, and audio locally on this
                device inside your browser&apos;s IndexedDB database. There are no Whipleash backend
                servers, no accounts, and no analytics trackers.
              </p>
              <p className="mt-2 text-xs leading-relaxed text-ink-secondary">
                Optional cloud sync connects your browser directly to your personal{' '}
                <strong className="text-ink-primary">Dropbox</strong> (App Folder{' '}
                <code className="text-ink-primary">/Apps/Whipleash/</code>) or{' '}
                <strong className="text-ink-primary">Google Drive</strong> (restricted{' '}
                <code className="text-ink-primary">drive.file</code> scope).
              </p>
            </div>

            {/* Honest iOS / iPadOS Safari 7-Day Tab Eviction Tip */}
            <div
              data-testid="guide-ios-eviction-tip"
              className="rounded-xl border border-accent-border bg-accent-soft p-3.5"
            >
              <div className="flex items-center gap-2">
                <Smartphone className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                <h3 className="text-xs font-semibold text-ink-primary">
                  iPhone &amp; iPad Safari Tip (7-Day Storage Limit)
                </h3>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-ink-secondary">
                Safari on iOS and iPadOS may automatically evict local data for regular browser tabs
                that haven&apos;t been opened for <strong className="text-ink-primary">7 days</strong>.
                To keep your offline songbook durable on iOS/iPadOS, tap{' '}
                <strong className="text-ink-primary">Share → Add to Home Screen</strong> and open
                Whipleash from the Home Screen icon — and pair with Dropbox/Google Drive sync or
                periodic <code className="text-ink-primary">.zip</code> backups.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Link
                to="/settings"
                onClick={closeShortcuts}
                className="inline-flex min-h-[44px] items-center rounded-md bg-accent-bg px-3.5 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover md:min-h-[34px]"
              >
                Open Settings &amp; Sync
              </Link>
              <Link
                to="/privacy"
                onClick={closeShortcuts}
                className="inline-flex min-h-[44px] items-center rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover md:min-h-[34px]"
              >
                Privacy Policy
              </Link>
              <Link
                to="/terms"
                onClick={closeShortcuts}
                className="inline-flex min-h-[44px] items-center rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover md:min-h-[34px]"
              >
                Terms of Use
              </Link>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
