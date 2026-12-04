import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  DndContext,
  PointerSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import {
  ArrowLeft,
  Copy,
  ListMusic,
  Minus,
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
  const [optimisticOrder, setOptimisticOrder] = useState<string[] | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);

  useEffect(() => {
    setOptimisticOrder(null);
  }, [setlist?.id, setlist?.items]);

  const activeSongMap = useMemo(() => {
    const map = new Map<string, Song>();
    for (const s of songs ?? []) map.set(s.id, s);
    return map;
  }, [songs]);

  const orderedItems = useMemo<SetlistItem[]>(() => {
    if (!setlist) return [];
    if (!optimisticOrder) return setlist.items;
    const byId = new Map(setlist.items.map((item) => [item.id, item]));
    const next: SetlistItem[] = [];
    const seen = new Set<string>();
    for (const id of optimisticOrder) {
      const item = byId.get(id);
      if (item && !seen.has(id)) {
        next.push(item);
        seen.add(id);
      }
    }
    for (const item of setlist.items) {
      if (!seen.has(item.id)) next.push(item);
    }
    return next;
  }, [setlist, optimisticOrder]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { distance: 4 } }),
  );

  if (setlist === undefined) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-[#09090b] text-xs text-zinc-400">
        Loading setlist…
      </div>
    );
  }

  if (setlist === null) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center bg-[#09090b] px-6 text-center">
        <p className="text-sm font-medium text-zinc-200">Setlist not found</p>
        <p className="mt-1 text-xs text-zinc-400">This setlist may have been deleted.</p>
        <Link
          to="/setlists"
          className="mt-4 inline-flex items-center gap-1.5 rounded-md bg-[#18181b] px-3 py-1.5 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800 hover:bg-zinc-800"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to Setlists
        </Link>
      </div>
    );
  }

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const ids = orderedItems.map((i) => i.id);
    const oldIndex = ids.indexOf(String(active.id));
    const newIndex = ids.indexOf(String(over.id));
    if (oldIndex === -1 || newIndex === -1) return;

    const nextIds = arrayMove(ids, oldIndex, newIndex);
    setOptimisticOrder(nextIds);
    setPageError(null);
    void reorderSetlistItems(setlist.id, nextIds).catch((err) => {
      setOptimisticOrder(null);
      setPageError(formatUserError(err, 'Failed to reorder setlist items.'));
    });
  };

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
    <div className="flex h-full w-full flex-col overflow-hidden bg-[#09090b]">
      <div
        className="shrink-0 border-b border-zinc-800/80 bg-[#111113]/85 px-4 py-3 md:px-6"
        style={{
          paddingLeft: 'max(1rem, env(safe-area-inset-left))',
          paddingRight: 'max(1rem, env(safe-area-inset-right))',
        }}
      >
        <div className="mx-auto w-full max-w-4xl space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2.5">
              <Link
                to="/setlists"
                className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Setlists</span>
              </Link>
              <div className="min-w-0">
                <h1 className="truncate text-sm font-semibold text-zinc-100 sm:text-base">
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
                className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-amber-300"
              >
                <Share2 className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setEditOpen(true)}
                aria-label="Edit setlist details"
                title="Rename setlist"
                className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void handleDuplicate()}
                aria-label="Duplicate setlist"
                title="Duplicate setlist"
                className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-amber-300"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setDeleteOpen(true)}
                aria-label="Delete setlist"
                title="Delete setlist"
                className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-rose-400"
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
                className="inline-flex items-center gap-1.5 rounded-md bg-amber-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-400"
              >
                <Plus className="h-3.5 w-3.5 stroke-[2.5]" />
                <span>Add Songs</span>
              </button>

              <button
                type="button"
                onClick={() => void handleAddDivider()}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#18181b] px-3 py-1.5 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800 transition-colors hover:bg-zinc-800 hover:text-white"
              >
                <Minus className="h-3.5 w-3.5 text-amber-400" />
                <span>+ Add Divider</span>
              </button>
            </div>

            <span className="text-[11px] font-medium text-zinc-400 tabular-nums">
              {runningSongNumber} {runningSongNumber === 1 ? 'song' : 'songs'}
            </span>
          </div>
        </div>
      </div>

      <div
        className="min-h-0 flex-1 overflow-y-auto px-4 py-4 md:px-6"
        style={{ paddingBottom: 'calc(2rem + env(safe-area-inset-bottom))' }}
      >
        <div className="mx-auto w-full max-w-4xl">
          {pageError && (
            <div
              role="alert"
              className="mb-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300"
            >
              {pageError}
            </div>
          )}

          {orderedItems.length === 0 ? (
            <div className="rounded-xl border border-dashed border-zinc-800 bg-[#111113]/40 px-6 py-14 text-center">
              <span className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-xl border border-zinc-800 bg-[#18181b] text-amber-400">
                <ListMusic className="h-5 w-5" />
              </span>
              <p className="text-sm font-medium text-zinc-200">Empty setlist</p>
              <p className="mx-auto mt-1 max-w-sm text-xs text-zinc-400">
                Add songs from your Library and organize them with draggable section dividers
                like “Set 1” or “Encore”.
              </p>
              <div className="mt-4 flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setAddSongsOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-md bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-400"
                >
                  <Plus className="h-3.5 w-3.5 stroke-[2.5]" />
                  <span>Add Songs</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleAddDivider()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#18181b] px-3 py-1.5 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800 hover:bg-zinc-800"
                >
                  <span>+ Add Divider</span>
                </button>
              </div>
            </div>
          ) : (
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragEnd={handleDragEnd}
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
        <SetlistModal
          open
          setlist={setlist}
          onClose={() => setEditOpen(false)}
        />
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
