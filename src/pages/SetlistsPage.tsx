import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Copy,
  ListMusic,
  MoreHorizontal,
  Pencil,
  Plus,
  Share2,
  Trash2,
  Upload,
} from 'lucide-react';
import { useOverlay } from '../context/OverlayContext';
import { useSetlists, useSongs } from '../db/hooks';
import type { Setlist, Song } from '../db/schema';
import { duplicateSetlist } from '../db/mutations';
import { useIsDesktop } from '../hooks/useMediaQuery';
import { formatUserError } from '../utils/errors';
import {
  analyzeSetlist,
  formatSetDurationEnglish,
  formatSongCountEnglish,
} from '../utils/setlistIntelligence';
import { ShareModal } from '../components/ShareModal';
import { DeleteSetlistModal, SetlistModal } from '../components/setlists/SetlistModal';
import { DropdownMenu, type DropdownMenuItem } from '../components/ui/DropdownMenu';

export function SetlistsPage() {
  const navigate = useNavigate();
  const isDesktop = useIsDesktop();
  const setlists = useSetlists();
  const songs = useSongs();
  const { triggerImportPicker } = useOverlay();

  const [modalOpen, setModalOpen] = useState(false);
  const [editingSetlist, setEditingSetlist] = useState<Setlist | null>(null);
  const [deletingSetlist, setDeletingSetlist] = useState<Setlist | null>(null);
  const [sharingSetlistId, setSharingSetlistId] = useState<string | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);

  const activeSongMap = useMemo(() => {
    const map = new Map<string, Song>();
    for (const s of songs ?? []) map.set(s.id, s);
    return map;
  }, [songs]);

  const handleDuplicate = async (setlistId: string) => {
    setPageError(null);
    try {
      const copy = await duplicateSetlist(setlistId);
      navigate(`/setlists/${copy.id}`);
    } catch (err) {
      setPageError(formatUserError(err, 'Failed to duplicate setlist.'));
    }
  };

  const setlistPlusItems: DropdownMenuItem[] = [
    {
      id: 'new-setlist',
      label: 'New Setlist',
      icon: <ListMusic className="h-3.5 w-3.5 text-accent" />,
      onSelect: () => {
        setEditingSetlist(null);
        setModalOpen(true);
      },
      testId: 'setlists-plus-new',
    },
    {
      id: 'import-bundle',
      label: 'Import .whipleash',
      icon: <Upload className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => triggerImportPicker(null),
      separatorBefore: true,
      testId: 'setlists-plus-import',
    },
  ];

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-canvas">
      <div
        className="shrink-0 border-b border-border-subtle bg-surface-1 px-4 py-3 md:px-6"
        style={{
          paddingLeft: 'max(1rem, env(safe-area-inset-left))',
          paddingRight: 'max(1rem, env(safe-area-inset-right))',
        }}
      >
        <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-3">
          <div>
            <h1 className="text-balance text-sm font-semibold text-ink-primary">Setlists</h1>
            <p className="text-pretty text-xs text-ink-secondary">
              Parallel gig orders referencing master Library songs.
            </p>
          </div>

          <DropdownMenu
            align="right"
            menuLabel="New setlist or import"
            menuTestId="setlists-plus-menu"
            items={setlistPlusItems}
            trigger={({ toggle, ariaProps }) => (
              <button
                type="button"
                data-testid="setlists-plus-btn"
                onClick={toggle}
                aria-label="New setlist or import"
                {...ariaProps}
                className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg bg-accent-bg px-3 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover md:min-h-[36px]"
              >
                <Plus className="h-3.5 w-3.5 stroke-[2.5]" />
                <span>New Setlist</span>
              </button>
            )}
          />
        </div>
      </div>

      <div
        className="min-h-0 flex-1 overflow-y-auto px-4 py-4 md:px-6"
        style={{ paddingBottom: 'calc(2rem + env(safe-area-inset-bottom))' }}
      >
        <div className="mx-auto w-full max-w-5xl">
          {pageError && (
            <div
              role="alert"
              className="mb-3 rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger"
            >
              {pageError}
            </div>
          )}

          {setlists === undefined ? (
            <div className="flex h-40 items-center justify-center text-xs text-ink-secondary">
              Loading setlists…
            </div>
          ) : setlists.length === 0 ? (
            <div className="mx-auto flex max-w-sm flex-col items-center justify-center px-6 py-16 text-center">
              <span className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl border border-border-subtle bg-surface-1 text-accent">
                <ListMusic className="h-5 w-5" />
              </span>
              <p className="text-sm font-medium text-ink-primary">No setlists yet</p>
              <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
                Create a setlist to arrange songs with set dividers and step through gigs using
                Shift+← / Shift+→ shortcuts.
              </p>
              <button
                type="button"
                onClick={() => {
                  setEditingSetlist(null);
                  setModalOpen(true);
                }}
                className="mt-4 inline-flex min-h-[44px] items-center rounded-md border border-border-subtle bg-surface-2 px-3.5 py-1.5 text-xs font-semibold text-ink-primary transition-colors hover:border-border-strong hover:bg-surface-hover md:min-h-[36px]"
              >
                <span>New Setlist</span>
              </button>
            </div>
          ) : (
            <div className="overflow-hidden rounded-xl border border-border-subtle bg-surface-1 divide-y divide-border-subtle">
              {setlists.map((setlist) => {
                const summary = analyzeSetlist(setlist, activeSongMap);
                const dividerCount = setlist.items.filter((i) => i.type === 'divider').length;

                const mobileRowOverflowItems: DropdownMenuItem[] = [
                  {
                    id: 'rename',
                    label: 'Rename Setlist',
                    icon: <Pencil className="h-3.5 w-3.5 text-ink-secondary" />,
                    onSelect: () => {
                      setEditingSetlist(setlist);
                      setModalOpen(true);
                    },
                  },
                  {
                    id: 'duplicate',
                    label: 'Duplicate Setlist',
                    icon: <Copy className="h-3.5 w-3.5 text-ink-secondary" />,
                    onSelect: () => void handleDuplicate(setlist.id),
                  },
                  {
                    id: 'delete',
                    label: 'Delete Setlist',
                    icon: <Trash2 className="h-3.5 w-3.5" />,
                    danger: true,
                    separatorBefore: true,
                    onSelect: () => setDeletingSetlist(setlist),
                  },
                ];

                const metaParts: string[] = [formatSongCountEnglish(summary.totalPlayableCount)];
                if (summary.totalKnownDurationSeconds > 0) {
                  metaParts.push(formatSetDurationEnglish(summary.totalKnownDurationSeconds));
                }
                if (dividerCount > 0) {
                  metaParts.push(`${dividerCount} ${dividerCount === 1 ? 'section' : 'sections'}`);
                }
                if (summary.deletedCount > 0) {
                  metaParts.push(`${summary.deletedCount} deleted`);
                }

                return (
                  <div
                    key={setlist.id}
                    className="group flex items-center justify-between gap-2 transition-colors hover:bg-surface-2/60"
                  >
                    <Link
                      to={`/setlists/${setlist.id}`}
                      className="flex min-h-[52px] min-w-0 flex-1 flex-col justify-center gap-0.5 px-3.5 py-2.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent sm:flex-row sm:items-center sm:justify-between sm:gap-3"
                    >
                      <h2 className="truncate text-sm font-semibold text-ink-primary group-hover:text-accent">
                        {setlist.name}
                      </h2>
                      <p className="shrink-0 truncate text-xs text-ink-secondary tabular-nums">
                        {metaParts.join(' · ')}
                      </p>
                    </Link>

                    <div className="flex shrink-0 items-center gap-0.5 pr-1.5">
                      <button
                        type="button"
                        onClick={() => setSharingSetlistId(setlist.id)}
                        aria-label={`Share setlist ${setlist.name}`}
                        title="Share setlist"
                        className="inline-flex h-11 w-11 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-accent md:h-8 md:w-8"
                      >
                        <Share2 className="h-4 w-4 md:h-3.5 md:w-3.5" />
                      </button>

                      {isDesktop ? (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingSetlist(setlist);
                              setModalOpen(true);
                            }}
                            aria-label={`Edit setlist ${setlist.name}`}
                            title="Rename setlist"
                            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDuplicate(setlist.id)}
                            aria-label={`Duplicate setlist ${setlist.name}`}
                            title="Duplicate setlist"
                            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-accent"
                          >
                            <Copy className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeletingSetlist(setlist)}
                            aria-label={`Delete setlist ${setlist.name}`}
                            title="Delete setlist"
                            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-danger"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </>
                      ) : (
                        <DropdownMenu
                          align="right"
                          menuLabel={`More actions for ${setlist.name}`}
                          items={mobileRowOverflowItems}
                          trigger={({ toggle, ariaProps }) => (
                            <button
                              type="button"
                              onClick={toggle}
                              aria-label={`More actions for ${setlist.name}`}
                              {...ariaProps}
                              className="inline-flex h-11 w-11 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary"
                            >
                              <MoreHorizontal className="h-4 w-4" />
                            </button>
                          )}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {modalOpen && (
        <SetlistModal
          open
          setlist={editingSetlist}
          onClose={() => setModalOpen(false)}
          onSaved={(id) => {
            if (!editingSetlist) navigate(`/setlists/${id}`);
          }}
        />
      )}

      {deletingSetlist && (
        <DeleteSetlistModal
          setlist={deletingSetlist}
          onClose={() => setDeletingSetlist(null)}
        />
      )}

      {sharingSetlistId && (
        <ShareModal
          open
          target={{ kind: 'setlist', setlistId: sharingSetlistId }}
          onClose={() => setSharingSetlistId(null)}
        />
      )}
    </div>
  );
}

export default SetlistsPage;
