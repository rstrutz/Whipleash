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
import {
  updateSetlistDividerBreakMinutes,
  updateSetlistDividerLabel,
  updateSetlistItemNote,
} from '../../db/mutations';
import { formatKeyForDisplay } from '../../music/pitch';
import { MAX_SETLIST_BREAK_MINUTES, MAX_SETLIST_NOTE_CHARS } from '../../sync/validators';
import {
  formatBreakDurationEnglish,
  formatSetDurationEnglish,
  formatSongCountEnglish,
  type SetlistSectionSummary,
  type SetlistSongItemStatus,
} from '../../utils/setlistIntelligence';

const BREAK_PRESETS = [5, 10, 15, 20, 30] as const;

interface SortableSetlistRowProps {
  setlistId: string;
  item: SetlistItem;
  song?: Song;
  songStatus?: SetlistSongItemStatus;
  songNumber?: number;
  startTimeLabel?: string;
  isStartTimeEstimated?: boolean;
  hasTimeline?: boolean;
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
  startTimeLabel,
  isStartTimeEstimated,
  hasTimeline,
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

  const [editingBreak, setEditingBreak] = useState(false);
  const [breakDraft, setBreakDraft] = useState(
    item.type === 'divider' && item.breakMinutes ? String(item.breakMinutes) : '',
  );
  const [savingBreak, setSavingBreak] = useState(false);

  const [editingNote, setEditingNote] = useState(false);
  const [noteDraft, setNoteDraft] = useState(item.type === 'song' ? item.note ?? '' : '');
  const [savingNote, setSavingNote] = useState(false);

  useEffect(() => {
    if (item.type === 'divider' && !dividerDirtyRef.current && !editingDivider) {
      setDividerDraft(item.label);
    }
    if (item.type === 'divider' && !editingBreak) {
      setBreakDraft(item.breakMinutes ? String(item.breakMinutes) : '');
    }
    if (item.type === 'song' && !editingNote) {
      setNoteDraft(item.note ?? '');
    }
  }, [item, editingNote, editingDivider, editingBreak]);

