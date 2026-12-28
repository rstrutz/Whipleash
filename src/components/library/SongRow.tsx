import { Link } from 'react-router-dom';
import { CloudOff, Music2, Share2 } from 'lucide-react';
import { FolderIconGlyph } from '../../config/folderIcons';
import { STATUS_STYLE } from '../../config/statusStyles';
import type { Folder, Song } from '../../db/schema';
import { useIsDesktop } from '../../hooks/useMediaQuery';
import { useMediaObjectUrl } from '../../hooks/useMediaObjectUrl';
import { SongActionMenu, type SongActionCallbacks } from './SongActionMenu';

interface SongRowProps extends SongActionCallbacks {
  song: Song;
  folder?: Folder;
  showFolderBadge?: boolean;
  showCoverColumn?: boolean;
  isLocalOnly?: boolean;
  isSelected?: boolean;
  linkState?: Record<string, unknown>;
  isTagSelected: (tag: string) => boolean;
  onToggleTag: (tag: string) => void;
  compact?: boolean;
}

function SongCoverSlot({ song }: { song: Song }) {
  const { url } = useMediaObjectUrl(song.coverMediaId);

  if (song.coverMediaId && url) {
    return (
      <span className="relative h-10 w-10 shrink-0 overflow-hidden rounded-md bg-surface-2">
        <img
          src={url}
          alt={`${song.title} cover`}
          data-testid="song-row-cover-img"
          className="h-full w-full object-cover"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-white/10 light:ring-black/10"
        />
      </span>
    );
  }

  return (
    <span
      data-testid="song-row-cover-placeholder"
      aria-hidden="true"
      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-border-subtle bg-surface-2 text-ink-muted"
    >
      <Music2 className="h-4 w-4" />
    </span>
  );
}

/**
 * Song row without nested interactive controls:
 * Uses a flex container with a semantic <Link> sibling alongside desktop
 * tag buttons / Share / overflow controls.
 */
