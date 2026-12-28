import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  ArrowUpDown,
  ChevronDown,
  ChevronUp,
  Layers,
  LayoutGrid,
  LayoutList,
  MoreHorizontal,
  Music2,
  Pencil,
  Plus,
  Search,
  Share2,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { FolderIconGlyph } from '../config/folderIcons';
import { STATUS_STYLE } from '../config/statusStyles';
import {
  useAllTags,
  useBinCount,
  useFolders,
  useLocalOnlySongIds,
  useSongs,
} from '../db/hooks';
import {
  deleteSong,
  findActiveSetlistsReferencingSong,
  removeSongCover,
  setSongCover,
  updateFolder,
  updateSong,
} from '../db/mutations';
import { SONG_STATUS_OPTIONS, type Folder, type Setlist, type Song } from '../db/schema';
import { useLibraryFilter } from '../context/LibraryFilterContext';
import { useOverlay } from '../context/OverlayContext';
import { useSync } from '../context/SyncContext';
import { useIsDesktop } from '../hooks/useMediaQuery';
import type { ShareBundleTarget } from '../sync/shareBundle';
import { formatUserError } from '../utils/errors';
import { extractBlueprintFromSong } from '../utils/folderBlueprint';
import {
  filterAndSortLibrarySongs,
  LIBRARY_SORT_OPTIONS,
} from '../utils/libraryState';
import { DeleteSongInSetlistModal } from '../components/DeleteSongInSetlistModal';
import { DropBundleOverlay } from '../components/DropBundleOverlay';
import { routeDroppedFilesToIntake } from '../utils/intake/dropRouting';
import { ShareModal } from '../components/ShareModal';
import { FolderBar } from '../components/library/FolderBar';
import { DeleteFolderModal, FolderModal } from '../components/library/FolderModal';
import { ReorderFoldersModal } from '../components/library/ReorderFoldersModal';
import { SearchInput } from '../components/library/SearchInput';
import { SongGridCard } from '../components/library/SongGridCard';
import { SongRow } from '../components/library/SongRow';
import { TagFilterBar } from '../components/library/TagFilterBar';
import { AddSongToSetlistModal } from '../components/setlists/AddSongToSetlistModal';
import { DropdownMenu, type DropdownMenuItem } from '../components/ui/DropdownMenu';
import { Modal } from '../components/ui/Modal';