  const commitDividerLabel = (wasEscapeBlur = false) => {
    setEditingDivider(false);
    if (wasEscapeBlur) {
      dividerDirtyRef.current = false;
      if (item.type === 'divider') setDividerDraft(item.label);
      return;
    }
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

  const commitBreakMinutes = async (minutes: number | null) => {
    if (item.type !== 'divider' || savingBreak) return;
    setSavingBreak(true);
    try {
      await updateSetlistDividerBreakMinutes(setlistId, item.id, minutes);
      setEditingBreak(false);
    } catch (err) {
      console.error('Failed to update divider break duration:', err);
    } finally {
      setSavingBreak(false);
    }
  };

  const handleSaveBreakForm = async (e?: FormEvent) => {
    e?.preventDefault();
    const trimmed = breakDraft.trim();
    if (!trimmed) {
      await commitBreakMinutes(null);
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) return;
    const clamped = Math.max(0, Math.min(MAX_SETLIST_BREAK_MINUTES, Math.round(parsed)));
    await commitBreakMinutes(clamped);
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

    const showBreakControl =
      Boolean(sectionSummary?.hasPrecedingPlayableSongs) ||
      (item.breakMinutes !== undefined && item.breakMinutes > 0);
    const sectionTimeRange =
      hasTimeline && sectionSummary?.startTimeLabel && sectionSummary?.endTimeLabel
        ? `${sectionSummary.startTimeLabel}–${sectionSummary.endTimeLabel}`
        : null;
    const sectionRangeEstimated = Boolean(
      sectionSummary?.isStartEstimated || sectionSummary?.isEndEstimated,
    );

    return (
      <div
        ref={setNodeRef}
        style={rowStyle}
        data-setlist-item-id={item.id}
        data-setlist-item-type="divider"
        className={`bg-surface-2 text-ink-primary transition-opacity ${
          isDragging ? 'opacity-35' : ''
        }`}
      >
        <div className="flex min-h-[44px] items-center gap-1 px-1.5 py-1 sm:gap-1.5">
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
                onBlur={(e) => commitDividerLabel(e.currentTarget.dataset.escapeBlur === 'true')}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.currentTarget.blur();
                  }
                }}
                aria-label="Section divider label"
                placeholder="Section label…"
                className="min-h-[44px] w-full min-w-0 flex-1 rounded-md bg-canvas px-2 py-1 text-xs font-semibold uppercase tracking-wide text-ink-primary placeholder:text-ink-muted focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base sm:tracking-wider md:min-h-[28px] md:py-0.5"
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
                className="flex min-h-[44px] min-w-0 flex-1 items-center rounded-md px-1.5 py-1.5 text-left text-xs font-semibold uppercase leading-snug tracking-wider text-ink-primary break-words transition-colors hover:bg-canvas/50 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent md:min-h-[28px] md:py-1"
              >
                <span className="min-w-0 break-words">{item.label}</span>
              </button>
            )}

            {showBreakControl && (
              <button
                type="button"
                data-testid={`divider-break-btn-${item.id}`}
                aria-expanded={editingBreak}
                onClick={() => {
                  setBreakDraft(item.breakMinutes ? String(item.breakMinutes) : '');
                  setEditingBreak((v) => !v);
                }}
                className={`inline-flex min-h-[44px] shrink-0 select-none items-center rounded-md px-2 text-[11px] font-medium tabular-nums transition-colors md:min-h-[28px] ${
                  item.breakMinutes && item.breakMinutes > 0
                    ? 'border border-border-subtle bg-canvas text-ink-primary hover:border-border-strong'
                    : 'text-ink-muted hover:bg-canvas/60 hover:text-ink-primary'
                }`}
              >
                {item.breakMinutes && item.breakMinutes > 0 ? (
                  <>
                    <span className="sm:hidden">
                      {formatBreakDurationEnglish(item.breakMinutes, true)}
                    </span>
                    <span className="hidden sm:inline">
                      {formatBreakDurationEnglish(item.breakMinutes)}
                    </span>
                  </>
                ) : (
                  <span>+ Break</span>
                )}
              </button>
            )}

            {sectionTimeRange && (
              <span
                data-testid={`section-time-range-${item.id}`}
                title={
                  sectionRangeEstimated
                    ? 'Estimated time (missing song duration assumes 3:30)'
                    : undefined
                }
                className={`inline-flex shrink-0 items-center px-1 font-mono text-[11px] font-medium tabular-nums ${
                  sectionRangeEstimated ? 'text-ink-muted' : 'text-ink-secondary'
                }`}
              >
                {sectionTimeRange}
              </span>
            )}

            {secLabelBits.length > 0 && (
              <span
                data-testid={`section-summary-${item.id}`}
                className="inline-flex shrink-0 items-center px-1.5 text-[11px] font-medium text-ink-secondary tabular-nums"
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

        {editingBreak && (
          <form
            onSubmit={(e) => void handleSaveBreakForm(e)}
            data-testid={`divider-break-form-${item.id}`}
            className="flex flex-wrap items-center gap-1.5 border-t border-border-subtle/70 bg-canvas/80 px-3 py-2"
          >
            <div className="flex flex-wrap items-center gap-1">
              {BREAK_PRESETS.map((preset) => {
                const isCurrent = item.breakMinutes === preset;
                return (
                  <button
                    key={preset}
                    type="button"
                    disabled={savingBreak}
                    data-testid={`divider-break-preset-${item.id}-${preset}`}
                    onClick={() => void commitBreakMinutes(preset)}
                    className={`inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md px-2 text-xs font-medium tabular-nums transition-colors md:min-h-[28px] md:min-w-[36px] ${
                      isCurrent
                        ? 'bg-surface-2 font-semibold text-ink-primary ring-1 ring-border-strong'
                        : 'border border-border-subtle bg-surface-1 text-ink-secondary hover:bg-surface-2 hover:text-ink-primary'
                    }`}
                  >
                    {preset}m
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1.5">
              <input
                type="number"
                inputMode="numeric"
                min={0}
                max={MAX_SETLIST_BREAK_MINUTES}
                value={breakDraft}
                onChange={(e) => setBreakDraft(e.target.value)}
                onBlur={(e) => {
                  if (e.currentTarget.dataset.escapeBlur === 'true') {
                    setEditingBreak(false);
                  }
                }}
                placeholder="min"
                aria-label={`Break minutes before ${item.label}`}
                data-testid={`divider-break-input-${item.id}`}
                className="min-h-[44px] w-20 rounded-md border border-border-subtle bg-surface-1 px-2 py-1 font-mono text-xs text-ink-primary tabular-nums placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base md:min-h-[28px] md:py-0.5"
              />
              <button
                type="submit"
                disabled={savingBreak}
                data-testid={`divider-break-save-${item.id}`}
                className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md border border-border-strong bg-surface-2 px-2.5 text-xs font-semibold text-ink-primary transition-colors hover:bg-surface-hover disabled:opacity-50 md:min-h-[28px] md:min-w-0"
              >
                Save
              </button>
              {item.breakMinutes !== undefined && item.breakMinutes > 0 && (
                <button
                  type="button"
                  disabled={savingBreak}
                  data-testid={`divider-break-clear-${item.id}`}
                  onClick={() => void commitBreakMinutes(null)}
                  className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md px-2 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary md:min-h-[28px] md:min-w-0"
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                onClick={() => setEditingBreak(false)}
                aria-label="Close break editor"
                className="inline-flex h-11 w-11 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary md:h-7 md:w-7"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </form>
        )}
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
        className={`flex min-h-[48px] items-center gap-1.5 px-1.5 py-1.5 ${
          isDragging ? 'opacity-35 bg-surface-2' : 'bg-surface-1/60'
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
          <span className="truncate text-sm italic">{displayLabel}</span>
          <span className="shrink-0 rounded-md bg-surface-2 px-1.5 py-0.5 text-[11px] font-medium text-ink-secondary">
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
      className={`group transition-colors ${
        isDragging ? 'opacity-35 bg-surface-2' : 'bg-surface-1 hover:bg-surface-2/60'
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

        {/* Main clickable open-song target (no nested buttons inside) */}
        <button
          type="button"
          data-testid={`setlist-song-open-${item.id}`}
          onClick={() => onOpenSong(song.id, item.id)}
          className="flex min-h-[44px] min-w-0 flex-1 items-center justify-between gap-2 rounded-md px-1 text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-[36px]"
        >
          <div className="flex min-w-0 items-center gap-2.5">
            {songNumber !== undefined && (
              <span className="w-5 shrink-0 text-right font-mono text-[11px] text-ink-muted tabular-nums">
                {songNumber}
              </span>
            )}
            {startTimeLabel && (
              <span
                data-testid={`setlist-song-time-${item.id}`}
                title={
                  isStartTimeEstimated
                    ? 'Estimated time (missing song duration assumes 3:30)'
                    : undefined
                }
                className={`hidden w-12 shrink-0 text-right font-mono text-[11px] tabular-nums sm:inline ${
                  isStartTimeEstimated ? 'text-ink-muted' : 'text-ink-secondary'
                }`}
              >
                {startTimeLabel}
              </span>
            )}
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate text-sm font-medium text-ink-primary group-hover:text-accent">
                  {song.title}
                </span>
                {song.metadata.artist && (
                  <span className="hidden truncate text-xs text-ink-secondary md:inline">
                    · {song.metadata.artist}
                  </span>
                )}
              </div>
              {(startTimeLabel || song.metadata.artist || song.metadata.tuning) && (
                <p className="truncate text-[11px] text-ink-secondary tabular-nums md:hidden">
                  {startTimeLabel && (
                    <span
                      data-testid={`setlist-song-time-mobile-${item.id}`}
                      className={`font-mono sm:hidden ${
                        isStartTimeEstimated ? 'text-ink-muted' : 'text-ink-secondary'
                      }`}
                    >
                      {startTimeLabel}
                      {song.metadata.artist || song.metadata.tuning ? ' · ' : ''}
                    </span>
                  )}
                  {[song.metadata.artist, song.metadata.tuning].filter(Boolean).join(' · ')}
                </p>
              )}
            </div>
          </div>

          <div className="hidden shrink-0 items-center gap-1.5 text-xs text-ink-secondary tabular-nums md:flex">
            {song.metadata.tuning && (
              <span className="font-medium text-ink-secondary">{song.metadata.tuning}</span>
            )}
            {keyDisplay && (
              <span>
                {song.metadata.tuning ? '· ' : ''}
                {keyDisplay}
              </span>
            )}
            {song.metadata.duration && (
              <span className="text-ink-muted">
                {song.metadata.tuning || keyDisplay ? '· ' : ''}
                {song.metadata.duration}
              </span>
            )}
            {statusInfo && (
              <span className="hidden items-center gap-1 lg:inline-flex">
                <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${statusInfo.dotClass}`} />
                <span className="text-[11px] font-medium text-ink-secondary">{statusInfo.label}</span>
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
            editingNote
              ? 'text-accent'
              : item.note
                ? 'text-ink-secondary hover:text-ink-primary'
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

      {/* Inline gig cue grouped directly with its song row (no divider between song & cue) */}
      {item.note && !editingNote && (
        <p
          data-testid={`setlist-item-cue-${item.id}`}
          className={`pb-2.5 pr-4 pt-0 text-xs font-normal leading-snug text-ink-secondary md:truncate md:pb-2 ${
            songNumber !== undefined
              ? hasTimeline
                ? 'pl-22 sm:pl-36 md:pl-32'
                : 'pl-22 md:pl-19'
              : 'pl-14 md:pl-11'
          }`}
        >
          {item.note}
        </p>
      )}

      {/* Inline 1-line synced gig cue editor (outside any outer button) */}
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
          <span className="hidden shrink-0 font-mono text-[11px] text-ink-muted tabular-nums sm:inline">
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
