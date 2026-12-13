import { useCallback, useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { DndContext, DragOverlay, closestCenter } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowUpDown,
  Check,
  ClipboardPaste,
  Clock,
  Copy,
  GripVertical,
  ListMusic,
  MoreHorizontal,
  Music2,
  Pencil,
  Play,
  Plus,
  Printer,
  SeparatorHorizontal,
  Share2,
  Trash2,
  Tv,
  X,
} from 'lucide-react';
import { useSetlist, useSongsByIds } from '../db/hooks';
import type { SetlistItem, Song } from '../db/schema';
import {
  addDividerToSetlist,
  duplicateSetlist,
  removeSetlistItem,
  reorderSetlistItems,
  restoreSongFromBin,
  updateSetlistStartTime,
} from '../db/mutations';
import { useOverlay } from '../context/OverlayContext';
import { useIsDesktop } from '../hooks/useMediaQuery';
import { useOptimisticSortable } from '../hooks/useOptimisticSortable';
import { formatUserError } from '../utils/errors';
import {
  analyzeSetlist,
  formatMissingDurationEnglish,
  formatSetDurationEnglish,
  formatSongCountEnglish,
  planAutoTuningReorder,
} from '../utils/setlistIntelligence';
import { wakeLockController } from '../utils/wakeLock';
import { ShareModal } from '../components/ShareModal';
import { AddSongsToSetlistModal } from '../components/setlists/AddSongsToSetlistModal';
import { GroupByTuningModal } from '../components/setlists/GroupByTuningModal';
import { PasteSetlistModal } from '../components/setlists/PasteSetlistModal';
import { DeleteSetlistModal, SetlistModal } from '../components/setlists/SetlistModal';
import {
  SetlistPrintSheet,
  type SetlistPrintLayout,
} from '../components/setlists/SetlistPrintSheet';
import { SortableSetlistRow } from '../components/setlists/SortableSetlistRow';
import { DropdownMenu, type DropdownMenuItem } from '../components/ui/DropdownMenu';

const EMPTY_SONG_MAP = new Map<string, Song>();

