import type { KeyboardEvent } from 'react';
import { Folder as FolderIcon, Share2, Trash2 } from 'lucide-react';
import type { Folder, Song, SongStatus } from '../../db/schema';

interface SongRowProps {
  song: Song;
  folder?: Folder;
  showFolderBadge?: boolean;
  isSelected?: boolean;
  isTagSelected: (tag: string) => boolean;
  onSelectSong: (songId: string) => void;
  onToggleTag: (tag: string) => void;
  onShareSong?: (song: Song) => void;
  onDeleteSong?: (song: Song) => void;
  compact?: boolean;
}

const STATUS_STYLE: Record<SongStatus, { label: string; className: string }> = {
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

export function SongRow({
  song,
  folder,
  showFolderBadge = false,
  isSelected = false,
  isTagSelected,
  onSelectSong,
  onToggleTag,
  onShareSong,
  onDeleteSong,
  compact = false,
}: SongRowProps) {
  const statusInfo = song.metadata.status ? STATUS_STYLE[song.metadata.status] : null;

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelectSong(song.id);
    }
  };

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onSelectSong(song.id)}
      onKeyDown={handleKeyDown}
      aria-current={isSelected ? 'page' : undefined}
      className={`group relative flex min-h-[44px] cursor-pointer flex-col justify-center border-b border-zinc-800/60 transition-colors focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-amber-400/70 ${
        compact ? 'px-3 py-2' : 'px-3.5 py-2'
      } ${
        isSelected
          ? 'bg-[#18181b] before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-amber-400'
          : 'bg-transparent hover:bg-[#141417]'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`truncate text-[13.5px] font-medium leading-snug ${
              isSelected ? 'text-zinc-50' : 'text-zinc-100 group-hover:text-white'
            }`}
          >
            {song.title}
          </span>

          {song.metadata.artist && !compact && (
            <span className="hidden truncate text-xs text-zinc-400 sm:inline">
              · {song.metadata.artist}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {song.metadata.tuning && (
            <span className="rounded bg-zinc-900 px-1.5 py-0.5 text-[10.5px] font-medium text-zinc-400 ring-1 ring-zinc-800">
              {song.metadata.tuning}
            </span>
          )}

          {statusInfo && !compact && (
            <span
              className={`rounded px-1.5 py-0.5 text-[10.5px] font-medium ring-1 ${statusInfo.className}`}
            >
              {statusInfo.label}
            </span>
          )}

          {statusInfo && compact && (
            <span
              title={statusInfo.label}
              className={`h-1.5 w-1.5 rounded-full ${
                song.metadata.status === 'ready'
                  ? 'bg-emerald-400'
                  : song.metadata.status === 'learning'
                    ? 'bg-amber-400'
                    : 'bg-zinc-500'
              }`}
            />
          )}

          {showFolderBadge && (
            <span className="hidden items-center gap-1 rounded bg-zinc-900/90 px-1.5 py-0.5 text-[10.5px] text-zinc-400 ring-1 ring-zinc-800/80 md:inline-flex">
              {folder ? (
                <>
                  <FolderIcon className="h-2.5 w-2.5 text-amber-400" />
                  <span className="max-w-[84px] truncate">{folder.name}</span>
                </>
              ) : (
                <span className="text-zinc-400">Unfiled</span>
              )}
            </span>
          )}

          {!compact && (onShareSong || onDeleteSong) && (
            <div
              className="ml-1 flex items-center gap-0.5 opacity-70 transition-opacity group-hover:opacity-100"
              onClick={(e) => e.stopPropagation()}
            >
              {onShareSong && (
                <button
                  type="button"
                  onClick={() => onShareSong(song)}
                  aria-label={`Share ${song.title}`}
                  title="Share song"
                  className="rounded p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-amber-300"
                >
                  <Share2 className="h-3.5 w-3.5" />
                </button>
              )}
              {onDeleteSong && (
                <button
                  type="button"
                  onClick={() => onDeleteSong(song)}
                  aria-label={`Delete ${song.title}`}
                  title="Move song to Bin"
                  className="rounded p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-rose-400"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {song.metadata.artist && (
        <div className={`mt-0.5 truncate text-[11.5px] text-zinc-400 ${compact ? '' : 'sm:hidden'}`}>
          {song.metadata.artist}
        </div>
      )}

      {song.tags.length > 0 && (
        <div className="mt-1 flex flex-wrap items-center gap-1">
          {song.tags.map((tag) => {
            const active = isTagSelected(tag);
            return (
              <button
                key={tag.toLowerCase()}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleTag(tag);
                }}
                aria-pressed={active}
                className={`rounded px-1.5 py-0.5 text-[10.5px] leading-none transition-colors ${
                  active
                    ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/50'
                    : 'bg-zinc-800/70 text-zinc-400 hover:bg-zinc-700/80 hover:text-zinc-200'
                }`}
              >
                #{tag}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
