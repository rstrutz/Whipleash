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
import type { SongSortBy } from '../utils/songFilter';

const LIBRARY_CONTEXT_STORAGE_KEY = 'whipleash:libraryContext';

interface StoredLibraryContext {
  activeFolderId: 'all' | string;
  searchQuery: string;
  selectedTags: string[];
  sortBy: SongSortBy;
  orderedSongIds: string[];
}

function readStoredLibraryContext(): StoredLibraryContext {
  try {
    const raw = window.sessionStorage.getItem(LIBRARY_CONTEXT_STORAGE_KEY);
    if (!raw) {
      return {
        activeFolderId: 'all',
        searchQuery: '',
        selectedTags: [],
        sortBy: 'title',
        orderedSongIds: [],
      };
    }
    const parsed = JSON.parse(raw) as Partial<StoredLibraryContext>;
    return {
      activeFolderId:
        typeof parsed.activeFolderId === 'string' ? parsed.activeFolderId : 'all',
      searchQuery: typeof parsed.searchQuery === 'string' ? parsed.searchQuery : '',
      selectedTags: Array.isArray(parsed.selectedTags)
        ? parsed.selectedTags.filter((t): t is string => typeof t === 'string')
        : [],
      sortBy: parsed.sortBy === 'updated' ? 'updated' : 'title',
      orderedSongIds: Array.isArray(parsed.orderedSongIds)
        ? parsed.orderedSongIds.filter((id): id is string => typeof id === 'string')
        : [],
    };
  } catch {
    return {
      activeFolderId: 'all',
      searchQuery: '',
      selectedTags: [],
      sortBy: 'title',
      orderedSongIds: [],
    };
  }
}

function writeStoredLibraryContext(ctx: StoredLibraryContext): void {
  try {
    window.sessionStorage.setItem(LIBRARY_CONTEXT_STORAGE_KEY, JSON.stringify(ctx));
  } catch {
    // Ignore storage errors
  }
}

interface LibraryFilterContextValue {
  activeFolderId: 'all' | string;
  setActiveFolderId: (folderId: 'all' | string) => void;
  searchQuery: string;
  setSearchQuery: (query: string) => void;
  selectedTags: string[];
  toggleTag: (tag: string) => void;
  isTagSelected: (tag: string) => boolean;
  sortBy: SongSortBy;
  setSortBy: (sort: SongSortBy) => void;
  clearFilters: () => void;
  hasActiveFilters: boolean;
  orderedSongIds: string[];
  setOrderedSongIds: (ids: string[]) => void;
  isNewSongOpen: boolean;
  openNewSongModal: () => void;
  closeNewSongModal: () => void;
}

const LibraryFilterContext = createContext<LibraryFilterContextValue | null>(null);

export function LibraryFilterProvider({ children }: { children: ReactNode }) {
  const folders = useFolders();
  const initial = useMemo(readStoredLibraryContext, []);

  const [activeFolderId, setActiveFolderId] = useState<'all' | string>(initial.activeFolderId);
  const [searchQuery, setSearchQuery] = useState(initial.searchQuery);
  const [selectedTags, setSelectedTags] = useState<string[]>(initial.selectedTags);
  const [sortBy, setSortBy] = useState<SongSortBy>(initial.sortBy);
  const [orderedSongIds, setOrderedSongIdsState] = useState<string[]>(initial.orderedSongIds);
  const [isNewSongOpen, setIsNewSongOpen] = useState(false);

  // Persist active filters + ordered song IDs to sessionStorage so reloads preserve context
  useEffect(() => {
    writeStoredLibraryContext({
      activeFolderId,
      searchQuery,
      selectedTags,
      sortBy,
      orderedSongIds,
    });
  }, [activeFolderId, searchQuery, selectedTags, sortBy, orderedSongIds]);

  // If the currently active folder gets deleted, fall back cleanly to "All Songs"
  useEffect(() => {
    if (activeFolderId === 'all') return;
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
  }, []);

  const openNewSongModal = useCallback(() => setIsNewSongOpen(true), []);
  const closeNewSongModal = useCallback(() => setIsNewSongOpen(false), []);

  const hasActiveFilters = selectedTags.length > 0 || searchQuery.trim().length > 0;

  const value = useMemo<LibraryFilterContextValue>(
    () => ({
      activeFolderId,
      setActiveFolderId,
      searchQuery,
      setSearchQuery,
      selectedTags,
      toggleTag,
      isTagSelected,
      sortBy,
      setSortBy,
      clearFilters,
      hasActiveFilters,
      orderedSongIds,
      setOrderedSongIds,
      isNewSongOpen,
      openNewSongModal,
      closeNewSongModal,
    }),
    [
      activeFolderId,
      searchQuery,
      selectedTags,
      toggleTag,
      isTagSelected,
      sortBy,
      clearFilters,
      hasActiveFilters,
      orderedSongIds,
      setOrderedSongIds,
      isNewSongOpen,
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