export function SongRow({
  song,
  folder,
  showFolderBadge = false,
  showCoverColumn = false,
  isLocalOnly = false,
  isSelected = false,
  linkState,
  isTagSelected,
  onToggleTag,
  onShareSong,
  onSetCover,
  onRemoveCover,
  onMoveFolder,
  onAddToSetlist,
  onUseAsFolderDefault,
  onDeleteSong,
  compact = false,
}: SongRowProps) {
  const isDesktop = useIsDesktop();
  const statusInfo = song.metadata.status ? STATUS_STYLE[song.metadata.status] : null;
  const hasActions = Boolean(
    onShareSong ||
      onSetCover ||
      onRemoveCover ||
      onMoveFolder ||
      onAddToSetlist ||
      onUseAsFolderDefault ||
      onDeleteSong,
  );

  return (
    <div
      data-testid={`song-row-${song.id}`}
      className={`group relative flex min-h-[52px] items-center gap-2 border-b border-border-subtle transition-colors ${
        compact ? 'px-3 py-2' : 'pr-1.5 md:px-4 md:py-2.5'
      } ${
        isSelected
          ? 'bg-surface-2/90 before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-accent'
          : 'bg-transparent hover:bg-surface-1/80'
      }`}
    >
      {/* Main Column: Semantic <Link> + Optional Desktop Sibling Tag Filter Row */}
      <div className="min-w-0 flex-1">
        <Link
          to={`/songs/${song.id}`}
          state={linkState}
          aria-current={isSelected ? 'page' : undefined}
          className={`flex min-w-0 items-center gap-3 rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
            compact ? '' : 'min-h-[52px] py-2.5 pl-4 pr-1 fine-md:min-h-0 fine-md:p-0'
          }`}
        >
          {showCoverColumn && !compact && <SongCoverSlot song={song} />}

          <div className="min-w-0 flex-1">
            {/* Line 1: Title (+ Desktop inline Artist) & Compact Metadata */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-baseline gap-2">
                <span
                  className={`truncate text-sm font-medium leading-snug ${
                    isSelected ? 'text-ink-primary' : 'text-ink-primary group-hover:text-accent'
                  }`}
                >
                  {song.title}
                </span>

                {song.metadata.artist && !compact && (
                  <span className="hidden truncate text-xs text-ink-secondary md:inline">
                    · {song.metadata.artist}
                  </span>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                {isLocalOnly && (
                  <span
                    data-testid={`song-row-local-only-${song.id}`}
                    title="Local only"
                    aria-label="Local only"
                    className="inline-flex shrink-0 items-center text-ink-muted"
                  >
                    <CloudOff className="h-3 w-3" aria-hidden="true" />
                  </span>
                )}

                {song.metadata.tuning && (
                  <span className="text-[11px] font-medium text-ink-secondary">
                    {song.metadata.tuning}
                  </span>
                )}

                {statusInfo && !compact && (
                  song.metadata.status === 'ready' ? (
                    <span className="text-[11px] font-medium text-ink-muted">
                      {statusInfo.label}
                    </span>
                  ) : (
                    <span
                      className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium ring-1 ${statusInfo.badgeClass}`}
                    >
                      {statusInfo.label}
                    </span>
                  )
                )}

                {statusInfo && compact && song.metadata.status !== 'ready' && (
                  <span
                    title={statusInfo.label}
                    className={`h-2 w-2 rounded-full ${statusInfo.dotClass}`}
                  />
                )}

                {showFolderBadge && !compact && folder && (
                  <span className="hidden items-center gap-1 text-[11px] text-ink-secondary md:inline-flex">
                    <span aria-hidden="true" className="text-ink-muted">
                      ·
                    </span>
                    <FolderIconGlyph
                      icon={folder.icon}
                      color={folder.color}
                      className={`h-3 w-3 shrink-0 ${folder.color ? '' : 'text-ink-muted'}`}
                    />
                    <span className="max-w-[110px] truncate">{folder.name}</span>
                  </span>
                )}
              </div>
            </div>

            {/* Line 2 (Mobile & Compact): Artist + Clamped Passive Tags */}
            {(song.metadata.artist || (!isDesktop && song.tags.length > 0) || (compact && song.tags.length > 0)) && (
              <div
                className={`mt-0.5 flex items-center gap-1.5 overflow-hidden text-xs text-ink-secondary ${
                  compact ? '' : 'md:hidden'
                }`}
              >
                {song.metadata.artist && (
                  <span className="truncate">{song.metadata.artist}</span>
                )}
                {song.metadata.artist && song.tags.length > 0 && (
                  <span aria-hidden="true" className="shrink-0">
                    ·
                  </span>
                )}
                {song.tags.length > 0 && (
                  <span className="truncate text-[11px] text-ink-muted">
                    {song.tags.slice(0, 3).map((t) => `#${t}`).join(' ')}
                    {song.tags.length > 3 ? ` +${song.tags.length - 3}` : ''}
                  </span>
                )}
              </div>
            )}
          </div>
        </Link>

        {/* Desktop Sibling Interactive Tag Filter Row (flat dot-separated text, zero pill clouds) */}
        {!compact && isDesktop && song.tags.length > 0 && (
          <div
            className={`mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-ink-secondary ${
              showCoverColumn ? 'pl-13' : ''
            }`}
          >
            {song.tags.map((tag, idx) => {
              const active = isTagSelected(tag);
              return (
                <span key={tag.toLowerCase()} className="inline-flex items-center gap-1.5">
                  {idx > 0 && (
                    <span aria-hidden="true" className="text-ink-muted">
                      ·
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => onToggleTag(tag)}
                    aria-pressed={active}
                    className={`rounded px-0.5 py-0.5 text-[11px] leading-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                      active
                        ? 'font-semibold text-accent underline underline-offset-2'
                        : 'text-ink-secondary hover:text-ink-primary'
                    }`}
                  >
                    #{tag}
                  </button>
                </span>
              );
            })}
          </div>
        )}
      </div>

      {/* Desktop Share + Overflow Controls (Sibling Buttons) */}
      {!compact && isDesktop && hasActions && (
        <div className="flex shrink-0 items-center gap-0.5">
          {onShareSong && (
            <button
              type="button"
              data-testid={`song-row-share-${song.id}`}
              onClick={() => onShareSong(song)}
              aria-label={`Share ${song.title}`}
              title="Share song"
              className="touch-reveal inline-flex h-11 w-11 items-center justify-center rounded-md text-ink-muted opacity-55 transition-all hover:bg-surface-2 hover:text-accent group-hover:opacity-100 focus-visible:opacity-100 fine-md:h-8 fine-md:w-8"
            >
              <Share2 className="h-3.5 w-3.5" />
            </button>
          )}

          <SongActionMenu
            song={song}
            isDesktop
            desktopTriggerTestId={`song-row-more-${song.id}`}
            mobileTriggerTestId={`song-row-mobile-more-${song.id}`}
            onShareSong={onShareSong}
            onSetCover={onSetCover}
            onRemoveCover={onRemoveCover}
            onMoveFolder={onMoveFolder}
            onAddToSetlist={onAddToSetlist}
            onUseAsFolderDefault={onUseAsFolderDefault}
            onDeleteSong={onDeleteSong}
          />
        </div>
      )}

      {/* Mobile: ONE 44x44px [...] Button Opening Mobile Action Sheet (Share Song Pinned #1) */}
      {!compact && !isDesktop && hasActions && (
        <SongActionMenu
          song={song}
          isDesktop={false}
          desktopTriggerTestId={`song-row-more-${song.id}`}
          mobileTriggerTestId={`song-row-mobile-more-${song.id}`}
          onShareSong={onShareSong}
          onSetCover={onSetCover}
          onRemoveCover={onRemoveCover}
          onMoveFolder={onMoveFolder}
          onAddToSetlist={onAddToSetlist}
          onUseAsFolderDefault={onUseAsFolderDefault}
          onDeleteSong={onDeleteSong}
        />
      )}
    </div>
  );
}
