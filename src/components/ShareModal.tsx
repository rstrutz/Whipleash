import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  Archive,
  Check,
  Copy,
  File as FileIcon,
  Loader2,
  Share2,
} from 'lucide-react';
import { db } from '../db';
import { formatFileSize } from '../db/media';
import { isMediaBlock, type MediaSongBlock, type Song } from '../db/schema';
import { useMusicPrefs } from '../context/MusicPrefsContext';
import { useSongTranspose } from '../context/SongTransposeContext';
import { useIsDesktop } from '../hooks/useMediaQuery';
import {
  copyTextToClipboard,
  formatSetlistPlainText,
  formatSongPlainTextBasic,
  sharePlainText,
} from '../sync/plainTextShare';
import { shareRawMediaFile, triggerBlobDownload } from '../sync/rawShare';
import {
  buildShareBundleFileName,
  buildShareBundleZip,
  exportShareBundleToFileHandle,
  preflightShareBundle,
  type BuiltShareBundle,
  type ShareBundleTarget,
  type SharePreflightResult,
} from '../sync/shareBundle';
import {
  isStreamingSaveSupported,
  requestStreamingSaveFileHandle,
} from '../sync/streamingZip';
import { formatUserError } from '../utils/errors';
import {
  readSetlistExportConfig,
  readSetlistExportOverrides,
} from '../utils/setlistExportPrefs';
import { SetlistPlainTextDesignerModal } from './setlists/SetlistPlainTextDesignerModal';
import { Modal } from './ui/Modal';

interface ShareModalProps {
  open: boolean;
  target: ShareBundleTarget;
  onClose: () => void;
}