export function SetlistDetailPage() {
  const { setlistId } = useParams<{ setlistId: string }>();
  const navigate = useNavigate();
  const isDesktop = useIsDesktop();
  const { showGlobalNotice } = useOverlay();

  const setlist = useSetlist(setlistId);

  const referencedSongIds = useMemo(
    () =>
      (setlist?.items ?? [])
        .filter((i): i is Extract<SetlistItem, { type: 'song' }> => i.type === 'song')
        .map((i) => i.songId),
    [setlist?.items],
  );
  // Includes active, binned (recoverable), and purged stubs so placeholders are truthful (Guardrail #6: zero full db.songs query while picker is closed)
  const referencedSongsMap = useSongsByIds(referencedSongIds);

  const [addSongsOpen, setAddSongsOpen] = useState(false);
  const [pasteSetlistOpen, setPasteSetlistOpen] = useState(false);
  const [groupByTuningOpen, setGroupByTuningOpen] = useState(false);
  const [applyingTuningOrder, setApplyingTuningOrder] = useState(false);
  const [editingStartTime, setEditingStartTime] = useState(false);
  const [startTimeDraft, setStartTimeDraft] = useState('');
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [printLayout, setPrintLayout] = useState<SetlistPrintLayout>('stage-floor');
  const [pageError, setPageError] = useState<string | null>(null);

  const songLookup = referencedSongsMap ?? EMPTY_SONG_MAP;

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

  const optimisticSetlist = useMemo(
    () => (setlist ? { ...setlist, items: orderedItems } : null),
    [setlist, orderedItems],
  );

  const analysis = useMemo(
    () => (optimisticSetlist ? analyzeSetlist(optimisticSetlist, songLookup) : null),
    [optimisticSetlist, songLookup],
  );

  const tuningPlan = useMemo(
    () => (optimisticSetlist ? planAutoTuningReorder(optimisticSetlist, songLookup) : null),
    [optimisticSetlist, songLookup],
  );

  if (setlist === undefined || (setlist !== null && referencedSongsMap === undefined) || !analysis) {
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

  const handleRestoreBinnedSong = async (songId: string) => {
    setPageError(null);
    try {
      const ok = await restoreSongFromBin(songId);
      if (ok) {
        showGlobalNotice('success', 'Restored song from Bin.');
      }
    } catch (err) {
      setPageError(formatUserError(err, 'Failed to restore song from Bin.'));
    }
  };

  const handleOpenStartTimeEditor = () => {
    setStartTimeDraft(setlist.startTime ?? '21:00');
    setEditingStartTime(true);
  };

  const handleSaveStartTime = async (e?: FormEvent) => {
    e?.preventDefault();
    setPageError(null);
    try {
      const trimmed = startTimeDraft.trim();
      await updateSetlistStartTime(setlist.id, trimmed || null);
      setEditingStartTime(false);
    } catch (err) {
      setPageError(formatUserError(err, 'Failed to update start time.'));
    }
  };

  const handleClearStartTime = async () => {
    setPageError(null);
    try {
      await updateSetlistStartTime(setlist.id, null);
      setEditingStartTime(false);
    } catch (err) {
      setPageError(formatUserError(err, 'Failed to clear start time.'));
    }
  };

  const handleConfirmGroupByTuning = async () => {
    if (!tuningPlan || !tuningPlan.canOptimize || applyingTuningOrder) return;
    setApplyingTuningOrder(true);
    setPageError(null);
    const priorItemIds = setlist.items.map((i) => i.id);
    const beforeCount = tuningPlan.beforeSwitchCount;
    const afterCount = tuningPlan.afterSwitchCount;
    try {
      await reorderSetlistItems(setlist.id, tuningPlan.proposedItemIds);
      setGroupByTuningOpen(false);
      showGlobalNotice(
        'success',
        `Grouped by tuning (${beforeCount} → ${afterCount} changes)`,
        {
          durationMs: 5000,
          action: {
            label: 'Undo',
            testId: 'tuning-reorder-undo-btn',
            onAction: () => {
              void reorderSetlistItems(setlist.id, priorItemIds)
                .then(() => showGlobalNotice('success', 'Restored previous setlist order.'))
                .catch((err) =>
                  setPageError(formatUserError(err, 'Failed to restore previous order.')),
                );
            },
          },
        },
      );
    } catch (err) {
      setPageError(formatUserError(err, 'Failed to group songs by tuning.'));
    } finally {
      setApplyingTuningOrder(false);
    }
  };

  const openSongFromSetlist = (songId: string, itemId: string) => {
    navigate(
      `/songs/${songId}?fromSetlist=${encodeURIComponent(setlist.id)}&item=${encodeURIComponent(itemId)}`,
    );
  };

  const handleStartRehearsal = () => {
    if (!analysis.firstPlayable) return;
    openSongFromSetlist(analysis.firstPlayable.songId, analysis.firstPlayable.itemId);
  };

  const handleStartStage = () => {
    if (!analysis.firstPlayable) return;
    // Acquire Screen Wake Lock SYNCHRONOUSLY inside this click gesture
    wakeLockController.acquire();
    navigate(
      `/songs/${analysis.firstPlayable.songId}?fromSetlist=${encodeURIComponent(setlist.id)}&item=${encodeURIComponent(analysis.firstPlayable.itemId)}`,
      { state: { startStage: true } },
    );
  };

  const triggerPrintWithLayout = (layout: SetlistPrintLayout) => {
    setPrintLayout(layout);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        window.print();
      });
    });
  };

  const hasPlayableSongs = analysis.totalPlayableCount > 0;

  const printMenuItems: DropdownMenuItem[] = [
    {
      id: 'print-stage-floor',
      label: 'Stage Floor (Large)',
      description: 'Huge floor-readable titles & bold tuning switches',
      icon: <Printer className="h-3.5 w-3.5 text-accent" />,
      onSelect: () => triggerPrintWithLayout('stage-floor'),
      testId: 'setlist-print-stage-floor',
    },
    {
      id: 'print-compact-band',
      label: 'Compact Band / FOH',
      description: 'Dense gig sheet with keys, BPM, durations & cues',
      icon: <Printer className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => triggerPrintWithLayout('compact-band'),
      testId: 'setlist-print-compact-band',
    },
  ];

  const overflowMenuItems: DropdownMenuItem[] = [
    ...(!isDesktop
      ? [
          {
            id: 'mobile-print-stage-floor',
            label: 'Print: Stage Floor',
            icon: <Printer className="h-3.5 w-3.5 text-accent" />,
            onSelect: () => triggerPrintWithLayout('stage-floor'),
            testId: 'setlist-mobile-print-stage-floor',
          },
          {
            id: 'mobile-print-compact-band',
            label: 'Print: Compact Band / FOH',
            icon: <Printer className="h-3.5 w-3.5 text-ink-secondary" />,
            onSelect: () => triggerPrintWithLayout('compact-band'),
            testId: 'setlist-mobile-print-compact-band',
          },
        ]
      : []),
    {
      id: 'group-by-tuning',
      label: 'Group by tuning',
      description: tuningPlan?.canOptimize
        ? `Saves ${tuningPlan.switchesSaved} ${tuningPlan.switchesSaved === 1 ? 'switch' : 'switches'}`
        : 'Already minimal',
      icon: <ArrowUpDown className="h-3.5 w-3.5 text-ink-secondary" />,
      disabled: !tuningPlan?.canOptimize,
      separatorBefore: !isDesktop,
      onSelect: () => setGroupByTuningOpen(true),
      testId: 'setlist-group-by-tuning-btn',
    },
    {
      id: 'duplicate-setlist',
      label: 'Duplicate Setlist',
      icon: <Copy className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => void handleDuplicate(),
      testId: 'setlist-duplicate-btn',
    },
    {
      id: 'rename-setlist',
      label: 'Rename Setlist',
      icon: <Pencil className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => setEditOpen(true),
      testId: 'setlist-rename-btn',
    },
    {
      id: 'delete-setlist',
      label: 'Delete Setlist',
      icon: <Trash2 className="h-3.5 w-3.5" />,
      danger: true,
      separatorBefore: true,
      onSelect: () => setDeleteOpen(true),
      testId: 'setlist-delete-btn',
    },
  ];

  const mobileAddMenuItems: DropdownMenuItem[] = [
    {
      id: 'mobile-add-songs',
      label: 'Add Songs',
      icon: <Music2 className="h-3.5 w-3.5 text-accent" />,
      onSelect: () => setAddSongsOpen(true),
      testId: 'setlist-mobile-add-songs',
    },
    {
      id: 'mobile-add-divider',
      label: 'Add Section Divider',
      icon: <SeparatorHorizontal className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => void handleAddDivider(),
      testId: 'setlist-mobile-add-divider',
    },
    {
      id: 'mobile-paste-setlist',
      label: 'Paste setlist',
      icon: <ClipboardPaste className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => setPasteSetlistOpen(true),
      testId: 'setlist-mobile-paste-setlist',
    },
  ];

  const startTimeWindowLabel = analysis.startTime
    ? analysis.endTimeLabel
      ? `${analysis.startTime}–${analysis.endTimeLabel}`
      : analysis.startTime
    : null;

  const renderStartTimeControl = () => {
    if (editingStartTime) {
      return (
        <form
          onSubmit={(e) => void handleSaveStartTime(e)}
          data-testid="setlist-start-time-form"
          className="inline-flex flex-wrap items-center gap-1"
        >
          <input
            type="time"
            step={60}
            autoFocus
            value={startTimeDraft}
            onChange={(e) => setStartTimeDraft(e.target.value)}
            onBlur={(e) => {
              if (e.currentTarget.dataset.escapeBlur === 'true') {
                setEditingStartTime(false);
              }
            }}
            aria-label="Setlist start time"
            data-testid="setlist-start-time-input"
            className="min-h-[44px] rounded-md border border-border-subtle bg-canvas px-2 py-1 font-mono text-xs text-ink-primary tabular-nums focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base md:min-h-[28px] md:py-0.5"
          />
          <button
            type="submit"
            data-testid="setlist-start-time-save"
            aria-label="Save start time"
            className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center gap-1 rounded-md border border-border-strong bg-surface-2 px-2.5 text-xs font-semibold text-ink-primary transition-colors hover:bg-surface-hover md:min-h-[28px] md:min-w-0 md:px-2"
          >
            <Check className="h-3.5 w-3.5" />
            <span>Save</span>
          </button>
          {setlist.startTime && (
            <button
              type="button"
              data-testid="setlist-start-time-clear"
              onClick={() => void handleClearStartTime()}
              className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md px-2 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary md:min-h-[28px] md:min-w-0"
            >
              Clear
            </button>
          )}
          <button
            type="button"
            onClick={() => setEditingStartTime(false)}
            aria-label="Cancel start time edit"
            className="inline-flex h-11 w-11 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary md:h-7 md:w-7"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </form>
      );
    }

    return (
      <button
        type="button"
        data-testid="setlist-start-time-btn"
        onClick={handleOpenStartTimeEditor}
        title={
          analysis.isEndTimeEstimated
            ? 'Estimated time (missing song duration assumes 3:30)'
            : startTimeWindowLabel
              ? 'Edit setlist start time'
              : 'Set stage start time'
        }
        className={`inline-flex min-h-[44px] select-none items-center gap-1 rounded-md border px-2 text-xs tabular-nums transition-colors md:min-h-[28px] ${
          startTimeWindowLabel
            ? 'border-border-subtle bg-canvas font-mono font-medium text-ink-primary hover:border-border-strong hover:bg-surface-2'
            : 'border-border-subtle/80 bg-canvas font-medium text-ink-secondary hover:border-border-strong hover:bg-surface-2 hover:text-ink-primary'
        }`}
      >
        <span>{startTimeWindowLabel ?? 'Start time'}</span>
      </button>
    );
  };

  return (
    <div className="print-flow-root flex h-full w-full flex-col overflow-hidden bg-canvas">
      {/* Interactive Header (Hidden in @media print) */}
      <div
        className="no-print shrink-0 border-b border-border-subtle bg-surface-1 px-3 py-2.5 md:px-6 md:py-3"
        style={{
          paddingLeft: 'max(0.75rem, env(safe-area-inset-left))',
          paddingRight: 'max(0.75rem, env(safe-area-inset-right))',
        }}
      >
        <div className="mx-auto w-full max-w-5xl space-y-2">
          {/* Row 1: Mobile (Back, Title, Share, ...) & Desktop Header */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-1.5 md:gap-2.5">
              <Link
                to="/setlists"
                aria-label="Back to Setlists"
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center gap-1 rounded-lg text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary md:h-8 md:w-auto md:px-2"
              >
                <ArrowLeft className="h-4 w-4 md:h-3.5 md:w-3.5" />
                <span className="hidden md:inline">Setlists</span>
              </Link>
              <div className="min-w-0 flex-1">
                <h1 className="text-balance truncate text-sm font-semibold text-ink-primary sm:text-base">
                  {setlist.name}
                </h1>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {isDesktop && (
                <>
                  <button
                    type="button"
                    data-testid="setlist-start-rehearsal-btn"
                    disabled={!hasPlayableSongs}
                    onClick={handleStartRehearsal}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border-subtle bg-surface-2 px-2.5 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Play className="h-3.5 w-3.5 text-accent" />
                    <span>Start Rehearsal</span>
                  </button>

                  <button
                    type="button"
                    data-testid="setlist-start-stage-btn"
                    disabled={!hasPlayableSongs}
                    onClick={handleStartStage}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md bg-accent-bg px-3 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Tv className="h-3.5 w-3.5" />
                    <span>Stage</span>
                  </button>

                  <DropdownMenu
                    align="right"
                    menuLabel="Print gig sheet layout"
                    menuWidthClass="w-60"
                    menuTestId="setlist-print-menu"
                    items={printMenuItems}
                    trigger={({ toggle, ariaProps }) => (
                      <button
                        type="button"
                        data-testid="setlist-print-btn"
                        onClick={toggle}
                        aria-label="Print gig sheet"
                        title="Print gig sheet"
                        {...ariaProps}
                        className="inline-flex h-8 items-center rounded-md border border-border-subtle bg-surface-2 px-2.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary"
                      >
                        <span>Print</span>
                      </button>
                    )}
                  />
                </>
              )}

              <button
                type="button"
                data-testid="setlist-share-btn"
                onClick={() => setShareOpen(true)}
                aria-label="Share setlist"
                title="Share setlist"
                className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-ink-secondary transition-colors hover:bg-surface-2 hover:text-accent md:h-8 md:w-8 md:rounded-md md:border md:border-border-subtle md:bg-surface-2"
              >
                <Share2 className="h-4 w-4 md:h-3.5 md:w-3.5" />
              </button>

              <DropdownMenu
                align="right"
                menuLabel="More setlist actions"
                menuTestId="setlist-more-menu"
                items={overflowMenuItems}
                trigger={({ toggle, ariaProps }) => (
                  <button
                    type="button"
                    data-testid="setlist-more-btn"
                    onClick={toggle}
                    aria-label="More setlist actions"
                    title="More setlist actions"
                    {...ariaProps}
                    className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary md:h-8 md:w-8 md:rounded-md md:border md:border-border-subtle md:bg-surface-2"
                  >
                    <MoreHorizontal className="h-5 w-5 md:h-4 md:w-4" />
                  </button>
                )}
              />
            </div>
          </div>

          {/* Row 2: Mobile Action Row (Rehearsal, Stage, + Add) OR Desktop Add + Intelligence */}
          {!isDesktop ? (
            <div
              data-testid="setlist-mobile-action-row"
              className="grid grid-cols-3 gap-1.5"
            >
              <button
                type="button"
                data-testid="setlist-start-rehearsal-btn"
                disabled={!hasPlayableSongs}
                onClick={handleStartRehearsal}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-2 px-2 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Play className="h-3.5 w-3.5 shrink-0 text-accent" />
                <span className="truncate">Rehearsal</span>
              </button>

              <button
                type="button"
                data-testid="setlist-start-stage-btn"
                disabled={!hasPlayableSongs}
                onClick={handleStartStage}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg bg-accent-bg px-2 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Tv className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">Stage</span>
              </button>

              <DropdownMenu
                align="right"
                menuLabel="Add songs or divider"
                menuTestId="setlist-mobile-add-menu"
                items={mobileAddMenuItems}
                trigger={({ toggle, ariaProps }) => (
                  <button
                    type="button"
                    data-testid="setlist-mobile-add-btn"
                    onClick={toggle}
                    {...ariaProps}
                    className="inline-flex min-h-[44px] w-full items-center justify-center gap-1 rounded-lg border border-border-subtle bg-canvas px-2 text-xs font-semibold text-ink-primary transition-colors hover:bg-surface-2"
                  >
                    <Plus className="h-3.5 w-3.5 shrink-0 stroke-[2.5] text-accent" />
                    <span>Add</span>
                  </button>
                )}
              />
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="setlist-add-songs-btn"
                  onClick={() => setAddSongsOpen(true)}
                  className="inline-flex h-8 items-center rounded-md bg-surface-2 px-3 text-xs font-semibold text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover"
                >
                  <span>Add Songs</span>
                </button>

                <button
                  type="button"
                  data-testid="setlist-add-divider-btn"
                  onClick={() => void handleAddDivider()}
                  className="inline-flex h-8 items-center rounded-md bg-canvas px-3 text-xs font-medium text-ink-secondary ring-1 ring-border-subtle transition-colors hover:bg-surface-2 hover:text-ink-primary"
                >
                  <span>Add Divider</span>
                </button>

                <button
                  type="button"
                  data-testid="setlist-paste-btn"
                  onClick={() => setPasteSetlistOpen(true)}
                  className="inline-flex h-8 items-center rounded-md bg-canvas px-3 text-xs font-medium text-ink-secondary ring-1 ring-border-subtle transition-colors hover:bg-surface-2 hover:text-ink-primary"
                >
                  <span>Paste setlist</span>
                </button>
              </div>

              {/* Desktop Setlist Intelligence Summary */}
              <div
                data-testid="setlist-intelligence-summary"
                className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-ink-secondary tabular-nums"
              >
                <span className="font-semibold text-ink-primary">
                  {formatSongCountEnglish(analysis.totalPlayableCount)}
                </span>
                {analysis.totalKnownDurationSeconds > 0 && (
                  <>
                    <span aria-hidden="true" className="text-ink-muted">·</span>
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3 w-3 text-ink-muted" />
                      <span>{formatSetDurationEnglish(analysis.totalKnownDurationSeconds)}</span>
                    </span>
                  </>
                )}
                <span aria-hidden="true" className="text-ink-muted">·</span>
                {renderStartTimeControl()}
                {analysis.totalMissingDurationCount > 0 && (
                  <>
                    <span aria-hidden="true" className="text-ink-muted">·</span>
                    <span
                      data-testid="setlist-missing-duration-badge"
                      className="text-ink-muted"
                    >
                      {formatMissingDurationEnglish(analysis.totalMissingDurationCount)}
                    </span>
                  </>
                )}
                {analysis.tuningSwitchCount > 0 && (
                  <>
                    <span aria-hidden="true" className="text-ink-muted">·</span>
                    <span className="inline-flex items-center gap-1 font-semibold text-accent">
                      <ArrowLeftRight className="h-3 w-3" />
                      <span>
                        {analysis.tuningSwitchCount}{' '}
                        {analysis.tuningSwitchCount === 1 ? 'tuning switch' : 'tuning switches'}
                      </span>
                    </span>
                  </>
                )}
              </div>
            </div>
          )}

          {/* Compact Mobile Intelligence Strip */}
          {!isDesktop && (orderedItems.length > 0 || Boolean(setlist.startTime)) && (
            <div
              data-testid="setlist-intelligence-summary"
              className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px] text-ink-secondary tabular-nums"
            >
              {analysis.totalPlayableCount > 0 && (
                <span className="font-semibold text-ink-primary">
                  {formatSongCountEnglish(analysis.totalPlayableCount)}
                </span>
              )}
              {analysis.totalKnownDurationSeconds > 0 && (
                <>
                  <span aria-hidden="true" className="text-ink-muted">·</span>
                  <span>{formatSetDurationEnglish(analysis.totalKnownDurationSeconds)}</span>
                </>
              )}
              {analysis.totalPlayableCount > 0 && (
                <span aria-hidden="true" className="text-ink-muted">·</span>
              )}
              {renderStartTimeControl()}
              {analysis.totalMissingDurationCount > 0 && (
                <span data-testid="setlist-missing-duration-badge" className="text-ink-muted">
                  ({formatMissingDurationEnglish(analysis.totalMissingDurationCount)})
                </span>
              )}
              {analysis.tuningSwitchCount > 0 && (
                <>
                  <span aria-hidden="true" className="text-ink-muted">·</span>
                  <span className="font-semibold text-accent">
                    {analysis.tuningSwitchCount}{' '}
                    {analysis.tuningSwitchCount === 1 ? 'tuning switch' : 'tuning switches'}
                  </span>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Interactive DnD Setlist Body (Hidden in @media print) */}
      <div
        className="no-print min-h-0 flex-1 overflow-y-auto px-3 py-4 md:px-6"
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
                  className="inline-flex min-h-[44px] items-center rounded-md border border-border-subtle bg-surface-2 px-3.5 py-1.5 text-xs font-semibold text-ink-primary hover:border-border-strong hover:bg-surface-hover md:min-h-[36px]"
                >
                  <span>Add Songs</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleAddDivider()}
                  className="inline-flex min-h-[44px] items-center rounded-md bg-surface-2 px-3.5 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle hover:bg-surface-hover md:min-h-[36px]"
                >
                  <span>Add Divider</span>
                </button>
                <button
                  type="button"
                  data-testid="setlist-empty-paste-btn"
                  onClick={() => setPasteSetlistOpen(true)}
                  className="inline-flex min-h-[44px] items-center rounded-md bg-canvas px-3.5 py-1.5 text-xs font-medium text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-2 hover:text-ink-primary md:min-h-[36px]"
                >
                  <span>Paste setlist</span>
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
                <div className="overflow-hidden rounded-xl border border-border-subtle bg-surface-1 divide-y divide-border-subtle">
                  {analysis.items.map((entry) => {
                    const { item } = entry;
                    return (
                      <div key={item.id} className="divide-y divide-border-subtle">
                        {entry.tuningSwitchBefore && (
                          <div
                            data-testid="tuning-switch-callout"
                            className="flex items-center gap-2 bg-accent-soft px-3 py-1.5 text-xs font-semibold text-accent"
                          >
                            <ArrowLeftRight className="h-3.5 w-3.5 shrink-0" />
                            <span>
                              Tuning switch: {entry.tuningSwitchBefore.fromTuning} →{' '}
                              {entry.tuningSwitchBefore.toTuning}
                            </span>
                          </div>
                        )}
                        <SortableSetlistRow
                          setlistId={setlist.id}
                          item={item}
                          song={entry.song}
                          songStatus={entry.status}
                          songNumber={entry.songNumber}
                          startTimeLabel={entry.startTimeLabel}
                          isStartTimeEstimated={entry.isStartTimeEstimated}
                          hasTimeline={analysis.startTime !== null}
                          sectionSummary={
                            item.type === 'divider'
                              ? analysis.sectionByDividerId.get(item.id)
                              : undefined
                          }
                          onOpenSong={openSongFromSetlist}
                          onRestoreBinnedSong={(songId) => void handleRestoreBinnedSong(songId)}
                          onRemoveItem={(itemId) => void handleRemoveItem(itemId)}
                        />
                      </div>
                    );
                  })}
                </div>
              </SortableContext>

              <DragOverlay>
                {activeDragItem ? (
                  <div className="flex items-center gap-2 rounded-lg border border-accent bg-surface-1 px-3 py-2.5 text-xs font-semibold text-ink-primary shadow-2xl">
                    <GripVertical className="h-4 w-4 text-accent" />
                    <span className="truncate">
                      {activeDragItem.type === 'divider'
                        ? activeDragItem.label
                        : songLookup.get(activeDragItem.songId)?.title ||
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

      {/* Native @media print Gig Sheet */}
      <SetlistPrintSheet setlist={optimisticSetlist ?? setlist} analysis={analysis} layout={printLayout} />

      {addSongsOpen && (
        <AddSongsToSetlistModal
          open
          setlist={setlist}
          onClose={() => setAddSongsOpen(false)}
        />
      )}

      {pasteSetlistOpen && (
        <PasteSetlistModal
          open
          setlist={setlist}
          onClose={() => setPasteSetlistOpen(false)}
          onCommitted={(summary) => showGlobalNotice('success', summary)}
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

      {groupByTuningOpen && tuningPlan && (
        <GroupByTuningModal
          open
          plan={tuningPlan}
          songLookup={songLookup}
          applying={applyingTuningOrder}
          onConfirm={() => void handleConfirmGroupByTuning()}
          onClose={() => setGroupByTuningOpen(false)}
        />
      )}
    </div>
  );
}

export default SetlistDetailPage;