export function LibraryPage() {
  const isDesktop = useIsDesktop();
  const folders = useFolders();
  const songs = useSongs();
  const localOnlySongIds = useLocalOnlySongIds();
  const { activeConnection } = useSync();
  const hasCloudProvider = Boolean(activeConnection);
  const binCount = useBinCount();
  const {
    activeFolderId,
    setActiveFolderId,
    searchQuery,
    setSearchQuery,
    selectedTags,
    toggleTag,
    isTagSelected,
    statusFilter,
    setStatusFilter,
    sortBy,
    setSortBy,
    viewMode,
    setViewMode,
    clearFilters,
    hasActiveFilters,
    activeFilterCount,
    setOrderedSongIds,
    recentSongs,
    openNewSongModal,
  } = useLibraryFilter();
  const { openBin, triggerImportPicker, openImportFile, openFolderIntake, showGlobalNotice } =
    useOverlay();

  const coverFileInputRef = useRef<HTMLInputElement>(null);
  const coverTargetSongRef = useRef<Song | null>(null);

  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false);
  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [reorderFoldersOpen, setReorderFoldersOpen] = useState(false);
  const [editingFolder, setEditingFolder] = useState<Folder | null>(null);
  const [deletingFolder, setDeletingFolder] = useState<Folder | null>(null);
  const [shareTarget, setShareTarget] = useState<ShareBundleTarget | null>(null);
  const [movingSong, setMovingSong] = useState<Song | null>(null);
  const [addToSetlistSong, setAddToSetlistSong] = useState<Song | null>(null);

  const [deletingSongInSetlist, setDeletingSongInSetlist] = useState<{
    song: Song;
    setlists: Setlist[];
  } | null>(null);

  const activeSongs = useMemo(() => songs ?? [], [songs]);

  const folderMap = useMemo(() => {
    const map = new Map<string, Folder>();
    for (const f of folders) map.set(f.id, f);
    return map;
  }, [folders]);

  const songCountByFolder = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of activeSongs) {
      if (s.folderId) {
        map.set(s.folderId, (map.get(s.folderId) ?? 0) + 1);
      }
    }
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

  // Adaptive Cover Column: hidden completely when 0 songs in view have covers; 40x40px when >= 1
  const showCoverColumn = useMemo(
    () => filteredSongs.some((s) => Boolean(s.coverMediaId)),
    [filteredSongs],
  );

  // Persist ordered song IDs so Prev/Next traversal inside SongPage matches exact sort & filter order
  useEffect(() => {
    if (songs === undefined) return;
    setOrderedSongIds(filteredSongs.map((s) => s.id));
  }, [songs, filteredSongs, setOrderedSongIds]);

  const deletingFolderSongCount = useMemo(() => {
    if (!deletingFolder) return 0;
    return activeSongs.filter((s) => s.folderId === deletingFolder.id).length;
  }, [deletingFolder, activeSongs]);

  const activeFolderObj =
    activeFolderId !== 'all' && activeFolderId !== 'unfiled'
      ? folderMap.get(activeFolderId) ?? null
      : null;

  const activeImportFolderId = activeFolderObj ? activeFolderObj.id : null;

  const handleRequestDeleteSong = async (song: Song) => {
    try {
      const referencingSetlists = await findActiveSetlistsReferencingSong(song.id);
      if (referencingSetlists.length > 0) {
        setDeletingSongInSetlist({ song, setlists: referencingSetlists });
      } else {
        await deleteSong(song.id);
        showGlobalNotice('success', `Moved “${song.title}” to Bin.`);
      }
    } catch (err) {
      showGlobalNotice('error', formatUserError(err, 'Failed to move song to Bin.'));
    }
  };

  const handleTriggerSetCover = (song: Song) => {
    coverTargetSongRef.current = song;
    coverFileInputRef.current?.click();
  };

  const handleCoverFilePicked = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    const target = coverTargetSongRef.current;
    coverTargetSongRef.current = null;
    if (!file || !target) return;

    try {
      await setSongCover(target.id, file);
      showGlobalNotice('success', `Updated cover for “${target.title}”.`);
    } catch (err) {
      showGlobalNotice('error', formatUserError(err, 'Failed to set song cover.'));
    }
  };

  const handleRemoveCover = async (song: Song) => {
    try {
      await removeSongCover(song.id);
      showGlobalNotice('success', `Removed cover from “${song.title}”.`);
    } catch (err) {
      showGlobalNotice('error', formatUserError(err, 'Failed to remove cover.'));
    }
  };

  const handleMoveSongToFolder = async (song: Song, folderId: string | null) => {
    try {
      await updateSong(song.id, { folderId });
      setMovingSong(null);
      const targetName = folderId ? folderMap.get(folderId)?.name ?? 'folder' : 'Unfiled';
      showGlobalNotice('success', `Moved “${song.title}” to ${targetName}.`);
    } catch (err) {
      showGlobalNotice('error', formatUserError(err, 'Failed to move song.'));
    }
  };

  const handleUseAsFolderDefault = async (song: Song) => {
    if (!song.folderId) return;
    const blueprint = extractBlueprintFromSong(song);
    if (!blueprint) return;
    try {
      await updateFolder(song.folderId, { defaultBlueprint: blueprint });
      const folderName = folderMap.get(song.folderId)?.name ?? 'folder';
      showGlobalNotice('success', `Saved layout as default for “${folderName}”.`);
    } catch (err) {
      showGlobalNotice('error', formatUserError(err, 'Failed to save folder default.'));
    }
  };

  const handleClearFolderDefault = async (folder: Folder) => {
    try {
      await updateFolder(folder.id, { defaultBlueprint: null });
      showGlobalNotice('success', `Cleared default layout for “${folder.name}”.`);
    } catch (err) {
      showGlobalNotice('error', formatUserError(err, 'Failed to clear folder default.'));
    }
  };

  const handleDropFilesToFolder = (files: File[], targetFolderId: string | null) => {
    routeDroppedFilesToIntake(files, targetFolderId, {
      openImportFile,
      openFolderIntake,
      showGlobalNotice,
    });
  };

  const songListPlusItems: DropdownMenuItem[] = [
    {
      id: 'new-song',
      label: 'New Song',
      icon: <Music2 className="h-3.5 w-3.5 text-accent" />,
      onSelect: () => openNewSongModal('blank'),
      testId: 'library-plus-new-song',
    },
    {
      id: 'search-song-template',
      label: 'Search song info template',
      icon: <Search className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => openNewSongModal('template'),
      testId: 'library-plus-search-template',
    },
    {
      id: 'import-bundle',
      label: 'Import .whipleash',
      description: activeFolderObj ? `Into “${activeFolderObj.name}”` : undefined,
      icon: <Upload className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => triggerImportPicker(activeImportFolderId),
      separatorBefore: true,
      testId: 'library-plus-import',
    },
  ];

  const activeFolderOverflowItems: DropdownMenuItem[] = activeFolderObj
    ? [
        {
          id: 'rename-folder',
          label: 'Edit Folder',
          icon: <Pencil className="h-3.5 w-3.5 text-ink-secondary" />,
          onSelect: () => {
            setEditingFolder(activeFolderObj);
            setFolderModalOpen(true);
          },
          testId: 'active-folder-rename-btn',
        },
        ...(folders.length >= 2
          ? [
              {
                id: 'reorder-folders',
                label: 'Reorder folders',
                icon: <ArrowUpDown className="h-3.5 w-3.5 text-ink-secondary" />,
                onSelect: () => setReorderFoldersOpen(true),
                testId: 'active-folder-reorder-btn',
              },
            ]
          : []),
        ...(activeFolderObj.defaultBlueprint
          ? [
              {
                id: 'clear-folder-default',
                label: 'Clear folder default',
                icon: <Layers className="h-3.5 w-3.5 text-ink-secondary" />,
                onSelect: () => void handleClearFolderDefault(activeFolderObj),
                testId: 'active-folder-clear-default-btn',
              },
            ]
          : []),
        {
          id: 'delete-folder',
          label: 'Delete Folder',
          icon: <Trash2 className="h-3.5 w-3.5" />,
          danger: true,
          separatorBefore: true,
          onSelect: () => setDeletingFolder(activeFolderObj),
          testId: 'active-folder-delete-btn',
        },
      ]
    : [];

  return (
    <DropBundleOverlay
      defaultFolderId={activeImportFolderId}
      targetFolderName={activeFolderObj?.name ?? null}
      className="relative flex h-full w-full flex-col overflow-hidden bg-canvas"
    >
      {/* Hidden Cover Image File Picker for Row Actions */}
      <input
        ref={coverFileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/gif"
        onChange={(e) => void handleCoverFilePicked(e)}
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
      />

      {/* Unified max-w-5xl Toolbar Band (FolderBar + Active Folder Sub-Header + Control Strip + Collapsible Drawer) */}
      <div
        className="shrink-0 border-b border-border-subtle bg-surface-1 px-4 py-3 md:px-6"
        style={{
          paddingLeft: 'max(1rem, env(safe-area-inset-left))',
          paddingRight: 'max(1rem, env(safe-area-inset-right))',
        }}
      >
        <div className="mx-auto w-full max-w-5xl space-y-2.5">
          {/* 1. Adaptive Custom-Icon FolderBar */}
          <FolderBar
            folders={folders}
            songs={activeSongs}
            activeFolderId={activeFolderId}
            onSelectFolder={setActiveFolderId}
            onCreateFolder={() => {
              setEditingFolder(null);
              setFolderModalOpen(true);
            }}
            onReorderFolders={() => setReorderFoldersOpen(true)}
            onImportBundle={() => triggerImportPicker(activeImportFolderId)}
            onDropFilesToFolder={handleDropFilesToFolder}
          />

          {/* 2. Quiet Active Folder Sub-Header (when a specific folder is selected) */}
          {activeFolderObj && (
            <div
              data-testid="active-folder-subheader"
              className="flex items-center justify-between gap-2 rounded-lg border border-border-subtle bg-canvas px-3 py-1.5"
            >
              <div className="flex min-w-0 items-center gap-2">
                <FolderIconGlyph
                  icon={activeFolderObj.icon}
                  color={activeFolderObj.color}
                  className={`h-4 w-4 shrink-0 ${activeFolderObj.color ? '' : 'text-accent'}`}
                />
                <span className="truncate text-xs font-semibold text-ink-primary">
                  {activeFolderObj.name}
                </span>
                <span className="shrink-0 text-xs text-ink-secondary tabular-nums">
                  ({folderScopedSongs.length})
                </span>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  data-testid="share-folder-btn"
                  onClick={() => setShareTarget({ kind: 'folder', folderId: activeFolderObj.id })}
                  title={`Share folder “${activeFolderObj.name}”`}
                  aria-label={`Share folder ${activeFolderObj.name}`}
                  className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-accent fine-md:min-h-[32px] fine-md:min-w-0"
                >
                  <Share2 className="h-4 w-4 fine-md:h-3.5 fine-md:w-3.5" />
                  <span className="hidden sm:inline">Share</span>
                </button>

                <DropdownMenu
                  align="right"
                  menuLabel={`Folder options for ${activeFolderObj.name}`}
                  items={activeFolderOverflowItems}
                  trigger={({ toggle, ariaProps }) => (
                    <button
                      type="button"
                      data-testid="active-folder-more-btn"
                      onClick={toggle}
                      aria-label={`More options for ${activeFolderObj.name}`}
                      {...ariaProps}
                      className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary fine-md:min-h-[32px] fine-md:min-w-[32px]"
                    >
                      <MoreHorizontal className="h-4 w-4" />
                    </button>
                  )}
                />
              </div>
            </div>
          )}

          {/* 3. Control Strip: Full-width Search row on < sm, compact 1-line row on >= sm */}
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <SearchInput value={searchQuery} onChange={setSearchQuery} />

            <div className="flex min-w-0 items-center gap-1.5 sm:shrink-0 sm:gap-2">
              {/* Sort Dropdown (5 modes persisted in whipleash:libraryContext) */}
              <DropdownMenu
                align="right"
                menuLabel="Sort songs"
                menuWidthClass="w-48"
                menuTestId="library-sort-menu"
                items={LIBRARY_SORT_OPTIONS.map((opt) => ({
                  id: `sort-${opt.value}`,
                  label: opt.label,
                  icon: (
                    <span
                      aria-hidden="true"
                      className={`h-1.5 w-1.5 rounded-full ${
                        sortBy === opt.value ? 'bg-accent-bg' : 'bg-transparent'
                      }`}
                    />
                  ),
                  onSelect: () => setSortBy(opt.value),
                }))}
                trigger={({ toggle, ariaProps }) => (
                  <button
                    type="button"
                    data-testid="library-sort-select"
                    onClick={toggle}
                    aria-label="Sort songs"
                    {...ariaProps}
                    className="inline-flex min-h-[44px] min-w-0 flex-1 items-center justify-between gap-1 rounded-lg border border-border-subtle bg-canvas px-2.5 py-1.5 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-2 sm:flex-none fine-md:min-h-[36px]"
                  >
                    <span className="inline-flex min-w-0 items-center gap-1.5">
                      <ArrowUpDown className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
                      <span className="truncate">
                        {LIBRARY_SORT_OPTIONS.find((o) => o.value === sortBy)?.label ?? 'Sort'}
                      </span>
                    </span>
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
                  </button>
                )}
              />

              {/* Collapsible Filter / Tags Drawer Button */}
              <button
                type="button"
                data-testid="library-filter-drawer-btn"
                aria-expanded={filterDrawerOpen}
                aria-label={activeFilterCount > 0 ? `Filter songs (${activeFilterCount} active)` : 'Filter songs'}
                onClick={() => setFilterDrawerOpen((v) => !v)}
                className={`inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors fine-md:min-h-[36px] fine-md:min-w-0 ${
                  filterDrawerOpen || activeFilterCount > 0
                    ? 'border-accent-border bg-accent-soft text-accent'
                    : 'border-border-subtle bg-canvas text-ink-secondary hover:bg-surface-2 hover:text-ink-primary'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
                <span className="hidden sm:inline">Filter</span>
                {activeFilterCount > 0 && (
                  <span className="rounded-full bg-accent-soft px-1.5 py-0.5 text-[11px] font-semibold text-accent tabular-nums leading-none ring-1 ring-accent-border">
                    {activeFilterCount}
                  </span>
                )}
                {filterDrawerOpen ? (
                  <ChevronUp className="hidden h-3.5 w-3.5 sm:inline" />
                ) : (
                  <ChevronDown className="hidden h-3.5 w-3.5 sm:inline" />
                )}
              </button>

              {/* [List | Grid] Segmented View Toggle (persisted in whipleash:libraryContext.viewMode) */}
              <div
                role="group"
                aria-label="Library view"
                data-testid="library-view-toggle"
                className="inline-flex shrink-0 items-center overflow-hidden rounded-lg border border-border-subtle bg-canvas p-0 fine-md:p-0.5"
              >
                <button
                  type="button"
                  data-testid="library-view-list-btn"
                  aria-pressed={viewMode === 'list'}
                  aria-label="List view"
                  title="List view"
                  onClick={() => setViewMode('list')}
                  className={`inline-flex h-11 w-11 select-none items-center justify-center border-r border-border-subtle transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent fine-md:h-[30px] fine-md:w-8 fine-md:rounded-md fine-md:border-r-0 ${
                    viewMode === 'list'
                      ? 'bg-surface-2 text-ink-primary fine-md:ring-1 fine-md:ring-inset fine-md:ring-border-strong'
                      : 'text-ink-secondary hover:bg-surface-2/60 hover:text-ink-primary'
                  }`}
                >
                  <LayoutList className="h-4 w-4 fine-md:h-3.5 fine-md:w-3.5" />
                </button>
                <button
                  type="button"
                  data-testid="library-view-grid-btn"
                  aria-pressed={viewMode === 'grid'}
                  aria-label="Grid view"
                  title="Grid view"
                  onClick={() => setViewMode('grid')}
                  className={`inline-flex h-11 w-11 select-none items-center justify-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent fine-md:h-[30px] fine-md:w-8 fine-md:rounded-md ${
                    viewMode === 'grid'
                      ? 'bg-surface-2 text-ink-primary fine-md:ring-1 fine-md:ring-inset fine-md:ring-border-strong'
                      : 'text-ink-secondary hover:bg-surface-2/60 hover:text-ink-primary'
                  }`}
                >
                  <LayoutGrid className="h-4 w-4 fine-md:h-3.5 fine-md:w-3.5" />
                </button>
              </div>

              {/* Library Song List + Dropdown (hidden on < sm where mobile top bar + FolderBar already provide +) */}
              <DropdownMenu
                align="right"
                menuLabel="Add song or import"
                menuWidthClass="w-60"
                menuTestId="library-plus-menu"
                items={songListPlusItems}
                trigger={({ toggle, ariaProps }) => (
                  <button
                    type="button"
                    data-testid="library-plus-btn"
                    onClick={toggle}
                    aria-label="New song or import"
                    {...ariaProps}
                    className="hidden min-h-[44px] min-w-[44px] shrink-0 items-center justify-center gap-1 rounded-lg border border-border-subtle bg-canvas px-2.5 py-1.5 text-xs font-semibold text-ink-primary transition-colors hover:border-border-strong hover:bg-surface-2 sm:inline-flex fine-md:min-h-[36px] fine-md:min-w-0"
                  >
                    <Plus className="h-4 w-4 stroke-[2.5] fine-md:h-3.5 fine-md:w-3.5" />
                    <span>Add</span>
                  </button>
                )}
              />
            </div>
          </div>

          {/* Active Dismissible Filter Chips (Always visible even when drawer is collapsed) */}
          {!filterDrawerOpen && activeFilterCount > 0 && (
            <div
              data-testid="library-active-filter-chips"
              className="flex flex-wrap items-center gap-1.5"
            >
              {statusFilter !== 'all' && (
                <button
                  type="button"
                  onClick={() => setStatusFilter('all')}
                  className={`inline-flex min-h-[44px] items-center gap-1 rounded-full px-3 py-1 text-xs font-medium ring-1 fine-md:min-h-[28px] fine-md:px-2.5 fine-md:py-0.5 fine-md:text-[11px] ${STATUS_STYLE[statusFilter].badgeClass}`}
                >
                  <span>Status: {STATUS_STYLE[statusFilter].label}</span>
                  <X className="h-3 w-3" />
                </button>
              )}
              {selectedTags.map((tag) => (
                <button
                  key={tag.toLowerCase()}
                  type="button"
                  onClick={() => toggleTag(tag)}
                  className="inline-flex min-h-[44px] items-center gap-1 rounded-full bg-accent-soft px-3 py-1 text-xs font-medium text-accent ring-1 ring-accent-border fine-md:min-h-[28px] fine-md:px-2.5 fine-md:py-0.5 fine-md:text-[11px]"
                >
                  <span>#{tag}</span>
                  <X className="h-3 w-3" />
                </button>
              ))}
              <button
                type="button"
                onClick={clearFilters}
                className="inline-flex min-h-[44px] items-center px-2 text-xs font-medium text-ink-secondary underline underline-offset-2 hover:text-ink-primary fine-md:min-h-[28px] fine-md:px-1 fine-md:text-[11px]"
              >
                Clear all
              </button>
            </div>
          )}

          {/* 4. Collapsible Status + Multi-Tag Filter Drawer */}
          {filterDrawerOpen && (
            <div
              data-testid="library-filter-drawer"
              className="space-y-3 rounded-xl border border-border-subtle bg-canvas p-3"
            >
              {/* Status Filter Pills */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-[11px] font-medium uppercase tracking-wider text-ink-muted">
                  Status
                </span>
                <button
                  type="button"
                  aria-pressed={statusFilter === 'all'}
                  onClick={() => setStatusFilter('all')}
                  className={`min-h-[44px] min-w-[44px] rounded-full px-3 py-1 text-xs font-medium ring-1 transition-colors fine-md:min-h-[30px] fine-md:min-w-0 fine-md:px-2.5 fine-md:py-0.5 fine-md:text-[11px] ${
                    statusFilter === 'all'
                      ? 'bg-accent-soft text-accent ring-accent-border'
                      : 'bg-surface-2 text-ink-secondary ring-border-subtle hover:bg-surface-hover hover:text-ink-primary'
                  }`}
                >
                  All
                </button>
                {SONG_STATUS_OPTIONS.map((opt) => {
                  const active = statusFilter === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      data-testid={`status-filter-${opt.value}`}
                      aria-pressed={active}
                      onClick={() => setStatusFilter(active ? 'all' : opt.value)}
                      className={`min-h-[44px] rounded-full px-3 py-1 text-xs font-medium ring-1 transition-colors fine-md:min-h-[30px] fine-md:px-2.5 fine-md:py-0.5 fine-md:text-[11px] ${
                        active
                          ? STATUS_STYLE[opt.value].activeFilterClass
                          : 'bg-surface-2 text-ink-secondary ring-border-subtle hover:bg-surface-hover hover:text-ink-primary'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              {/* Multi-Tag AND Bar */}
              <div className="max-h-36 overflow-y-auto">
                {scopedTags.length === 0 && selectedTags.length === 0 ? (
                  <p className="text-xs text-ink-muted">
                    No tags in this view yet. Add tags inside a song to filter here.
                  </p>
                ) : (
                  <TagFilterBar
                    tags={scopedTags}
                    selectedTags={selectedTags}
                    onToggleTag={toggleTag}
                    hasActiveFilters={hasActiveFilters}
                    onClearFilters={clearFilters}
                  />
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Song List on Unified max-w-5xl Centered Axis */}
      <div
        className="min-h-0 flex-1 overflow-y-auto px-0 md:px-6"
        style={{
          paddingBottom: 'calc(4.5rem + env(safe-area-inset-bottom))',
          paddingLeft: isDesktop ? 'max(1.5rem, env(safe-area-inset-left))' : 'env(safe-area-inset-left)',
          paddingRight: isDesktop ? 'max(1.5rem, env(safe-area-inset-right))' : 'env(safe-area-inset-right)',
        }}
      >
        <div className="mx-auto w-full max-w-5xl">
          {songs === undefined ? (
            <div className="flex h-40 items-center justify-center text-xs text-ink-secondary">
              Loading library…
            </div>
          ) : filteredSongs.length === 0 ? (
            <div className="mx-auto flex max-w-sm flex-col items-center justify-center px-6 py-16 text-center">
              <span className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-border-subtle bg-surface-1 text-ink-muted">
                <Music2 className="h-5 w-5" />
              </span>
              {hasActiveFilters ? (
                <>
                  <p className="text-sm font-medium text-ink-primary">No matching songs</p>
                  <p className="mt-1 text-xs text-ink-secondary">
                    Search matches title, artist, and tags; filters use multi-tag AND matching.
                  </p>
                  <button
                    type="button"
                    onClick={clearFilters}
                    className="mt-4 min-h-[44px] rounded-md border border-border-strong bg-surface-2 px-3.5 py-1.5 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover fine-md:min-h-[36px]"
                  >
                    Clear filters
                  </button>
                </>
              ) : (
                <>
                  <p className="text-sm font-medium text-ink-primary">
                    {activeFolderId === 'all'
                      ? 'Your songbook is empty'
                      : activeFolderId === 'unfiled'
                        ? 'No unfiled songs'
                        : 'No songs in this folder'}
                  </p>
                  <p className="mt-1 text-xs text-ink-secondary">
                    Add a song with just a title, drop charts or audio here, or use + to import a
                    song list.
                  </p>
                  <button
                    type="button"
                    onClick={() => openNewSongModal('blank')}
                    className="mt-4 inline-flex min-h-[44px] items-center gap-1.5 rounded-md border border-border-subtle bg-surface-2 px-3.5 py-1.5 text-xs font-semibold text-ink-primary transition-colors hover:border-border-strong hover:bg-surface-hover fine-md:min-h-[36px]"
                  >
                    <span>New Song</span>
                  </button>
                </>
              )}
            </div>
          ) : (
            <div
              data-testid={viewMode === 'grid' ? 'library-song-grid' : 'library-song-list'}
              data-view-mode={viewMode}
              data-has-covers={String(showCoverColumn)}
            >
              <div className="flex items-center justify-between border-b border-border-subtle px-4 py-1.5 text-[11px] font-medium text-ink-secondary md:px-0">
                <span className="tabular-nums">
                  {filteredSongs.length} {filteredSongs.length === 1 ? 'song' : 'songs'}
                  {activeFolderObj
                    ? ` in ${activeFolderObj.name}`
                    : activeFolderId === 'unfiled'
                      ? ' unfiled'
                      : ''}
                </span>
                {selectedTags.length > 0 && (
                  <span className="text-accent">
                    Matching all {selectedTags.length} selected{' '}
                    {selectedTags.length === 1 ? 'tag' : 'tags'}
                  </span>
                )}
              </div>

              {viewMode === 'grid' ? (
                <div className="grid grid-cols-2 gap-3 px-4 py-3 sm:grid-cols-3 lg:grid-cols-4 md:px-0 md:py-4">
                  {filteredSongs.map((song) => (
                    <SongGridCard
                      key={song.id}
                      song={song}
                      folder={song.folderId ? folderMap.get(song.folderId) : undefined}
                      showFolderBadge={activeFolderId === 'all'}
                      isLocalOnly={hasCloudProvider && localOnlySongIds.has(song.id)}
                      linkState={{
                        fromLibrary: true,
                        orderedSongIds: filteredSongs.map((s) => s.id),
                      }}
                      onShareSong={(s) => setShareTarget({ kind: 'song', songId: s.id })}
                      onSetCover={handleTriggerSetCover}
                      onRemoveCover={(s) => void handleRemoveCover(s)}
                      onMoveFolder={(s) => setMovingSong(s)}
                      onAddToSetlist={(s) => setAddToSetlistSong(s)}
                      onUseAsFolderDefault={(s) => void handleUseAsFolderDefault(s)}
                      onDeleteSong={(s) => void handleRequestDeleteSong(s)}
                    />
                  ))}
                </div>
              ) : (
                filteredSongs.map((song) => (
                  <SongRow
                    key={song.id}
                    song={song}
                    folder={song.folderId ? folderMap.get(song.folderId) : undefined}
                    showFolderBadge={activeFolderId === 'all'}
                    showCoverColumn={showCoverColumn}
                    isLocalOnly={hasCloudProvider && localOnlySongIds.has(song.id)}
                    linkState={{
                      fromLibrary: true,
                      orderedSongIds: filteredSongs.map((s) => s.id),
                    }}
                    isTagSelected={isTagSelected}
                    onToggleTag={toggleTag}
                    onShareSong={(s) => setShareTarget({ kind: 'song', songId: s.id })}
                    onSetCover={handleTriggerSetCover}
                    onRemoveCover={(s) => void handleRemoveCover(s)}
                    onMoveFolder={(s) => setMovingSong(s)}
                    onAddToSetlist={(s) => setAddToSetlistSong(s)}
                    onUseAsFolderDefault={(s) => void handleUseAsFolderDefault(s)}
                    onDeleteSong={(s) => void handleRequestDeleteSong(s)}
                  />
                ))
              )}
            </div>
          )}

          {/* Mobile Footer Bin Link */}
          {!isDesktop && (
            <div className="mt-4 px-4 pb-2">
              <button
                type="button"
                data-testid="library-mobile-bin-footer-btn"
                onClick={openBin}
                className="flex min-h-[46px] w-full items-center justify-between gap-2 rounded-xl border border-border-subtle bg-surface-1 px-3.5 py-2.5 text-left text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary"
              >
                <span className="flex items-center gap-2.5">
                  <Trash2 className="h-4 w-4 text-ink-muted" />
                  <span>Bin (Deleted Songs &amp; Folders)</span>
                </span>
                {binCount > 0 && (
                  <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-semibold text-accent tabular-nums ring-1 ring-accent-border">
                    {binCount}
                  </span>
                )}
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Conditionally Mounted Modals */}
      {folderModalOpen && (
        <FolderModal
          open
          folder={editingFolder}
          onClose={() => setFolderModalOpen(false)}
        />
      )}

      {reorderFoldersOpen && (
        <ReorderFoldersModal
          open
          folders={folders}
          songCountByFolder={songCountByFolder}
          onClose={() => setReorderFoldersOpen(false)}
        />
      )}

      {deletingFolder && (
        <DeleteFolderModal
          folder={deletingFolder}
          songCount={deletingFolderSongCount}
          onClose={() => setDeletingFolder(null)}
          onDeleted={(deletedId) => {
            if (activeFolderId === deletedId) {
              setActiveFolderId('all');
            }
          }}
        />
      )}

      {shareTarget && (
        <ShareModal open target={shareTarget} onClose={() => setShareTarget(null)} />
      )}

      {movingSong && (
        <Modal
          open
          onClose={() => setMovingSong(null)}
          title={`Move “${movingSong.title}”`}
          size="sm"
          mobileSheet
          modalId="move-song-folder-modal"
        >
          <div className="space-y-1.5">
            <button
              type="button"
              onClick={() => void handleMoveSongToFolder(movingSong, null)}
              className={`flex min-h-[44px] w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-xs font-medium transition-colors ${
                movingSong.folderId === null
                  ? 'border-accent-border bg-accent-soft text-accent'
                  : 'border-border-subtle bg-canvas text-ink-primary hover:bg-surface-2'
              }`}
            >
              <span>Unfiled</span>
              {movingSong.folderId === null && <span className="text-[11px]">Current</span>}
            </button>
            {folders.map((folder) => {
              const current = movingSong.folderId === folder.id;
              return (
                <button
                  key={folder.id}
                  type="button"
                  onClick={() => void handleMoveSongToFolder(movingSong, folder.id)}
                  className={`flex min-h-[44px] w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs font-medium transition-colors ${
                    current
                      ? 'border-accent-border bg-accent-soft text-accent'
                      : 'border-border-subtle bg-canvas text-ink-primary hover:bg-surface-2'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <FolderIconGlyph
                      icon={folder.icon}
                      color={folder.color}
                      className="h-3.5 w-3.5 shrink-0"
                    />
                    <span className="truncate">{folder.name}</span>
                  </span>
                  {current && <span className="shrink-0 text-[11px]">Current</span>}
                </button>
              );
            })}
          </div>
        </Modal>
      )}

      {addToSetlistSong && (
        <AddSongToSetlistModal
          song={addToSetlistSong}
          onClose={() => setAddToSetlistSong(null)}
          onAdded={(setlistName) => {
            showGlobalNotice('success', `Added “${addToSetlistSong.title}” to “${setlistName}”.`);
          }}
        />
      )}

      {deletingSongInSetlist && (
        <DeleteSongInSetlistModal
          open
          song={deletingSongInSetlist.song}
          affectedSetlists={deletingSongInSetlist.setlists}
          onClose={() => setDeletingSongInSetlist(null)}
          onDeleted={() => {
            showGlobalNotice('success', `Moved “${deletingSongInSetlist.song.title}” to Bin.`);
          }}
        />
      )}
    </DropBundleOverlay>
  );
}

export default LibraryPage;