function ShareModalContent({
  target,
  onClose,
}: {
  target: ShareBundleTarget;
  onClose: () => void;
}) {
  const isDesktop = useIsDesktop();
  const isMobile = !isDesktop;
  const canStreamToDisk = isStreamingSaveSupported(isDesktop);
  const { chordNotation } = useMusicPrefs();
  const { semitones, capoFret } = useSongTranspose();

  const [skipAudio, setSkipAudio] = useState(false);
  const [autoSkipApplied, setAutoSkipApplied] = useState(false);
  const [preflight, setPreflight] = useState<SharePreflightResult | null>(null);
  const [preflightError, setPreflightError] = useState<string | null>(null);

  const [building, setBuilding] = useState(false);
  const [builtBundle, setBuiltBundle] = useState<BuiltShareBundle | null>(null);
  const [bundleNotice, setBundleNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(
    null,
  );

  const [rawShareBusyId, setRawShareBusyId] = useState<string | null>(null);
  const [rawShareError, setRawShareError] = useState<string | null>(null);

  const [textCopied, setTextCopied] = useState(false);
  const [textNotice, setTextNotice] = useState<string | null>(null);
  const [designerOpen, setDesignerOpen] = useState(false);

  const songShareData = useLiveQuery(async () => {
    if (target.kind !== 'song') return null;
    const song = await db.songs.get(target.songId);
    if (!song || song.deletedAt !== null || song.purgedAt != null) return null;

    const mediaBlocks = song.blocks.filter(isMediaBlock);
    const cachedKeys = new Set(
      (await db.mediaBlobs.toCollection().primaryKeys()) as string[],
    );
    const metas = await db.mediaMeta.bulkGet(mediaBlocks.map((b) => b.mediaId));
    const metaById = new Map<string, { syncStatus: string; size: number }>();
    for (const m of metas) {
      if (m) metaById.set(m.mediaId, { syncStatus: m.syncStatus, size: m.size });
    }

    return { song, mediaBlocks, cachedKeys, metaById };
  }, [target]);

  const setlistShareData = useLiveQuery(async () => {
    if (target.kind !== 'setlist') return null;
    const [setlist, songs] = await Promise.all([
      db.setlists.get(target.setlistId),
      db.songs.toArray(),
    ]);
    if (!setlist || setlist.deletedAt !== null) return null;
    const songMap = new Map<string, Song>();
    for (const s of songs) {
      // Include binned (soft-deleted, non-purged) songs so Deleted Songs export shows latest song.title
      if (s.purgedAt == null) songMap.set(s.id, s);
    }
    return { setlist, songMap };
  }, [target]);

  useEffect(() => {
    let active = true;
    setPreflightError(null);
    setBuiltBundle(null);

    void preflightShareBundle(target, { skipAudio, isMobile, canStreamToDisk })
      .then((res) => {
        if (!active) return;
        setPreflight(res);
        if (res.recommendSkipAudio && !autoSkipApplied && !skipAudio) {
          setAutoSkipApplied(true);
          setSkipAudio(true);
        }
      })
      .catch((err) => {
        if (!active) return;
        setPreflightError(formatUserError(err, 'Unable to inspect share target.'));
      });

    return () => {
      active = false;
    };
  }, [target, skipAudio, isMobile, canStreamToDisk, autoSkipApplied]);

  const handleStreamSaveBundle = () => {
    if (building || !preflight) return;
    const suggestedName = buildShareBundleFileName(preflight.title);
    // CRITICAL: Request save file handle synchronously on click gesture BEFORE any await
    const fileHandlePromise = requestStreamingSaveFileHandle(suggestedName, isDesktop);
    if (!fileHandlePromise) {
      void handleBuildBundle();
      return;
    }

    setBuilding(true);
    setBundleNotice(null);
    void exportShareBundleToFileHandle(target, { skipAudio, fileHandlePromise })
      .then((res) => {
        if (res.cancelled) return;
        setBundleNotice({
          kind: 'success',
          text: `Saved ${res.fileName} (${formatFileSize(res.totalBytes)}).`,
        });
      })
      .catch((err) => {
        setBundleNotice({
          kind: 'error',
          text: formatUserError(err, 'Failed to save share bundle.'),
        });
      })
      .finally(() => {
        setBuilding(false);
      });
  };

  const handleBuildBundle = async () => {
    if (building) return;
    setBuilding(true);
    setBundleNotice(null);
    try {
      const built = await buildShareBundleZip(target, { skipAudio });
      setBuiltBundle(built);
    } catch (err) {
      setBundleNotice({
        kind: 'error',
        text: formatUserError(err, 'Failed to build share bundle.'),
      });
    } finally {
      setBuilding(false);
    }
  };

  const handleShareOrSaveBuiltBundle = async () => {
    if (!builtBundle) return;
    setBundleNotice(null);
    const file = new File([builtBundle.blob], builtBundle.fileName, {
      type: 'application/zip',
    });

    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.share === 'function' &&
      typeof navigator.canShare === 'function' &&
      navigator.canShare({ files: [file] })
    ) {
      try {
        await navigator.share({
          files: [file],
          title: builtBundle.manifest.title,
        });
        setBundleNotice({ kind: 'success', text: `Shared ${builtBundle.fileName}.` });
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
      }
    }

    triggerBlobDownload(builtBundle.blob, builtBundle.fileName);
    setBundleNotice({
      kind: 'success',
      text: `Downloaded ${builtBundle.fileName} (${formatFileSize(builtBundle.totalBytes)}).`,
    });
  };

  const handleShareRawBlock = async (block: MediaSongBlock) => {
    if (rawShareBusyId) return;
    setRawShareBusyId(block.id);
    setRawShareError(null);
    try {
      await shareRawMediaFile(block.mediaId, block.fileName || block.title);
    } catch (err) {
      setRawShareError(formatUserError(err, 'Failed to share file.'));
    } finally {
      setRawShareBusyId(null);
    }
  };

  const getPlainText = (): { title: string; text: string } | null => {
    if (target.kind === 'song' && songShareData?.song) {
      return {
        title: songShareData.song.title,
        text: formatSongPlainTextBasic(songShareData.song, {
          semitones,
          capoFret,
          notation: chordNotation,
        }),
      };
    }
    if (target.kind === 'setlist' && setlistShareData) {
      return {
        title: setlistShareData.setlist.name,
        text: formatSetlistPlainText(
          setlistShareData.setlist,
          setlistShareData.songMap,
          {
            config: readSetlistExportConfig(),
            itemOverrides: readSetlistExportOverrides(setlistShareData.setlist.id),
            notation: chordNotation,
          },
        ),
      };
    }
    return null;
  };

  const handleCopyPlainText = async () => {
    const payload = getPlainText();
    if (!payload) return;
    setTextNotice(null);
    try {
      await copyTextToClipboard(payload.text);
      setTextCopied(true);
      window.setTimeout(() => setTextCopied(false), 1800);
    } catch (err) {
      setTextNotice(formatUserError(err, 'Could not copy text to clipboard.'));
    }
  };

  const handleSharePlainText = async () => {
    const payload = getPlainText();
    if (!payload) return;
    setTextNotice(null);
    try {
      const method = await sharePlainText(payload.title, payload.text);
      if (method === 'clipboard') {
        setTextCopied(true);
        window.setTimeout(() => setTextCopied(false), 1800);
      }
    } catch (err) {
      setTextNotice(formatUserError(err, 'Could not share plain text.'));
    }
  };

  const headingKind =
    target.kind === 'song' ? 'Share Song' : target.kind === 'folder' ? 'Share Folder' : 'Share Setlist';

  return (
    <>
      <Modal
        open
        onClose={onClose}
        title={preflight ? `${headingKind}: ${preflight.title}` : headingKind}
      size="md"
      mobileSheet
      modalId="share-modal"
      testId="share-modal"
      footer={
        <div className="flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] rounded-md px-3.5 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary md:min-h-[32px]"
          >
            Done
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        <section className="rounded-lg border border-border-subtle bg-canvas p-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Archive className="h-4 w-4 text-accent" />
              <h3 className="text-xs font-semibold text-ink-primary">
                Whipleash Bundle (.whipleash.zip)
              </h3>
            </div>
            {preflight && (
              <span className="font-mono text-[11px] text-ink-secondary tabular-nums">
                ~{formatFileSize(preflight.estimatedBytes)}
              </span>
            )}
          </div>
          <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
            Portable offline bundle for bandmates. Imports as new copies so nothing in their
            songbook is overwritten.
          </p>

          {preflightError && (
            <p role="alert" className="mt-2 text-xs text-danger">
              {preflightError}
            </p>
          )}

          {preflight && (
            <div className="mt-3 space-y-2.5">
              <div className="flex flex-wrap gap-1.5 text-[11px] text-ink-secondary tabular-nums">
                {preflight.folderCount > 0 && (
                  <span className="rounded-md bg-surface-2 px-2 py-0.5">
                    {preflight.folderCount} folder
                  </span>
                )}
                <span className="rounded-md bg-surface-2 px-2 py-0.5">
                  {preflight.songCount} {preflight.songCount === 1 ? 'song' : 'songs'}
                </span>
                {preflight.setlistCount > 0 && (
                  <span className="rounded-md bg-surface-2 px-2 py-0.5">1 setlist</span>
                )}
                <span className="rounded-md bg-surface-2 px-2 py-0.5">
                  {preflight.mediaFileCount} media{' '}
                  {preflight.mediaFileCount === 1 ? 'file' : 'files'}
                </span>
              </div>

              {preflight.hasAudioBlocks && (
                <label className="flex cursor-pointer items-start gap-2 rounded-md border border-border-subtle bg-surface-1 p-2.5 text-xs text-ink-secondary">
                  <input
                    type="checkbox"
                    data-testid="share-skip-audio-checkbox"
                    checked={skipAudio}
                    onChange={(e) => {
                      setSkipAudio(e.target.checked);
                      setBuiltBundle(null);
                    }}
                    className="mt-0.5 accent-[var(--accent-bg)]"
                  />
                  <span>
                    <strong className="font-medium text-ink-primary">Skip Audio Tracks</strong>
                    {preflight.audioBytes > 0 && (
                      <span className="ml-1 text-ink-secondary tabular-nums">
                        (saves {formatFileSize(preflight.audioBytes)})
                      </span>
                    )}
                    <span className="mt-0.5 block text-[11px] text-ink-secondary">
                      Keeps PDFs, Guitar Pro / MusicXML scores, cover art, attachments, and chords.
                    </span>
                  </span>
                </label>
              )}

              {preflight.exceedsCap && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-md border border-accent-border bg-accent-soft p-2.5 text-xs text-ink-primary"
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" />
                  <span>
                    Estimated size exceeds the {formatFileSize(preflight.capBytes)}{' '}
                    {isMobile ? 'mobile' : 'desktop'} share cap.
                    {preflight.hasAudioBlocks && !skipAudio
                      ? ' Enable “Skip Audio Tracks” to shrink the bundle.'
                      : ' Consider sharing individual songs or exporting a full backup in Settings.'}
                  </span>
                </div>
              )}

              {preflight.uncachedMediaCount > 0 && (
                <p className="text-[11px] text-accent">
                  Note: {preflight.uncachedMediaCount} cloud-only media{' '}
                  {preflight.uncachedMediaCount === 1 ? 'file is' : 'files are'} not downloaded on
                  this device and will be omitted from the bundle.
                </p>
              )}

              {preflight.omittedBinnedSongs > 0 && (
                <p className="text-[11px] text-ink-secondary">
                  {preflight.omittedBinnedSongs} deleted/binned{' '}
                  {preflight.omittedBinnedSongs === 1 ? 'song was' : 'songs were'} automatically
                  omitted from this setlist share.
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                {canStreamToDisk ? (
                  <button
                    type="button"
                    data-testid="share-stream-save-bundle-btn"
                    disabled={building}
                    onClick={handleStreamSaveBundle}
                    className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-md bg-accent-bg px-3.5 py-2 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:cursor-not-allowed disabled:opacity-45 md:min-h-[36px]"
                  >
                    {building ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>Saving Bundle…</span>
                      </>
                    ) : (
                      <>
                        <Archive className="h-3.5 w-3.5" />
                        <span>Save Bundle (.whipleash.zip)</span>
                      </>
                    )}
                  </button>
                ) : !builtBundle ? (
                  <button
                    type="button"
                    data-testid="share-build-bundle-btn"
                    disabled={building || preflight.exceedsCap}
                    onClick={() => void handleBuildBundle()}
                    className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-md bg-accent-bg px-3.5 py-2 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:cursor-not-allowed disabled:opacity-45 md:min-h-[36px]"
                  >
                    {building ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        <span>Building Bundle…</span>
                      </>
                    ) : (
                      <>
                        <Archive className="h-3.5 w-3.5" />
                        <span>Build Bundle</span>
                      </>
                    )}
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      data-testid="share-save-bundle-btn"
                      onClick={() => void handleShareOrSaveBuiltBundle()}
                      className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-md bg-success-bg px-3.5 py-2 text-xs font-semibold text-success-fg tabular-nums transition-colors hover:bg-success-bg-hover md:min-h-[36px]"
                    >
                      <Share2 className="h-3.5 w-3.5" />
                      <span>
                        Share / Save Bundle ({formatFileSize(builtBundle.totalBytes)})
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => triggerBlobDownload(builtBundle.blob, builtBundle.fileName)}
                      aria-label="Download bundle file directly"
                      className="inline-flex min-h-[44px] items-center rounded-md bg-surface-2 px-3 py-2 text-xs font-medium text-ink-primary ring-1 ring-border-subtle hover:bg-surface-hover md:min-h-[36px]"
                    >
                      Save
                    </button>
                  </>
                )}
              </div>

              {bundleNotice && (
                <p
                  role={bundleNotice.kind === 'error' ? 'alert' : 'status'}
                  className={`text-xs ${
                    bundleNotice.kind === 'error' ? 'text-danger' : 'text-success'
                  }`}
                >
                  {bundleNotice.text}
                </p>
              )}
            </div>
          )}
        </section>

        {target.kind === 'song' && songShareData && songShareData.mediaBlocks.length > 0 && (
          <section className="rounded-lg border border-border-subtle bg-canvas p-3.5">
            <div className="flex items-center gap-2">
              <FileIcon className="h-4 w-4 text-accent" />
              <h3 className="text-xs font-semibold text-ink-primary">Share Raw Files</h3>
            </div>
            <p className="mt-1 text-xs text-ink-secondary">
              Send individual PDFs, audio tracks, scores, or images directly to other apps.
            </p>

            <div className="mt-2.5 divide-y divide-border-subtle rounded-md border border-border-subtle bg-surface-1">
              {songShareData.mediaBlocks.map((block) => {
                const isCached = songShareData.cachedKeys.has(block.mediaId);
                const meta = songShareData.metaById.get(block.mediaId);
                const isRemoteOnly = !isCached || meta?.syncStatus === 'remote-only';
                const isBusy = rawShareBusyId === block.id;

                return (
                  <div
                    key={block.id}
                    className="flex items-center justify-between gap-2 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-ink-primary">
                        {block.fileName || block.title}
                      </p>
                      <p className="text-[11px] text-ink-secondary tabular-nums">
                        {isRemoteOnly
                          ? 'Download from cloud first'
                          : meta?.size
                            ? formatFileSize(meta.size)
                            : block.type.toUpperCase()}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={isRemoteOnly || isBusy}
                      onClick={() => void handleShareRawBlock(block)}
                      className="inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-md bg-surface-2 px-2.5 py-1 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-45 md:min-h-[32px]"
                    >
                      {isBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Share2 className="h-3.5 w-3.5" />
                      )}
                      <span>{isRemoteOnly ? 'Download from cloud first' : 'Share File'}</span>
                    </button>
                  </div>
                );
              })}
            </div>

            {rawShareError && (
              <p role="alert" className="mt-2 text-xs text-danger">
                {rawShareError}
              </p>
            )}
          </section>
        )}

        {(target.kind === 'song' || target.kind === 'setlist') && (
          <section className="rounded-lg border border-border-subtle bg-canvas p-3.5">
            <div className="flex items-center gap-2">
              <Copy className="h-4 w-4 text-success" />
              <h3 className="text-xs font-semibold text-ink-primary">Plain Text</h3>
            </div>
            <p className="mt-1 text-xs text-ink-secondary">
              {target.kind === 'song'
                ? 'Copy or send lyrics, chords, tabs, and notes as clean plain text.'
                : 'Copy or send this setlist order as plain text for chat or email.'}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {target.kind === 'setlist' && setlistShareData && (
                <button
                  type="button"
                  data-testid="share-open-setlist-designer-btn"
                  onClick={() => setDesignerOpen(true)}
                  className="inline-flex min-h-[44px] items-center rounded-md bg-accent-soft px-3 py-1.5 text-xs font-semibold text-accent ring-1 ring-accent-border transition-colors hover:opacity-90 md:min-h-[32px]"
                >
                  Customize Plain Text
                </button>
              )}

              <button
                type="button"
                data-testid="share-copy-text-btn"
                onClick={() => void handleCopyPlainText()}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover md:min-h-[32px]"
              >
                {textCopied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-success" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    <span>{target.kind === 'setlist' ? 'Quick Copy' : 'Copy Plain Text'}</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => void handleSharePlainText()}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover md:min-h-[32px]"
              >
                <Share2 className="h-3.5 w-3.5" />
                <span>Share Text</span>
              </button>
            </div>
            {textNotice && (
              <p role="alert" className="mt-2 text-xs text-danger">
                {textNotice}
              </p>
            )}
          </section>
        )}
      </div>
      </Modal>

      {designerOpen && target.kind === 'setlist' && setlistShareData && (
        <SetlistPlainTextDesignerModal
          setlist={setlistShareData.setlist}
          songMap={setlistShareData.songMap}
          onClose={() => setDesignerOpen(false)}
        />
      )}
    </>
  );
}

export function ShareModal({ open, target, onClose }: ShareModalProps) {
  if (!open) return null;
  return <ShareModalContent target={target} onClose={onClose} />;
}
