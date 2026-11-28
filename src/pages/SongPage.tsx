import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  PanelLeftClose,
  PanelLeftOpen,
  StickyNote,
  Trash2,
} from 'lucide-react';
import { useAllTags, useFolders, useSetlist, useSong, useSongs } from '../db/hooks';
import type { Song } from '../db/schema';
import { deleteSong, updateSong } from '../db/mutations';
import { useLibraryFilter } from '../context/LibraryFilterContext';
import { useRegisterBlockingModal } from '../context/OverlayContext';
import { useIsDesktop } from '../hooks/useMediaQuery';
import { useSidebarState } from '../hooks/useSidebarState';
import { useShortcuts } from '../hooks/useShortcuts';
import { audioCoordinator } from '../utils/audioCoordinator';
import { filterSongs } from '../utils/songFilter';
import {
  computeLibraryTraversal,
  computeSetlistTraversal,
  type TraversalNeighbor,
} from '../utils/traversal';
import { ResizableSongSidebar } from '../components/song/ResizableSongSidebar';
import { SongMetadataStrip } from '../components/song/SongMetadataStrip';
import { QuickNoteDrawer } from '../components/song/QuickNoteDrawer';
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

  const [quickNoteOpen, setQuickNoteOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');

  // Dual-Mode PDF Side Reader state + < 1440px transient sidebar auto-collapse guard
  const [poppedOutPdfBlockId, setPoppedOutPdfBlockId] = useState<string | null>(null);
  const [autoCollapsedByPdf, setAutoCollapsedByPdf] = useState(false);
  const lastUsedPdfBlockIdRef = useRef<string | null>(null);

  const titleSongIdRef = useRef<string | null>(null);
  const titleDraftRef = useRef('');
  const titleSavedRef = useRef('');
  const titleTimerRef = useRef<number | null>(null);

  // Register delete confirmation modal as Layer 2 blocking modal
  useRegisterBlockingModal('delete-song-modal', confirmDeleteOpen, () =>
    setConfirmDeleteOpen(false),
  );

  const flushTitle = useCallback(() => {
    if (titleTimerRef.current !== null) {
      window.clearTimeout(titleTimerRef.current);
      titleTimerRef.current = null;
    }
    const targetId = titleSongIdRef.current;
    const trimmed = titleDraftRef.current.trim();
    if (targetId && trimmed && trimmed !== titleSavedRef.current) {
      titleSavedRef.current = trimmed;
      void updateSong(targetId, { title: trimmed });
    }
  }, []);

  // Cleanup on song switch (including duplicate items in a setlist) or unmount:
  // pause active audio via AudioCoordinator & close Pop-Out PDF Side Reader (restoring userSidebarOpen)
  useEffect(() => {
    setPoppedOutPdfBlockId(null);
    setAutoCollapsedByPdf(false);
    lastUsedPdfBlockIdRef.current = null;
    audioCoordinator.pauseAll();

    return () => {
      audioCoordinator.pauseAll();
    };
  }, [id, activeItemId]);

  // If the popped-out PDF block was deleted, dock/restore cleanly
  const poppedOutPdfBlock = useMemo(() => {
    if (!song || !poppedOutPdfBlockId) return null;
    return (
      song.blocks.find((b) => b.id === poppedOutPdfBlockId && b.type === 'pdf') ?? null
    );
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
    // Multi-Pane Width Guard: collapse left sidebar transiently if < 1440px WITHOUT mutating localStorage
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

  // Toggle Pop-Out PDF Side Reader (P shortcut): last-used PDF block, else first PDF block, else no-op
  const handleTogglePdfReaderShortcut = useCallback(() => {
    if (!song) return;
    if (poppedOutPdfBlockId) {
      handleDockInlinePdf();
      return;
    }
    const pdfBlocks = song.blocks.filter((b) => b.type === 'pdf' && b.mediaId);
    if (pdfBlocks.length === 0) return;

    const lastId = lastUsedPdfBlockIdRef.current;
    const preferred =
      (lastId ? pdfBlocks.find((b) => b.id === lastId) : undefined) ?? pdfBlocks[0];
    handlePopOutPdf(preferred.id);
  }, [song, poppedOutPdfBlockId, handleDockInlinePdf, handlePopOutPdf]);

  // Build Context-Aware Traversal (Setlist OR Filtered Library)
  const activeSongMap = useMemo(() => {
    const map = new Map<string, Song>();
    for (const s of songs ?? []) map.set(s.id, s);
    return map;
  }, [songs]);

  const libraryOrderedSongs = useMemo(() => {
    const allActive = songs ?? [];
    // Prefer live filtered Library list (hydrated from sessionStorage across reloads)
    const liveFiltered = filterSongs(allActive, {
      activeFolderId,
      searchQuery,
      selectedTags,
      sortBy,
    });

    if (liveFiltered.length > 0 && id && liveFiltered.some((s) => s.id === id)) {
      return liveFiltered;
    }

    // Fallback to router state / persisted orderedSongIds snapshot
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

  // Wire isolated Song View keyboard shortcuts
  useShortcuts({
    PREV_SONG: () => navigateToNeighbor(traversal?.prev),
    NEXT_SONG: () => navigateToNeighbor(traversal?.next),
    BACK_TO_LIST: navigateBack,
    TOGGLE_SIDEBAR: () => {
      if (isDesktop) {
        handleSidebarToggleClick();
      }
    },
    TOGGLE_QUICK_NOTE: () => {
      if (song) setQuickNoteOpen((prev) => !prev);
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
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', onPageHide);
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

  const handleDeleteSong = async () => {
    if (!song) return;
    audioCoordinator.pauseAll();
    setQuickNoteOpen(false);
    setPoppedOutPdfBlockId(null);
    setAutoCollapsedByPdf(false);
    setConfirmDeleteOpen(false);
    await deleteSong(song.id);
    navigate(traversal?.backTo ?? '/', { replace: true });
  };

  const hasQuickNote = Boolean(song && song.quickNote.trim().length > 0);
  const allTagSuggestions = allTags.map((t) => t.label);
  const showDesktopSidebar = isDesktop && userSidebarOpen && !autoCollapsedByPdf;
  const showDesktopPdfSplit = isDesktop && Boolean(poppedOutPdfBlock);

  const positionLabel =
    traversal && traversal.currentIndex >= 0 && traversal.total > 0
      ? `${traversal.currentIndex + 1} / ${traversal.total}`
      : null;

  return (
    <div className="flex h-full w-full overflow-hidden bg-[#09090b]">
      {/* Desktop Master-Detail Docked Sidebar (Setlist Mode OR Filtered Library Mode) */}
      {showDesktopSidebar && id && (
        <ResizableSongSidebar
          activeSongId={id}
          activeSetlist={activeSetlist ?? null}
          activeItemId={activeItemId}
          width={sidebarWidth}
          onResize={setSidebarWidth}
        />
      )}

      {/* Main Song Workspace */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[#09090b]">
        {song === undefined ? (
          <div className="flex flex-1 items-center justify-center text-xs text-zinc-500">
            Loading song…
          </div>
        ) : song === null ? (
          <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
            <p className="text-sm font-medium text-zinc-200">Song not found</p>
            <p className="mt-1 text-xs text-zinc-500">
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
            {/* Song Header + Context-Aware Traversal Bar */}
            <header
              className="shrink-0 border-b border-zinc-800/80 bg-[#111113]"
              style={{
                paddingTop: isDesktop ? undefined : 'env(safe-area-inset-top)',
                paddingLeft: 'env(safe-area-inset-left)',
                paddingRight: 'env(safe-area-inset-right)',
              }}
            >
              {/* Primary Row */}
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

                  {/* Context-Aware Back Button (Desktop & Mobile) */}
                  <button
                    type="button"
                    onClick={navigateBack}
                    title={`Back to ${traversal?.backLabel ?? 'Library'} (B)`}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span>Back</span>
                  </button>

                  {/* Inline Editable Song Title */}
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

                {/* Desktop Inline Prev / Position / Next Traversal Controls */}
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
                        <span className="hidden max-w-[110px] truncate text-[11px] text-zinc-500 xl:inline">
                          · {traversal.next.title}
                        </span>
                      )}
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}

                {/* Right Header Actions: Quick Note + Delete */}
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setQuickNoteOpen((prev) => !prev)}
                    aria-expanded={quickNoteOpen}
                    title="Toggle Quick Note (N)"
                    className={`relative inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                      quickNoteOpen
                        ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/50'
                        : 'bg-[#18181b] text-zinc-200 ring-1 ring-zinc-800 hover:bg-zinc-800 hover:text-white'
                    }`}
                  >
                    <StickyNote className="h-3.5 w-3.5 text-amber-400" />
                    <span className="hidden sm:inline">Quick Note</span>
                    {hasQuickNote && (
                      <span
                        title="Song has a quick note"
                        aria-label="Has quick note"
                        className="h-1.5 w-1.5 rounded-full bg-amber-400 shadow-[0_0_6px_rgba(251,191,36,0.8)]"
                      />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => setConfirmDeleteOpen(true)}
                    title="Delete song"
                    aria-label="Delete song"
                    className="rounded-md p-1.5 text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-rose-400"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>

              {/* Mobile Compact Traversal Sub-Strip (< 768px) */}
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
                        className="ml-1.5 text-zinc-500 tabular-nums"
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
            </header>

            {/* Song Body: 50/50 Split with PDF Side Reader on Desktop, Full Column Otherwise */}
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

              {/* Pop-Out PDF Side Reader (Desktop 50/50 Split OR Mobile Fullscreen h-dvh Modal) */}
              {poppedOutPdfBlock && (
                <PdfSideReader
                  block={poppedOutPdfBlock}
                  isDesktop={isDesktop}
                  onClose={handleDockInlinePdf}
                />
              )}
            </div>

            {/* Dedicated Collapsible Quick-Note Slide-Over Drawer */}
            <QuickNoteDrawer
              open={quickNoteOpen}
              song={song}
              onClose={() => setQuickNoteOpen(false)}
            />

            {/* Soft-Delete Song Confirmation Modal */}
            {confirmDeleteOpen && (
              <div
                className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
                onClick={() => setConfirmDeleteOpen(false)}
                role="dialog"
                aria-modal="true"
                aria-labelledby="delete-song-title"
              >
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="w-full max-w-sm rounded-xl border border-zinc-800 bg-[#111113] p-5 shadow-2xl"
                >
                  <div className="flex items-start gap-3">
                    <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-500/15 text-rose-400">
                      <AlertTriangle className="h-4 w-4" />
                    </span>
                    <div>
                      <h2 id="delete-song-title" className="text-sm font-semibold text-zinc-100">
                        Delete “{song.title}”?
                      </h2>
                      <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                        This song will be removed from your active songbook.
                      </p>
                    </div>
                  </div>
                  <div className="mt-5 flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteOpen(false)}
                      className="rounded-md px-3 py-1.5 text-xs font-medium text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteSong()}
                      className="rounded-md bg-rose-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-500"
                    >
                      Delete Song
                    </button>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
