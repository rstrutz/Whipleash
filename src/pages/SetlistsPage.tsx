import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Copy, ListMusic, Pencil, Plus, Share2, Trash2, Upload } from 'lucide-react';
import { useOverlay } from '../context/OverlayContext';
import { useSetlists, useSongs } from '../db/hooks';
import type { Setlist, Song } from '../db/schema';
import { duplicateSetlist } from '../db/mutations';
import { formatUserError } from '../utils/errors';
import { ShareModal } from '../components/ShareModal';
import { DeleteSetlistModal, SetlistModal } from '../components/setlists/SetlistModal';
import { DropdownMenu, type DropdownMenuItem } from '../components/ui/DropdownMenu';

export function SetlistsPage() {
  const navigate = useNavigate();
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
            <h1 className="text-sm font-semibold text-ink-primary">Setlists</h1>
            <p className="text-xs text-ink-secondary">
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
                className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-lg bg-accent-bg px-3 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover md:min-h-[34px]"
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
                className="mt-4 inline-flex min-h-[40px] items-center gap-1.5 rounded-md bg-accent-bg px-3.5 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover"
              >
                <Plus className="h-3.5 w-3.5 stroke-[2.5]" />
                <span>New Setlist</span>
              </button>
            </div>
          ) : (
            <div className="space-y-2.5">
              {setlists.map((setlist) => {
                let songCount = 0;
                let deletedCount = 0;
                let dividerCount = 0;
                for (const item of setlist.items) {
                  if (item.type === 'divider') {
                    dividerCount += 1;
                  } else if (activeSongMap.has(item.songId)) {
                    songCount += 1;
                  } else {
                    deletedCount += 1;
                  }
                }

                return (
                  <div
                    key={setlist.id}
                    className="group flex items-center justify-between gap-2 rounded-xl border border-border-subtle bg-surface-1 px-2 py-1.5 transition-colors hover:border-border-strong hover:bg-surface-2/60"
                  >
                    <Link
                      to={`/setlists/${setlist.id}`}
                      className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    >
                      <h2 className="truncate text-sm font-semibold text-ink-primary group-hover:text-accent">
                        {setlist.name}
                      </h2>
                      <span className="shrink-0 rounded bg-canvas px-1.5 py-0.5 text-[11px] text-ink-secondary tabular-nums ring-1 ring-border-subtle">
                        {songCount} {songCount === 1 ? 'song' : 'songs'}
                      </span>
                      {dividerCount > 0 && (
                        <span className="hidden shrink-0 rounded bg-accent-soft px-1.5 py-0.5 text-[11px] text-accent tabular-nums ring-1 ring-accent-border sm:inline">
                          {dividerCount} {dividerCount === 1 ? 'section' : 'sections'}
                        </span>
                      )}
                      {deletedCount > 0 && (
                        <span className="shrink-0 rounded bg-surface-2 px-1.5 py-0.5 text-[10.5px] text-ink-secondary">
                          {deletedCount} deleted
                        </span>
                      )}
                    </Link>

                    <div className="flex shrink-0 items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => setSharingSetlistId(setlist.id)}
                        aria-label={`Share setlist ${setlist.name}`}
                        title="Share setlist"
                        className="inline-flex h-10 w-10 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-accent md:h-8 md:w-8"
                      >
                        <Share2 className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingSetlist(setlist);
                          setModalOpen(true);
                        }}
                        aria-label={`Edit setlist ${setlist.name}`}
                        title="Rename setlist"
                        className="inline-flex h-10 w-10 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary md:h-8 md:w-8"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDuplicate(setlist.id)}
                        aria-label={`Duplicate setlist ${setlist.name}`}
                        title="Duplicate setlist"
                        className="inline-flex h-10 w-10 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-accent md:h-8 md:w-8"
                      >
                        <Copy className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeletingSetlist(setlist)}
                        aria-label={`Delete setlist ${setlist.name}`}
                        title="Delete setlist"
                        className="inline-flex h-10 w-10 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-danger md:h-8 md:w-8"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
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
