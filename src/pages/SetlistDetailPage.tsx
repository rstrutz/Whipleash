import { useCallback, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { DndContext, DragOverlay, closestCenter } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import {
  ArrowLeft,
  Copy,
  GripVertical,
  ListMusic,
  Pencil,
  Plus,
  Share2,
  Trash2,
} from 'lucide-react';
import { useSetlist, useSongs } from '../db/hooks';
import type { SetlistItem, Song } from '../db/schema';
import {
  addDividerToSetlist,
  duplicateSetlist,
  removeSetlistItem,
  reorderSetlistItems,
} from '../db/mutations';
import { useOptimisticSortable } from '../hooks/useOptimisticSortable';
import { formatUserError } from '../utils/errors';
import { ShareModal } from '../components/ShareModal';
import { SortableSetlistRow } from '../components/setlists/SortableSetlistRow';
import { AddSongsToSetlistModal } from '../components/setlists/AddSongsToSetlistModal';
import { DeleteSetlistModal, SetlistModal } from '../components/setlists/SetlistModal';

export function SetlistDetailPage() {
  const { setlistId } = useParams<{ setlistId: string }>();
  const navigate = useNavigate();

  const setlist = useSetlist(setlistId);
  const songs = useSongs();

  const [addSongsOpen, setAddSongsOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [pageError, setPageError] = useState<string | null>(null);

  const activeSongMap = useMemo(() => {
    const map = new Map<string, Song>();
    for (const s of songs ?? []) map.set(s.id, s);
    return map;
  }, [songs]);

  const rawItems = useMemo<SetlistItem[]>(() => setlist?.items ?? [], [setlist?.items]);

  const commitOrder = useCallback(
    async (nextIds: string[]) => {
      if (!setlist) return;
      setPageError(null);
      await reorderSetlistItems(setlist.id, nextIds);
    },
    [setlist],
  );

  const handleReorderError = useCallback((err: unknown) => {
    setPageError(formatUserError(err, 'Failed to reorder setlist items.'));
  }, []);

  const {
    orderedItems,
    sensors,
    activeDragItem,
    handleDragStart,
    handleDragEnd,
    handleDragCancel,
  } = useOptimisticSortable(rawItems, setlist?.id ?? '', commitOrder, handleReorderError);

  if (setlist === undefined) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-canvas text-xs text-ink-secondary">
        Loading setlist…
      </div>
    );
  }

  if (setlist === null) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center bg-canvas px-6 text-center">
        <p className="text-sm font-medium text-ink-primary">Setlist not found</p>
        <p className="mt-1 text-xs text-ink-secondary">This setlist may have been deleted.</p>
        <Link
          to="/setlists"
          className="mt-4 inline-flex items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle hover:bg-surface-hover"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Setlists
        </Link>
      </div>
    );
  }

  const handleAddDivider = async () => {
    setPageError(null);
    try {
      const existingDividers = setlist.items.filter((i) => i.type === 'divider').length;
      const defaultLabel = existingDividers === 0 ? 'Set 1' : `Set ${existingDividers + 1}`;
      await addDividerToSetlist(setlist.id, defaultLabel);
    } catch (err) {
      setPageError(formatUserError(err, 'Failed to add divider.'));
    }
  };

  const handleDuplicate = async () => {
    setPageError(null);
    try {
      const copy = await duplicateSetlist(setlist.id);
      navigate(`/setlists/${copy.id}`);
    } catch (err) {
      setPageError(formatUserError(err, 'Failed to duplicate setlist.'));
    }
  };

  const handleRemoveItem = async (itemId: string) => {
    setPageError(null);
    try {
      await removeSetlistItem(setlist.id, itemId);
    } catch (err) {
      setPageError(formatUserError(err, 'Failed to remove item from setlist.'));
    }
  };

  const openSongFromSetlist = (songId: string, itemId: string) => {
    navigate(
      `/songs/${songId}?fromSetlist=${encodeURIComponent(setlist.id)}&itemId=${encodeURIComponent(itemId)}`,
    );
  };

  let runningSongNumber = 0;
  const numberedItems = orderedItems.map((item) => {
    if (item.type === 'song' && activeSongMap.has(item.songId)) {
      runningSongNumber += 1;
      return { item, songNumber: runningSongNumber };
    }
    return { item, songNumber: undefined };
  });

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-canvas">
      <div
        className="shrink-0 border-b border-border-subtle bg-surface-1 px-4 py-3 md:px-6"
        style={{
          paddingLeft: 'max(1rem, env(safe-area-inset-left))',
          paddingRight: 'max(1rem, env(safe-area-inset-right))',
        }}
      >
        <div className="mx-auto w-full max-w-5xl space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2.5">
              <Link
                to="/setlists"
                className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Setlists</span>
              </Link>
              <div className="min-w-0">
                <h1 className="truncate text-sm font-semibold text-ink-primary sm:text-base">
                  {setlist.name}
                </h1>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                data-testid="setlist-share-btn"
                onClick={() => setShareOpen(true)}
                aria-label="Share setlist"
                title="Share setlist"
                className="inline-flex h-11 w-11 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-accent md:h-8 md:w-8"
              >
                <Share2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setEditOpen(true)}
                aria-label="Edit setlist details"
                title="Rename setlist"
                className="inline-flex h-11 w-11 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary md:h-8 md:w-8"
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void handleDuplicate()}
                aria-label="Duplicate setlist"
                title="Duplicate setlist"
                className="inline-flex h-11 w-11 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-accent md:h-8 md:w-8"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setDeleteOpen(true)}
                aria-label="Delete setlist"
                title="Delete setlist"
                className="inline-flex h-11 w-11 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-danger md:h-8 md:w-8"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setAddSongsOpen(true)}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-accent-bg px-3 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover md:min-h-[34px]"
              >
                <Plus className="h-3.5 w-3.5 stroke-[2.5]" />
                <span>Add Songs</span>
              </button>

              <button
                type="button"
                onClick={() => void handleAddDivider()}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover md:min-h-[34px]"
              >
                <Plus className="h-3.5 w-3.5 text-accent" />
                <span>Add Divider</span>
              </button>
            </div>

            <span className="text-[11px] font-medium text-ink-secondary tabular-nums">
              {runningSongNumber} {runningSongNumber === 1 ? 'song' : 'songs'}
            </span>
          </div>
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

          {orderedItems.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border-strong bg-surface-1/50 px-6 py-14 text-center">
              <span className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-xl border border-border-subtle bg-surface-2 text-accent">
                <ListMusic className="h-5 w-5" />
              </span>
              <p className="text-sm font-medium text-ink-primary">Empty setlist</p>
              <p className="mx-auto mt-1 max-w-sm text-xs text-ink-secondary">
                Add songs from your Library and organize them with draggable section dividers like
                “Set 1” or “Encore”.
              </p>
              <div className="mt-4 flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setAddSongsOpen(true)}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-accent-bg px-3.5 py-1.5 text-xs font-semibold text-accent-fg hover:bg-accent-bg-hover md:min-h-[36px]"
                >
                  <Plus className="h-3.5 w-3.5 stroke-[2.5]" />
                  <span>Add Songs</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleAddDivider()}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-surface-2 px-3.5 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle hover:bg-surface-hover md:min-h-[36px]"
                >
                  <Plus className="h-3.5 w-3.5 text-accent" />
                  <span>Add Divider</span>
                </button>
              </div>
            </div>
          ) : (
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragStart={handleDragStart}
              onDragEnd={handleDragEnd}
              onDragCancel={handleDragCancel}
            >
              <SortableContext
                items={orderedItems.map((i) => i.id)}
                strategy={verticalListSortingStrategy}
              >
                <div className="flex flex-col gap-2">
                  {numberedItems.map(({ item, songNumber }) => (
                    <SortableSetlistRow
                      key={item.id}
                      setlistId={setlist.id}
                      item={item}
                      song={item.type === 'song' ? activeSongMap.get(item.songId) : undefined}
                      songNumber={songNumber}
                      onOpenSong={openSongFromSetlist}
                      onRemoveItem={(itemId) => void handleRemoveItem(itemId)}
                    />
                  ))}
                </div>
              </SortableContext>

              <DragOverlay>
                {activeDragItem ? (
                  <div className="flex items-center gap-2 rounded-lg border border-accent bg-surface-1 px-3 py-2.5 text-xs font-semibold text-ink-primary shadow-2xl">
                    <GripVertical className="h-4 w-4 text-accent" />
                    <span className="truncate">
                      {activeDragItem.type === 'divider'
                        ? activeDragItem.label
                        : activeSongMap.get(activeDragItem.songId)?.title ||
                          activeDragItem.titleSnapshot ||
                          'Song'}
                    </span>
                  </div>
                ) : null}
              </DragOverlay>
            </DndContext>
          )}
        </div>
      </div>

      {addSongsOpen && (
        <AddSongsToSetlistModal
          open
          setlist={setlist}
          songs={songs ?? []}
          onClose={() => setAddSongsOpen(false)}
        />
      )}

      {editOpen && (
        <SetlistModal open setlist={setlist} onClose={() => setEditOpen(false)} />
      )}

      {deleteOpen && (
        <DeleteSetlistModal
          setlist={setlist}
          onClose={() => setDeleteOpen(false)}
          onDeleted={() => navigate('/setlists', { replace: true })}
        />
      )}

      {shareOpen && (
        <ShareModal
          open
          target={{ kind: 'setlist', setlistId: setlist.id }}
          onClose={() => setShareOpen(false)}
        />
      )}
    </div>
  );
}

export default SetlistDetailPage;
