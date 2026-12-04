import { useEffect, useRef, useState } from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { AlertCircle, GripVertical, Trash2, X } from 'lucide-react';
import { STATUS_STYLE } from '../../config/statusStyles';
import type { SetlistItem, Song } from '../../db/schema';
import { updateSetlistDividerLabel } from '../../db/mutations';

interface SortableSetlistRowProps {
  setlistId: string;
  item: SetlistItem;
  song?: Song;
  songNumber?: number;
  onOpenSong: (songId: string, itemId: string) => void;
  onRemoveItem: (itemId: string) => void;
}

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

  if (item.type === 'divider') {
    return (
      <div
        ref={setNodeRef}
        style={rowStyle}
        data-setlist-item-id={item.id}
        data-setlist-item-type="divider"
        className={`flex min-h-[44px] items-center gap-2 rounded-lg border px-1.5 py-1 transition-opacity ${
          isDragging
            ? 'opacity-35 border-accent bg-accent-soft'
            : 'border-accent-border bg-accent-soft'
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
          className="grip-handle flex h-11 w-11 shrink-0 cursor-grab items-center justify-center rounded-md text-accent transition-colors hover:bg-surface-2 active:cursor-grabbing md:h-8 md:w-8"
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
          className="min-w-0 flex-1 rounded bg-transparent px-1.5 py-0.5 text-xs font-semibold uppercase tracking-wider text-accent placeholder:text-accent/50 transition-colors hover:bg-canvas/40 focus:bg-canvas focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base"
        />

        <button
          type="button"
          onClick={() => onRemoveItem(item.id)}
          aria-label={`Remove divider ${item.label}`}
          title="Remove divider"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-danger md:h-8 md:w-8"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  if (!song || song.deletedAt !== null) {
    return (
      <div
        ref={setNodeRef}
        style={rowStyle}
        data-setlist-item-id={item.id}
        data-setlist-item-type="deleted-song"
        className={`flex min-h-[48px] items-center gap-2 rounded-lg border px-1.5 py-1.5 ${
          isDragging
            ? 'opacity-35 border-accent bg-surface-2'
            : 'border-border-subtle bg-surface-1/60'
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
          className="grip-handle flex h-11 w-11 shrink-0 cursor-grab items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink-primary active:cursor-grabbing md:h-8 md:w-8"
        >
          <GripVertical className="h-4 w-4" />
        </button>

        <div className="flex min-w-0 flex-1 items-center gap-2 text-ink-secondary">
          <AlertCircle className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
          <span className="truncate text-[13px] italic">
            {item.titleSnapshot || '[Deleted Song]'}
          </span>
          {item.titleSnapshot && (
            <span className="shrink-0 rounded bg-surface-2 px-1.5 py-0.5 text-[10px] font-medium text-ink-secondary">
              Deleted
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => onRemoveItem(item.id)}
          className="inline-flex min-h-[38px] shrink-0 items-center gap-1 rounded-md border border-border-subtle bg-surface-2 px-2.5 py-1 text-xs font-medium text-ink-primary transition-colors hover:border-danger-border hover:bg-danger-soft hover:text-danger"
        >
          <Trash2 className="h-3 w-3" />
          <span>Remove</span>
        </button>
      </div>
    );
  }

  const statusInfo = song.metadata.status ? STATUS_STYLE[song.metadata.status] : null;

  return (
    <div
      ref={setNodeRef}
      style={rowStyle}
      data-setlist-item-id={item.id}
      data-setlist-item-type="song"
      className={`group flex min-h-[48px] items-center gap-1.5 rounded-lg border px-1.5 py-1.5 transition-colors ${
        isDragging
          ? 'opacity-35 border-accent bg-surface-2'
          : 'border-border-subtle bg-surface-1 hover:border-border-strong hover:bg-surface-2/60'
      }`}
    >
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
        className="grip-handle flex h-11 w-11 shrink-0 cursor-grab items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink-primary active:cursor-grabbing active:text-accent md:h-8 md:w-8"
      >
        <GripVertical className="h-4 w-4" />
      </button>

      <button
        type="button"
        onClick={() => onOpenSong(song.id, item.id)}
        className="flex min-h-[40px] min-w-0 flex-1 items-center justify-between gap-2 rounded px-1 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <div className="flex min-w-0 items-center gap-2.5">
          {songNumber !== undefined && (
            <span className="w-5 shrink-0 text-right font-mono text-[11px] text-ink-muted tabular-nums">
              {songNumber}
            </span>
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="truncate text-[13.5px] font-medium text-ink-primary group-hover:text-accent">
                {song.title}
              </span>
              {song.metadata.artist && (
                <span className="hidden truncate text-xs text-ink-secondary sm:inline">
                  · {song.metadata.artist}
                </span>
              )}
            </div>
            {song.metadata.artist && (
              <p className="truncate text-[11px] text-ink-secondary sm:hidden">
                {song.metadata.artist}
              </p>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {song.metadata.tuning && (
            <span className="rounded bg-canvas px-1.5 py-0.5 text-[10.5px] font-medium text-ink-secondary ring-1 ring-border-subtle">
              {song.metadata.tuning}
            </span>
          )}
          {song.metadata.key && (
            <span className="hidden rounded bg-canvas px-1.5 py-0.5 text-[10.5px] text-ink-secondary ring-1 ring-border-subtle sm:inline">
              {song.metadata.key}
            </span>
          )}
          {statusInfo && (
            <span
              className={`hidden rounded px-1.5 py-0.5 text-[10.5px] font-medium ring-1 md:inline ${statusInfo.badgeClass}`}
            >
              {statusInfo.label}
            </span>
          )}
        </div>
      </button>

      <button
        type="button"
        onClick={() => onRemoveItem(item.id)}
        aria-label={`Remove ${song.title} from setlist`}
        title="Remove from setlist"
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-surface-2 hover:text-danger md:h-8 md:w-8"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
