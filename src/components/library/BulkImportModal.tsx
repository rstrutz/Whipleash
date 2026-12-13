import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import {
  ArrowLeftRight,
  FolderSearch,
  Loader2,
  Trash2,
  Upload,
} from 'lucide-react';
import { useFolders, useSongs } from '../../db/hooks';
import type { SongMetadata } from '../../db/schema';
import { useMusicPrefs } from '../../context/MusicPrefsContext';
import { useSync } from '../../context/SyncContext';
import { useIsDesktop } from '../../hooks/useMediaQuery';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { formatKeyForDisplay, type ChordNotation } from '../../music/pitch';
import { formatUserError } from '../../utils/errors';
import {
  commitFolderIntake,
  type EditableIntakeGroupInput,
} from '../../utils/intake/batchCommit';
import {
  buildBulkSongDrafts,
  commitBulkSongDrafts,
  type BulkSongDraftRow,
} from '../../utils/intake/bulkCommit';
import {
  buildIntakePlan,
  formatIntakeKindLabel,
  type IntakeSongGroup,
} from '../../utils/intake/filenameGrouping';
import {
  parseSongListText,
  swapListTitleAndArtist,
  type ParsedSongListItem,
} from '../../utils/intake/listParser';
import {
  getLinkedLocalFolderSummary,
  isLocalFolderWatchSupported,
  markLocalFolderFingerprintsSeen,
  pickAndScanLocalFolder,
  rescanLinkedLocalFolder,
  unlinkLocalFolder,
  type LocalFolderWatchSummary,
} from '../../utils/intake/localFolderWatch';
import {
  BULK_AUTOFILL_MAX_SONGS,
  runBulkItunesLookup,
} from '../../utils/intake/onlineAutoFill';
import { parsePlaylistFileContent } from '../../utils/intake/playlistParser';
import { Modal } from '../ui/Modal';

export type BulkImportTab = 'list' | 'playlist' | 'files';

interface BulkImportModalProps {
  open: boolean;
  initialTab?: BulkImportTab;
  initialFolderId?: string | null;
  onClose: () => void;
  onHandoffBundle?: (bundleFile: File, targetFolderId: string | null) => void;
  onCommitted: (summary: string) => void;
}

interface FileGroupDraft {
  id: string;
  included: boolean;
  title: string;
  artist: string;
  actionValue: string;
  coverImageFileId: string | null;
}

const TABS: Array<{ id: BulkImportTab; label: string }> = [
  { id: 'list', label: 'Paste a list' },
  { id: 'playlist', label: 'Playlist file' },
  { id: 'files', label: 'Batch files' },
];

function summarizeRowMeta(meta: Partial<SongMetadata>, notation: ChordNotation): string {
  const parts: string[] = [];
  if (meta.key) parts.push(`Key ${formatKeyForDisplay(meta.key, 0, notation) ?? meta.key}`);
  if (meta.bpm !== undefined) parts.push(`${meta.bpm} BPM`);
  if (meta.tuning) parts.push(meta.tuning);
  if (meta.capo !== undefined && meta.capo > 0) parts.push(`Capo ${meta.capo}`);
  if (meta.timeSignature) parts.push(meta.timeSignature);
  if (meta.duration) parts.push(meta.duration);
  return parts.join(' · ');
}

function toInitialFileDrafts(groups: IntakeSongGroup[]): Record<string, FileGroupDraft> {
  const out: Record<string, FileGroupDraft> = {};
  for (const g of groups) {
    out[g.id] = {
      id: g.id,
      included: true,
      title: g.title,
      artist: g.artist,
      actionValue: g.defaultAction.mode === 'attach' ? `attach:${g.defaultAction.songId}` : 'new',
      coverImageFileId: null,
    };
  }
  return out;
}

