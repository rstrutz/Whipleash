import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  ChevronDown,
  ChevronRight,
  GripVertical,
  Maximize2,
  MoreHorizontal,
  Music2,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import {
  INSTRUMENT_ROLE_IDS,
  isFileBlock,
  isMediaBlock,
  isUnknownSongBlock,
  type InstrumentRoleId,
  type SongBlock,
} from '../../db/schema';
import { updateSongBlock } from '../../db/mutations';
import { getElementMeta } from '../../config/elementMeta';
import {
  CARD_HEIGHT_KEY_LARGE_STEP_PX,
  CARD_HEIGHT_KEY_STEP_PX,
  clampCardHeight,
  isCardHeightResizable,
  MAX_CARD_HEIGHT_PX,
  MIN_CARD_HEIGHT_PX,
} from '../../utils/cardHeights';
import {
  formatBlockInstrumentLabels,
  getBlockInstrumentRoles,
} from '../../utils/songInstrumentFilter';
import { DropdownMenu, type DropdownMenuItem } from '../ui/DropdownMenu';
import {
  DesktopInstrumentPopover,
  MobileInstrumentSheet,
} from './BlockInstrumentPicker';

interface SortableBlockCardProps {
  songId: string;
  block: SongBlock;
  collapsed: boolean;
  isPoppedOut: boolean;
  isLiveScorePreview?: boolean;
  sideReaderOpen?: boolean;
  popOutPaneLabel?: string | null;
  isDesktop: boolean;
  readOnly?: boolean;
  customHeight?: number;
  onPreviewHeight: (blockId: string, heightPx: number) => void;
  onCommitHeight: (blockId: string, heightPx: number) => void;
  onResetHeight: (blockId: string) => void;
  onToggleCollapse: (blockId: string) => void;
  onDelete: (blockId: string) => void;
  onPopOut: (blockId: string) => void;
  onSplitBlock?: (blockId: string) => void;
  onOpenFullscreen: (blockId: string) => void;
  onFocusPoppedOut: (blockId: string) => void;
  onDockBlock: (blockId: string) => void;
  onInteract: (blockId: string) => void;
  renderBody: (headerSlotEl: HTMLElement | null, customHeightActive: boolean) => ReactNode;
}

