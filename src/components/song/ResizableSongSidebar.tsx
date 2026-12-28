import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowLeft, ListMusic, Plus, X } from 'lucide-react';
import { useAllTags, useFolders, useSongs } from '../../db/hooks';
import type { Folder, Setlist, Song } from '../../db/schema';
import { useLibraryFilter } from '../../context/LibraryFilterContext';
import { filterAndSortLibrarySongs } from '../../utils/libraryState';
import { MAX_SIDEBAR_WIDTH, MIN_SIDEBAR_WIDTH } from '../../hooks/useSidebarState';
import { SearchInput } from '../library/SearchInput';
import { TagFilterBar } from '../library/TagFilterBar';
import { SongRow } from '../library/SongRow';

interface ResizableSongSidebarProps {
  activeSongId: string;
  activeSetlist?: Setlist | null;
  activeItemId?: string | null;
  width: number;
  onResize: (width: number) => void;
  variant?: 'docked' | 'overlay';
  onClose?: () => void;
}

export function ResizableSongSidebar({
  activeSongId,
  activeSetlist = null,
  activeItemId = null,
  width,
  onResize,
  variant = 'docked',
  onClose,
}: ResizableSongSidebarProps) {
  const isOverlay = variant === 'overlay';
  const navigate = useNavigate();
  const folders = useFolders();
  const songs = useSongs();
  const {
    activeFolderId,
    setActiveFolderId,
    searchQuery,
    setSearchQuery,
    selectedTags,
    toggleTag,
    isTagSelected,
    statusFilter,
    sortBy,
    recentSongs,
    clearFilters,
    hasActiveFilters,
    setOrderedSongIds,
    openNewSongModal,
  } = useLibraryFilter();

  const [isDragging, setIsDragging] = useState(false);
  const dragStateRef = useRef<{ startX: number; startWidth: number } | null>(null);

  const activeSongs = useMemo(() => songs ?? [], [songs]);

  const folderMap = useMemo(() => {
    const map = new Map<string, Folder>();
    for (const f of folders) map.set(f.id, f);
    return map;
  }, [folders]);

  const activeSongMap = useMemo(() => {
    const map = new Map<string, Song>();
    for (const s of activeSongs) map.set(s.id, s);
    return map;
  }, [activeSongs]);

  const folderScopedSongs = useMemo(() => {
    if (activeFolderId === 'all') return activeSongs;
    if (activeFolderId === 'unfiled') return activeSongs.filter((s) => s.folderId === null);
    return activeSongs.filter((s) => s.folderId === activeFolderId);
  }, [activeSongs, activeFolderId]);

  const scopedTags = useAllTags(folderScopedSongs);

  const filteredSongs = useMemo(
    () =>
      filterAndSortLibrarySongs(activeSongs, {
        activeFolderId,
        searchQuery,
        selectedTags,
        status: statusFilter,
        sort: sortBy,
        recentSongs,
      }),
    [activeSongs, activeFolderId, searchQuery, selectedTags, statusFilter, sortBy, recentSongs],
  );

  // Keep Library orderedSongIds synced whenever filters change inside the docked sidebar
  useEffect(() => {
    if (activeSetlist || songs === undefined) return;
    setOrderedSongIds(filteredSongs.map((s) => s.id));
  }, [activeSetlist, songs, filteredSongs, setOrderedSongIds]);

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = { startX: e.clientX, startWidth: width };
    setIsDragging(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!dragStateRef.current) return;
    const delta = e.clientX - dragStateRef.current.startX;
    onResize(dragStateRef.current.startWidth + delta);
  };

  const endDrag = () => {
    if (!dragStateRef.current) return;
    dragStateRef.current = null;
    setIsDragging(false);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  };

  const handleSeparatorKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      onResize(width - 16);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      onResize(width + 16);
    }
  };

  const setlistPlayableCount = useMemo(() => {
    if (!activeSetlist) return 0;
    return activeSetlist.items.filter(
      (item) => item.type === 'song' && activeSongMap.has(item.songId),
    ).length;
  }, [activeSetlist, activeSongMap]);

  const unfiledCount = useMemo(
    () => activeSongs.filter((s) => s.folderId === null).length,
    [activeSongs],
  );

  return (
    <aside
      aria-label={isOverlay ? 'Song list drawer' : 'Docked song list'}
      data-testid={isOverlay ? 'tablet-song-sidebar-drawer' : 'desktop-song-sidebar'}
      style={isOverlay ? { width: 'min(320px, 85vw)' } : { width: `${width}px` }}
      className={`no-print relative flex h-full shrink-0 flex-col border-r border-border-subtle bg-surface-1 ${
        isOverlay ? 'shadow-2xl' : ''
      }`}
    >
      {isOverlay && onClose && (
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle px-3 py-1.5">
          <span className="text-xs font-semibold text-ink-primary">
            {activeSetlist ? activeSetlist.name : 'Songs'}
          </span>
          <button
            type="button"
            data-testid="tablet-sidebar-close-btn"
            onClick={onClose}
            aria-label="Close song list"
            className="inline-flex h-11 w-11 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary fine-md:h-8 fine-md:w-8"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
      {activeSetlist ? (
        <>
          {/* Setlist Context Sidebar Header */}
          <div className="shrink-0 space-y-1.5 border-b border-border-subtle p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-accent">
                <ListMusic className="h-3 w-3" />
                Setlist
              </span>
              <Link
                to={`/setlists/${activeSetlist.id}`}
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary"
              >
                <ArrowLeft className="h-3 w-3" />
                <span>Edit</span>
              </Link>
            </div>
            <p className="truncate text-xs font-semibold text-ink-primary">
              {activeSetlist.name}
            </p>
            <p className="text-[11px] text-ink-secondary tabular-nums">
              {setlistPlayableCount} {setlistPlayableCount === 1 ? 'song' : 'songs'}
            </p>
          </div>

          {/* Ordered Setlist Items */}
          <div
            className="min-h-0 flex-1 overflow-y-auto"
            style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
          >
            {(() => {
              let runningNum = 0;
              return activeSetlist.items.map((item) => {
                if (item.type === 'divider') {
                  return (
                    <div
                      key={item.id}
                      data-sidebar-divider={item.id}
                      className="select-none border-b border-border-subtle bg-surface-2 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-secondary"
                    >
                      {item.label}
                    </div>
                  );
                }

                const song = activeSongMap.get(item.songId);
                if (!song || song.deletedAt !== null) {
                  return (
                    <div
                      key={item.id}
                      data-sidebar-deleted={item.id}
                      className="flex items-center gap-2 border-b border-border-subtle px-3 py-2 text-xs italic text-ink-muted"
                    >
                      <AlertCircle className="h-3 w-3 shrink-0" />
                      <span className="truncate">{item.titleSnapshot || '[Deleted Song]'}</span>
                    </div>
                  );
                }

                runningNum += 1;
                const isSelected = activeItemId
                  ? item.id === activeItemId
                  : song.id === activeSongId;

                return (
                  <button
                    key={item.id}
                    type="button"
                    data-sidebar-item-id={item.id}
                    aria-current={isSelected ? 'page' : undefined}
                    onClick={() => {
                      onClose?.();
                      navigate(
                        `/songs/${song.id}?fromSetlist=${encodeURIComponent(activeSetlist.id)}&item=${encodeURIComponent(item.id)}`,
                      );
                    }}
                    className={`relative flex min-h-[42px] w-full items-center justify-between gap-2 border-b border-border-subtle px-3 py-2 text-left transition-colors ${
                      isSelected
                        ? 'bg-surface-2 text-ink-primary before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-accent'
                        : 'text-ink-primary hover:bg-surface-2/60'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="w-4 shrink-0 text-right font-mono text-[11px] text-ink-muted tabular-nums">
                        {runningNum}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium leading-snug">
                          {song.title}
                        </p>
                        {item.note ? (
                          <p className="truncate text-[11px] font-medium text-accent">
                            {item.note}
                          </p>
                        ) : song.metadata.artist ? (
                          <p className="truncate text-[11px] text-ink-secondary">
                            {song.metadata.artist}
                          </p>
                        ) : null}
                      </div>
                    </div>

                    {song.metadata.tuning && (
                      <span className="shrink-0 text-[11px] font-medium text-ink-secondary">
                        {song.metadata.tuning}
                      </span>
                    )}
                  </button>
                );
              });
            })()}
          </div>
        </>
      ) : (
        <>
          {/* Compact Library Sidebar Controls */}
          <div className="shrink-0 space-y-2 border-b border-border-subtle p-2.5">
            <div className="flex items-center gap-1.5">
              <select
                aria-label="Filter by folder"
                value={activeFolderId}
                onChange={(e) => setActiveFolderId(e.target.value)}
                className="min-w-0 flex-1 rounded-md border border-border-subtle bg-canvas px-2 py-1 text-xs font-medium text-ink-primary focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base"
              >
                <option value="all">All Songs ({activeSongs.length})</option>
                {folders.map((folder) => (
                  <option key={folder.id} value={folder.id}>
                    {folder.name}
                  </option>
                ))}
                <option value="unfiled">Unfiled ({unfiledCount})</option>
              </select>

              <button
                type="button"
                onClick={() => {
                  onClose?.();
                  openNewSongModal('blank');
                }}
                title="New Song"
                aria-label="New Song"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md border border-border-subtle bg-surface-2 text-accent transition-colors hover:border-accent-border hover:bg-accent-soft fine-md:h-7 fine-md:w-7"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
            </div>

            <SearchInput
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder="Filter songs…"
              compact
            />

            {(selectedTags.length > 0 || hasActiveFilters) && (
              <TagFilterBar
                tags={scopedTags.filter((t) =>
                  selectedTags.some((s) => s.toLowerCase() === t.key),
                )}
                selectedTags={selectedTags}
                onToggleTag={toggleTag}
                hasActiveFilters={hasActiveFilters}
                onClearFilters={clearFilters}
                compact
              />
            )}
          </div>

          {/* Filtered Song List */}
          <div
            className="min-h-0 flex-1 overflow-y-auto"
            style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
          >
            <div className="border-b border-border-subtle px-3 py-1 text-[11px] font-medium text-ink-muted tabular-nums">
              {filteredSongs.length} {filteredSongs.length === 1 ? 'song' : 'songs'}
            </div>

            {filteredSongs.length === 0 ? (
              <div className="px-3 py-8 text-center">
                <p className="text-xs text-ink-secondary">No matching songs</p>
                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="mt-2 rounded-md bg-surface-2 px-2.5 py-1 text-[11px] font-medium text-ink-primary hover:bg-surface-hover"
                  >
                    Clear filters
                  </button>
                )}
              </div>
            ) : (
              filteredSongs.map((song) => (
                <div key={song.id} onClick={isOverlay ? onClose : undefined}>
                  <SongRow
                    song={song}
                    folder={song.folderId ? folderMap.get(song.folderId) : undefined}
                    isSelected={song.id === activeSongId}
                    isTagSelected={isTagSelected}
                    onToggleTag={toggleTag}
                    compact
                  />
                </div>
              ))
            )}
          </div>
        </>
      )}

      {/* Right-Edge Drag Resize Handle (220px–420px, docked desktop only) */}
      {!isOverlay && (
        <div
          role="separator"
          tabIndex={0}
          aria-label="Resize song list sidebar"
          aria-orientation="vertical"
          aria-valuemin={MIN_SIDEBAR_WIDTH}
          aria-valuemax={MAX_SIDEBAR_WIDTH}
          aria-valuenow={width}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onKeyDown={handleSeparatorKeyDown}
          className={`group absolute inset-y-0 -right-1 z-20 w-2.5 cursor-col-resize touch-none focus:outline-none ${
            isDragging ? 'bg-accent-soft' : ''
          }`}
        >
          <div
            className={`touch-resize-handle mx-auto h-full w-0.5 transition-colors ${
              isDragging
                ? 'bg-accent'
                : 'bg-transparent group-hover:bg-accent group-focus-visible:bg-accent'
            }`}
          />
        </div>
      )}
    </aside>
  );
}
