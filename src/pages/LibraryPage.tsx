import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ArrowDownAZ,
  Clock,
  Music2,
  Plus,
  Share2,
  Trash2,
  Upload,
} from 'lucide-react';
import { useAllTags, useBinCount, useFolders, useSongs } from '../db/hooks';
import { deleteSong, findActiveSetlistsReferencingSong } from '../db/mutations';
import type { Folder, Setlist, Song } from '../db/schema';
import { useLibraryFilter } from '../context/LibraryFilterContext';
import type { ShareBundleTarget } from '../sync/shareBundle';
import { formatUserError } from '../utils/errors';
import { filterSongs } from '../utils/songFilter';
import { BinModal } from '../components/BinModal';
import { DeleteSongInSetlistModal } from '../components/DeleteSongInSetlistModal';
import { ImportPreviewModal } from '../components/ImportPreviewModal';
import { RestoreBackupModal } from '../components/RestoreBackupModal';
import { ShareModal } from '../components/ShareModal';
import { FolderBar } from '../components/library/FolderBar';
import { DeleteFolderModal, FolderModal } from '../components/library/FolderModal';
import { SearchInput } from '../components/library/SearchInput';
import { TagFilterBar } from '../components/library/TagFilterBar';
import { SongRow } from '../components/library/SongRow';

