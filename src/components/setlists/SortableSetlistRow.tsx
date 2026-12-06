import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  AlertCircle,
  Check,
  GripVertical,
  MessageSquare,
  RotateCcw,
  X,
} from 'lucide-react';
import { STATUS_STYLE } from '../../config/statusStyles';
import { useMusicPrefs } from '../../context/MusicPrefsContext';
import type { SetlistItem, Song } from '../../db/schema';
import { updateSetlistDividerLabel, updateSetlistItemNote } from '../../db/mutations';
import { formatKeyForDisplay } from '../../music/pitch';
import { MAX_SETLIST_NOTE_CHARS } from '../../sync/validators';
import {
  formatSetDurationEnglish,
  formatSongCountEnglish,
  type SetlistSectionSummary,
  type SetlistSongItemStatus,
} from '../../utils/setlistIntelligence';

interface SortableSetlistRowProps {
  setlistId: string;
  item: SetlistItem;
  song?: Song;
  songStatus?: SetlistSongItemStatus;
  songNumber?: number;
  sectionSummary?: SetlistSectionSummary;
  onOpenSong: (songId: string, itemId: string) => void;
  onRestoreBinnedSong?: (songId: string) => void;
  onRemoveItem: (itemId: string) => void;
}

/**
 * Accessible draggable Setlist item row with ZERO nested interactive controls:
 * - Divider: drag grip + inline editable label + section intelligence pill + remove
 * - Binned song: title + `[Restore]` + `[✕]`
 * - Purged song: `titleSnapshot` / `[Deleted Song]` + `[✕]`
 * - Playable song: drag grip + semantic open `<button>` + sibling cue edit `<button>` + remove `<button>`
 */
