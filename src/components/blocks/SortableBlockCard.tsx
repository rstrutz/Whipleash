import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  ChevronDown,
  ChevronRight,
  FileAudio,
  FileCode2,
  FileSpreadsheet,
  FileText,
  GripVertical,
  Paperclip,
  Trash2,
  Video,
} from 'lucide-react';
import type { SongBlock, SongBlockType } from '../../db/schema';
import { updateSongBlock } from '../../db/mutations';

interface SortableBlockCardProps {
  songId: string;
  block: SongBlock;
  collapsed: boolean;
  onToggleCollapse: (blockId: string) => void;
  onDelete: (blockId: string) => void;
  headerActions?: ReactNode;
  children: ReactNode;
}

const BLOCK_META: Record<
  SongBlockType,
  { label: string; badgeClass: string; Icon: typeof FileText }
> = {
  text: {
    label: 'Markdown Note',
    badgeClass: 'text-zinc-300 bg-zinc-800/80 ring-zinc-700/70',
    Icon: FileText,
  },
  tab: {
    label: 'ASCII Tab',
    badgeClass: 'text-amber-300 bg-amber-500/15 ring-amber-500/30',
    Icon: FileCode2,
  },
  youtube: {
    label: 'YouTube',
    badgeClass: 'text-rose-300 bg-rose-500/15 ring-rose-500/30',
    Icon: Video,
  },
  pdf: {
    label: 'PDF Chart',
    badgeClass: 'text-sky-300 bg-sky-500/15 ring-sky-500/30',
    Icon: FileSpreadsheet,
  },
  audio: {
    label: 'Practice Audio',
    badgeClass: 'text-emerald-300 bg-emerald-500/15 ring-emerald-500/30',
    Icon: FileAudio,
  },
  file: {
    label: 'Attachment',
    badgeClass: 'text-violet-300 bg-violet-500/15 ring-violet-500/30',
    Icon: Paperclip,
  },
};

export function SortableBlockCard({
  songId,
  block,
  collapsed,
  onToggleCollapse,
  onDelete,
  headerActions,
  children,
}: SortableBlockCardProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: block.id });

  const defaultLabel = block.fileName || BLOCK_META[block.type].label;
  const [titleDraft, setTitleDraft] = useState(block.title ?? '');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const titleDirtyRef = useRef(false);

  useEffect(() => {
    if (!titleDirtyRef.current) {
      setTitleDraft(block.title ?? '');
    }
  }, [block.title]);

  const commitTitle = () => {
    if (!titleDirtyRef.current) return;
    titleDirtyRef.current = false;
    const trimmed = titleDraft.trim();
    const current = (block.title ?? '').trim();
    if (trimmed !== current) {
      void updateSongBlock(songId, block.id, { title: trimmed || undefined });
    }
  };

  const { Icon, label, badgeClass } = BLOCK_META[block.type];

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
      className={`min-w-0 rounded-xl border bg-[#111113] transition-shadow ${
        isDragging
          ? 'z-30 border-amber-500/70 opacity-95 shadow-2xl ring-1 ring-amber-500/40'
          : 'border-zinc-800/90 shadow-sm'
      }`}
    >
      {/* Compact Block Header Bar */}
      <div className="flex min-w-0 items-center gap-1.5 border-b border-zinc-800/70 px-2 py-1.5 sm:px-2.5">
        {/* Explicit Grip Handle — drag listeners/attributes STRICTLY attached here */}
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label={`Drag to reorder ${block.title || defaultLabel}`}
          title="Drag to reorder block"
          style={{
            touchAction: 'none',
            userSelect: 'none',
            WebkitUserSelect: 'none',
          }}
          className="grip-handle flex h-7 w-7 shrink-0 cursor-grab items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-zinc-200 active:cursor-grabbing active:text-amber-400"
        >
          <GripVertical className="h-4 w-4" />
        </button>

        {/* Block Type Icon Pill */}
        <span
          title={label}
          className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium ring-1 ${badgeClass}`}
        >
          <Icon className="h-3 w-3" />
          <span className="hidden sm:inline">{label}</span>
        </span>

        {/* Inline-Editable Optional Block Title */}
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
          aria-label="Block title"
          className="min-w-0 flex-1 truncate rounded bg-transparent px-1.5 py-0.5 text-[13px] font-medium text-zinc-100 placeholder:text-zinc-500 transition-colors hover:bg-zinc-800/50 focus:bg-[#18181b] focus:outline-none focus:ring-1 focus:ring-amber-500/50 max-md:text-base"
        />

        {/* Right Controls: Optional block actions + Collapse + Inline Delete */}
        <div className="flex shrink-0 items-center gap-1">
          {headerActions}

          <button
            type="button"
            onClick={() => onToggleCollapse(block.id)}
            aria-expanded={!collapsed}
            aria-label={collapsed ? 'Expand block' : 'Collapse block'}
            title={collapsed ? 'Expand block' : 'Collapse block'}
            className="flex h-7 w-7 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
          >
            {collapsed ? (
              <ChevronRight className="h-4 w-4" />
            ) : (
              <ChevronDown className="h-4 w-4" />
            )}
          </button>

          {confirmDelete ? (
            <div className="flex items-center gap-1 rounded-md border border-rose-500/40 bg-rose-500/10 px-1.5 py-0.5">
              <button
                type="button"
                onClick={() => onDelete(block.id)}
                className="rounded bg-rose-600 px-1.5 py-0.5 text-[11px] font-semibold text-white transition-colors hover:bg-rose-500"
              >
                Delete
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="rounded px-1.5 py-0.5 text-[11px] font-medium text-zinc-300 transition-colors hover:bg-zinc-800"
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              aria-label="Delete block"
              title="Delete block"
              className="flex h-7 w-7 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-zinc-800 hover:text-rose-400"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Block Body */}
      {!collapsed && <div className="min-w-0 p-3 sm:p-4">{children}</div>}
    </article>
  );
}