export function LibraryPage() {
  const navigate = useNavigate();
  const folders = useFolders();
  const songs = useSongs();
  const binCount = useBinCount();
  const {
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
    setOrderedSongIds,
    openNewSongModal,
  } = useLibraryFilter();

  const importInputRef = useRef<HTMLInputElement>(null);

  const [folderModalOpen, setFolderModalOpen] = useState(false);
  const [editingFolder, setEditingFolder] = useState<Folder | null>(null);
  const [deletingFolder, setDeletingFolder] = useState<Folder | null>(null);

  const [binModalOpen, setBinModalOpen] = useState(false);
  const [shareTarget, setShareTarget] = useState<ShareBundleTarget | null>(null);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [restoreFile, setRestoreFile] = useState<File | null>(null);

  const [deletingSongInSetlist, setDeletingSongInSetlist] = useState<{
    song: Song;
    setlists: Setlist[];
  } | null>(null);

  const [actionNotice, setActionNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(
    null,
  );

  const activeSongs = useMemo(() => songs ?? [], [songs]);

  const folderMap = useMemo(() => {
    const map = new Map<string, Folder>();
    for (const f of folders) map.set(f.id, f);
    return map;
  }, [folders]);

  const folderScopedSongs = useMemo(() => {
    if (activeFolderId === 'all') return activeSongs;
    return activeSongs.filter((s) => s.folderId === activeFolderId);
  }, [activeSongs, activeFolderId]);

  const scopedTags = useAllTags(folderScopedSongs);

  const filteredSongs = useMemo(
    () =>
      filterSongs(activeSongs, {
        activeFolderId,
        searchQuery,
        selectedTags,
        sortBy,
      }),
    [activeSongs, activeFolderId, searchQuery, selectedTags, sortBy],
  );

  // Persist active ordered Library song IDs for Song View traversal & reloads
  useEffect(() => {
    if (songs === undefined) return;
    setOrderedSongIds(filteredSongs.map((s) => s.id));
  }, [songs, filteredSongs, setOrderedSongIds]);

  const deletingFolderSongCount = useMemo(() => {
    if (!deletingFolder) return 0;
    return activeSongs.filter((s) => s.folderId === deletingFolder.id).length;
  }, [deletingFolder, activeSongs]);

  const activeFolderObj =
    activeFolderId !== 'all' ? folderMap.get(activeFolderId) ?? null : null;

  const handleRequestDeleteSong = async (song: Song) => {
    setActionNotice(null);
    try {
      const referencingSetlists = await findActiveSetlistsReferencingSong(song.id);
      if (referencingSetlists.length > 0) {
        setDeletingSongInSetlist({ song, setlists: referencingSetlists });
      } else {
        await deleteSong(song.id);
        setActionNotice({
          kind: 'success',
          text: `Moved “${song.title}” to Bin.`,
        });
      }
    } catch (err) {
      setActionNotice({
        kind: 'error',
        text: formatUserError(err, 'Failed to move song to Bin.'),
      });
    }
  };

  const handleImportFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setActionNotice(null);
    setImportFile(file);
  };

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[#09090b]">
      {/* Hidden Import Picker */}
      <input
        ref={importInputRef}
        type="file"
        accept=".zip,.whipleash,application/zip"
        onChange={handleImportFileChange}
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
      />

      {/* Filter & Folder Toolbar */}
      <div
        className="shrink-0 space-y-2.5 border-b border-zinc-800/80 bg-[#111113]/80 px-3 py-3 md:px-5"
        style={{
          paddingLeft: 'max(0.75rem, env(safe-area-inset-left))',
          paddingRight: 'max(0.75rem, env(safe-area-inset-right))',
        }}
      >
        {/* Flat Folders */}
        <FolderBar
          folders={folders}
          songs={activeSongs}
          activeFolderId={activeFolderId}
          onSelectFolder={setActiveFolderId}
          onCreateFolder={() => {
            setEditingFolder(null);
            setFolderModalOpen(true);
          }}
          onEditFolder={(folder) => {
            setEditingFolder(folder);
            setFolderModalOpen(true);
          }}
          onDeleteFolder={(folder) => setDeletingFolder(folder)}
        />

        {/* Instant Local Search + Sort + Phase 3 Quick Tools (Share Folder, Import, Bin) */}
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput value={searchQuery} onChange={setSearchQuery} />

          <div
            role="group"
            aria-label="Sort songs"
            className="inline-flex shrink-0 items-center rounded-md border border-zinc-800 bg-[#18181b] p-0.5"
          >
            <button
              type="button"
              onClick={() => setSortBy('title')}
              title="Sort A–Z"
              aria-pressed={sortBy === 'title'}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors ${
                sortBy === 'title'
                  ? 'bg-zinc-800 text-zinc-100'
                  : 'text-zinc-500 hover:text-zinc-300'
              }`}
            >
              <ArrowDownAZ className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">A–Z</span>
            </button>
            <button
              type="button"
              onClick={() => setSortBy('updated')}
              title="Sort by recently updated"
              aria-pressed={sortBy === 'updated'}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium transition-colors ${
                sortBy === 'updated'
                  ? 'bg-zinc-800 text-zinc-100'
                  : 'text-zinc-500 hover:text-zinc-300'
              }`}
            >
              <Clock className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Recent</span>
            </button>
          </div>

          {activeFolderObj && (
            <button
              type="button"
              data-testid="share-folder-btn"
              onClick={() => setShareTarget({ kind: 'folder', folderId: activeFolderObj.id })}
              title={`Share folder “${activeFolderObj.name}”`}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-zinc-800 bg-[#18181b] px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:border-zinc-700 hover:text-amber-300"
            >
              <Share2 className="h-3.5 w-3.5" />
              <span className="hidden md:inline">Share Folder</span>
            </button>
          )}

          <button
            type="button"
            data-testid="library-import-btn"
            onClick={() => importInputRef.current?.click()}
            title="Import .whipleash.zip bundle"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-zinc-800 bg-[#18181b] px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:border-zinc-700 hover:text-zinc-100"
          >
            <Upload className="h-3.5 w-3.5 text-amber-400" />
            <span className="hidden sm:inline">Import</span>
          </button>

          <button
            type="button"
            data-testid="library-bin-btn"
            onClick={() => setBinModalOpen(true)}
            title="Open Bin (30-item cap)"
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-zinc-800 bg-[#18181b] px-2.5 py-1.5 text-xs font-medium text-zinc-300 transition-colors hover:border-zinc-700 hover:text-zinc-100"
          >
            <Trash2 className="h-3.5 w-3.5 text-zinc-400" />
            <span className="hidden sm:inline">Bin</span>
            {binCount > 0 && (
              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300 tabular-nums">
                {binCount}
              </span>
            )}
          </button>
        </div>

        {/* Multi-Tag Filter Bar */}
        <TagFilterBar
          tags={scopedTags}
          selectedTags={selectedTags}
          onToggleTag={toggleTag}
          hasActiveFilters={hasActiveFilters}
          onClearFilters={clearFilters}
        />

        {actionNotice && (
          <p
            role={actionNotice.kind === 'error' ? 'alert' : 'status'}
            className={`text-xs ${
              actionNotice.kind === 'error' ? 'text-red-400' : 'text-emerald-400'
            }`}
          >
            {actionNotice.text}
          </p>
        )}
      </div>

      {/* Compact Song List */}
      <div
        className="min-h-0 flex-1 overflow-y-auto"
        style={{ paddingBottom: 'calc(1.5rem + env(safe-area-inset-bottom))' }}
      >
        {songs === undefined ? (
          <div className="flex h-40 items-center justify-center text-xs text-zinc-500">
            Loading library…
          </div>
        ) : filteredSongs.length === 0 ? (
          <div className="mx-auto flex max-w-sm flex-col items-center justify-center px-6 py-16 text-center">
            <span className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-zinc-800 bg-[#111113] text-zinc-500">
              <Music2 className="h-5 w-5" />
            </span>
            {hasActiveFilters ? (
              <>
                <p className="text-sm font-medium text-zinc-200">No matching songs</p>
                <p className="mt-1 text-xs text-zinc-500">
                  Search matches song title, artist, and tags only.
                </p>
                <button
                  type="button"
                  onClick={clearFilters}
                  className="mt-4 rounded-md border border-zinc-700 bg-[#18181b] px-3 py-1.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-800"
                >
                  Clear filters
                </button>
              </>
            ) : (
              <>
                <p className="text-sm font-medium text-zinc-200">
                  {activeFolderId === 'all' ? 'Your songbook is empty' : 'No songs in this folder'}
                </p>
                <p className="mt-1 text-xs text-zinc-500">
                  Add a song with just a title and refine details later.
                </p>
                <button
                  type="button"
                  onClick={openNewSongModal}
                  className="mt-4 inline-flex items-center gap-1.5 rounded-md bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-400"
                >
                  <Plus className="h-3.5 w-3.5 stroke-[2.5]" />
                  <span>New Song</span>
                </button>
              </>
            )}
          </div>
        ) : (
          <div className="mx-auto w-full max-w-5xl">
            <div className="flex items-center justify-between border-b border-zinc-800/60 px-3.5 py-1.5 text-[11px] font-medium text-zinc-500">
              <span className="tabular-nums">
                {filteredSongs.length} {filteredSongs.length === 1 ? 'song' : 'songs'}
                {activeFolderObj ? ` in ${activeFolderObj.name}` : ''}
              </span>
              {selectedTags.length > 0 && (
                <span className="text-amber-400/90">
                  Matching all {selectedTags.length} selected{' '}
                  {selectedTags.length === 1 ? 'tag' : 'tags'}
                </span>
              )}
            </div>

            {filteredSongs.map((song) => (
              <SongRow
                key={song.id}
                song={song}
                folder={song.folderId ? folderMap.get(song.folderId) : undefined}
                showFolderBadge={activeFolderId === 'all'}
                isTagSelected={isTagSelected}
                onSelectSong={(id) =>
                  navigate(`/songs/${id}`, {
                    state: {
                      fromLibrary: true,
                      orderedSongIds: filteredSongs.map((s) => s.id),
                    },
                  })
                }
                onToggleTag={toggleTag}
                onShareSong={(s) => setShareTarget({ kind: 'song', songId: s.id })}
                onDeleteSong={(s) => void handleRequestDeleteSong(s)}
              />
            ))}
          </div>
        )}
      </div>

      {/* Conditionally Mounted Modals (Zero Closed-Modal Live Queries — Audit B3) */}
      {folderModalOpen && (
        <FolderModal
          open
          folder={editingFolder}
          onClose={() => setFolderModalOpen(false)}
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

      {binModalOpen && (
        <BinModal open onClose={() => setBinModalOpen(false)} />
      )}

      {shareTarget && (
        <ShareModal
          open
          target={shareTarget}
          onClose={() => setShareTarget(null)}
        />
      )}

      {importFile && (
        <ImportPreviewModal
          open
          file={importFile}
          onClose={() => setImportFile(null)}
          onHandoffToBackup={(backupFile) => {
            setImportFile(null);
            setRestoreFile(backupFile);
          }}
          onImported={(res) => {
            setActionNotice({
              kind: 'success',
              text: `Imported ${res.importedSongIds.length} ${
                res.importedSongIds.length === 1 ? 'song' : 'songs'
              }${res.importedMediaCount > 0 ? ` and ${res.importedMediaCount} media files` : ''}.`,
            });
          }}
        />
      )}

      {restoreFile && (
        <RestoreBackupModal
          open
          file={restoreFile}
          onClose={() => setRestoreFile(null)}
          onHandoffToShareBundle={(shareFile) => {
            setRestoreFile(null);
            setImportFile(shareFile);
          }}
          onRestored={(res) => {
            setActionNotice({
              kind: 'success',
              text: `Restored ${res.restoredSongs} songs (${res.mode} mode).`,
            });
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
            setActionNotice({
              kind: 'success',
              text: `Moved “${deletingSongInSetlist.song.title}” to Bin.`,
            });
          }}
        />
      )}
    </div>
  );
}

export default LibraryPage;