export function SortableSetlistRow({
  setlistId,
  item,
  song,
  songStatus,
  songNumber,
  sectionSummary,
  onOpenSong,
  onRestoreBinnedSong,
  onRemoveItem,
}: SortableSetlistRowProps) {
  const { chordNotation } = useMusicPrefs();
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: item.id });

  const [editingDivider, setEditingDivider] = useState(false);
  const [dividerDraft, setDividerDraft] = useState(
    item.type === 'divider' ? item.label : '',
  );
  const dividerDirtyRef = useRef(false);

  const [editingNote, setEditingNote] = useState(false);
  const [noteDraft, setNoteDraft] = useState(item.type === 'song' ? item.note ?? '' : '');
  const [savingNote, setSavingNote] = useState(false);

  useEffect(() => {
    if (item.type === 'divider' && !dividerDirtyRef.current && !editingDivider) {
      setDividerDraft(item.label);
    }
    if (item.type === 'song' && !editingNote) {
      setNoteDraft(item.note ?? '');
    }
  }, [item, editingNote, editingDivider]);

  const commitDividerLabel = () => {
    setEditingDivider(false);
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

  const handleSaveNote = async (e?: FormEvent) => {
    e?.preventDefault();
    if (item.type !== 'song' || savingNote) return;
    setSavingNote(true);
    try {
      await updateSetlistItemNote(setlistId, item.id, noteDraft);
      setEditingNote(false);
    } catch (err) {
      console.error('Failed to update gig cue:', err);
    } finally {
      setSavingNote(false);
    }
  };

  const rowStyle = {
    transform: CSS.Translate.toString(transform),
    transition,
  };

  // DIVIDER ROW
  if (item.type === 'divider') {
    const secLabelBits: string[] = [];
    const compactSecBits: string[] = [];
    if (sectionSummary) {
      secLabelBits.push(formatSongCountEnglish(sectionSummary.playableCount));
      compactSecBits.push(String(sectionSummary.playableCount));
      if (sectionSummary.knownDurationSeconds > 0) {
        const dur = formatSetDurationEnglish(sectionSummary.knownDurationSeconds);
        secLabelBits.push(
          sectionSummary.missingDurationCount > 0
            ? `${dur} (+${sectionSummary.missingDurationCount}?)`
            : dur,
        );
        const compactDur =
          sectionSummary.knownDurationSeconds < 30
            ? '<1m'
            : (() => {
                const totalMins = Math.max(1, Math.round(sectionSummary.knownDurationSeconds / 60));
                if (totalMins < 60) return `${totalMins}m`;
                const hrs = Math.floor(totalMins / 60);
                const mins = totalMins % 60;
                return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
              })();
        compactSecBits.push(
          sectionSummary.missingDurationCount > 0 ? `${compactDur}+` : compactDur,
        );
      } else if (sectionSummary.missingDurationCount > 0) {
        secLabelBits.push(`${sectionSummary.missingDurationCount} no length`);
      }
    }

    return (
      <div
        ref={setNodeRef}
        style={rowStyle}
        data-setlist-item-id={item.id}
        data-setlist-item-type="divider"
        className={`flex min-h-[44px] items-center gap-1 rounded-lg border border-l-2 px-1 py-1 transition-opacity sm:gap-1.5 sm:px-1.5 ${
          isDragging
            ? 'opacity-35 border-accent border-l-accent bg-surface-2 text-ink-primary'
            : 'border-border-strong border-l-accent bg-surface-2/80 text-ink-primary'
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
          className="grip-handle flex h-11 w-11 shrink-0 cursor-grab items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-surface-hover hover:text-ink-primary active:cursor-grabbing active:text-accent md:h-8 md:w-8"
        >
          <GripVertical className="h-4 w-4" />
        </button>

        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 sm:flex-nowrap">
          {editingDivider ? (
            <input
              type="text"
              autoFocus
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
              className="min-h-[44px] w-full min-w-0 flex-1 rounded bg-canvas px-2 py-1 text-xs font-bold uppercase tracking-wide text-ink-primary placeholder:text-ink-muted focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base sm:tracking-wider md:min-h-[28px] md:py-0.5"
            />
          ) : (
            <button
              type="button"
              data-testid={`divider-label-btn-${item.id}`}
              onClick={() => {
                setDividerDraft(item.label);
                setEditingDivider(true);
              }}
              title={`Rename section "${item.label}"`}
              aria-label={`Edit section divider label: ${item.label}`}
              className="flex min-h-[44px] min-w-0 flex-1 items-center rounded px-1.5 py-1.5 text-left text-xs font-bold uppercase leading-snug tracking-wider text-ink-primary break-words transition-colors hover:bg-canvas/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent md:min-h-[28px] md:py-1"
            >
              <span className="min-w-0 break-words">{item.label}</span>
            </button>
          )}

          {secLabelBits.length > 0 && (
            <span
              data-testid={`section-summary-${item.id}`}
              className="inline-flex shrink-0 items-center rounded bg-canvas/90 px-1.5 py-0.5 text-[10.5px] font-medium text-ink-secondary tabular-nums ring-1 ring-border-subtle sm:px-2"
            >
              <span className="sm:hidden">{compactSecBits.join(' · ')}</span>
              <span className="hidden sm:inline">{secLabelBits.join(' · ')}</span>
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => onRemoveItem(item.id)}
          aria-label={`Remove divider ${item.label}`}
          title="Remove divider"
          className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-hover hover:text-danger md:h-8 md:w-8"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  // BINNED vs PURGED DELETED SONG PLACEHOLDER ROWS
  const resolvedStatus: SetlistSongItemStatus =
    songStatus ?? (song && song.deletedAt === null && song.purgedAt == null ? 'playable' : 'purged');

  if (resolvedStatus !== 'playable' || !song) {
    const isBinned = resolvedStatus === 'binned';
    const displayLabel =
      (isBinned && song?.title) || item.titleSnapshot || '[Deleted Song]';

    return (
      <div
        ref={setNodeRef}
        style={rowStyle}
        data-setlist-item-id={item.id}
        data-setlist-item-type={isBinned ? 'binned-song' : 'purged-song'}
        className={`flex min-h-[48px] items-center gap-1.5 rounded-lg border px-1.5 py-1.5 ${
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
          <span className="truncate text-[13px] italic">{displayLabel}</span>
          <span className="shrink-0 rounded bg-surface-2 px-1.5 py-0.5 text-[10px] font-medium text-ink-secondary">
            {isBinned ? 'In Bin' : 'Deleted'}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {isBinned && onRestoreBinnedSong && (
            <button
              type="button"
              data-testid={`setlist-restore-song-${item.id}`}
              onClick={() => onRestoreBinnedSong(item.songId)}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-md bg-accent-soft px-2.5 py-1 text-xs font-semibold text-accent ring-1 ring-accent-border transition-colors hover:opacity-90 md:min-h-[32px]"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Restore</span>
            </button>
          )}
          <button
            type="button"
            data-testid={`setlist-remove-deleted-${item.id}`}
            onClick={() => onRemoveItem(item.id)}
            aria-label={`Remove ${displayLabel} from setlist`}
            title="Remove from setlist"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-danger-soft hover:text-danger md:h-8 md:w-8"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
    );
  }

  // PLAYABLE SONG ROW
  const statusInfo = song.metadata.status ? STATUS_STYLE[song.metadata.status] : null;
  const keyDisplay = song.metadata.key
    ? (formatKeyForDisplay(song.metadata.key, 0, chordNotation) ?? song.metadata.key)
    : null;

  return (
    <div
      ref={setNodeRef}
      style={rowStyle}
      data-setlist-item-id={item.id}
      data-setlist-item-type="song"
      className={`group rounded-lg border transition-colors ${
        isDragging
          ? 'opacity-35 border-accent bg-surface-2'
          : 'border-border-subtle bg-surface-1 hover:border-border-strong hover:bg-surface-2/60'
      }`}
    >
      <div className="flex min-h-[48px] items-center gap-1 px-1.5 py-1.5">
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

        {/* Main clickable open-song target (ZERO nested buttons inside) */}
        <button
          type="button"
          data-testid={`setlist-song-open-${item.id}`}
          onClick={() => onOpenSong(song.id, item.id)}
          className="flex min-h-[44px] min-w-0 flex-1 items-center justify-between gap-2 rounded px-1 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-[38px]"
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
            {keyDisplay && (
              <span className="hidden rounded bg-canvas px-1.5 py-0.5 text-[10.5px] text-ink-secondary ring-1 ring-border-subtle sm:inline">
                {keyDisplay}
              </span>
            )}
            {song.metadata.duration && (
              <span className="hidden font-mono text-[10.5px] text-ink-muted tabular-nums md:inline">
                {song.metadata.duration}
              </span>
            )}
            {statusInfo && (
              <span
                className={`hidden rounded px-1.5 py-0.5 text-[10.5px] font-medium ring-1 lg:inline ${statusInfo.badgeClass}`}
              >
                {statusInfo.label}
              </span>
            )}
          </div>
        </button>

        {/* Sibling Gig Cue Edit Button */}
        <button
          type="button"
          data-testid={`setlist-item-note-btn-${item.id}`}
          onClick={() => {
            setNoteDraft(item.note ?? '');
            setEditingNote((v) => !v);
          }}
          aria-expanded={editingNote}
          aria-label={item.note ? `Edit gig cue for ${song.title}` : `Add gig cue for ${song.title}`}
          title={item.note ? 'Edit gig cue' : 'Add 1-line gig cue'}
          className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-surface-2 md:h-8 md:w-8 ${
            item.note || editingNote
              ? 'text-accent'
              : 'text-ink-muted hover:text-ink-primary'
          }`}
        >
          <MessageSquare className="h-3.5 w-3.5" />
        </button>

        {/* Sibling Remove Button */}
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

      {/* Full-width mobile gig cue below title/badge row (< sm), aligned nicely on sm+ */}
      {item.note && !editingNote && (
        <p
          data-testid={`setlist-item-cue-${item.id}`}
          className="-mt-0.5 border-t border-border-subtle/50 px-3 py-1.5 text-[11.5px] font-medium leading-snug text-accent sm:mt-0 sm:border-t-0 sm:pb-2 sm:pl-[58px] sm:pr-4 sm:pt-0 sm:truncate"
        >
          {item.note}
        </p>
      )}

      {/* Inline 1-line synced gig cue editor (strictly outside any outer button) */}
      {editingNote && (
        <form
          onSubmit={(e) => void handleSaveNote(e)}
          data-testid={`setlist-item-note-form-${item.id}`}
          className="flex items-center gap-1.5 border-t border-border-subtle/70 bg-canvas/70 px-3 py-2"
        >
          <input
            type="text"
            autoFocus
            maxLength={MAX_SETLIST_NOTE_CHARS}
            value={noteDraft}
            onChange={(e) => setNoteDraft(e.target.value)}
            placeholder="1-line gig cue (e.g. Count in 4 clicks, Capo 2)…"
            aria-label={`Gig cue for ${song.title}`}
            data-testid={`setlist-item-note-input-${item.id}`}
            className="min-h-[44px] min-w-0 flex-1 rounded-md border border-border-subtle bg-surface-1 px-2.5 py-1 text-xs text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base md:min-h-[32px]"
          />
          <span className="hidden shrink-0 font-mono text-[10px] text-ink-muted tabular-nums sm:inline">
            {noteDraft.trim().length}/{MAX_SETLIST_NOTE_CHARS}
          </span>
          <button
            type="submit"
            disabled={savingNote}
            data-testid={`setlist-item-note-save-${item.id}`}
            aria-label="Save gig cue"
            className="inline-flex h-11 min-w-[44px] shrink-0 items-center justify-center gap-1 rounded-md bg-accent-bg px-2.5 text-xs font-semibold text-accent-fg hover:bg-accent-bg-hover disabled:opacity-50 md:h-8 md:min-w-0"
          >
            <Check className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Save</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setNoteDraft(item.note ?? '');
              setEditingNote(false);
            }}
            aria-label="Cancel gig cue edit"
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-secondary hover:bg-surface-2 hover:text-ink-primary md:h-8 md:w-8"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </form>
      )}
    </div>
  );
}
