import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  Clock,
  FolderOpen,
  ListMusic,
  Music2,
  Plus,
  Share2,
  Trash2,
} from 'lucide-react';
import { FolderIconGlyph } from '../config/folderIcons';
import { STATUS_STYLE } from '../config/statusStyles';
import { useLibraryFilter } from '../context/LibraryFilterContext';
import { useOverlay } from '../context/OverlayContext';
import { useBinCount, useFolders, useSetlists, useSongs } from '../db/hooks';
import type { Song } from '../db/schema';
import { useIsDesktop } from '../hooks/useMediaQuery';
import { useMediaObjectUrl } from '../hooks/useMediaObjectUrl';
import type { ShareBundleTarget } from '../sync/shareBundle';
import { filterAndSortLibrarySongs } from '../utils/libraryState';
import { DropBundleOverlay } from '../components/DropBundleOverlay';
import { ShareModal } from '../components/ShareModal';

function RecentSongRow({ song }: { song: Song }) {
  const { url: coverUrl } = useMediaObjectUrl(song.coverMediaId);
  const statusInfo = song.metadata.status ? STATUS_STYLE[song.metadata.status] : null;

  return (
    <Link
      to={`/songs/${song.id}`}
      state={{ fromHome: true }}
      className="group flex min-h-[54px] items-center justify-between gap-3 border-b border-border-subtle px-3.5 py-2.5 transition-colors last:border-b-0 hover:bg-surface-2/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        {song.coverMediaId && (
          <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border-subtle bg-surface-2">
            {coverUrl ? (
              <img
                src={coverUrl}
                alt={`${song.title} cover`}
                className="h-full w-full object-cover"
              />
            ) : (
              <Music2 className="h-4 w-4 text-ink-muted" aria-hidden="true" />
            )}
          </div>
        )}

        <div className="min-w-0 flex-1">
          <p className="truncate text-[13.5px] font-medium text-ink-primary group-hover:text-accent">
            {song.title}
          </p>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-ink-secondary">
            {song.metadata.artist && <span className="truncate">{song.metadata.artist}</span>}
            {song.metadata.artist && (song.metadata.key || song.metadata.tuning) && (
              <span aria-hidden="true">·</span>
            )}
            {song.metadata.key && (
              <span className="font-medium text-ink-secondary">Key {song.metadata.key}</span>
            )}
            {song.metadata.tuning && (
              <span className="rounded bg-surface-2 px-1.5 py-0.5 text-[10.5px] font-medium text-ink-secondary ring-1 ring-border-subtle">
                {song.metadata.tuning}
              </span>
            )}
          </div>
        </div>
      </div>

      {statusInfo && (
        <span
          className={`shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-medium ring-1 ${statusInfo.badgeClass}`}
        >
          {statusInfo.label}
        </span>
      )}
    </Link>
  );
}

