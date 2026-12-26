import { Fragment, useMemo, useRef, useState, type DragEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  Music2,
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
import {
  getAppChangelogReleases,
  parseInlineMarkdown,
  type InlineMarkdownSegment,
} from '../utils/changelogParser';
import { filterAndSortLibrarySongs } from '../utils/libraryState';
import { isHomeIntroDismissed, setHomeIntroDismissed } from '../utils/onboarding';
import { DropBundleOverlay } from '../components/DropBundleOverlay';
import { isFileDragEvent, routeDroppedFilesToIntake } from '../utils/intake/dropRouting';
import { ShareModal } from '../components/ShareModal';

const MAX_HOME_CHANGELOG_RELEASES = 3;
const GITHUB_REPO_URL = 'https://github.com/rstrutz/Whipleash';
const GITHUB_CHANGELOG_URL = 'https://github.com/rstrutz/Whipleash/blob/main/CHANGELOG.md';

function renderInlineSegments(segments: InlineMarkdownSegment[], keyPrefix: string) {
  return segments.map((seg, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (seg.kind === 'bold') {
      return (
        <strong key={key} className="font-medium text-ink-primary">
          {seg.children ? renderInlineSegments(seg.children, key) : seg.text}
        </strong>
      );
    }
    if (seg.kind === 'italic') {
      return (
        <em key={key} className="italic">
          {seg.text}
        </em>
      );
    }
    if (seg.kind === 'code') {
      return (
        <code
          key={key}
          className="rounded bg-surface-2 px-1 py-0.5 font-mono text-[11px] text-ink-primary"
        >
          {seg.text}
        </code>
      );
    }
    return <Fragment key={key}>{seg.text}</Fragment>;
  });
}

function GitHubIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="currentColor"
      aria-hidden="true"
      className="h-4 w-4 shrink-0"
    >
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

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
          <div className="relative flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-md bg-surface-2">
            {coverUrl ? (
              <img
                src={coverUrl}
                alt={`${song.title} cover`}
                className="h-full w-full object-cover"
              />
            ) : (
              <Music2 className="h-4 w-4 text-ink-muted" aria-hidden="true" />
            )}
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-white/10 light:ring-black/10"
            />
          </div>
        )}

        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-ink-primary group-hover:text-accent">
            {song.title}
          </p>
          {(song.metadata.artist || song.metadata.key || song.metadata.tuning) && (
            <p className="mt-0.5 truncate text-xs text-ink-secondary">
              {[
                song.metadata.artist,
                song.metadata.key ? `Key ${song.metadata.key}` : null,
                song.metadata.tuning,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
          )}
        </div>
      </div>

      {statusInfo && (
        <span
          className={`shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium ring-1 ${statusInfo.badgeClass}`}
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
  const { openBin, openImportFile, openFolderIntake, showGlobalNotice } = useOverlay();

  const [shareTarget, setShareTarget] = useState<ShareBundleTarget | null>(null);
  const [introDismissed, setIntroDismissed] = useState<boolean>(isHomeIntroDismissed);
  const [updateLogOpen, setUpdateLogOpen] = useState(false);
  const [dropHoverFolderKey, setDropHoverFolderKey] = useState<string | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const handleFolderRowDragOver = (key: string) => (e: DragEvent) => {
    if (!isFileDragEvent(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    setDropHoverFolderKey(key);
  };

  const handleFolderRowDragLeave = (key: string) => () => {
    setDropHoverFolderKey((prev) => (prev === key ? null : prev));
  };

  const handleFolderRowDrop = (folderId: string | null) => (e: DragEvent) => {
    if (!isFileDragEvent(e)) return;
    e.preventDefault();
    setDropHoverFolderKey(null);
    routeDroppedFilesToIntake(Array.from(e.dataTransfer.files), folderId, {
      openImportFile,
      openFolderIntake,
      showGlobalNotice,
    });
  };

  const changelogReleases = useMemo(() => getAppChangelogReleases(), []);
  const visibleReleases = useMemo(
    () => changelogReleases.slice(0, MAX_HOME_CHANGELOG_RELEASES),
    [changelogReleases],
  );
  const latestVersion = changelogReleases[0]?.version;

  const handleDismissIntro = () => {
    setHomeIntroDismissed(true);
    setIntroDismissed(true);
  };

  const handleReopenIntro = () => {
    setHomeIntroDismissed(false);
    setIntroDismissed(false);
    scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  };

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
        ref={scrollContainerRef}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-5 md:px-6 md:py-6"
        style={{
          paddingBottom: 'calc(5.5rem + env(safe-area-inset-bottom))',
          paddingLeft: 'max(1rem, env(safe-area-inset-left))',
          paddingRight: 'max(1rem, env(safe-area-inset-right))',
        }}
      >
        <div
          data-testid="home-dashboard"
          className="mx-auto w-full max-w-5xl space-y-6"
        >
          {/* Dismissible Creator Intro Box */}
          {!introDismissed && (
            <section
              aria-labelledby="home-intro-heading"
              data-testid="home-intro-panel"
              className="rounded-lg border border-border-subtle bg-surface-1 p-4 md:p-5"
            >
              <div className="flex items-center justify-between gap-2 border-b border-border-subtle pb-2.5">
                <h2
                  id="home-intro-heading"
                  className="text-sm font-semibold tracking-tight text-ink-primary"
                >
                  About Whipleash
                </h2>
                <button
                  type="button"
                  data-testid="home-intro-hide-btn"
                  onClick={handleDismissIntro}
                  className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-md px-2.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-[32px] md:min-w-0 md:px-2"
                >
                  Hide
                </button>
              </div>

              <div className="mt-3 grid grid-cols-1 gap-4 md:grid-cols-12 md:gap-0">
                <div className="space-y-3 text-pretty text-sm leading-relaxed text-ink-secondary md:col-span-8 md:pr-6">
                  <p>
                    I came up with the idea for Whipleash after my long-term organizational
                    frustration with my musical workflow. I had no fluid interface where I could
                    categorize and save songs I was working on, personally or with my bands, save
                    the sources and notes needed for them, and share them with the people I wanted
                    to work on them with. I shared my early prototypes with other musically talented
                    people around me, and now I can confidently say that the app is in a state where
                    I&apos;m proud to share it with others in the hopes that it can help with
                    similar issues too.
                  </p>

                  <p className="text-ink-primary">
                    To illustrate how you might want to use the app, here is my workflow:
                  </p>

                  <ol className="list-decimal space-y-1.5 pl-5 text-ink-secondary marker:text-ink-muted">
                    <li>I create a song in a folder for the specific project or band.</li>
                    <li>
                      Drop in a song&apos;s audio, tab, chords, or PDF when I want to work on it
                      further or learn it.
                    </li>
                    <li>
                      I can look into specific parts of the song with loops, chord notation,
                      transpositions, and other built-in features without having to leave the song
                      page once.
                    </li>
                    <li>
                      If I want to share a song page with a bandmate, I can either share it as plain
                      text or as a file they can import into their Whipleash.
                    </li>
                  </ol>

                  <p>
                    With this workflow, I build up a library of songs I can browse through and
                    filter with tags in no time. Everything is free, stays on your device, and can
                    be synced to your other devices through your own Dropbox or Google Drive
                    accounts.
                  </p>

                  <p>
                    I would really appreciate it if you sent me feedback. I plan to keep working on
                    Whipleash over time, and I would be really glad to know that somebody else
                    appreciates the idea.
                  </p>
                </div>

                <div
                  data-testid="home-intro-contact"
                  className="border-t border-border-subtle pt-3.5 text-xs text-ink-secondary md:col-span-4 md:border-l md:border-t-0 md:pl-6 md:pt-0"
                >
                  <p className="font-medium text-ink-primary">Contact me through:</p>
                  <div className="mt-2.5 space-y-3">
                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 leading-relaxed">
                      <span>My email:</span>
                      <a
                        href="mailto:support@whipleash.app"
                        className="inline-flex min-h-[44px] items-center font-medium text-ink-primary underline decoration-border-strong underline-offset-2 transition-colors hover:decoration-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-0"
                      >
                        support@whipleash.app
                      </a>
                      <span className="text-ink-muted">(routed to my main inbox)</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 leading-relaxed">
                      <span>Or create an issue on the GitHub page of Whipleash:</span>
                      <a
                        href={GITHUB_REPO_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-[44px] items-center gap-1.5 font-medium text-ink-primary underline decoration-border-strong underline-offset-2 transition-colors hover:decoration-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-0"
                      >
                        <GitHubIcon />
                        <span className="break-all">github.com/rstrutz/Whipleash</span>
                      </a>
                    </div>
                  </div>
                </div>
              </div>
            </section>
          )}

          <div className="grid grid-cols-1 gap-6 md:grid-cols-12">
          {/* Left Column: Recently Opened Songs */}
          <section
            aria-labelledby="home-recent-heading"
            className="space-y-2.5 md:col-span-7"
          >
            <div className="flex items-center justify-between gap-2">
              <h1
                id="home-recent-heading"
                className="text-balance text-sm font-semibold tracking-tight text-ink-primary"
              >
                Recently Opened
              </h1>
              <Link
                to="/library"
                className="inline-flex min-h-[44px] items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary md:min-h-[32px] md:px-2"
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
                  <p className="mt-1 max-w-xs text-pretty text-xs text-ink-secondary">
                    Create your first song, drop charts or audio onto a folder, or import a
                    .whipleash bundle.
                  </p>
                  <button
                    type="button"
                    onClick={() => openNewSongModal('blank')}
                    className="mt-4 inline-flex min-h-[44px] items-center rounded-md border border-border-subtle bg-surface-2 px-3.5 py-1.5 text-xs font-semibold text-ink-primary transition-colors hover:border-border-strong hover:bg-surface-hover md:min-h-[36px]"
                  >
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
                <h2
                  id="home-folders-heading"
                  className="text-sm font-semibold tracking-tight text-ink-primary"
                >
                  Folders
                </h2>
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
                    <Music2 className="h-4 w-4 shrink-0 text-ink-secondary" />
                    <span className="truncate">All Songs</span>
                  </span>
                  <span className="shrink-0 text-xs text-ink-secondary tabular-nums">
                    {activeSongs.length}
                  </span>
                </button>

                {folders.map((folder) => {
                  const count = countByFolder.get(folder.id) ?? 0;
                  const isDropHover = dropHoverFolderKey === folder.id;
                  return (
                    <div
                      key={folder.id}
                      data-testid={`home-folder-row-${folder.id}`}
                      onDragOver={handleFolderRowDragOver(folder.id)}
                      onDragLeave={handleFolderRowDragLeave(folder.id)}
                      onDrop={handleFolderRowDrop(folder.id)}
                      className={`group flex min-h-[46px] items-center justify-between gap-1 pr-1.5 transition-colors ${
                        isDropHover
                          ? 'bg-accent-soft ring-2 ring-inset ring-accent'
                          : 'hover:bg-surface-2/70'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => openFolderInLibrary(folder.id)}
                        className="flex min-h-[46px] min-w-0 flex-1 items-center justify-between gap-2 px-3.5 py-2.5 text-left"
                      >
                        <span className="flex min-w-0 items-center gap-2.5 text-xs font-medium text-ink-primary">
                          <FolderIconGlyph
                            icon={folder.icon}
                            color={folder.color}
                            className={`h-4 w-4 shrink-0 ${folder.color ? '' : 'text-ink-secondary'}`}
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

                <button
                  type="button"
                  data-testid="home-folder-row-unfiled"
                  onClick={() => openFolderInLibrary('unfiled')}
                  onDragOver={handleFolderRowDragOver('unfiled')}
                  onDragLeave={handleFolderRowDragLeave('unfiled')}
                  onDrop={handleFolderRowDrop(null)}
                  className={`flex min-h-[46px] w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left transition-colors ${
                    dropHoverFolderKey === 'unfiled'
                      ? 'bg-accent-soft ring-2 ring-inset ring-accent'
                      : 'hover:bg-surface-2/70'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-2.5 text-xs font-medium text-ink-secondary">
                    <FolderOpen className="h-4 w-4 shrink-0 text-ink-muted" />
                    <span className="truncate">Unfiled</span>
                  </span>
                  <span className="shrink-0 text-xs text-ink-secondary tabular-nums">
                    {unfiledCount}
                  </span>
                </button>

                {/* Mobile Folders Footer Bin link */}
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
                <h2
                  id="home-setlists-heading"
                  className="text-sm font-semibold tracking-tight text-ink-primary"
                >
                  Setlists
                </h2>
                <Link
                  to="/setlists"
                  className="inline-flex min-h-[44px] items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary md:min-h-[32px] md:px-2"
                >
                  <span>Manage</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>

              <div className="overflow-hidden rounded-xl border border-border-subtle bg-surface-1 divide-y divide-border-subtle">
                {!setlists || setlists.length === 0 ? (
                  <div className="px-4 py-6 text-center text-xs text-ink-secondary">
                    No setlists yet. Create one for your next gig or rehearsal.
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

          {/* Collapsed-by-default Update Log and About Whipleash reopen row */}
          <section
            aria-label="Update log"
            data-testid="home-update-log-section"
            className="rounded-lg border border-border-subtle bg-surface-1"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 md:px-4">
              <button
                type="button"
                data-testid="home-update-log-toggle"
                aria-expanded={updateLogOpen}
                aria-controls="home-update-log-panel"
                onClick={() => setUpdateLogOpen((prev) => !prev)}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md px-1.5 text-left text-xs font-medium text-ink-secondary transition-colors hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-[32px]"
              >
                {updateLogOpen ? (
                  <ChevronDown className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                ) : (
                  <ChevronRight className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
                )}
                <span className="tabular-nums">
                  {latestVersion ? `Update log · v${latestVersion}` : 'Update log'}
                </span>
              </button>

              {introDismissed && (
                <button
                  type="button"
                  data-testid="home-reopen-intro-btn"
                  onClick={handleReopenIntro}
                  className="inline-flex min-h-[44px] items-center rounded-md px-2.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-[32px] md:px-2"
                >
                  About Whipleash
                </button>
              )}
            </div>

            {updateLogOpen && (
              <div
                id="home-update-log-panel"
                data-testid="home-update-log-body"
                className="divide-y divide-border-subtle border-t border-border-subtle px-4 py-3 md:px-5"
              >
                {visibleReleases.length === 0 ? (
                  <p className="text-xs text-ink-secondary">No release notes available.</p>
                ) : (
                  visibleReleases.map((release) => (
                    <article
                      key={release.version}
                      className="max-w-3xl py-3 first:pt-0 last:pb-0"
                    >
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <h3 className="text-xs font-semibold text-ink-primary tabular-nums">
                          v{release.version}
                        </h3>
                        {release.date && (
                          <span className="text-[11px] text-ink-muted tabular-nums">
                            {release.date}
                          </span>
                        )}
                      </div>

                      {release.summary && (
                        <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
                          {renderInlineSegments(
                            parseInlineMarkdown(release.summary),
                            `${release.version}-summary`,
                          )}
                        </p>
                      )}

                      {release.bullets.length > 0 && (
                        <ul className="mt-2 list-disc space-y-1.5 pl-4 text-xs leading-relaxed text-ink-secondary marker:text-ink-muted">
                          {release.bullets.map((bullet, bulletIdx) => (
                            <li key={`${release.version}-b-${bulletIdx}`}>
                              {renderInlineSegments(
                                parseInlineMarkdown(bullet),
                                `${release.version}-b-${bulletIdx}`,
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                    </article>
                  ))
                )}

                {changelogReleases.length > MAX_HOME_CHANGELOG_RELEASES && (
                  <div className="pt-3">
                    <a
                      href={GITHUB_CHANGELOG_URL}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-[44px] items-center text-xs font-medium text-ink-secondary underline decoration-border-strong underline-offset-2 transition-colors hover:text-ink-primary hover:decoration-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-[32px]"
                    >
                      View full changelog on GitHub
                    </a>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </div>

      {shareTarget && (
        <ShareModal open target={shareTarget} onClose={() => setShareTarget(null)} />
      )}
    </DropBundleOverlay>
  );
}

export default HomePage;
