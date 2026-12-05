import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  GripVertical,
  Maximize2,
  PanelRight,
  PanelRightClose,
  Trash2,
} from 'lucide-react';
import { isMediaBlock, isUnknownSongBlock, type SongBlock } from '../../db/schema';
import { updateSongBlock } from '../../db/mutations';
import { getElementMeta } from '../../config/elementMeta';

interface SortableBlockCardProps {
  songId: string;
  block: SongBlock;
  collapsed: boolean;
  isPoppedOut: boolean;
  popOutPaneLabel?: string | null;
  isDesktop: boolean;
  readOnly?: boolean;
  onToggleCollapse: (blockId: string) => void;
  onDelete: (blockId: string) => void;
  onPopOut: (blockId: string) => void;
  onFocusPoppedOut: (blockId: string) => void;
  onDockBlock: (blockId: string) => void;
  onInteract: (blockId: string) => void;
  renderBody: (headerSlotEl: HTMLElement | null) => ReactNode;
}

export function SortableBlockCard({
  songId,
  block,
  collapsed,
  isPoppedOut,
  popOutPaneLabel = null,
  isDesktop,
  readOnly = false,
  onToggleCollapse,
  onDelete,
  onPopOut,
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
  const titleDirtyRef = useRef(false);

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
      {/* Single Merged Card Header (zero stacked/double toolbars) */}
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 border-b border-border-subtle px-2 py-1.5 sm:px-2.5 print:border-b print:border-black/40 print:px-0">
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
            className="no-print grip-handle flex h-11 w-11 shrink-0 cursor-grab items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink-primary active:cursor-grabbing active:text-accent md:h-8 md:w-8"
          >
            <GripVertical className="h-4 w-4" />
          </button>
        )}

        <span
          title={label}
          className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium ring-1 ${badgeClass}`}
        >
          <Icon className="h-3 w-3" />
          <span className="hidden sm:inline">{label}</span>
        </span>

        {isUnknown || readOnly ? (
          <span className="min-w-0 flex-1 truncate px-1.5 py-0.5 text-[13px] font-semibold text-ink-primary">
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
            className="min-w-[80px] flex-1 truncate rounded bg-transparent px-1.5 py-0.5 text-[13px] font-medium text-ink-primary placeholder:text-ink-muted transition-colors hover:bg-surface-2/60 focus:bg-canvas focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base"
          />
        )}

        {/* Merged Right Controls: Portaled Element Controls + Pop-Out + Collapse + Immediate Delete */}
        <div className="no-print ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-1">
          {!collapsed && !isPoppedOut && (
            <div ref={setHeaderSlotEl} className="flex min-w-0 max-w-full flex-wrap items-center gap-1" />
          )}

          {!isPoppedOut && (
            <button
              type="button"
              data-testid={`block-popout-btn-${block.id}`}
              onClick={() => onPopOut(block.id)}
              title={isDesktop ? 'Pop out to Side Reader (P)' : 'Open Full Screen'}
              aria-label={isDesktop ? `Pop out ${block.title || defaultLabel}` : `Open ${block.title || defaultLabel} full screen`}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-accent md:min-h-[28px]"
            >
              {isDesktop ? (
                <>
                  <PanelRight className="h-3.5 w-3.5" />
                  <span className="hidden lg:inline">Pop Out</span>
                </>
              ) : (
                <>
                  <Maximize2 className="h-3.5 w-3.5" />
                  <span>Full Screen</span>
                </>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={() => onToggleCollapse(block.id)}
            aria-expanded={!collapsed}
            aria-label={collapsed ? 'Expand element' : 'Collapse element'}
            title={collapsed ? 'Expand element' : 'Collapse element'}
            className="flex h-11 w-11 items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary md:h-7 md:w-7"
          >
            {collapsed ? (
              <ChevronRight className="h-4 w-4" />
            ) : (
              <ChevronDown className="h-4 w-4" />
            )}
          </button>

          {!readOnly && (
            <button
              type="button"
              data-testid={`block-delete-btn-${block.id}`}
              onClick={() => onDelete(block.id)}
              aria-label={`Delete ${block.title || defaultLabel}`}
              title="Delete element (5s Undo)"
              className="flex h-11 w-11 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-danger-soft hover:text-danger md:h-7 md:w-7"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Single-Instance Law: Popped-out elements render ONLY a compact inline stub */}
      {isPoppedOut ? (
        <div
          data-testid="block-popped-out-stub"
          data-stub-block-id={block.id}
          className="flex flex-wrap items-center justify-between gap-2 bg-canvas/50 px-3 py-2.5 text-xs"
        >
          <div className="flex min-w-0 items-center gap-2 text-ink-secondary">
            <span className="inline-block h-2 w-2 shrink-0 rounded-full bg-accent-bg" />
            <span className="truncate font-medium text-ink-primary">
              Popped out{popOutPaneLabel ? ` · ${popOutPaneLabel}` : ''}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              data-testid={`stub-focus-btn-${block.id}`}
              onClick={() => onFocusPoppedOut(block.id)}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-md border border-border-subtle bg-surface-2 px-2.5 py-1 text-[11px] font-medium text-ink-primary transition-colors hover:bg-surface-hover md:min-h-[28px]"
            >
              <ExternalLink className="h-3 w-3 text-accent" />
              <span>Focus</span>
            </button>
            <button
              type="button"
              data-testid={`stub-dock-btn-${block.id}`}
              onClick={() => onDockBlock(block.id)}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-md bg-accent-soft px-2.5 py-1 text-[11px] font-medium text-accent ring-1 ring-accent-border transition-colors hover:opacity-90 md:min-h-[28px]"
            >
              <PanelRightClose className="h-3 w-3" />
              <span>Dock</span>
            </button>
          </div>
        </div>
      ) : (
        !collapsed && (
          <div className="min-w-0 p-3 sm:p-4">{renderBody(headerSlotEl)}</div>
        )
      )}
    </article>
  );
}
