import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { AlertCircle, GripVertical, Trash2, X } from 'lucide-react';
import type { SetlistItem, Song, SongStatus } from '../../db/schema';
import { updateSetlistDividerLabel } from '../../db/mutations';

interface SortableSetlistRowProps {
  setlistId: string;
  item: SetlistItem;
  song?: Song;
  songNumber?: number; // 1-based playable gig position for active songs
  onOpenSong: (songId: string, itemId: string) => void;
  onRemoveItem: (itemId: string) => void;
}

const STATUS_BADGE: Record<SongStatus, { label: string; className: string }> = {
  ready: {
    label: 'Ready',
    className: 'bg-emerald-500/15 text-emerald-400 ring-emerald-500/30',
  },
  learning: {
    label: 'Learning',
    className: 'bg-amber-500/15 text-amber-300 ring-amber-500/30',
  },
  idea: {
    label: 'Idea',
    className: 'bg-zinc-800 text-zinc-400 ring-zinc-700/80',
  },
};

export function SortableSetlistRow({
  setlistId,
  item,
  song,
  songNumber,
  onOpenSong,
  onRemoveItem,
}: SortableSetlistRowProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: item.id });

  const [dividerDraft, setDividerDraft] = useState(
    item.type === 'divider' ? item.label : '',
  );
  const dividerDirtyRef = useRef(false);

  useEffect(() => {
    if (item.type === 'divider' && !dividerDirtyRef.current) {
      setDividerDraft(item.label);
    }
  }, [item]);

  const commitDividerLabel = () => {
    if (item.type !== 'divider' || !dividerDirtyRef.current) return;
    dividerDirtyRef.current = false;
    const trimmed = dividerDraft.trim() || 'Section';
    setDividerDraft(trimmed);
    if (trimmed !== item.label) {
      void updateSetlistDividerLabel(setlistId, item.id, trimmed).catch((err) => {
        console.error('Failed to update divider label:', err);
      });
    }
  };

  const rowStyle = {
    transform: CSS.Translate.toString(transform),
    transition,
  };

  // --- First-Class Draggable Section Divider Row ---
  if (item.type === 'divider') {
    return (
      <div
        ref={setNodeRef}
        style={rowStyle}
        data-setlist-item-id={item.id}
        data-setlist-item-type="divider"
        className={`flex min-h-[40px] items-center gap-2 rounded-lg border px-2 py-1.5 transition-shadow ${
          isDragging
            ? 'z-30 border-amber-500/70 bg-[#1c1917] shadow-2xl ring-1 ring-amber-500/40'
            : 'border-amber-500/25 bg-amber-500/[0.06]'
        }`}
      >
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label={`Drag divider ${item.label}`}
          title="Drag to reorder divider"
          style={{
            touchAction: 'none',
            userSelect: 'none',
            WebkitUserSelect: 'none',
          }}
          className="grip-handle flex h-7 w-7 shrink-0 cursor-grab items-center justify-center rounded-md text-amber-400/70 transition-colors hover:bg-amber-500/15 hover:text-amber-300 active:cursor-grabbing"
        >
          <GripVertical className="h-4 w-4" />
        </button>

        <input
          type="text"
          value={dividerDraft}
          onChange={(e) => {
            dividerDirtyRef.current = true;
            setDividerDraft(e.target.value);
          }}
          onBlur={commitDividerLabel}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.currentTarget.blur();
            }
          }}
          aria-label="Section divider label"
          placeholder="Section label…"
          className="min-w-0 flex-1 rounded bg-transparent px-1.5 py-0.5 text-xs font-semibold uppercase tracking-wider text-amber-300 placeholder:text-amber-300/40 transition-colors hover:bg-amber-500/10 focus:bg-[#09090b] focus:outline-none focus:ring-1 focus:ring-amber-500/60 max-md:text-base"
        />

        <button
          type="button"
          onClick={() => onRemoveItem(item.id)}
          aria-label={`Remove divider ${item.label}`}
          title="Remove divider"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-rose-400"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  // --- Deleted / Missing Song Resilient Row ---
  if (!song || song.deletedAt !== null) {
    return (
      <div
        ref={setNodeRef}
        style={rowStyle}
        data-setlist-item-id={item.id}
        data-setlist-item-type="deleted-song"
        className={`flex min-h-[44px] items-center gap-2 rounded-lg border px-2 py-2 ${
          isDragging
            ? 'z-30 border-amber-500/60 bg-[#18181b] shadow-2xl'
            : 'border-zinc-800/70 bg-[#111113]/60'
        }`}
      >
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label="Drag deleted song row"
          title="Drag to reorder"
          style={{
            touchAction: 'none',
            userSelect: 'none',
            WebkitUserSelect: 'none',
          }}
          className="grip-handle flex h-7 w-7 shrink-0 cursor-grab items-center justify-center rounded-md text-zinc-600 transition-colors hover:bg-zinc-800 hover:text-zinc-300 active:cursor-grabbing"
        >
          <GripVertical className="h-4 w-4" />
        </button>

        <div className="flex min-w-0 flex-1 items-center gap-2 text-zinc-400">
          <AlertCircle className="h-3.5 w-3.5 shrink-0 text-zinc-500" />
          <span className="truncate text-[13px] italic">
            {item.titleSnapshot || '[Deleted Song]'}
          </span>
          {item.titleSnapshot && (
            <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-0.5 text-[10px] font-medium text-zinc-400">
              Deleted
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => onRemoveItem(item.id)}
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-zinc-700/80 bg-[#18181b] px-2.5 py-1 text-xs font-medium text-zinc-300 transition-colors hover:border-rose-500/50 hover:bg-rose-500/15 hover:text-rose-300"
        >
          <Trash2 className="h-3 w-3" />
          <span>Remove</span>
        </button>
      </div>
    );
  }

  // --- Active Song Reference Row (lean & compact, NO per-setlist notes) ---
  const statusInfo = song.metadata.status ? STATUS_BADGE[song.metadata.status] : null;

  const handleRowKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onOpenSong(song.id, item.id);
    }
  };

  return (
    <div
      ref={setNodeRef}
      style={rowStyle}
      data-setlist-item-id={item.id}
      data-setlist-item-type="song"
      className={`group flex min-h-[44px] items-center gap-2 rounded-lg border px-2 py-2 transition-colors ${
        isDragging
          ? 'z-30 border-amber-500/70 bg-[#18181b] shadow-2xl ring-1 ring-amber-500/40'
          : 'border-zinc-800/80 bg-[#111113] hover:border-zinc-700/90 hover:bg-[#151519]'
      }`}
    >
      {/* Explicit Grip Handle ONLY */}
      <button
        type="button"
        {...attributes}
        {...listeners}
        aria-label={`Drag to reorder ${song.title}`}
        title="Drag to reorder song"
        style={{
          touchAction: 'none',
          userSelect: 'none',
          WebkitUserSelect: 'none',
        }}
        className="grip-handle flex h-7 w-7 shrink-0 cursor-grab items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200 active:cursor-grabbing active:text-amber-400"
      >
        <GripVertical className="h-4 w-4" />
      </button>

      {/* Clickable Song Info Area */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => onOpenSong(song.id, item.id)}
        onKeyDown={handleRowKeyDown}
        className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded focus:outline-none focus-visible:ring-1 focus-visible:ring-amber-400"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          {songNumber !== undefined && (
            <span className="w-5 shrink-0 text-right font-mono text-[11px] text-zinc-500 tabular-nums">
              {songNumber}
            </span>
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate text-[13.5px] font-medium text-zinc-100 group-hover:text-white">
                {song.title}
              </span>
              {song.metadata.artist && (
                <span className="hidden truncate text-xs text-zinc-500 sm:inline">
                  · {song.metadata.artist}
                </span>
              )}
            </div>
            {song.metadata.artist && (
              <p className="truncate text-[11px] text-zinc-500 sm:hidden">
                {song.metadata.artist}
              </p>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {song.metadata.tuning && (
            <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-[10.5px] font-medium text-zinc-400 ring-1 ring-zinc-800">
              {song.metadata.tuning}
            </span>
          )}
          {song.metadata.key && (
            <span className="hidden rounded bg-zinc-900 px-1.5 py-0.5 text-[10.5px] text-zinc-400 ring-1 ring-zinc-800 sm:inline">
              {song.metadata.key}
            </span>
          )}
          {statusInfo && (
            <span
              className={`hidden rounded px-1.5 py-0.5 text-[10.5px] font-medium ring-1 md:inline ${statusInfo.className}`}
            >
              {statusInfo.label}
            </span>
          )}
        </div>
      </div>

      {/* Remove Row */}
      <button
        type="button"
        onClick={() => onRemoveItem(item.id)}
        aria-label={`Remove ${song.title} from setlist`}
        title="Remove from setlist"
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-rose-400"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
