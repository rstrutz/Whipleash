import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  PanelLeftClose,
  PanelLeftOpen,
  Share2,
  Trash2,
} from 'lucide-react';
import { useAllTags, useFolders, useSetlist, useSong, useSongs } from '../db/hooks';
import { isPdfBlock, type PdfBlock, type Setlist, type Song } from '../db/schema';
import {
  deleteSong,
  findActiveSetlistsReferencingSong,
  updateSongTitle,
} from '../db/mutations';
import { useLibraryFilter } from '../context/LibraryFilterContext';
import { useIsDesktop } from '../hooks/useMediaQuery';
import { useSidebarState } from '../hooks/useSidebarState';
import { useShortcuts } from '../hooks/useShortcuts';
import { audioCoordinator } from '../utils/audioCoordinator';
import { formatUserError } from '../utils/errors';
import { filterSongs } from '../utils/songFilter';
import {
  computeLibraryTraversal,
  computeSetlistTraversal,
  type TraversalNeighbor,
} from '../utils/traversal';
import { DeleteSongInSetlistModal } from '../components/DeleteSongInSetlistModal';
import { ShareModal } from '../components/ShareModal';
import { Modal } from '../components/ui/Modal';
import { ResizableSongSidebar } from '../components/song/ResizableSongSidebar';
import { SongMetadataStrip } from '../components/song/SongMetadataStrip';
import { BlockStack } from '../components/blocks/BlockStack';
import { PdfSideReader } from '../components/blocks/PdfSideReader';

const MULTI_PANE_MIN_WIDTH = 1440;

interface SongLocationState {
  fromLibrary?: boolean;
  orderedSongIds?: string[];
}

