import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  ChevronDown,
  ChevronRight,
  FileAudio,
  FileCode2,
  FileMusic,
  FileSpreadsheet,
  FileText,
  GripVertical,
  HelpCircle,
  Music,
  Paperclip,
  StickyNote,
  Trash2,
  Video,
} from 'lucide-react';
import {
  isMediaBlock,
  isUnknownSongBlock,
  type KnownSongBlockType,
  type SongBlock,
} from '../../db/schema';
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

interface BlockMetaEntry {
  label: string;
  badgeClass: string;
  Icon: typeof FileText;
}

const KNOWN_BLOCK_META: Record<KnownSongBlockType, BlockMetaEntry> = {
  lyrics: {
    label: 'Lyrics',
    badgeClass: 'text-zinc-300 bg-zinc-800/80 ring-zinc-700/70',
    Icon: FileText,
  },
  notes: {
    label: 'Notes',
    badgeClass: 'text-amber-200 bg-amber-500/10 ring-amber-500/30',
    Icon: StickyNote,
  },
  chords: {
    label: 'Chords',
    badgeClass: 'text-cyan-300 bg-cyan-500/15 ring-cyan-500/30',
    Icon: Music,
  },
  tab: {
    label: 'ASCII Tab',
    badgeClass: 'text-amber-300 bg-amber-500/15 ring-amber-500/30',
    Icon: FileCode2,
  },
  score: {
    label: 'Score',
    badgeClass: 'text-indigo-300 bg-indigo-500/15 ring-indigo-500/30',
    Icon: FileMusic,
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
  youtube: {
    label: 'YouTube',
    badgeClass: 'text-rose-300 bg-rose-500/15 ring-rose-500/30',
    Icon: Video,
  },
  file: {
    label: 'Attachment',
    badgeClass: 'text-violet-300 bg-violet-500/15 ring-violet-500/30',
    Icon: Paperclip,
  },
};

const UNKNOWN_BLOCK_META: BlockMetaEntry = {
  label: 'Unknown Element',
  badgeClass: 'text-zinc-400 bg-zinc-800/80 ring-zinc-700/70',
  Icon: HelpCircle,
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

  const isUnknown = isUnknownSongBlock(block);
  const meta = isUnknown ? UNKNOWN_BLOCK_META : KNOWN_BLOCK_META[block.type];
  const { Icon, label, badgeClass } = meta;

  const defaultLabel = isMediaBlock(block) ? block.fileName || label : label;
  const [titleDraft, setTitleDraft] = useState(block.title);
  const [confirmDelete, setConfirmDelete] = useState(false);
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
        console.error('Failed to update block title:', err);
      });
    }
  };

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
      <div className="flex min-w-0 items-center gap-1.5 border-b border-zinc-800/70 px-2 py-1.5 sm:px-2.5">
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

        <span
          title={label}
          className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium ring-1 ${badgeClass}`}
        >
          <Icon className="h-3 w-3" />
          <span className="hidden sm:inline">{label}</span>
        </span>

        {isUnknown ? (
          <span className="min-w-0 flex-1 truncate px-1.5 py-0.5 text-[13px] font-medium text-zinc-400">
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
            aria-label="Block title"
            className="min-w-0 flex-1 truncate rounded bg-transparent px-1.5 py-0.5 text-[13px] font-medium text-zinc-100 placeholder:text-zinc-500 transition-colors hover:bg-zinc-800/50 focus:bg-[#18181b] focus:outline-none focus:ring-1 focus:ring-amber-500/50 max-md:text-base"
          />
        )}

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

      {!collapsed && <div className="min-w-0 p-3 sm:p-4">{children}</div>}
    </article>
  );
}