export function HomePage() {
  const navigate = useNavigate();
  const isDesktop = useIsDesktop();
  const songs = useSongs();
  const folders = useFolders();
  const setlists = useSetlists();
  const binCount = useBinCount();
  const { recentSongs, setActiveFolderId, openNewSongModal } = useLibraryFilter();
  const { openBin } = useOverlay();

  const [shareTarget, setShareTarget] = useState<ShareBundleTarget | null>(null);

  const activeSongs = useMemo(() => songs ?? [], [songs]);

  const recentList = useMemo(() => {
    return filterAndSortLibrarySongs(activeSongs, {
      activeFolderId: 'all',
      sort: 'recentOpened',
      recentSongs,
    }).slice(0, 10);
  }, [activeSongs, recentSongs]);

  const { countByFolder, unfiledCount } = useMemo(() => {
    const map = new Map<string, number>();
    let unfiled = 0;
    for (const s of activeSongs) {
      if (s.folderId) {
        map.set(s.folderId, (map.get(s.folderId) ?? 0) + 1);
      } else {
        unfiled += 1;
      }
    }
    return { countByFolder: map, unfiledCount: unfiled };
  }, [activeSongs]);

  const activeSongIds = useMemo(() => new Set(activeSongs.map((s) => s.id)), [activeSongs]);

  const openFolderInLibrary = (folderId: 'all' | 'unfiled' | string) => {
    setActiveFolderId(folderId);
    navigate('/library');
  };

  return (
    <DropBundleOverlay className="relative flex h-full w-full flex-col overflow-hidden bg-canvas">
      <div
        className="min-h-0 flex-1 overflow-y-auto px-4 py-5 md:px-6 md:py-6"
        style={{
          paddingBottom: 'calc(2.5rem + env(safe-area-inset-bottom))',
          paddingLeft: 'max(1rem, env(safe-area-inset-left))',
          paddingRight: 'max(1rem, env(safe-area-inset-right))',
        }}
      >
        <div
          data-testid="home-dashboard"
          className="mx-auto grid w-full max-w-5xl grid-cols-1 gap-6 md:grid-cols-12"
        >
          {/* Left Column: Recently Opened Songs */}
          <section
            aria-labelledby="home-recent-heading"
            className="space-y-2.5 md:col-span-7"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Clock className="h-4 w-4 text-accent" aria-hidden="true" />
                <h1
                  id="home-recent-heading"
                  className="text-sm font-semibold tracking-tight text-ink-primary"
                >
                  Recently Opened
                </h1>
              </div>
              <Link
                to="/library"
                className="inline-flex min-h-[44px] items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium text-accent transition-colors hover:bg-accent-soft md:min-h-[32px] md:px-2"
              >
                <span>All Library</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>

            <div className="overflow-hidden rounded-xl border border-border-subtle bg-surface-1">
              {songs === undefined ? (
                <div className="flex h-36 items-center justify-center text-xs text-ink-secondary">
                  Loading songbook…
                </div>
              ) : recentList.length === 0 ? (
                <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
                  <span className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-border-subtle bg-surface-2 text-accent">
                    <Music2 className="h-5 w-5" />
                  </span>
                  <p className="text-sm font-medium text-ink-primary">No songs yet</p>
                  <p className="mt-1 max-w-xs text-xs text-ink-secondary">
                    Create your first song or drop a .whipleash bundle right onto this page.
                  </p>
                  <button
                    type="button"
                    onClick={openNewSongModal}
                    className="mt-4 inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-accent-bg px-3.5 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover md:min-h-[38px]"
                  >
                    <Plus className="h-3.5 w-3.5 stroke-[2.5]" />
                    <span>New Song</span>
                  </button>
                </div>
              ) : (
                <div data-testid="home-recent-list">
                  {recentList.map((song) => (
                    <RecentSongRow key={song.id} song={song} />
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* Right Column: Folders & Setlists Shortcut Cards */}
          <div className="space-y-6 md:col-span-5">
            {/* Folders Shortcuts */}
            <section aria-labelledby="home-folders-heading" className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FolderOpen className="h-4 w-4 text-accent" aria-hidden="true" />
                  <h2
                    id="home-folders-heading"
                    className="text-sm font-semibold tracking-tight text-ink-primary"
                  >
                    Folders
                  </h2>
                </div>
                <span className="text-xs text-ink-secondary tabular-nums">
                  {activeSongs.length} {activeSongs.length === 1 ? 'song' : 'songs'}
                </span>
              </div>

              <div className="overflow-hidden rounded-xl border border-border-subtle bg-surface-1 divide-y divide-border-subtle">
                <button
                  type="button"
                  onClick={() => openFolderInLibrary('all')}
                  className="flex min-h-[46px] w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left transition-colors hover:bg-surface-2/70"
                >
                  <span className="flex min-w-0 items-center gap-2.5 text-xs font-medium text-ink-primary">
                    <Music2 className="h-4 w-4 shrink-0 text-accent" />
                    <span className="truncate">All Songs</span>
                  </span>
                  <span className="shrink-0 text-xs text-ink-secondary tabular-nums">
                    {activeSongs.length}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => openFolderInLibrary('unfiled')}
                  className="flex min-h-[46px] w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left transition-colors hover:bg-surface-2/70"
                >
                  <span className="flex min-w-0 items-center gap-2.5 text-xs font-medium text-ink-secondary">
                    <FolderOpen className="h-4 w-4 shrink-0 text-ink-muted" />
                    <span className="truncate">Unfiled</span>
                  </span>
                  <span className="shrink-0 text-xs text-ink-secondary tabular-nums">
                    {unfiledCount}
                  </span>
                </button>

                {folders.map((folder) => {
                  const count = countByFolder.get(folder.id) ?? 0;
                  return (
                    <div
                      key={folder.id}
                      className="group flex min-h-[46px] items-center justify-between gap-1 pr-1.5 transition-colors hover:bg-surface-2/70"
                    >
                      <button
                        type="button"
                        onClick={() => openFolderInLibrary(folder.id)}
                        className="flex min-h-[46px] min-w-0 flex-1 items-center justify-between gap-2 px-3.5 py-2.5 text-left"
                      >
                        <span className="flex min-w-0 items-center gap-2.5 text-xs font-medium text-ink-primary">
                          <FolderIconGlyph
                            icon={folder.icon}
                            className="h-4 w-4 shrink-0 text-accent"
                          />
                          <span className="truncate">{folder.name}</span>
                        </span>
                        <span className="shrink-0 text-xs text-ink-secondary tabular-nums">
                          {count}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setShareTarget({ kind: 'folder', folderId: folder.id })}
                        aria-label={`Share folder ${folder.name}`}
                        title={`Share ${folder.name}`}
                        className="touch-reveal inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-muted opacity-70 transition-all hover:bg-surface-2 hover:text-accent group-hover:opacity-100 focus-visible:opacity-100 md:h-9 md:w-9"
                      >
                        <Share2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  );
                })}

                {/* Mobile Folders Footer Bin link (NEVER a floating FAB on mobile — V2-D6) */}
                {!isDesktop && (
                  <button
                    type="button"
                    data-testid="home-mobile-bin-footer-btn"
                    onClick={openBin}
                    className="flex min-h-[46px] w-full items-center justify-between gap-2 bg-inset/60 px-3.5 py-2.5 text-left text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary"
                  >
                    <span className="flex items-center gap-2.5">
                      <Trash2 className="h-4 w-4 shrink-0 text-ink-muted" />
                      <span>Bin</span>
                    </span>
                    {binCount > 0 && (
                      <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-semibold text-accent tabular-nums ring-1 ring-accent-border">
                        {binCount}
                      </span>
                    )}
                  </button>
                )}
              </div>
            </section>

            {/* Setlists Shortcuts */}
            <section aria-labelledby="home-setlists-heading" className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ListMusic className="h-4 w-4 text-accent" aria-hidden="true" />
                  <h2
                    id="home-setlists-heading"
                    className="text-sm font-semibold tracking-tight text-ink-primary"
                  >
                    Setlists
                  </h2>
                </div>
                <Link
                  to="/setlists"
                  className="inline-flex min-h-[44px] items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium text-accent transition-colors hover:bg-accent-soft md:min-h-[32px] md:px-2"
                >
                  <span>Manage</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>

              <div className="overflow-hidden rounded-xl border border-border-subtle bg-surface-1 divide-y divide-border-subtle">
                {!setlists || setlists.length === 0 ? (
                  <div className="px-4 py-6 text-center text-xs text-ink-secondary">
                    No setlists yet — create one for your next gig or rehearsal.
                  </div>
                ) : (
                  setlists.slice(0, 6).map((setlist) => {
                    const songCount = setlist.items.filter(
                      (i) => i.type === 'song' && activeSongIds.has(i.songId),
                    ).length;
                    return (
                      <div
                        key={setlist.id}
                        className="group flex min-h-[46px] items-center justify-between gap-1 pr-1.5 transition-colors hover:bg-surface-2/70"
                      >
                        <Link
                          to={`/setlists/${setlist.id}`}
                          className="flex min-h-[46px] min-w-0 flex-1 items-center justify-between gap-2 px-3.5 py-2.5"
                        >
                          <span className="truncate text-xs font-medium text-ink-primary group-hover:text-accent">
                            {setlist.name}
                          </span>
                          <span className="shrink-0 text-xs text-ink-secondary tabular-nums">
                            {songCount} {songCount === 1 ? 'song' : 'songs'}
                          </span>
                        </Link>

                        <button
                          type="button"
                          onClick={() =>
                            setShareTarget({ kind: 'setlist', setlistId: setlist.id })
                          }
                          aria-label={`Share setlist ${setlist.name}`}
                          title={`Share ${setlist.name}`}
                          className="touch-reveal inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-muted opacity-70 transition-all hover:bg-surface-2 hover:text-accent group-hover:opacity-100 focus-visible:opacity-100 md:h-9 md:w-9"
                        >
                          <Share2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </section>
          </div>
        </div>
      </div>

      {shareTarget && (
        <ShareModal open target={shareTarget} onClose={() => setShareTarget(null)} />
      )}
    </DropBundleOverlay>
  );
}

export default HomePage;
