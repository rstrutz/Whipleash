import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { useFolders } from '../db/hooks';
import {
  readDefaultRoute,
  readLibraryContext,
  readRecentSongs,
  recordRecentSong,
  writeDefaultRoute,
  writeLibraryContext,
  type DefaultRouteMode,
  type LibraryFolderFilter,
  type LibrarySortBy,
  type LibraryStatusFilter,
  type LibraryViewMode,
  type RecentSongsMap,
} from '../utils/libraryState';

export type NewSongModalMode = 'blank' | 'template';

interface LibraryFilterContextValue {
  activeFolderId: LibraryFolderFilter;
  setActiveFolderId: (folderId: LibraryFolderFilter) => void;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  selectedTags: string[];
  toggleTag: (tag: string) => void;
  isTagSelected: (tag: string) => boolean;
  statusFilter: LibraryStatusFilter;
  setStatusFilter: (status: LibraryStatusFilter) => void;
  sortBy: LibrarySortBy;
  setSortBy: (sort: LibrarySortBy) => void;
  viewMode: LibraryViewMode;
  setViewMode: (mode: LibraryViewMode) => void;
  clearFilters: () => void;
  hasActiveFilters: boolean;
  activeFilterCount: number;
  orderedSongIds: string[];
  setOrderedSongIds: (ids: string[]) => void;
  recentSongs: RecentSongsMap;
  markSongOpened: (songId: string) => void;
  defaultRoute: DefaultRouteMode;
  setDefaultRoute: (mode: DefaultRouteMode) => void;
  isNewSongOpen: boolean;
  newSongInitialMode: NewSongModalMode;
  openNewSongModal: (mode?: NewSongModalMode) => void;
  closeNewSongModal: () => void;
}

const LibraryFilterContext = createContext<LibraryFilterContextValue | null>(null);

export function LibraryFilterProvider({ children }: { children: ReactNode }) {
  const folders = useFolders();
  const initial = useMemo(readLibraryContext, []);

  const [activeFolderId, setActiveFolderId] = useState<LibraryFolderFilter>(
    initial.activeFolderId,
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedTags, setSelectedTags] = useState<string[]>(initial.selectedTags);
  const [statusFilter, setStatusFilter] = useState<LibraryStatusFilter>(initial.status);
  const [sortBy, setSortBy] = useState<LibrarySortBy>(initial.sort);
  const [viewMode, setViewMode] = useState<LibraryViewMode>(initial.viewMode);
  const [orderedSongIds, setOrderedSongIdsState] = useState<string[]>(initial.orderedSongIds);
  const [recentSongs, setRecentSongs] = useState<RecentSongsMap>(readRecentSongs);
  const [defaultRoute, setDefaultRouteState] = useState<DefaultRouteMode>(readDefaultRoute);
  const [isNewSongOpen, setIsNewSongOpen] = useState(false);
  const [newSongInitialMode, setNewSongInitialMode] = useState<NewSongModalMode>('blank');

  // Single unified localStorage['whipleash:libraryContext'] source of truth
  useEffect(() => {
    writeLibraryContext({
      activeFolderId,
      selectedTags,
      status: statusFilter,
      sort: sortBy,
      viewMode,
      orderedSongIds,
    });
  }, [activeFolderId, selectedTags, statusFilter, sortBy, viewMode, orderedSongIds]);

  // If the currently active folder gets deleted, fall back cleanly to "All Songs"
  useEffect(() => {
    if (activeFolderId === 'all' || activeFolderId === 'unfiled') return;
    if (folders.length === 0) return;
    const exists = folders.some((f) => f.id === activeFolderId);
    if (!exists) {
      setActiveFolderId('all');
    }
  }, [activeFolderId, folders]);

  const setOrderedSongIds = useCallback((ids: string[]) => {
    setOrderedSongIdsState((prev) => {
      if (prev.length === ids.length && prev.every((val, idx) => val === ids[idx])) {
        return prev;
      }
      return ids;
    });
  }, []);

  const toggleTag = useCallback((tag: string) => {
    const trimmed = tag.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();

    setSelectedTags((prev) => {
      const exists = prev.some((t) => t.toLowerCase() === key);
      if (exists) {
        return prev.filter((t) => t.toLowerCase() !== key);
      }
      return [...prev, trimmed];
    });
  }, []);

  const isTagSelected = useCallback(
    (tag: string) => {
      const key = tag.trim().toLowerCase();
      return selectedTags.some((t) => t.toLowerCase() === key);
    },
    [selectedTags],
  );

  const clearFilters = useCallback(() => {
    setSearchQuery('');
    setSelectedTags([]);
    setStatusFilter('all');
  }, []);

  const markSongOpened = useCallback((songId: string) => {
    if (!songId) return;
    const updated = recordRecentSong(songId);
    setRecentSongs(updated);
  }, []);

  const setDefaultRoute = useCallback((mode: DefaultRouteMode) => {
    setDefaultRouteState(mode);
    writeDefaultRoute(mode);
  }, []);

  const openNewSongModal = useCallback((mode?: NewSongModalMode) => {
    setNewSongInitialMode(mode === 'template' ? 'template' : 'blank');
    setIsNewSongOpen(true);
  }, []);
  const closeNewSongModal = useCallback(() => {
    setIsNewSongOpen(false);
    setNewSongInitialMode('blank');
  }, []);

  const activeFilterCount = selectedTags.length + (statusFilter !== 'all' ? 1 : 0);
  const hasActiveFilters = activeFilterCount > 0 || searchQuery.trim().length > 0;

  const value = useMemo<LibraryFilterContextValue>(
    () => ({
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
      orderedSongIds,
      setOrderedSongIds,
      recentSongs,
      markSongOpened,
      defaultRoute,
      setDefaultRoute,
      isNewSongOpen,
      newSongInitialMode,
      openNewSongModal,
      closeNewSongModal,
    }),
    [
      activeFolderId,
      searchQuery,
      selectedTags,
      toggleTag,
      isTagSelected,
      statusFilter,
      sortBy,
      viewMode,
      clearFilters,
      hasActiveFilters,
      activeFilterCount,
      orderedSongIds,
      setOrderedSongIds,
      recentSongs,
      markSongOpened,
      defaultRoute,
      setDefaultRoute,
      isNewSongOpen,
      newSongInitialMode,
      openNewSongModal,
      closeNewSongModal,
    ],
  );

  return (
    <LibraryFilterContext.Provider value={value}>
      {children}
    </LibraryFilterContext.Provider>
  );
}

export function useLibraryFilter(): LibraryFilterContextValue {
  const ctx = useContext(LibraryFilterContext);
  if (!ctx) {
    throw new Error('useLibraryFilter must be used within LibraryFilterProvider');
  }
  return ctx;
}