export function SongPage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const isDesktop = useIsDesktop();
  const { userSidebarOpen, toggleSidebar, sidebarWidth, setSidebarWidth } = useSidebarState();

  const fromSetlistId = searchParams.get('fromSetlist');
  const activeItemId = searchParams.get('itemId');

  const song = useSong(id);
  const activeSetlist = useSetlist(fromSetlistId ?? undefined);
  const folders = useFolders();
  const songs = useSongs();
  const allTags = useAllTags(songs);

  const {
    activeFolderId,
    searchQuery,
    selectedTags,
    sortBy,
    orderedSongIds,
  } = useLibraryFilter();

  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleteAffectedSetlists, setDeleteAffectedSetlists] = useState<Setlist[] | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const [pageError, setPageError] = useState<string | null>(null);

  const [poppedOutPdfBlockId, setPoppedOutPdfBlockId] = useState<string | null>(null);
  const [autoCollapsedByPdf, setAutoCollapsedByPdf] = useState(false);
  const lastUsedPdfBlockIdRef = useRef<string | null>(null);

  const titleSongIdRef = useRef<string | null>(null);
  const titleDraftRef = useRef('');
  const titleSavedRef = useRef('');
  const titleTimerRef = useRef<number | null>(null);

  const flushTitle = useCallback(() => {
    if (titleTimerRef.current !== null) {
      window.clearTimeout(titleTimerRef.current);
      titleTimerRef.current = null;
    }
    const targetId = titleSongIdRef.current;
    const trimmed = titleDraftRef.current.trim();
    if (targetId && trimmed && trimmed !== titleSavedRef.current) {
      titleSavedRef.current = trimmed;
      setPageError(null);
      void updateSongTitle(targetId, trimmed).catch((err) => {
        setPageError(formatUserError(err, 'Failed to save song title.'));
      });
    }
  }, []);

  useEffect(() => {
    setPoppedOutPdfBlockId(null);
    setAutoCollapsedByPdf(false);
    setPageError(null);
    lastUsedPdfBlockIdRef.current = null;
    audioCoordinator.pauseAll();

    return () => {
      audioCoordinator.pauseAll();
    };
  }, [id, activeItemId]);

  const poppedOutPdfBlock = useMemo<PdfBlock | null>(() => {
    if (!song || !poppedOutPdfBlockId) return null;
    const found = song.blocks.find((b) => b.id === poppedOutPdfBlockId);
    return found && isPdfBlock(found) ? found : null;
  }, [song, poppedOutPdfBlockId]);

  useEffect(() => {
    if (poppedOutPdfBlockId && song && !poppedOutPdfBlock) {
      setPoppedOutPdfBlockId(null);
      setAutoCollapsedByPdf(false);
    }
  }, [poppedOutPdfBlockId, song, poppedOutPdfBlock]);

  const handlePopOutPdf = useCallback((blockId: string) => {
    lastUsedPdfBlockIdRef.current = blockId;
    setPoppedOutPdfBlockId(blockId);
    if (
      typeof window !== 'undefined' &&
      window.innerWidth >= 768 &&
      window.innerWidth < MULTI_PANE_MIN_WIDTH
    ) {
      setAutoCollapsedByPdf(true);
    }
  }, []);

  const handleDockInlinePdf = useCallback(() => {
    setPoppedOutPdfBlockId(null);
    setAutoCollapsedByPdf(false);
  }, []);

  const handleSidebarToggleClick = useCallback(() => {
    if (autoCollapsedByPdf) {
      setAutoCollapsedByPdf(false);
    } else {
      toggleSidebar();
    }
  }, [autoCollapsedByPdf, toggleSidebar]);

  const handleTogglePdfReaderShortcut = useCallback(() => {
    if (!song) return;
    if (poppedOutPdfBlockId) {
      handleDockInlinePdf();
      return;
    }
    const pdfBlocks = song.blocks.filter((b): b is PdfBlock => isPdfBlock(b) && Boolean(b.mediaId));
    if (pdfBlocks.length === 0) return;

    const lastId = lastUsedPdfBlockIdRef.current;
    const preferred =
      (lastId ? pdfBlocks.find((b) => b.id === lastId) : undefined) ?? pdfBlocks[0];
    handlePopOutPdf(preferred.id);
  }, [song, poppedOutPdfBlockId, handleDockInlinePdf, handlePopOutPdf]);

  const activeSongMap = useMemo(() => {
    const map = new Map<string, Song>();
    for (const s of songs ?? []) map.set(s.id, s);
    return map;
  }, [songs]);

  const libraryOrderedSongs = useMemo(() => {
    const allActive = songs ?? [];
    const liveFiltered = filterSongs(allActive, {
      activeFolderId,
      searchQuery,
      selectedTags,
      sortBy,
    });

    if (liveFiltered.length > 0 && id && liveFiltered.some((s) => s.id === id)) {
      return liveFiltered;
    }

    const state = location.state as SongLocationState | null;
    const candidateIds =
      state?.orderedSongIds && state.orderedSongIds.length > 0
        ? state.orderedSongIds
        : orderedSongIds;

    if (candidateIds.length > 0) {
      const resolved = candidateIds
        .map((songId) => activeSongMap.get(songId))
        .filter((s): s is Song => Boolean(s && s.deletedAt === null));
      if (resolved.length > 0) return resolved;
    }

    return liveFiltered;
  }, [
    songs,
    activeFolderId,
    searchQuery,
    selectedTags,
    sortBy,
    id,
    location.state,
    orderedSongIds,
    activeSongMap,
  ]);

  const traversal = useMemo(() => {
    if (!id) return null;
    if (activeSetlist) {
      return computeSetlistTraversal(activeSetlist, activeSongMap, id, activeItemId);
    }
    const activeFolder =
      activeFolderId !== 'all' ? folders.find((f) => f.id === activeFolderId) : null;
    const label = activeFolder ? activeFolder.name : 'Library';
    return computeLibraryTraversal(libraryOrderedSongs, id, label);
  }, [
    id,
    activeSetlist,
    activeSongMap,
    activeItemId,
    activeFolderId,
    folders,
    libraryOrderedSongs,
  ]);

  const navigateBack = useCallback(() => {
    flushTitle();
    audioCoordinator.pauseAll();
    setPoppedOutPdfBlockId(null);
    setAutoCollapsedByPdf(false);
    navigate(traversal?.backTo ?? '/');
  }, [flushTitle, navigate, traversal]);

  const navigateToNeighbor = useCallback(
    (neighbor: TraversalNeighbor | null | undefined) => {
      if (!neighbor) return;
      flushTitle();
      audioCoordinator.pauseAll();
      setPoppedOutPdfBlockId(null);
      setAutoCollapsedByPdf(false);
      navigate(neighbor.to);
    },
    [flushTitle, navigate],
  );

  useShortcuts({
    PREV_SONG: () => navigateToNeighbor(traversal?.prev),
    NEXT_SONG: () => navigateToNeighbor(traversal?.next),
    BACK_TO_LIST: navigateBack,
    TOGGLE_SIDEBAR: () => {
      if (isDesktop) {
        handleSidebarToggleClick();
      }
    },
    TOGGLE_PDF_READER: handleTogglePdfReaderShortcut,
  });

  useEffect(() => {
    if (!song) return;
    if (titleSongIdRef.current !== song.id) {
      flushTitle();
      titleSongIdRef.current = song.id;
      titleDraftRef.current = song.title;
      titleSavedRef.current = song.title;
      setTitleDraft(song.title);
    } else if (
      titleDraftRef.current === titleSavedRef.current &&
      song.title !== titleSavedRef.current
    ) {
      titleDraftRef.current = song.title;
      titleSavedRef.current = song.title;
      setTitleDraft(song.title);
    }
  }, [song, flushTitle]);

  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'hidden') flushTitle();
    };
    const onPageHide = () => flushTitle();
    const onBeforeUnload = () => flushTitle();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onBeforeUnload);
      flushTitle();
    };
  }, [flushTitle]);

  const handleTitleChange = (next: string) => {
    titleDraftRef.current = next;
    setTitleDraft(next);
    if (titleTimerRef.current !== null) {
      window.clearTimeout(titleTimerRef.current);
    }
    titleTimerRef.current = window.setTimeout(() => {
      flushTitle();
    }, 400);
  };

  const handleRequestDeleteSong = async () => {
    if (!song) return;
    setPageError(null);
    try {
      const referencing = await findActiveSetlistsReferencingSong(song.id);
      if (referencing.length > 0) {
        setDeleteAffectedSetlists(referencing);
      } else {
        setConfirmDeleteOpen(true);
      }
    } catch (err) {
      setPageError(formatUserError(err, 'Failed to check setlist references.'));
    }
  };

  const handleDeleteSong = async () => {
    if (!song || deleting) return;
    setDeleting(true);
    setPageError(null);
    try {
      audioCoordinator.pauseAll();
      setPoppedOutPdfBlockId(null);
      setAutoCollapsedByPdf(false);
      await deleteSong(song.id);
      setConfirmDeleteOpen(false);
      navigate(traversal?.backTo ?? '/', { replace: true });
    } catch (err) {
      setPageError(formatUserError(err, 'Failed to delete song.'));
      setConfirmDeleteOpen(false);
    } finally {
      setDeleting(false);
    }
  };

  const allTagSuggestions = allTags.map((t) => t.label);
  const showDesktopSidebar = isDesktop && userSidebarOpen && !autoCollapsedByPdf;
  const showDesktopPdfSplit = isDesktop && Boolean(poppedOutPdfBlock);

  const positionLabel =
    traversal && traversal.currentIndex >= 0 && traversal.total > 0
      ? `${traversal.currentIndex + 1} / ${traversal.total}`
      : null;

  return (
    <div className="flex h-full w-full overflow-hidden bg-[#09090b]">
      {showDesktopSidebar && id && (
        <ResizableSongSidebar
          activeSongId={id}
          activeSetlist={activeSetlist ?? null}
          activeItemId={activeItemId}
          width={sidebarWidth}
          onResize={setSidebarWidth}
        />
      )}

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[#09090b]">
        {song === undefined ? (
          <div className="flex flex-1 items-center justify-center text-xs text-zinc-400">
            Loading song…
          </div>
        ) : song === null ? (
          <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
            <p className="text-sm font-medium text-zinc-200">Song not found</p>
            <p className="mt-1 text-xs text-zinc-400">
              This song may have been deleted or moved.
            </p>
            <Link
              to={traversal?.backTo ?? '/'}
              className="mt-4 inline-flex items-center gap-1.5 rounded-md bg-[#18181b] px-3 py-1.5 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800 hover:bg-zinc-800"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back to {traversal?.backLabel ?? 'Library'}
            </Link>
          </div>
        ) : (
          <>
            <header
              className="shrink-0 border-b border-zinc-800/80 bg-[#111113]"
              style={{
                paddingTop: isDesktop ? undefined : 'env(safe-area-inset-top)',
                paddingLeft: 'env(safe-area-inset-left)',
                paddingRight: 'env(safe-area-inset-right)',
              }}
            >
              <div className="flex h-12 items-center justify-between gap-2 px-3 md:px-4">
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  {isDesktop && (
                    <button
                      type="button"
                      onClick={handleSidebarToggleClick}
                      title={
                        showDesktopSidebar
                          ? 'Hide song list sidebar (S)'
                          : 'Show song list sidebar (S)'
                      }
                      aria-label={
                        showDesktopSidebar
                          ? 'Hide song list sidebar'
                          : 'Show song list sidebar'
                      }
                      className="inline-flex shrink-0 items-center justify-center rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
                    >
                      {showDesktopSidebar ? (
                        <PanelLeftClose className="h-4 w-4" />
                      ) : (
                        <PanelLeftOpen className="h-4 w-4" />
                      )}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={navigateBack}
                    title={`Back to ${traversal?.backLabel ?? 'Library'} (B)`}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span>Back</span>
                  </button>

                  <input
                    type="text"
                    value={titleDraft}
                    onChange={(e) => handleTitleChange(e.target.value)}
                    onBlur={() => {
                      if (!titleDraft.trim()) {
                        setTitleDraft(song.title);
                        titleDraftRef.current = song.title;
                      } else {
                        flushTitle();
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.currentTarget.blur();
                      }
                    }}
                    aria-label="Song title"
                    className="min-w-0 flex-1 truncate rounded bg-transparent px-1.5 py-1 text-sm font-semibold text-zinc-100 transition-colors hover:bg-zinc-800/50 focus:bg-[#18181b] focus:outline-none focus:ring-1 focus:ring-amber-500/60 max-md:text-base"
                  />
                </div>

                {isDesktop && traversal && traversal.total > 0 && (
                  <div
                    role="group"
                    aria-label="Song traversal"
                    className="flex shrink-0 items-center gap-1 rounded-md border border-zinc-800 bg-[#09090b] p-0.5"
                  >
                    <button
                      type="button"
                      disabled={!traversal.prev}
                      onClick={() => navigateToNeighbor(traversal.prev)}
                      title={
                        traversal.prev
                          ? `Previous: ${traversal.prev.title} ([ or Shift+←)`
                          : 'No previous song'
                      }
                      aria-label="Previous song"
                      className="inline-flex items-center gap-0.5 rounded px-2 py-1 text-xs font-medium text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-35"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                      <span>Prev</span>
                    </button>

                    {positionLabel && (
                      <span
                        data-testid="traversal-position"
                        className="px-1.5 text-[11px] font-medium text-zinc-400 tabular-nums"
                      >
                        {positionLabel}
                      </span>
                    )}

                    <button
                      type="button"
                      disabled={!traversal.next}
                      onClick={() => navigateToNeighbor(traversal.next)}
                      title={
                        traversal.next
                          ? `Next: ${traversal.next.title} (] or Shift+→)`
                          : 'No next song'
                      }
                      aria-label="Next song"
                      className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-35"
                    >
                      <span>Next</span>
                      {traversal.next && (
                        <span className="hidden max-w-[110px] truncate text-[11px] text-zinc-400 xl:inline">
                          · {traversal.next.title}
                        </span>
                      )}
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}

                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    data-testid="song-share-btn"
                    onClick={() => setShareOpen(true)}
                    title="Share song"
                    aria-label="Share song"
                    className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-amber-300"
                  >
                    <Share2 className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    data-testid="song-delete-btn"
                    onClick={() => void handleRequestDeleteSong()}
                    title="Move song to Bin"
                    aria-label="Delete song"
                    className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-rose-400"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {!isDesktop && traversal && traversal.total > 0 && (
                <div className="flex items-center justify-between gap-2 border-t border-zinc-800/60 bg-[#0d0d10] px-3 py-1.5">
                  <button
                    type="button"
                    disabled={!traversal.prev}
                    onClick={() => navigateToNeighbor(traversal.prev)}
                    aria-label="Previous song"
                    className="inline-flex items-center gap-0.5 rounded-md bg-[#18181b] px-2.5 py-1 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800 disabled:opacity-35"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    <span>Prev</span>
                  </button>

                  <div className="min-w-0 truncate text-center text-[11px] text-zinc-400">
                    <span className="font-medium text-zinc-300">{traversal.backLabel}</span>
                    {positionLabel && (
                      <span
                        data-testid="traversal-position"
                        className="ml-1.5 text-zinc-400 tabular-nums"
                      >
                        {positionLabel}
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={!traversal.next}
                    onClick={() => navigateToNeighbor(traversal.next)}
                    aria-label="Next song"
                    className="inline-flex items-center gap-0.5 rounded-md bg-[#18181b] px-2.5 py-1 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800 disabled:opacity-35"
                  >
                    <span>Next</span>
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              {pageError && (
                <div
                  role="alert"
                  className="border-t border-rose-500/40 bg-rose-500/10 px-4 py-2 text-xs text-rose-300"
                >
                  {pageError}
                </div>
              )}
            </header>

            <div className="flex min-h-0 flex-1 overflow-hidden">
              <div
                className={
                  showDesktopPdfSplit
                    ? 'min-h-0 w-1/2 min-w-0 overflow-y-auto'
                    : 'min-h-0 min-w-0 flex-1 overflow-y-auto'
                }
                style={{ paddingBottom: 'calc(2rem + env(safe-area-inset-bottom))' }}
              >
                <SongMetadataStrip
                  song={song}
                  folders={folders}
                  allTagSuggestions={allTagSuggestions}
                />

                <BlockStack
                  song={song}
                  poppedOutPdfBlockId={poppedOutPdfBlockId}
                  onPopOutPdf={handlePopOutPdf}
                  onDockInlinePdf={handleDockInlinePdf}
                />
              </div>

              {poppedOutPdfBlock && (
                <PdfSideReader
                  block={poppedOutPdfBlock}
                  isDesktop={isDesktop}
                  onClose={handleDockInlinePdf}
                />
              )}
            </div>

            {confirmDeleteOpen && (
              <Modal
                open
                onClose={() => setConfirmDeleteOpen(false)}
                title={`Move “${song.title}” to Bin?`}
                size="sm"
                mobileSheet
                modalId="delete-song-modal"
                footer={
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteOpen(false)}
                      className="min-h-[44px] rounded-md px-3 py-1.5 text-xs font-medium text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200 md:min-h-[34px]"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={deleting}
                      onClick={() => void handleDeleteSong()}
                      className="min-h-[44px] rounded-md bg-rose-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50 md:min-h-[34px]"
                    >
                      {deleting ? 'Moving to Bin…' : 'Move to Bin'}
                    </button>
                  </div>
                }
              >
                <div className="flex items-start gap-3">
                  <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-500/15 text-rose-400">
                    <AlertTriangle className="h-4 w-4" />
                  </span>
                  <p className="text-xs leading-relaxed text-zinc-400">
                    This song will be moved to the Bin where it can be restored anytime (Bin holds
                    up to 30 deleted songs &amp; folders).
                  </p>
                </div>
              </Modal>
            )}

            {deleteAffectedSetlists && (
              <DeleteSongInSetlistModal
                open
                song={song}
                affectedSetlists={deleteAffectedSetlists}
                onClose={() => setDeleteAffectedSetlists(null)}
                onDeleted={() => {
                  audioCoordinator.pauseAll();
                  setPoppedOutPdfBlockId(null);
                  setAutoCollapsedByPdf(false);
                  navigate(traversal?.backTo ?? '/', { replace: true });
                }}
              />
            )}

            {shareOpen && (
              <ShareModal
                open
                target={{ kind: 'song', songId: song.id }}
                onClose={() => setShareOpen(false)}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}

export default SongPage;