export function SortableBlockCard({
  songId,
  block,
  collapsed,
  isPoppedOut,
  isLiveScorePreview = false,
  sideReaderOpen = false,
  popOutPaneLabel = null,
  isDesktop,
  readOnly = false,
  customHeight,
  onPreviewHeight,
  onCommitHeight,
  onResetHeight,
  onToggleCollapse,
  onDelete,
  onPopOut,
  onSplitBlock,
  onOpenFullscreen,
  onFocusPoppedOut,
  onDockBlock,
  onInteract,
  renderBody,
}: SortableBlockCardProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: block.id, disabled: readOnly });

  const isUnknown = isUnknownSongBlock(block);
  const { Icon, label, badgeClass } = getElementMeta(block);
  const defaultLabel = isMediaBlock(block) ? block.fileName || label : label;

  const [titleDraft, setTitleDraft] = useState(block.title);
  const [headerSlotEl, setHeaderSlotEl] = useState<HTMLDivElement | null>(null);
  const [resizingHeight, setResizingHeight] = useState(false);
  const [instrumentPopoverOpen, setInstrumentPopoverOpen] = useState(false);
  const [instrumentSheetOpen, setInstrumentSheetOpen] = useState(false);
  const titleDirtyRef = useRef(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const resizeDragRef = useRef<{
    startY: number;
    startHeight: number;
    latestHeight: number;
  } | null>(null);

  const blockInstruments = useMemo(() => getBlockInstrumentRoles(block), [block]);
  const instrumentLabelText = useMemo(
    () => formatBlockInstrumentLabels(blockInstruments),
    [blockInstruments],
  );
  const canEditInstruments = !readOnly && !isUnknown;

  const handleToggleInstrumentRole = (role: InstrumentRoleId) => {
    if (!canEditInstruments) return;
    const nextSet = new Set<InstrumentRoleId>(blockInstruments);
    if (nextSet.has(role)) {
      nextSet.delete(role);
    } else {
      nextSet.add(role);
    }
    const nextRoles = INSTRUMENT_ROLE_IDS.filter((id) => nextSet.has(id));
    void updateSongBlock(songId, block.id, { instruments: nextRoles }).catch((err) => {
      console.error('Failed to update element instruments:', err);
    });
  };

  const handleClearInstruments = () => {
    if (!canEditInstruments) return;
    void updateSongBlock(songId, block.id, { instruments: [] }).catch((err) => {
      console.error('Failed to clear element instruments:', err);
    });
  };

  // Strict Stage Mode read-only lockout + viewport-switch cleanup for instrument pickers
  useEffect(() => {
    if (!canEditInstruments) {
      setInstrumentPopoverOpen(false);
      setInstrumentSheetOpen(false);
    }
  }, [canEditInstruments]);

  useEffect(() => {
    if (isDesktop) {
      setInstrumentSheetOpen(false);
    } else {
      setInstrumentPopoverOpen(false);
    }
  }, [isDesktop]);

  useEffect(() => {
    if (!titleDirtyRef.current) {
      setTitleDraft(block.title);
    }
  }, [block.title]);

  const commitTitle = () => {
    if (isUnknown || !titleDirtyRef.current) return;
    titleDirtyRef.current = false;
    const trimmed = titleDraft.trim();
    const current = block.title.trim();
    if (trimmed !== current) {
      void updateSongBlock(songId, block.id, { title: trimmed }).catch((err) => {
        console.error('Failed to update element title:', err);
      });
    }
  };

  // Flush any pending block title edit immediately when entering Stage Mode readOnly lockout
  useEffect(() => {
    if (readOnly && titleDirtyRef.current) {
      commitTitle();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readOnly]);

  // Reset resize drag cursor/selection on unmount or Stage Mode entry
  useEffect(() => {
    if (readOnly && resizeDragRef.current) {
      resizeDragRef.current = null;
      setResizingHeight(false);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    }
  }, [readOnly]);

  useEffect(() => {
    return () => {
      if (resizeDragRef.current) {
        resizeDragRef.current = null;
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      }
    };
  }, []);

  const resizable = isCardHeightResizable(block);
  const showResizeHandle = isDesktop && !readOnly && !collapsed && !isPoppedOut && resizable;
  const applyCustomHeight = showResizeHandle && customHeight !== undefined;
  const isFullBleedResizable =
    !isUnknown &&
    (block.type === 'pdf' ||
      block.type === 'score' ||
      (isFileBlock(block) && block.mimeType.toLowerCase().startsWith('image/')));

  const measureBaseHeight = (): number => {
    if (customHeight !== undefined) return customHeight;
    const measured = bodyRef.current?.getBoundingClientRect().height;
    return clampCardHeight(measured ?? 320);
  };

  const handleResizePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (!showResizeHandle) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const startHeight = measureBaseHeight();
    resizeDragRef.current = {
      startY: e.clientY,
      startHeight,
      latestHeight: startHeight,
    };
    setResizingHeight(true);
    document.body.style.cursor = 'row-resize';
    document.body.style.userSelect = 'none';
  };

  const handleResizePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const drag = resizeDragRef.current;
    if (!drag) return;
    const nextHeight = clampCardHeight(drag.startHeight + (e.clientY - drag.startY));
    drag.latestHeight = nextHeight;
    onPreviewHeight(block.id, nextHeight);
  };

  const endResizeDrag = () => {
    const drag = resizeDragRef.current;
    if (!drag) return;
    resizeDragRef.current = null;
    setResizingHeight(false);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    onCommitHeight(block.id, drag.latestHeight);
  };

  const handleResizeKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!showResizeHandle) return;
    const step = e.shiftKey ? CARD_HEIGHT_KEY_LARGE_STEP_PX : CARD_HEIGHT_KEY_STEP_PX;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      onCommitHeight(block.id, clampCardHeight(measureBaseHeight() + step));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      onCommitHeight(block.id, clampCardHeight(measureBaseHeight() - step));
    } else if (e.key === 'Home' || e.key === '0' || e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      onResetHeight(block.id);
    }
  };

  const showMobileInstrumentMenuItem = !isDesktop && canEditInstruments;
  const showResetHeightItem = isDesktop && !isPoppedOut && resizable && customHeight !== undefined;
  const cardMoreItems: DropdownMenuItem[] = [];
  if (!isDesktop && !isPoppedOut) {
    cardMoreItems.push({
      id: 'mobile-popout',
      label: 'Full Screen',
      icon: <Maximize2 className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => onPopOut(block.id),
      testId: `block-popout-btn-${block.id}`,
    });
  }
  if (!isDesktop) {
    cardMoreItems.push({
      id: 'mobile-toggle-collapse',
      label: collapsed ? 'Expand element' : 'Collapse element',
      icon: collapsed ? (
        <ChevronRight className="h-3.5 w-3.5 text-ink-secondary" />
      ) : (
        <ChevronDown className="h-3.5 w-3.5 text-ink-secondary" />
      ),
      onSelect: () => onToggleCollapse(block.id),
      testId: `block-collapse-btn-${block.id}`,
    });
  }
  if (showMobileInstrumentMenuItem) {
    cardMoreItems.push({
      id: 'assign-instruments',
      label: blockInstruments.length > 0 ? 'Edit instruments' : 'Assign instruments',
      description: blockInstruments.length > 0 ? instrumentLabelText : undefined,
      icon: <Music2 className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => setInstrumentSheetOpen(true),
      testId: `block-assign-instruments-${block.id}`,
    });
  }
  if (showResetHeightItem) {
    cardMoreItems.push({
      id: 'reset-height',
      label: 'Reset height',
      icon: <RotateCcw className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => onResetHeight(block.id),
      testId: `block-reset-height-${block.id}`,
    });
  }
  cardMoreItems.push({
    id: 'delete-block',
    label: 'Delete element',
    icon: <Trash2 className="h-3.5 w-3.5" />,
    danger: true,
    separatorBefore: !isDesktop || showMobileInstrumentMenuItem || showResetHeightItem,
    onSelect: () => onDelete(block.id),
    testId: `block-delete-btn-${block.id}`,
  });

  const effectiveDisplayTitle = (isUnknown || readOnly ? block.title || defaultLabel : titleDraft || defaultLabel).trim();
  const hideRedundantTypePill =
    !isUnknown && effectiveDisplayTitle.toLowerCase() === label.trim().toLowerCase();

  const cardStyle = {
    transform: CSS.Translate.toString(transform),
    transition,
  };

  return (
    <article
      ref={setNodeRef}
      style={cardStyle}
      data-block-id={block.id}
      data-block-type={block.type}
      data-custom-height={applyCustomHeight ? String(customHeight) : undefined}
      onPointerDownCapture={() => onInteract(block.id)}
      onFocusCapture={() => onInteract(block.id)}
      className={`min-w-0 rounded-xl border bg-surface-1 transition-all print:rounded-none print:border-0 print:border-b print:border-black print:bg-white print:shadow-none ${
        isPoppedOut ? 'print:hidden ' : ''
      }${
        isDragging
          ? 'border-accent-border opacity-35 shadow-lg ring-1 ring-accent-border'
          : isPoppedOut
            ? 'border-accent-border/70 shadow-sm'
            : 'border-border-subtle shadow-sm'
      }`}
    >
      {/* Single Merged Card Header (zero stacked/double toolbars, strict 1-row separation) */}
      <div className="flex min-w-0 flex-nowrap items-center gap-1.5 border-b border-border-subtle px-2 py-1.5 sm:px-2.5 print:border-b print:border-black/40 print:px-0">
        {!readOnly && (
          <button
            type="button"
            {...attributes}
            {...listeners}
            aria-label={`Drag to reorder ${block.title || defaultLabel}`}
            title="Drag to reorder element"
            style={{
              touchAction: 'none',
              userSelect: 'none',
              WebkitUserSelect: 'none',
            }}
            className="no-print grip-handle flex h-11 w-11 shrink-0 cursor-grab items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink-primary active:cursor-grabbing active:text-accent fine-md:h-8 fine-md:w-8"
          >
            <GripVertical className="h-4 w-4" />
          </button>
        )}

        {!hideRedundantTypePill && (
          <span
            title={label}
            className={`inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium ring-1 ${badgeClass}`}
          >
            <Icon className="h-3 w-3" />
            <span className="hidden sm:inline">{label}</span>
          </span>
        )}

        <div className="flex min-w-0 flex-1 flex-col justify-center overflow-hidden sm:flex-row sm:items-center sm:gap-x-1.5">
          {isUnknown || readOnly ? (
            <span className="min-w-0 truncate px-1 text-sm font-semibold leading-snug text-ink-primary">
              {block.title || defaultLabel}
            </span>
          ) : (
            <input
              type="text"
              value={titleDraft}
              onChange={(e) => {
                titleDirtyRef.current = true;
                setTitleDraft(e.target.value);
              }}
              onBlur={commitTitle}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.currentTarget.blur();
                }
              }}
              placeholder={defaultLabel}
              aria-label="Element title"
              className="min-h-[44px] min-w-0 w-full flex-1 truncate rounded-md bg-transparent px-1.5 py-0.5 text-sm font-medium text-ink-primary placeholder:text-ink-muted transition-colors hover:bg-surface-2/60 focus:bg-canvas focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base fine-md:min-h-[28px]"
            />
          )}

          {/* Muted Inline Instrument Role Label (passive in Stage Mode; 1-tap edit when editable) */}
          {blockInstruments.length > 0 && (
            !canEditInstruments ? (
              <span
                data-testid={`block-instruments-label-${block.id}`}
                title={instrumentLabelText}
                className="min-w-0 truncate px-1 text-[11px] font-medium leading-tight text-ink-secondary sm:max-w-[240px] sm:shrink-0 print:text-black"
              >
                <span className="hidden sm:inline">· </span>
                {instrumentLabelText}
              </span>
            ) : isDesktop ? (
              <DesktopInstrumentPopover
                blockId={block.id}
                selectedRoles={blockInstruments}
                open={instrumentPopoverOpen}
                align="left"
                onClose={() => setInstrumentPopoverOpen(false)}
                onToggleRole={handleToggleInstrumentRole}
                onClear={handleClearInstruments}
                trigger={(ariaProps) => (
                  <button
                    type="button"
                    data-testid={`block-instruments-label-${block.id}`}
                    onClick={() => setInstrumentPopoverOpen((v) => !v)}
                    title={`Instruments: ${instrumentLabelText}`}
                    {...ariaProps}
                    className="no-print inline-flex min-h-[44px] min-w-[44px] max-w-[140px] shrink-0 select-none items-center justify-center rounded-md bg-surface-2/70 px-2 py-0.5 text-[11px] font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[24px] fine-md:min-w-0 fine-md:px-1.5 lg:max-w-[220px]"
                  >
                    <span className="truncate">{instrumentLabelText}</span>
                  </button>
                )}
              />
            ) : (
              <button
                type="button"
                data-testid={`block-instruments-label-${block.id}`}
                onClick={() => setInstrumentSheetOpen(true)}
                title={`Instruments: ${instrumentLabelText}`}
                className="no-print inline-flex min-h-[44px] min-w-[44px] max-w-full shrink-0 select-none items-center rounded-md px-1 text-left text-[11px] font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <span className="truncate">{instrumentLabelText}</span>
              </button>
            )
          )}
        </div>

        {/* Merged Right Controls: Portaled Element Controls + Desktop Actions + Mobile Overflow */}
        <div className="no-print ml-auto flex shrink-0 flex-nowrap items-center justify-end gap-1">
          {!collapsed && (!isPoppedOut || isLiveScorePreview) && (
            <div ref={setHeaderSlotEl} className="flex shrink-0 flex-nowrap items-center gap-1" />
          )}

          {isDesktop && canEditInstruments && blockInstruments.length === 0 && (
            <DesktopInstrumentPopover
              blockId={block.id}
              selectedRoles={blockInstruments}
              open={instrumentPopoverOpen}
              align="right"
              onClose={() => setInstrumentPopoverOpen(false)}
              onToggleRole={handleToggleInstrumentRole}
              onClear={handleClearInstruments}
              trigger={(ariaProps) => (
                <button
                  type="button"
                  data-testid={`block-instrument-trigger-${block.id}`}
                  onClick={() => setInstrumentPopoverOpen((v) => !v)}
                  title="Assign instruments"
                  aria-label={`Assign instruments for ${block.title || defaultLabel}`}
                  {...ariaProps}
                  className="inline-flex min-h-[44px] select-none items-center rounded-md px-2 py-1 text-[11px] font-medium text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[28px]"
                >
                  <span>Instrument</span>
                </button>
              )}
            />
          )}

          {isPoppedOut && isLiveScorePreview && (
            <div className="flex shrink-0 items-center gap-1">
              <span
                data-testid={`live-preview-status-${block.id}`}
                className="inline-flex items-center px-1.5 text-[11px] font-medium text-ink-muted"
              >
                Popped out
              </span>
              <button
                type="button"
                data-testid={`stub-dock-btn-${block.id}`}
                onClick={() => onDockBlock(block.id)}
                className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md border border-border-subtle bg-surface-2 px-2.5 py-1 text-[11px] font-medium text-ink-primary transition-colors hover:bg-surface-hover fine-md:min-h-[28px] fine-md:min-w-0 fine-md:px-2"
              >
                <span>Dock</span>
              </button>
              {sideReaderOpen && onSplitBlock && (
                <button
                  type="button"
                  data-testid={`block-split-btn-${block.id}`}
                  onClick={() => onSplitBlock(block.id)}
                  title="Open this track in 50/50 Dual Split"
                  aria-label={`Split ${block.title || defaultLabel} into second pane`}
                  className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md border border-border-subtle bg-surface-2 px-2.5 py-1 text-[11px] font-medium text-ink-primary transition-colors hover:bg-surface-hover fine-md:min-h-[28px] fine-md:min-w-0 fine-md:px-2"
                >
                  <span>Split</span>
                </button>
              )}
            </div>
          )}

          {!isPoppedOut && sideReaderOpen && onSplitBlock && (
            <button
              type="button"
              data-testid={`block-split-btn-${block.id}`}
              onClick={() => onSplitBlock(block.id)}
              title="Open alongside Side Reader in 50/50 Dual Split"
              aria-label={`Split ${block.title || defaultLabel} alongside Side Reader`}
              className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md border border-border-subtle bg-surface-2 px-2.5 py-1 text-[11px] font-medium text-ink-primary transition-colors hover:bg-surface-hover fine-md:min-h-[28px] fine-md:min-w-0 fine-md:px-2"
            >
              <span>Split</span>
            </button>
          )}

          {isDesktop && !isPoppedOut && (
            <button
              type="button"
              data-testid={`block-popout-btn-${block.id}`}
              onClick={() => onPopOut(block.id)}
              title="Pop out to Side Reader (P)"
              aria-label={`Pop out ${block.title || defaultLabel}`}
              className="inline-flex min-h-[44px] select-none items-center rounded-md px-2 py-1 text-[11px] font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary fine-md:min-h-[28px]"
            >
              <span>Pop Out</span>
            </button>
          )}

          {!isDesktop && readOnly && !isPoppedOut && (
            <button
              type="button"
              data-testid={`block-popout-btn-${block.id}`}
              onClick={() => onPopOut(block.id)}
              title="Open Full Screen"
              aria-label={`Open ${block.title || defaultLabel} full screen`}
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary"
            >
              <Maximize2 className="h-4 w-4" />
            </button>
          )}

          {isDesktop && !isPoppedOut && (
            <button
              type="button"
              data-testid={`block-fullscreen-btn-${block.id}`}
              onClick={() => onOpenFullscreen(block.id)}
              title="Full screen"
              aria-label={`Open ${block.title || defaultLabel} full screen`}
              className="flex h-11 w-11 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary fine-md:h-7 fine-md:w-7"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          )}

          {isDesktop && (
            <button
              type="button"
              onClick={() => onToggleCollapse(block.id)}
              aria-expanded={!collapsed}
              aria-label={collapsed ? 'Expand element' : 'Collapse element'}
              title={collapsed ? 'Expand element' : 'Collapse element'}
              className="flex h-11 w-11 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary fine-md:h-7 fine-md:w-7"
            >
              {collapsed ? (
                <ChevronRight className="h-4 w-4" />
              ) : (
                <ChevronDown className="h-4 w-4" />
              )}
            </button>
          )}

          {!readOnly && (
            <DropdownMenu
              align="right"
              menuLabel={`Actions for ${block.title || defaultLabel}`}
              menuWidthClass={showMobileInstrumentMenuItem ? 'w-52' : 'w-44'}
              menuTestId={`block-more-menu-${block.id}`}
              items={cardMoreItems}
              trigger={({ toggle, ariaProps }) => (
                <button
                  type="button"
                  data-testid={`block-more-btn-${block.id}`}
                  onClick={toggle}
                  aria-label={`More actions for ${block.title || defaultLabel}`}
                  title="Element options"
                  {...ariaProps}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink-primary fine-md:h-7 fine-md:w-7"
                >
                  <MoreHorizontal className="h-4 w-4" />
                </button>
              )}
            />
          )}
        </div>
      </div>

      {/* Single-Instance Law (with targeted >= 1024px visual-only multi-track preview exception) */}
      {isPoppedOut && !isLiveScorePreview ? (
        <div
          data-testid="block-popped-out-stub"
          data-stub-block-id={block.id}
          className="flex flex-wrap items-center justify-between gap-2 bg-canvas/50 px-3 py-2.5 text-xs"
        >
          <div className="flex min-w-0 items-center text-ink-muted">
            <span className="truncate font-medium">
              Popped out{popOutPaneLabel ? ` · ${popOutPaneLabel}` : ''}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              data-testid={`stub-focus-btn-${block.id}`}
              onClick={() => onFocusPoppedOut(block.id)}
              className="inline-flex min-h-[44px] items-center rounded-md border border-border-subtle bg-surface-2 px-2.5 py-1 text-[11px] font-medium text-ink-primary transition-colors hover:bg-surface-hover fine-md:min-h-[28px]"
            >
              <span>Focus</span>
            </button>
            <button
              type="button"
              data-testid={`stub-dock-btn-${block.id}`}
              onClick={() => onDockBlock(block.id)}
              className="inline-flex min-h-[44px] items-center rounded-md border border-border-subtle bg-surface-2 px-2.5 py-1 text-[11px] font-medium text-ink-primary transition-colors hover:bg-surface-hover fine-md:min-h-[28px]"
            >
              <span>Dock</span>
            </button>
          </div>
        </div>
      ) : (
        !collapsed && (
          <>
            <div
              ref={bodyRef}
              style={applyCustomHeight ? { height: `${customHeight}px` } : undefined}
              className={
                applyCustomHeight
                  ? isFullBleedResizable
                    ? 'flex min-w-0 flex-col overflow-hidden p-3 sm:p-4 print:block print:h-auto print:max-h-none print:overflow-visible'
                    : 'min-w-0 overflow-y-auto p-3 sm:p-4 print:h-auto print:max-h-none print:overflow-visible'
                  : 'min-w-0 p-3 sm:p-4'
              }
            >
              {renderBody(headerSlotEl, applyCustomHeight)}
            </div>

            {showResizeHandle && (
              <div
                role="separator"
                tabIndex={0}
                aria-label="Resize element height"
                aria-orientation="horizontal"
                aria-valuemin={MIN_CARD_HEIGHT_PX}
                aria-valuemax={MAX_CARD_HEIGHT_PX}
                aria-valuenow={customHeight ?? Math.round(bodyRef.current?.getBoundingClientRect().height ?? 320)}
                data-testid={`block-resize-handle-${block.id}`}
                title="Drag to resize height · Double-click to reset"
                onPointerDown={handleResizePointerDown}
                onPointerMove={handleResizePointerMove}
                onPointerUp={endResizeDrag}
                onPointerCancel={endResizeDrag}
                onDoubleClick={() => onResetHeight(block.id)}
                onKeyDown={handleResizeKeyDown}
                className={`no-print group flex h-3 w-full cursor-row-resize touch-none select-none items-center justify-center rounded-b-xl border-t border-border-subtle/70 transition-colors focus:outline-none ${
                  resizingHeight
                    ? 'bg-accent-soft'
                    : 'bg-surface-1 hover:bg-surface-2/70 focus-visible:bg-surface-2'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`h-1 w-10 rounded-full transition-colors ${
                    resizingHeight
                      ? 'bg-accent'
                      : 'bg-border-subtle group-hover:bg-border-strong group-focus-visible:bg-accent'
                  }`}
                />
              </div>
            )}
          </>
        )
      )}
      {/* Conditionally Mounted Mobile Instrument Bottom Sheet (zero closed-modal queries) */}
      {instrumentSheetOpen && !isDesktop && canEditInstruments && (
        <MobileInstrumentSheet
          blockId={block.id}
          elementTitle={block.title || defaultLabel}
          selectedRoles={blockInstruments}
          onClose={() => setInstrumentSheetOpen(false)}
          onToggleRole={handleToggleInstrumentRole}
          onClear={handleClearInstruments}
        />
      )}
    </article>
  );
}