function BulkImportModalContent({
  initialTab = 'list',
  initialFolderId = null,
  onClose,
  onHandoffBundle,
  onCommitted,
}: Omit<BulkImportModalProps, 'open'>) {
  const folders = useFolders();
  const songs = useSongs();
  const isDesktop = useIsDesktop();
  const isOnline = useOnlineStatus();
  const { defaultInstrument, chordNotation } = useMusicPrefs();
  const { isConnected, syncNow } = useSync();

  const [activeTab, setActiveTab] = useState<BulkImportTab>(initialTab);
  const [targetFolderId, setTargetFolderId] = useState<string | null>(() =>
    initialFolderId && initialFolderId !== 'all' && initialFolderId !== 'unfiled'
      ? initialFolderId
      : null,
  );

  // Tab 1: Paste a list
  const [listText, setListText] = useState('');
  const [listItems, setListItems] = useState<ParsedSongListItem[]>([]);

  // Tab 2: Playlist file (.csv / .m3u)
  const [playlistFileName, setPlaylistFileName] = useState<string | null>(null);
  const [playlistItems, setPlaylistItems] = useState<ParsedSongListItem[]>([]);
  const playlistInputRef = useRef<HTMLInputElement>(null);

  // Tab 3: Batch files + optional Desktop Chromium local folder scan
  const [batchFiles, setBatchFiles] = useState<File[]>([]);
  const [scannedFingerprints, setScannedFingerprints] = useState<string[]>([]);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [linkedFolder, setLinkedFolder] = useState<LocalFolderWatchSummary | null>(null);
  const [folderScanBusy, setFolderScanBusy] = useState(false);
  const [folderScanNotice, setFolderScanNotice] = useState<string | null>(null);
  const batchInputRef = useRef<HTMLInputElement>(null);

  // Shared preview & commit state
  const [onlineAutoFillOptIn, setOnlineAutoFillOptIn] = useState(false);
  const [busyMode, setBusyMode] = useState<'lookup' | 'commit' | null>(null);
  const [progressLabel, setProgressLabel] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const localFolderSupported = isLocalFolderWatchSupported(isDesktop);
  const activeSongs = useMemo(() => songs ?? [], [songs]);

  useEffect(() => {
    if (!localFolderSupported) return;
    let active = true;
    void getLinkedLocalFolderSummary().then((summary) => {
      if (active) setLinkedFolder(summary);
    });
    return () => {
      active = false;
    };
  }, [localFolderSupported]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  // Re-parse pasted list live when textarea changes
  useEffect(() => {
    setListItems(parseSongListText(listText, chordNotation));
  }, [listText, chordNotation]);

  const computedSongDrafts = useMemo(() => {
    const items = activeTab === 'list' ? listItems : activeTab === 'playlist' ? playlistItems : [];
    return buildBulkSongDrafts(items, targetFolderId, activeSongs, folders);
  }, [activeTab, listItems, playlistItems, targetFolderId, activeSongs, folders]);

  const [songDraftOverrides, setSongDraftOverrides] = useState<Record<string, Partial<BulkSongDraftRow>>>({});
  const [removedSongIds, setRemovedSongIds] = useState<Set<string>>(() => new Set());

  // Reset overrides when switching source tab
  useEffect(() => {
    setSongDraftOverrides({});
    setRemovedSongIds(new Set());
    setErrorMsg(null);
  }, [activeTab, playlistFileName]);

  const songRows = useMemo<BulkSongDraftRow[]>(() => {
    return computedSongDrafts
      .filter((row) => !removedSongIds.has(row.id))
      .map((row) => {
        const patch = songDraftOverrides[row.id];
        return patch ? { ...row, ...patch } : row;
      });
  }, [computedSongDrafts, songDraftOverrides, removedSongIds]);

  const updateSongRow = (id: string, patch: Partial<BulkSongDraftRow>) => {
    setSongDraftOverrides((prev) => ({
      ...prev,
      [id]: { ...(prev[id] ?? {}), ...patch },
    }));
  };

  const removeSongRow = (id: string) => {
    setRemovedSongIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  };

  // Batch files intake plan (Phase 2.1-2 engine)
  const filePlan = useMemo(
    () => buildIntakePlan(batchFiles, targetFolderId, activeSongs, folders),
    [batchFiles, targetFolderId, activeSongs, folders],
  );

  const [fileDrafts, setFileDrafts] = useState<Record<string, FileGroupDraft>>(() =>
    toInitialFileDrafts(filePlan.groups),
  );
  const [removedFileGroupIds, setRemovedFileGroupIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    setFileDrafts(toInitialFileDrafts(filePlan.groups));
    setRemovedFileGroupIds(new Set());
  }, [filePlan.groups]);

  const visibleFileGroups = useMemo(
    () => filePlan.groups.filter((g) => !removedFileGroupIds.has(g.id)),
    [filePlan.groups, removedFileGroupIds],
  );

  const activeSongById = useMemo(
    () => new Map(activeSongs.map((s) => [s.id, s])),
    [activeSongs],
  );

  const selectedCount =
    activeTab === 'files'
      ? visibleFileGroups.reduce(
          (n, g) => (fileDrafts[g.id]?.included !== false ? n + 1 : n),
          0,
        )
      : songRows.filter((r) => r.included && r.title.trim().length > 0).length;

  const handlePlaylistFilePick = async (file: File | undefined) => {
    if (!file) return;
    setErrorMsg(null);
    try {
      const text = await file.text();
      const parsed = parsePlaylistFileContent(file.name, text, chordNotation);
      setPlaylistFileName(file.name);
      setPlaylistItems(parsed.items);
      if (parsed.items.length === 0) {
        setErrorMsg('No songs were found in that playlist file.');
      }
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Could not read that playlist file.'));
    }
  };

  const handlePlaylistInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    void handlePlaylistFilePick(file);
  };

  const appendBatchFiles = (incoming: File[]) => {
    if (incoming.length === 0) return;
    setErrorMsg(null);
    setFolderScanNotice(null);
    const planCheck = buildIntakePlan(incoming, targetFolderId, activeSongs, folders);
    if (
      batchFiles.length === 0 &&
      planCheck.groups.length === 0 &&
      planCheck.bundleFiles.length === 1 &&
      onHandoffBundle
    ) {
      onClose();
      onHandoffBundle(planCheck.bundleFiles[0], targetFolderId);
      return;
    }
    setBatchFiles((prev) => [...prev, ...incoming]);
  };

  const handleBatchInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = '';
    appendBatchFiles(picked);
  };

  const handleBatchDrop = (e: DragEvent) => {
    e.preventDefault();
    setDraggingFiles(false);
    const dropped = Array.from(e.dataTransfer.files ?? []);
    appendBatchFiles(dropped);
  };

  const handlePickLocalFolder = async () => {
    if (folderScanBusy || busyMode) return;
    setFolderScanBusy(true);
    setErrorMsg(null);
    setFolderScanNotice(null);
    try {
      const res = await pickAndScanLocalFolder();
      if (!res) return;
      const summary = await getLinkedLocalFolderSummary();
      setLinkedFolder(summary);
      if (res.unseenFiles.length === 0) {
        setFolderScanNotice(
          res.totalSupportedFiles === 0
            ? `No supported song files found in “${res.folderName}”.`
            : `All ${res.totalSupportedFiles} supported files in “${res.folderName}” have already been imported.`,
        );
      } else {
        setBatchFiles((prev) => [...prev, ...res.unseenFiles]);
        setScannedFingerprints((prev) => [...prev, ...res.unseenFingerprints]);
        setFolderScanNotice(
          `Found ${res.unseenFiles.length} new ${res.unseenFiles.length === 1 ? 'file' : 'files'} in “${res.folderName}”.`,
        );
      }
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Could not scan that local folder.'));
    } finally {
      setFolderScanBusy(false);
    }
  };

  const handleRescanLocalFolder = async () => {
    if (folderScanBusy || busyMode) return;
    setFolderScanBusy(true);
    setErrorMsg(null);
    setFolderScanNotice(null);
    try {
      const res = await rescanLinkedLocalFolder();
      const summary = await getLinkedLocalFolderSummary();
      setLinkedFolder(summary);
      if (res.unseenFiles.length === 0) {
        setFolderScanNotice(`No new files found in “${res.folderName}”.`);
      } else {
        setBatchFiles((prev) => [...prev, ...res.unseenFiles]);
        setScannedFingerprints((prev) => [...prev, ...res.unseenFingerprints]);
        setFolderScanNotice(
          `Found ${res.unseenFiles.length} new ${res.unseenFiles.length === 1 ? 'file' : 'files'} in “${res.folderName}”.`,
        );
      }
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Could not scan your linked folder.'));
    } finally {
      setFolderScanBusy(false);
    }
  };

  const handleUnlinkLocalFolder = async () => {
    await unlinkLocalFolder();
    setLinkedFolder(null);
    setScannedFingerprints([]);
    setFolderScanNotice(null);
  };

  const handleCancelLookup = () => {
    abortRef.current?.abort();
  };

  const handleConfirm = async () => {
    if (busyMode || selectedCount === 0) return;
    setErrorMsg(null);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      if (activeTab === 'files') {
        const includedGroups = visibleFileGroups.filter((g) => fileDrafts[g.id]?.included !== false);
        let lookupResults = new Map<
          string,
          { duration?: string; preparedCover?: EditableIntakeGroupInput['preparedCover'] }
        >();

        if (isOnline && onlineAutoFillOptIn && includedGroups.length > 0) {
          setBusyMode('lookup');
          setProgressLabel('Looking up song details…');
          const lookupItems = includedGroups.map((g) => {
            const d = fileDrafts[g.id];
            const attachId = d?.actionValue.startsWith('attach:')
              ? d.actionValue.slice('attach:'.length)
              : null;
            const targetSong = attachId ? activeSongById.get(attachId) : undefined;
            return {
              id: g.id,
              title: d?.title ?? g.title,
              artist: d?.artist ?? g.artist,
              needsDuration: !targetSong?.metadata.duration,
              needsCover: !targetSong?.coverMediaId && !d?.coverImageFileId,
            };
          });

          const res = await runBulkItunesLookup(lookupItems, {
            maxItems: BULK_AUTOFILL_MAX_SONGS,
            signal: controller.signal,
            onProgress: (completed, total, currentTitle) => {
              setProgressLabel(`Looking up ${completed} of ${total}: ${currentTitle}`);
            },
          });

          if (res.aborted) {
            setBusyMode(null);
            setProgressLabel(null);
            return;
          }
          lookupResults = res.results;
        }

        setBusyMode('commit');
        setProgressLabel('Importing files…');

        const inputs: EditableIntakeGroupInput[] = includedGroups.map((g) => {
          const d = fileDrafts[g.id];
          const actionValue = d?.actionValue ?? 'new';
          const action: EditableIntakeGroupInput['action'] = actionValue.startsWith('attach:')
            ? { mode: 'attach', songId: actionValue.slice('attach:'.length) }
            : { mode: 'new' };
          const onlinePatch = lookupResults.get(g.id);
          return {
            id: g.id,
            included: true,
            title: d?.title ?? g.title,
            artist: d?.artist ?? g.artist,
            action,
            files: g.files,
            coverImageFileId: d?.coverImageFileId ?? null,
            ...(onlinePatch?.duration ? { extraMetadata: { duration: onlinePatch.duration } } : {}),
            ...(onlinePatch?.preparedCover ? { preparedCover: onlinePatch.preparedCover } : {}),
          };
        });

        const result = await commitFolderIntake(inputs, {
          targetFolderId,
          defaultInstrument,
          chordNotation,
          onProgress: (completed, total, fileName) => {
            setProgressLabel(`Importing ${completed}/${total}: ${fileName}`);
          },
        });

        // Mark scanned local folder fingerprints seen ONLY after confirmed commit
        if (scannedFingerprints.length > 0) {
          await markLocalFolderFingerprintsSeen(scannedFingerprints);
        }

        if (isConnected && isOnline) {
          void syncNow('post-edit');
        }

        const created = result.createdSongIds.length;
        const updated = result.updatedSongIds.length;
        const summary =
          created > 0 && updated > 0
            ? `Created ${created} ${created === 1 ? 'song' : 'songs'} and updated ${updated}.`
            : updated > 0
              ? `Updated ${updated} ${updated === 1 ? 'song' : 'songs'}.`
              : `Imported ${created} ${created === 1 ? 'song' : 'songs'}.`;
        onCommitted(summary);
        onClose();
        return;
      }

      // Paste a list / Playlist file commit
      const includedRows = songRows.filter((r) => r.included && r.title.trim().length > 0);
      let rowsToCommit = includedRows;

      if (isOnline && onlineAutoFillOptIn && includedRows.length > 0) {
        setBusyMode('lookup');
        setProgressLabel('Looking up song details…');
        const lookupItems = includedRows.map((row) => {
          const targetSong =
            row.action.mode === 'attach' ? activeSongById.get(row.action.songId) : undefined;
          return {
            id: row.id,
            title: row.title,
            artist: row.artist,
            needsDuration: !row.metadata.duration && !targetSong?.metadata.duration,
            needsCover: !targetSong?.coverMediaId,
          };
        });

        const res = await runBulkItunesLookup(lookupItems, {
          maxItems: BULK_AUTOFILL_MAX_SONGS,
          signal: controller.signal,
          onProgress: (completed, total, currentTitle) => {
            setProgressLabel(`Looking up ${completed} of ${total}: ${currentTitle}`);
          },
        });

        if (res.aborted) {
          setBusyMode(null);
          setProgressLabel(null);
          return;
        }

        rowsToCommit = includedRows.map((row) => {
          const patch = res.results.get(row.id);
          if (!patch) return row;
          return {
            ...row,
            metadata: {
              ...row.metadata,
              ...(patch.duration && !row.metadata.duration ? { duration: patch.duration } : {}),
            },
            ...(patch.preparedCover ? { preparedCover: patch.preparedCover } : {}),
          };
        });
      }

      setBusyMode('commit');
      setProgressLabel('Saving songs…');

      const result = await commitBulkSongDrafts(rowsToCommit, { targetFolderId });

      if (isConnected && isOnline) {
        void syncNow('post-edit');
      }

      const created = result.createdSongIds.length;
      const updated = result.updatedSongIds.length;
      const summary =
        created > 0 && updated > 0
          ? `Added ${created} ${created === 1 ? 'song' : 'songs'} and updated ${updated}.`
          : updated > 0
            ? `Updated ${updated} ${updated === 1 ? 'song' : 'songs'}.`
            : `Added ${created} ${created === 1 ? 'song' : 'songs'}.`;
      onCommitted(summary);
      onClose();
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Could not complete import.'));
    } finally {
      abortRef.current = null;
      setBusyMode(null);
      setProgressLabel(null);
    }
  };

  const hasPreviewRows = activeTab === 'files' ? visibleFileGroups.length > 0 : songRows.length > 0;

  return (
    <Modal
      open
      onClose={busyMode ? () => {} : onClose}
      title="Add multiple / Import files"
      description="Paste a song list, import a playlist file, or batch-import charts, audio, and scores."
      size="lg"
      mobileSheet
      modalId="bulk-import-modal"
      testId="bulk-import-modal"
      footer={
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <span
            data-testid="bulk-import-footer-hint"
            className="text-[11px] leading-snug text-ink-secondary tabular-nums sm:min-w-0 sm:flex-1 sm:truncate"
          >
            {progressLabel ??
              (selectedCount > 0
                ? `${selectedCount} ${selectedCount === 1 ? 'song' : 'songs'} ready · existing details are never overwritten`
                : 'Nothing will be saved until you confirm')}
          </span>
          <div className="flex shrink-0 items-center justify-end gap-2">
            {busyMode === 'lookup' ? (
              <button
                type="button"
                data-testid="bulk-import-cancel-lookup-btn"
                onClick={handleCancelLookup}
                className="min-h-[44px] rounded-md border border-border-subtle bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover md:min-h-[32px]"
              >
                Cancel lookup
              </button>
            ) : (
              <button
                type="button"
                disabled={busyMode !== null}
                onClick={onClose}
                className="min-h-[44px] rounded-md px-3 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary disabled:opacity-40 md:min-h-[32px]"
              >
                Cancel
              </button>
            )}

            <button
              type="button"
              data-testid="bulk-import-confirm-btn"
              disabled={busyMode !== null || selectedCount === 0}
              onClick={() => void handleConfirm()}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-accent-bg px-4 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:cursor-not-allowed disabled:opacity-50 md:min-h-[32px]"
            >
              {busyMode ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>{busyMode === 'lookup' ? 'Looking up…' : 'Importing…'}</span>
                </>
              ) : (
                <span>
                  {selectedCount === 1 ? 'Import 1 song' : `Import ${selectedCount} songs`}
                </span>
              )}
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {/* 3-Tab Switcher */}
        <div
          role="tablist"
          aria-label="Import source"
          data-testid="bulk-import-tablist"
          className="grid grid-cols-3 gap-1 rounded-lg border border-border-subtle bg-canvas p-1"
        >
          {TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                disabled={busyMode !== null}
                data-testid={`bulk-import-tab-${tab.id}`}
                onClick={() => setActiveTab(tab.id)}
                className={`min-h-[44px] select-none rounded-md px-2 py-1.5 text-xs font-medium transition-colors md:min-h-[32px] ${
                  active
                    ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                    : 'text-ink-secondary hover:bg-surface-2 hover:text-ink-primary'
                }`}
              >
                <span className="truncate">{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Tab 1: Paste a list */}
        {activeTab === 'list' && (
          <div data-testid="bulk-import-panel-list" className="space-y-2">
            <label
              htmlFor="bulk-list-textarea"
              className="block text-xs font-medium text-ink-primary"
            >
              One song per line
            </label>
            <textarea
              id="bulk-list-textarea"
              data-testid="bulk-list-textarea"
              rows={5}
              disabled={busyMode !== null}
              value={listText}
              onChange={(e) => setListText(e.target.value)}
              placeholder={
                'Metallica - Master of Puppets [212 BPM] [Key Em] [8:35]\nTool - Schism (Drop D)\nOasis - Wonderwall [Capo 2]'
              }
              className="w-full rounded-lg border border-border-subtle bg-canvas px-3 py-2 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base"
            />
            <p className="text-[11px] text-ink-secondary">
              Supports Artist - Title, numbered or bulleted lines, and hints like (Drop D), [132 BPM], [Key Em], or [3:45].
            </p>
          </div>
        )}

        {/* Tab 2: Playlist file (.csv / .m3u) */}
        {activeTab === 'playlist' && (
          <div data-testid="bulk-import-panel-playlist" className="space-y-2.5">
            <input
              ref={playlistInputRef}
              type="file"
              accept=".csv,.m3u,.m3u8,text/csv,audio/x-mpegurl"
              onChange={handlePlaylistInputChange}
              className="hidden"
              aria-hidden="true"
              tabIndex={-1}
            />
            <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border-strong bg-canvas px-4 py-5 text-center">
              <p className="text-xs font-medium text-ink-primary">
                {playlistFileName ? playlistFileName : 'Choose a .csv or .m3u playlist file'}
              </p>
              <p className="text-[11px] text-ink-secondary">
                Reads Spotify, Exportify, Rekordbox, Mixxx, M3U, and generic spreadsheets.
              </p>
              <button
                type="button"
                data-testid="bulk-playlist-pick-btn"
                disabled={busyMode !== null}
                onClick={() => playlistInputRef.current?.click()}
                className="mt-1 inline-flex min-h-[44px] items-center gap-1.5 rounded-md border border-border-subtle bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover md:min-h-[32px]"
              >
                <Upload className="h-3.5 w-3.5 text-ink-secondary" />
                <span>{playlistFileName ? 'Choose another file' : 'Choose playlist file'}</span>
              </button>
            </div>
          </div>
        )}

        {/* Tab 3: Batch files + Desktop Chromium Local Folder Scan */}
        {activeTab === 'files' && (
          <div data-testid="bulk-import-panel-files" className="space-y-3">
            <input
              ref={batchInputRef}
              type="file"
              multiple
              onChange={handleBatchInputChange}
              className="hidden"
              aria-hidden="true"
              tabIndex={-1}
            />
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDraggingFiles(true);
              }}
              onDragLeave={() => setDraggingFiles(false)}
              onDrop={handleBatchDrop}
              className={`flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-5 text-center transition-colors ${
                draggingFiles
                  ? 'border-accent bg-accent-soft'
                  : 'border-border-strong bg-canvas'
              }`}
            >
              <p className="text-xs font-medium text-ink-primary">
                Drop charts, scores, PDFs, audio, or cover images here
              </p>
              <p className="text-[11px] text-ink-secondary">
                Matching filenames group automatically into one song.
              </p>
              <button
                type="button"
                data-testid="bulk-files-pick-btn"
                disabled={busyMode !== null}
                onClick={() => batchInputRef.current?.click()}
                className="mt-1 inline-flex min-h-[44px] items-center gap-1.5 rounded-md border border-border-subtle bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover md:min-h-[32px]"
              >
                <Upload className="h-3.5 w-3.5 text-ink-secondary" />
                <span>{batchFiles.length > 0 ? 'Add more files' : 'Choose files'}</span>
              </button>
            </div>

            {localFolderSupported && (
              <div
                data-testid="bulk-local-folder-row"
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-subtle bg-canvas px-3 py-2.5"
              >
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-1.5 text-xs font-medium text-ink-primary">
                    <FolderSearch className="h-3.5 w-3.5 shrink-0 text-ink-secondary" />
                    <span className="truncate">
                      {linkedFolder ? `Linked folder: ${linkedFolder.folderName}` : 'Scan a local folder'}
                    </span>
                  </p>
                  <p className="mt-0.5 text-[11px] text-ink-secondary">
                    {linkedFolder
                      ? 'Imports only new or changed files from this device.'
                      : 'Link a folder on this computer once to pull in new charts and audio.'}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {linkedFolder ? (
                    <>
                      <button
                        type="button"
                        data-testid="bulk-rescan-folder-btn"
                        disabled={folderScanBusy || busyMode !== null}
                        onClick={() => void handleRescanLocalFolder()}
                        className="inline-flex min-h-[32px] items-center gap-1.5 rounded-md border border-border-subtle bg-surface-2 px-2.5 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover disabled:opacity-50"
                      >
                        {folderScanBusy && <Loader2 className="h-3 w-3 animate-spin" />}
                        <span>Scan for new files</span>
                      </button>
                      <button
                        type="button"
                        disabled={folderScanBusy || busyMode !== null}
                        onClick={() => void handlePickLocalFolder()}
                        className="inline-flex min-h-[32px] items-center rounded-md px-2 text-xs text-ink-secondary hover:bg-surface-2 hover:text-ink-primary"
                      >
                        Change
                      </button>
                      <button
                        type="button"
                        disabled={folderScanBusy || busyMode !== null}
                        onClick={() => void handleUnlinkLocalFolder()}
                        className="inline-flex min-h-[32px] items-center rounded-md px-2 text-xs text-ink-secondary hover:bg-surface-2 hover:text-danger"
                      >
                        Unlink
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      data-testid="bulk-pick-folder-btn"
                      disabled={folderScanBusy || busyMode !== null}
                      onClick={() => void handlePickLocalFolder()}
                      className="inline-flex min-h-[32px] items-center gap-1.5 rounded-md border border-border-subtle bg-surface-2 px-2.5 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover disabled:opacity-50"
                    >
                      {folderScanBusy && <Loader2 className="h-3 w-3 animate-spin" />}
                      <span>Choose folder</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {folderScanNotice && (
              <p role="status" className="text-xs text-ink-secondary">
                {folderScanNotice}
              </p>
            )}
          </div>
        )}

        {/* Shared Editable Preview */}
        {hasPreviewRows && (
          <div className="space-y-3 border-t border-border-subtle pt-3">
            {/* Destination Folder & Preview Controls */}
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex flex-wrap items-center gap-2">
                <label
                  htmlFor="bulk-target-folder"
                  className="text-xs font-medium text-ink-primary"
                >
                  Destination Folder
                </label>
                <select
                  id="bulk-target-folder"
                  data-testid="bulk-target-folder-select"
                  disabled={busyMode !== null}
                  value={targetFolderId ?? ''}
                  onChange={(e) => setTargetFolderId(e.target.value || null)}
                  className="min-h-[44px] rounded-md border border-border-subtle bg-canvas px-2.5 py-1.5 text-xs font-medium text-ink-primary focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base sm:w-48 md:min-h-[32px]"
                >
                  <option value="">Unfiled</option>
                  {folders.map((folder) => (
                    <option key={folder.id} value={folder.id}>
                      {folder.name}
                    </option>
                  ))}
                </select>
              </div>

              {activeTab === 'list' && songRows.some((r) => r.artist.trim().length > 0) && (
                <button
                  type="button"
                  data-testid="bulk-swap-artist-title-btn"
                  disabled={busyMode !== null}
                  onClick={() => {
                    setListItems((prev) => swapListTitleAndArtist(prev));
                    setSongDraftOverrides({});
                  }}
                  className="inline-flex min-h-[44px] items-center gap-1.5 self-start rounded-md border border-border-subtle bg-surface-2 px-2.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary md:min-h-[32px]"
                >
                  <ArrowLeftRight className="h-3.5 w-3.5" />
                  <span>Swap Title / Artist</span>
                </button>
              )}
            </div>

            {/* Preview Rack */}
            <div
              data-testid="bulk-import-preview-rows"
              className="max-h-[42dvh] overflow-y-auto rounded-lg border border-border-subtle bg-canvas divide-y divide-border-subtle"
            >
              {activeTab === 'files'
                ? visibleFileGroups.map((group) => {
                    const draft = fileDrafts[group.id];
                    if (!draft) return null;
                    const isAttach = draft.actionValue.startsWith('attach:');
                    const attachId = isAttach ? draft.actionValue.slice('attach:'.length) : null;
                    const attachTarget = attachId ? activeSongById.get(attachId) : undefined;
                    const hasMatches =
                      group.sameFolderMatches.length > 0 || group.otherFolderMatches.length > 0;
                    const groupedImages = group.files.filter((f) => f.kind === 'image');
                    const showCoverOpt =
                      groupedImages.length === 1 &&
                      group.files.length >= 2 &&
                      (!isAttach || !attachTarget?.coverMediaId);
                    const fileKindSummary = Array.from(
                      new Set(group.files.map((f) => formatIntakeKindLabel(f.kind))),
                    ).join(' · ');

                    return (
                      <div
                        key={group.id}
                        className={`space-y-2 px-3 py-2.5 ${draft.included ? '' : 'opacity-50'}`}
                      >
                        <div className="flex items-start gap-2">
                          <label className="inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center md:min-h-[28px] md:min-w-[28px]">
                            <input
                              type="checkbox"
                              checked={draft.included}
                              disabled={busyMode !== null}
                              onChange={(e) =>
                                setFileDrafts((prev) => ({
                                  ...prev,
                                  [group.id]: { ...prev[group.id], included: e.target.checked },
                                }))
                              }
                              aria-label={`Include ${draft.title}`}
                              className="h-4 w-4 accent-[var(--accent-bg)]"
                            />
                          </label>
                          <div className="min-w-0 flex-1 space-y-1.5">
                            {isAttach ? (
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <p className="truncate text-xs font-medium text-ink-primary">
                                  Attach to {attachTarget?.title ?? draft.title}
                                </p>
                                <button
                                  type="button"
                                  disabled={busyMode !== null}
                                  onClick={() =>
                                    setFileDrafts((prev) => ({
                                      ...prev,
                                      [group.id]: { ...prev[group.id], actionValue: 'new' },
                                    }))
                                  }
                                  className="min-h-[32px] rounded-md border border-border-subtle bg-surface-1 px-2 text-[11px] font-medium text-ink-secondary hover:bg-surface-2 hover:text-ink-primary"
                                >
                                  Create new instead
                                </button>
                              </div>
                            ) : (
                              <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                                <input
                                  type="text"
                                  value={draft.title}
                                  disabled={busyMode !== null || !draft.included}
                                  onChange={(e) =>
                                    setFileDrafts((prev) => ({
                                      ...prev,
                                      [group.id]: { ...prev[group.id], title: e.target.value },
                                    }))
                                  }
                                  aria-label="Song title"
                                  className="rounded-md border border-border-subtle bg-surface-1 px-2.5 py-1.5 text-xs font-medium text-ink-primary focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base sm:col-span-7"
                                />
                                <input
                                  type="text"
                                  value={draft.artist}
                                  disabled={busyMode !== null || !draft.included}
                                  onChange={(e) =>
                                    setFileDrafts((prev) => ({
                                      ...prev,
                                      [group.id]: { ...prev[group.id], artist: e.target.value },
                                    }))
                                  }
                                  aria-label="Artist"
                                  placeholder="Artist (optional)"
                                  className="rounded-md border border-border-subtle bg-surface-1 px-2.5 py-1.5 text-xs text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base sm:col-span-5"
                                />
                              </div>
                            )}

                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-secondary tabular-nums">
                              <span className="truncate">
                                {group.files.length} {group.files.length === 1 ? 'file' : 'files'} ·{' '}
                                {fileKindSummary}
                              </span>
                              {hasMatches && (
                                <select
                                  aria-label={`Action for ${draft.title}`}
                                  disabled={busyMode !== null || !draft.included}
                                  value={draft.actionValue}
                                  onChange={(e) =>
                                    setFileDrafts((prev) => ({
                                      ...prev,
                                      [group.id]: { ...prev[group.id], actionValue: e.target.value },
                                    }))
                                  }
                                  className="min-h-[36px] max-w-full rounded-md border border-border-subtle bg-surface-1 px-2 py-1 text-[11px] text-ink-primary focus:border-accent focus:outline-none max-md:text-base md:min-h-[28px]"
                                >
                                  <option value="new">Create new song</option>
                                  {group.sameFolderMatches.map((m) => (
                                    <option key={m.songId} value={`attach:${m.songId}`}>
                                      Attach to {m.title}
                                    </option>
                                  ))}
                                  {group.otherFolderMatches.map((m) => (
                                    <option key={m.songId} value={`attach:${m.songId}`}>
                                      Attach to {m.title} ({m.folderName})
                                    </option>
                                  ))}
                                </select>
                              )}
                            </div>

                            {showCoverOpt && (
                              <label className="inline-flex min-h-[28px] cursor-pointer items-center gap-2 text-[11px] text-ink-secondary">
                                <input
                                  type="checkbox"
                                  disabled={busyMode !== null || !draft.included}
                                  checked={draft.coverImageFileId === groupedImages[0].id}
                                  onChange={(e) =>
                                    setFileDrafts((prev) => ({
                                      ...prev,
                                      [group.id]: {
                                        ...prev[group.id],
                                        coverImageFileId: e.target.checked
                                          ? groupedImages[0].id
                                          : null,
                                      },
                                    }))
                                  }
                                  className="h-3.5 w-3.5 accent-[var(--accent-bg)]"
                                />
                                <span>Use {groupedImages[0].file.name} as song cover</span>
                              </label>
                            )}
                          </div>

                          <button
                            type="button"
                            disabled={busyMode !== null}
                            onClick={() =>
                              setRemovedFileGroupIds((prev) => {
                                const next = new Set(prev);
                                next.add(group.id);
                                return next;
                              })
                            }
                            aria-label={`Remove ${draft.title}`}
                            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-muted hover:bg-surface-2 hover:text-danger md:h-8 md:w-8"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })
                : songRows.map((row) => {
                    const isAttach = row.action.mode === 'attach';
                    const attachTarget =
                      row.action.mode === 'attach'
                        ? activeSongById.get(row.action.songId)
                        : undefined;
                    const hasMatches =
                      row.sameFolderMatches.length > 0 || row.otherFolderMatches.length > 0;
                    const metaSummary = summarizeRowMeta(row.metadata, chordNotation);

                    return (
                      <div
                        key={row.id}
                        className={`space-y-1.5 px-3 py-2.5 ${row.included ? '' : 'opacity-50'}`}
                      >
                        <div className="flex items-start gap-2">
                          <label className="inline-flex min-h-[44px] min-w-[44px] shrink-0 cursor-pointer items-center justify-center md:min-h-[28px] md:min-w-[28px]">
                            <input
                              type="checkbox"
                              checked={row.included}
                              disabled={busyMode !== null}
                              onChange={(e) => updateSongRow(row.id, { included: e.target.checked })}
                              aria-label={`Include ${row.title}`}
                              className="h-4 w-4 accent-[var(--accent-bg)]"
                            />
                          </label>

                          <div className="min-w-0 flex-1 space-y-1.5">
                            {isAttach ? (
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <p className="truncate text-xs font-medium text-ink-primary">
                                  Fill blank details on {attachTarget?.title ?? row.title}
                                </p>
                                <button
                                  type="button"
                                  disabled={busyMode !== null}
                                  onClick={() => updateSongRow(row.id, { action: { mode: 'new' } })}
                                  className="min-h-[32px] rounded-md border border-border-subtle bg-surface-1 px-2 text-[11px] font-medium text-ink-secondary hover:bg-surface-2 hover:text-ink-primary"
                                >
                                  Create new instead
                                </button>
                              </div>
                            ) : (
                              <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                                <input
                                  type="text"
                                  value={row.title}
                                  disabled={busyMode !== null || !row.included}
                                  onChange={(e) => updateSongRow(row.id, { title: e.target.value })}
                                  aria-label="Song title"
                                  placeholder="Song title"
                                  className="rounded-md border border-border-subtle bg-surface-1 px-2.5 py-1.5 text-xs font-medium text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base sm:col-span-7"
                                />
                                <input
                                  type="text"
                                  value={row.artist}
                                  disabled={busyMode !== null || !row.included}
                                  onChange={(e) => updateSongRow(row.id, { artist: e.target.value })}
                                  aria-label="Artist"
                                  placeholder="Artist (optional)"
                                  className="rounded-md border border-border-subtle bg-surface-1 px-2.5 py-1.5 text-xs text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base sm:col-span-5"
                                />
                              </div>
                            )}

                            {(metaSummary || hasMatches) && (
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-secondary tabular-nums">
                                <span className="truncate">{metaSummary || 'Ready'}</span>
                                {hasMatches && (
                                  <select
                                    aria-label={`Action for ${row.title}`}
                                    disabled={busyMode !== null || !row.included}
                                    value={
                                      row.action.mode === 'attach'
                                        ? `attach:${row.action.songId}`
                                        : 'new'
                                    }
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      updateSongRow(row.id, {
                                        action: val.startsWith('attach:')
                                          ? { mode: 'attach', songId: val.slice('attach:'.length) }
                                          : { mode: 'new' },
                                      });
                                    }}
                                    className="min-h-[36px] max-w-full rounded-md border border-border-subtle bg-surface-1 px-2 py-1 text-[11px] text-ink-primary focus:border-accent focus:outline-none max-md:text-base md:min-h-[28px]"
                                  >
                                    <option value="new">Create new song</option>
                                    {row.sameFolderMatches.map((m) => (
                                      <option key={m.songId} value={`attach:${m.songId}`}>
                                        Update {m.title}
                                      </option>
                                    ))}
                                    {row.otherFolderMatches.map((m) => (
                                      <option key={m.songId} value={`attach:${m.songId}`}>
                                        Update {m.title} ({m.folderName})
                                      </option>
                                    ))}
                                  </select>
                                )}
                              </div>
                            )}
                          </div>

                          <button
                            type="button"
                            disabled={busyMode !== null}
                            onClick={() => removeSongRow(row.id)}
                            aria-label={`Remove ${row.title}`}
                            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-muted hover:bg-surface-2 hover:text-danger md:h-8 md:w-8"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
            </div>

            {/* Explicit Opt-In Bulk Online Auto-Fill (strictly hidden when offline) */}
            {isOnline && (
              <label
                data-testid="bulk-online-autofill-optin"
                className="flex min-h-[44px] cursor-pointer items-start gap-2.5 rounded-lg border border-border-subtle bg-canvas px-3 py-2.5 md:min-h-[36px]"
              >
                <input
                  type="checkbox"
                  checked={onlineAutoFillOptIn}
                  disabled={busyMode !== null}
                  onChange={(e) => setOnlineAutoFillOptIn(e.target.checked)}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent-bg)]"
                />
                <span className="min-w-0">
                  <span className="block text-xs font-medium text-ink-primary">
                    Look up duration &amp; covers online (up to {BULK_AUTOFILL_MAX_SONGS} songs)
                  </span>
                  <span className="block text-[11px] text-ink-secondary">
                    Sends only song titles and artists when you confirm import.
                  </span>
                </span>
              </label>
            )}
          </div>
        )}

        {errorMsg && (
          <p role="alert" className="text-xs text-danger">
            {errorMsg}
          </p>
        )}
      </div>
    </Modal>
  );
}

export function BulkImportModal({
  open,
  initialTab,
  initialFolderId,
  onClose,
  onHandoffBundle,
  onCommitted,
}: BulkImportModalProps) {
  if (!open) return null;
  return (
    <BulkImportModalContent
      initialTab={initialTab}
      initialFolderId={initialFolderId}
      onClose={onClose}
      onHandoffBundle={onHandoffBundle}
      onCommitted={onCommitted}
    />
  );
}
