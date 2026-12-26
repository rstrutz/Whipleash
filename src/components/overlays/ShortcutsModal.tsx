import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  BookOpen,
  Footprints,
  HardDrive,
  Keyboard,
  Loader2,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { getShortcutDefinitions, type ShortcutDefinition } from '../../config/shortcuts';
import { useOverlay } from '../../context/OverlayContext';
import { DEMO_SONG_WAYFARING_ID } from '../../db/demoPack';
import { useDemoContentSummary } from '../../db/hooks';
import {
  clearDemoContent,
  hasSyncedDemoContent,
  restoreDemoContent,
} from '../../db/seed';
import { formatUserError } from '../../utils/errors';
import { BrowserClipperCard } from '../intake/BrowserClipperCard';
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
        setDemoNotice({ kind: 'success', text: 'No sample songs left to clear.' });
      } else if (res.hadSyncedItems) {
        setDemoNotice({
          kind: 'success',
          text: 'Cleared sample songs. They will also be removed on your other synced devices.',
        });
      } else {
        setDemoNotice({
          kind: 'success',
          text: 'Cleared sample songs, folder, setlist, and sample media (Bin untouched).',
        });
      }
    } catch (err) {
      setDemoNotice({
        kind: 'error',
        text: formatUserError(err, 'Could not clear sample songs.'),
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
            ? 'Restored Sample Songs. Sample media will download automatically on your next online visit.'
            : 'Restored Sample Songs (2 songs, folder, setlist, and media).',
      });
    } catch (err) {
      setDemoNotice({
        kind: 'error',
        text: formatUserError(err, 'Could not restore sample songs.'),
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
              ? 'Your songbook stays on this device unless you connect your own cloud storage.'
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
                className={`inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium transition-colors md:min-h-[32px] ${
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

        {/* Tab 1: Quick Start + Sample Songs Controls */}
        {activeTab === 'quick-start' && (
          <div data-testid="guide-panel-quick-start" className="space-y-4">
            <div className="divide-y divide-border-subtle rounded-lg border border-border-subtle bg-canvas">
              <div className="px-3.5 py-2.5">
                <h3 className="text-xs font-semibold text-ink-primary">
                  1. Build Modular Songs &amp; Import Faster
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
                  Stack ChordPro Lyrics, Chord Charts, ASCII Tab, Interactive Scores (
                  <code className="text-ink-primary">.gp</code>,{' '}
                  <code className="text-ink-primary">.ptb</code>,{' '}
                  <code className="text-ink-primary">.mxl</code>), PDFs, Backing Tracks with
                  waveform scrubbing and Saved A-B Loops, Voice Memos, YouTube links, and Notes.
                  Drop files onto any folder or song to group them automatically, start from{' '}
                  <strong className="text-ink-primary">+ → Search song info template</strong> to
                  fill song details, cover art, optional starter lyrics, and a dismissable bottom
                  tab lookup bar, or open{' '}
                  <strong className="text-ink-primary">+ → Add multiple / Import files</strong> to
                  paste song lists, import <code className="text-ink-primary">.csv</code> /{' '}
                  <code className="text-ink-primary">.m3u</code> playlists, or scan a desktop
                  folder.
                </p>
              </div>
              <div className="px-3.5 py-2.5">
                <h3 className="text-xs font-semibold text-ink-primary">
                  2. Tag Instruments, Resize &amp; Read Side-by-Side
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
                  Tag elements by instrument role to filter a song down to your part (with{' '}
                  <strong className="text-ink-primary">Hide untagged</strong> and automatic
                  carryover between songs), color-code and drag folders into your order, and drag
                  the bottom edge of tall cards to resize them (double-click to reset). Press{' '}
                  <kbd className="font-mono text-accent">P</kbd> for the Side Reader, compare two
                  elements or two tracks from the same score in 50/50 Dual Split, expand straight to
                  Fullscreen on desktop, and run calibrated Auto-Scroll.
                </p>
              </div>
              <div className="px-3.5 py-2.5">
                <h3 className="text-xs font-semibold text-ink-primary">
                  3. Practice Tools: Tuner, Metronome &amp; Audio to Tab
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
                  Open the <strong className="text-ink-primary">Tools</strong> menu (or press{' '}
                  <kbd className="font-mono text-accent">T</kbd>) for the Chromatic Tuner,
                  standalone Metronome, and <strong className="text-ink-primary">Audio to Tab</strong>.
                  On desktop Audio cards, open <strong className="text-ink-primary">Mix stems</strong>{' '}
                  to split a backing track into 6 practice stems (Vocals, Guitar, Bass, Piano,
                  Drums, Other) with mute, solo, and level controls that keep playing through Stage
                  Mode. In <strong className="text-ink-primary">Audio to Tab</strong>, transcribe 6-
                  or 7-string guitar, 4- or 5-string bass, ukulele, piano, drums, or vocals across
                  standard and odd meters from audio files or{' '}
                  <strong className="text-ink-primary">Record riff</strong> (with multi-instrument
                  full-mix isolation and optional <strong className="text-ink-primary">High detail</strong>{' '}
                  on capable desktops), revisit work in <strong className="text-ink-primary">Recent</strong>,
                  print sheets, and save interactive scores, text tabs, or chord charts into any
                  song from <strong className="text-ink-primary">Tools</strong>, any Audio card, or{' '}
                  <code className="text-ink-primary">/audio-to-tab</code>.
                </p>
              </div>
              <div className="px-3.5 py-2.5">
                <h3 className="text-xs font-semibold text-ink-primary">
                  4. Setlists, Stage Mode &amp; Print
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
                  Build setlists with wall-clock stage times and{' '}
                  <strong className="text-ink-primary">Group by tuning</strong>, tap{' '}
                  <kbd className="font-mono text-accent">G</kbd> for Stage Mode with
                  keep-screen-awake and foot-pedal paging, or print Stage Floor and Compact Band
                  sheets.
                </p>
              </div>
              <div className="px-3.5 py-2.5">
                <h3 className="text-xs font-semibold text-ink-primary">
                  5. Share, Cloud Sync &amp; Backups
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
                  Share songs, folders, or setlists as portable{' '}
                  <code className="text-ink-primary">.whipleash.zip</code> bundles or customized
                  plain text, sync with Dropbox, Google Drive, OneDrive, or self-hosted WebDAV / S3
                  storage, mark individual songs as{' '}
                  <strong className="text-ink-primary">Local only</strong> to keep them off the
                  cloud, auto-import new files from{' '}
                  <code className="text-ink-primary">/Inbox/</code>, or export full{' '}
                  <code className="text-ink-primary">.zip</code> backups anytime.
                </p>
              </div>
            </div>

            {/* Quiet Desktop-Only Browser Clipper (>= 768px) */}
            <BrowserClipperCard compact />

            {/* Sample Songs Management */}
            <div
              data-testid="guide-demo-controls"
              className="rounded-lg border border-border-subtle bg-canvas p-3.5"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="text-xs font-semibold text-ink-primary">Sample Songs</h3>
                  <p className="mt-0.5 text-xs text-ink-secondary">
                    {demoSummary?.hasDemoContent
                      ? `${demoSummary.demoSongCount} sample ${demoSummary.demoSongCount === 1 ? 'song' : 'songs'} currently in your library. Clearing removes sample items without touching your own songs or Bin.`
                      : 'Sample songs have been cleared. You can restore them anytime.'}
                  </p>
                </div>
                {demoSummary?.hasAllDemoSongs && (
                  <button
                    type="button"
                    onClick={() => {
                      closeShortcuts();
                      navigate(`/songs/${DEMO_SONG_WAYFARING_ID}`);
                    }}
                    className="inline-flex min-h-[44px] items-center rounded-md bg-surface-2 px-2.5 py-1 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover md:min-h-[32px]"
                  >
                    Open Sample Song
                  </button>
                )}
              </div>

              {confirmSyncedClear && (
                <div
                  role="alert"
                  className="mt-3 flex flex-col gap-2 rounded-lg border border-border-strong bg-surface-1 p-2.5 text-xs text-ink-primary sm:flex-row sm:items-center sm:justify-between"
                >
                  <span className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                    <span>
                      These sample items were previously synced to your cloud. Clearing will also
                      remove them from synced devices on your next sync.
                    </span>
                  </span>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setConfirmSyncedClear(false)}
                      className="min-h-[44px] rounded-md bg-surface-2 px-2.5 py-1 text-xs font-medium text-ink-secondary md:min-h-[32px]"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      data-testid="guide-confirm-clear-demo-btn"
                      onClick={() => void executeClearDemo()}
                      className="min-h-[44px] rounded-md bg-danger-bg px-2.5 py-1 text-xs font-semibold text-danger-fg hover:bg-danger-bg-hover md:min-h-[32px]"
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
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover hover:text-danger disabled:opacity-50 md:min-h-[32px]"
                  >
                    {demoBusy === 'clear' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>Clear Sample Songs</span>
                  </button>
                )}

                {(!demoSummary || !demoSummary.hasAllDemoSongs) && (
                  <button
                    type="button"
                    data-testid="guide-restore-demo-btn"
                    disabled={demoBusy !== null}
                    onClick={() => void handleRestoreDemo()}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-strong transition-colors hover:bg-surface-hover disabled:opacity-50 md:min-h-[32px]"
                  >
                    {demoBusy === 'restore' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>Restore Sample Songs</span>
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
            <div className="rounded-lg border border-border-subtle bg-canvas p-3.5">
              <div className="flex items-center gap-2">
                <Footprints className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                <h3 className="text-xs font-semibold text-ink-primary">
                  Bluetooth Foot Pedals (Stage Mode)
                </h3>
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-ink-secondary">
                Enter Stage Mode (<kbd className="font-mono text-accent">G</kbd>) to enable
                hands-free pedal input across standard AirTurn, PageFlip, and Donner pedals:
              </p>
              <div className="mt-2.5 grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                <div className="rounded-md border border-border-subtle bg-surface-1 px-3 py-2">
                  <p className="font-medium text-ink-primary">Supported Key Profiles</p>
                  <p className="mt-1 flex flex-wrap items-center gap-1 text-[11px] text-ink-secondary">
                    <kbd className="rounded-md border border-border-strong bg-surface-2 px-1.5 py-0.5 font-mono text-accent">
                      PgUp / PgDn
                    </kbd>
                    <kbd className="rounded-md border border-border-strong bg-surface-2 px-1.5 py-0.5 font-mono text-accent">
                      ← / →
                    </kbd>
                    <kbd className="rounded-md border border-border-strong bg-surface-2 px-1.5 py-0.5 font-mono text-accent">
                      ↑ / ↓
                    </kbd>
                  </p>
                </div>
                <div className="rounded-md border border-border-subtle bg-surface-1 px-3 py-2">
                  <p className="font-medium text-ink-primary">Stage HUD Pedal Modes</p>
                  <p className="mt-1 text-[11px] leading-snug text-ink-secondary">
                    Switch between <strong className="text-ink-primary">Page</strong> (one page at
                    a time on the active chart) and{' '}
                    <strong className="text-ink-primary">Song</strong> (previous or next song) in
                    the Stage HUD.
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
                              className="rounded-md border border-border-strong bg-surface-2 px-1.5 py-0.5 font-mono text-[11px] font-medium text-accent"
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
            <div className="divide-y divide-border-subtle rounded-lg border border-border-subtle bg-canvas">
              <div className="p-3.5">
                <div className="flex items-center gap-2">
                  <HardDrive className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
                  <h3 className="text-xs font-semibold text-ink-primary">
                    Local Storage &amp; Cloud Sync
                  </h3>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-ink-secondary">
                  Whipleash stores your songbook, PDFs, scores, and audio directly on this device in
                  browser storage. There are no Whipleash accounts or cloud servers.
                </p>
                <p className="mt-2 text-xs leading-relaxed text-ink-secondary">
                  Optional cloud sync connects directly to your personal{' '}
                  <strong className="text-ink-primary">Dropbox</strong> (
                  <code className="text-ink-primary">/Apps/Whipleash/</code>),{' '}
                  <strong className="text-ink-primary">Google Drive</strong> (
                  <code className="text-ink-primary">/Whipleash/</code>),{' '}
                  <strong className="text-ink-primary">OneDrive</strong> (
                  <code className="text-ink-primary">/Apps/Whipleash/</code>), or your own{' '}
                  <strong className="text-ink-primary">WebDAV</strong> /{' '}
                  <strong className="text-ink-primary">S3</strong> storage. Individual songs can
                  also be set to <strong className="text-ink-primary">Local only</strong> to stay
                  off the cloud on this device. Dropbox, OneDrive, and WebDAV can also auto-import
                  files dropped into <code className="text-ink-primary">/Inbox/</code>. Downloaded{' '}
                  <strong className="text-ink-primary">Transcription tools</strong> and desktop{' '}
                  <strong className="text-ink-primary">Practice stems</strong> stay strictly on this
                  device (never synced or exported) and can be cleared anytime under{' '}
                  <strong className="text-ink-primary">Settings → Device Storage</strong>. Optional
                  online Song Info Template Search and Auto-Fill run only when you search or tap
                  them and send only the song title and artist you enter.
                </p>
              </div>

              {/* iPhone & iPad Safari 7-Day Storage Note */}
              <div data-testid="guide-ios-eviction-tip" className="p-3.5">
                <div className="flex items-center gap-2">
                  <Smartphone className="h-4 w-4 shrink-0 text-ink-secondary" aria-hidden="true" />
                  <h3 className="text-xs font-semibold text-ink-primary">
                    iPhone &amp; iPad Safari (7-Day Limit)
                  </h3>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-ink-secondary">
                  Safari on iOS and iPadOS may clear local data for regular browser tabs unused for{' '}
                  <strong className="text-ink-primary">7 days</strong>. Tap{' '}
                  <strong className="text-ink-primary">Share → Add to Home Screen</strong> and open
                  Whipleash from your Home Screen, and pair with Cloud Sync or periodic{' '}
                  <code className="text-ink-primary">.zip</code> backups.
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Link
                to="/settings"
                onClick={closeShortcuts}
                className="inline-flex min-h-[44px] items-center rounded-md bg-accent-bg px-3.5 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover md:min-h-[32px]"
              >
                Open Settings &amp; Sync
              </Link>
              <Link
                to="/privacy"
                onClick={closeShortcuts}
                className="inline-flex min-h-[44px] items-center rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover md:min-h-[32px]"
              >
                Privacy Policy
              </Link>
              <Link
                to="/terms"
                onClick={closeShortcuts}
                className="inline-flex min-h-[44px] items-center rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover md:min-h-[32px]"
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
