import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  FolderInput,
  ImagePlus,
  ListMusic,
  MoreHorizontal,
  Music2,
  Share2,
  Trash2,
} from 'lucide-react';
import { FolderIconGlyph } from '../../config/folderIcons';
import { STATUS_STYLE } from '../../config/statusStyles';
import type { Folder, Song } from '../../db/schema';
import { useIsDesktop } from '../../hooks/useMediaQuery';
import { useMediaObjectUrl } from '../../hooks/useMediaObjectUrl';
import { DropdownMenu, type DropdownMenuItem } from '../ui/DropdownMenu';
import { Modal } from '../ui/Modal';

interface SongRowProps {
  song: Song;
  folder?: Folder;
  showFolderBadge?: boolean;
  showCoverColumn?: boolean;
  isSelected?: boolean;
  linkState?: Record<string, unknown>;
  isTagSelected: (tag: string) => boolean;
  onToggleTag: (tag: string) => void;
  onShareSong?: (song: Song) => void;
  onSetCover?: (song: Song) => void;
  onRemoveCover?: (song: Song) => void;
  onMoveFolder?: (song: Song) => void;
  onAddToSetlist?: (song: Song) => void;
  onDeleteSong?: (song: Song) => void;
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
  isSelected = false,
  linkState,
  isTagSelected,
  onToggleTag,
  onShareSong,
  onSetCover,
  onRemoveCover,
  onMoveFolder,
  onAddToSetlist,
  onDeleteSong,
  compact = false,
}: SongRowProps) {
  const isDesktop = useIsDesktop();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const statusInfo = song.metadata.status ? STATUS_STYLE[song.metadata.status] : null;
  const hasActions = Boolean(
    onShareSong || onSetCover || onRemoveCover || onMoveFolder || onAddToSetlist || onDeleteSong,
  );

  const desktopOverflowItems: DropdownMenuItem[] = [];
  if (onAddToSetlist) {
    desktopOverflowItems.push({
      id: 'add-to-setlist',
      label: 'Add to Setlist',
      icon: <ListMusic className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => onAddToSetlist(song),
    });
  }
  if (onSetCover) {
    desktopOverflowItems.push({
      id: 'set-cover',
      label: song.coverMediaId ? 'Change Cover' : 'Set Cover',
      icon: <ImagePlus className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => onSetCover(song),
    });
  }
  if (song.coverMediaId && onRemoveCover) {
    desktopOverflowItems.push({
      id: 'remove-cover',
      label: 'Remove Cover',
      icon: <ImagePlus className="h-3.5 w-3.5 text-ink-muted" />,
      onSelect: () => onRemoveCover(song),
    });
  }
  if (onMoveFolder) {
    desktopOverflowItems.push({
      id: 'move-folder',
      label: 'Move Folder',
      icon: <FolderInput className="h-3.5 w-3.5 text-ink-secondary" />,
      onSelect: () => onMoveFolder(song),
    });
  }
  if (onDeleteSong) {
    desktopOverflowItems.push({
      id: 'delete-song',
      label: 'Move to Bin',
      icon: <Trash2 className="h-3.5 w-3.5" />,
      danger: true,
      separatorBefore: desktopOverflowItems.length > 0,
      onSelect: () => onDeleteSong(song),
    });
  }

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
            compact ? '' : 'min-h-[52px] py-2.5 pl-4 pr-1 md:min-h-0 md:p-0'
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
                {song.metadata.tuning && (
                  <span className="text-[11px] font-medium text-ink-secondary">
                    {song.metadata.tuning}
                  </span>
                )}

                {statusInfo && !compact && (
                  <span
                    className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium ring-1 ${statusInfo.badgeClass}`}
                  >
                    {statusInfo.label}
                  </span>
                )}

                {statusInfo && compact && (
                  <span
                    title={statusInfo.label}
                    className={`h-2 w-2 rounded-full ${statusInfo.dotClass}`}
                  />
                )}

                {showFolderBadge && !compact && (
                  <span className="hidden items-center gap-1 rounded-md bg-surface-1 px-1.5 py-0.5 text-[11px] text-ink-secondary ring-1 ring-border-subtle md:inline-flex">
                    {folder ? (
                      <>
                        <FolderIconGlyph icon={folder.icon} className="h-3 w-3 text-accent" />
                        <span className="max-w-[90px] truncate">{folder.name}</span>
                      </>
                    ) : (
                      <span>Unfiled</span>
                    )}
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

        {/* Desktop Sibling Interactive Tag Filter Buttons (outside <Link>) */}
        {!compact && isDesktop && song.tags.length > 0 && (
          <div
            className={`mt-1.5 flex flex-wrap items-center gap-1 ${
              showCoverColumn ? 'pl-12' : ''
            }`}
          >
            {song.tags.map((tag) => {
              const active = isTagSelected(tag);
              return (
                <button
                  key={tag.toLowerCase()}
                  type="button"
                  onClick={() => onToggleTag(tag)}
                  aria-pressed={active}
                  className={`rounded-md px-1.5 py-0.5 text-[11px] leading-none transition-colors ${
                    active
                      ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                      : 'bg-surface-2 text-ink-secondary hover:bg-surface-hover hover:text-ink-primary'
                  }`}
                >
                  #{tag}
                </button>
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
              className="touch-reveal inline-flex h-8 w-8 items-center justify-center rounded-md text-ink-muted opacity-55 transition-all hover:bg-surface-2 hover:text-accent group-hover:opacity-100 focus-visible:opacity-100"
            >
              <Share2 className="h-3.5 w-3.5" />
            </button>
          )}

          {desktopOverflowItems.length > 0 && (
            <DropdownMenu
              align="right"
              menuLabel={`Actions for ${song.title}`}
              items={desktopOverflowItems}
              trigger={({ toggle, ariaProps }) => (
                <button
                  type="button"
                  data-testid={`song-row-more-${song.id}`}
                  onClick={toggle}
                  aria-label={`More actions for ${song.title}`}
                  title="More actions"
                  {...ariaProps}
                  className="touch-reveal inline-flex h-8 w-8 items-center justify-center rounded-md text-ink-muted opacity-70 transition-all hover:bg-surface-2 hover:text-ink-primary group-hover:opacity-100 focus-visible:opacity-100"
                >
                  <MoreHorizontal className="h-4 w-4" />
                </button>
              )}
            />
          )}
        </div>
      )}

      {/* Mobile: ONE 44x44px [...] Button Opening Mobile Action Sheet (Share Song Pinned #1) */}
      {!compact && !isDesktop && hasActions && (
        <button
          type="button"
          data-testid={`song-row-mobile-more-${song.id}`}
          onClick={() => setMobileMenuOpen(true)}
          aria-label={`Actions for ${song.title}`}
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary"
        >
          <MoreHorizontal className="h-5 w-5" />
        </button>
      )}

      {/* Conditionally Mounted Mobile Row Action Sheet */}
      {mobileMenuOpen && (
        <Modal
          open
          onClose={() => setMobileMenuOpen(false)}
          title={song.title}
          description={song.metadata.artist || undefined}
          size="sm"
          mobileSheet
          modalId={`song-row-sheet-${song.id}`}
          testId="song-row-mobile-sheet"
        >
          <div className="space-y-2">
            {/* Pinned #1: Share Song */}
            {onShareSong && (
              <button
                type="button"
                data-testid="mobile-sheet-share-song-btn"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onShareSong(song);
                }}
                className="flex min-h-[48px] w-full items-center gap-3 rounded-xl bg-accent-soft px-3.5 py-2.5 text-left text-xs font-semibold text-accent ring-1 ring-accent-border transition-colors hover:opacity-90"
              >
                <Share2 className="h-4 w-4 shrink-0" />
                <span>Share Song</span>
              </button>
            )}

            {onSetCover && (
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onSetCover(song);
                }}
                className="flex min-h-[46px] w-full items-center gap-3 rounded-xl border border-border-subtle bg-canvas px-3.5 py-2.5 text-left text-xs font-medium text-ink-primary transition-colors hover:bg-surface-2"
              >
                <ImagePlus className="h-4 w-4 shrink-0 text-ink-secondary" />
                <span>{song.coverMediaId ? 'Change Cover Art' : 'Set Cover Art'}</span>
              </button>
            )}

            {song.coverMediaId && onRemoveCover && (
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onRemoveCover(song);
                }}
                className="flex min-h-[46px] w-full items-center gap-3 rounded-xl border border-border-subtle bg-canvas px-3.5 py-2.5 text-left text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary"
              >
                <ImagePlus className="h-4 w-4 shrink-0 text-ink-muted" />
                <span>Remove Cover Art</span>
              </button>
            )}

            {onMoveFolder && (
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onMoveFolder(song);
                }}
                className="flex min-h-[46px] w-full items-center gap-3 rounded-xl border border-border-subtle bg-canvas px-3.5 py-2.5 text-left text-xs font-medium text-ink-primary transition-colors hover:bg-surface-2"
              >
                <FolderInput className="h-4 w-4 shrink-0 text-ink-secondary" />
                <span>Move Folder</span>
              </button>
            )}

            {onAddToSetlist && (
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onAddToSetlist(song);
                }}
                className="flex min-h-[46px] w-full items-center gap-3 rounded-xl border border-border-subtle bg-canvas px-3.5 py-2.5 text-left text-xs font-medium text-ink-primary transition-colors hover:bg-surface-2"
              >
                <ListMusic className="h-4 w-4 shrink-0 text-ink-secondary" />
                <span>Add to Setlist</span>
              </button>
            )}

            {onDeleteSong && (
              <div className="border-t border-border-subtle pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onDeleteSong(song);
                  }}
                  className="flex min-h-[46px] w-full items-center gap-3 rounded-xl border border-danger-border bg-danger-soft px-3.5 py-2.5 text-left text-xs font-semibold text-danger transition-colors hover:opacity-90"
                >
                  <Trash2 className="h-4 w-4 shrink-0" />
                  <span>Move to Bin</span>
                </button>
              </div>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
