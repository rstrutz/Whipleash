import { Link } from 'react-router-dom';
import { CloudOff, FolderOpen } from 'lucide-react';
import { FolderIconGlyph } from '../../config/folderIcons';
import { STATUS_STYLE } from '../../config/statusStyles';
import type { Folder, Song } from '../../db/schema';
import { useIsDesktop } from '../../hooks/useMediaQuery';
import { useMediaObjectUrl } from '../../hooks/useMediaObjectUrl';
import { SongActionMenu, type SongActionCallbacks } from './SongActionMenu';

interface SongGridCardProps extends SongActionCallbacks {
  song: Song;
  folder?: Folder;
  showFolderBadge?: boolean;
  isLocalOnly?: boolean;
  linkState?: Record<string, unknown>;
}

function buildTitleMonogram(title: string): string {
  const words = title
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/^[^A-Za-z0-9]+/, ''))
    .filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0]}${words[1][0]}`.toUpperCase();
  }
  if (words.length === 1) {
    return words[0].slice(0, 2).toUpperCase();
  }
  return title.trim().slice(0, 2).toUpperCase() || 'WL';
}

/**
 * Library Cover Grid Card with Uniform 2-Line Footer & Non-Nested Sibling `...` Action:
 * - Covered songs render square artwork with 1px inset edge protection.
 * - Coverless songs render a quiet matte musical spec plate (Key/Tuning or restrained monogram + tinted folder icon).
 */
export function SongGridCard({
  song,
  folder,
  showFolderBadge = false,
  isLocalOnly = false,
  linkState,
  onShareSong,
  onSetCover,
  onRemoveCover,
  onMoveFolder,
  onAddToSetlist,
  onUseAsFolderDefault,
  onDeleteSong,
}: SongGridCardProps) {
  const isDesktop = useIsDesktop();
  const { url: coverUrl } = useMediaObjectUrl(song.coverMediaId);
  const statusInfo = song.metadata.status ? STATUS_STYLE[song.metadata.status] : null;
  const hasCover = Boolean(song.coverMediaId && coverUrl);

  const meta = song.metadata;
  const primarySpec = meta.key ? meta.key : meta.tuning ? meta.tuning : null;
  const secondarySpecs: string[] = [];
  if (meta.key && meta.tuning) secondarySpecs.push(meta.tuning);
  if (meta.bpm !== undefined) secondarySpecs.push(`${meta.bpm} BPM`);
  if (meta.timeSignature && secondarySpecs.length < 2) secondarySpecs.push(meta.timeSignature);
  const secondarySpecLine = secondarySpecs.slice(0, 2).join(' · ');

  const footerFallbackParts: string[] = [];
  if (meta.tuning) footerFallbackParts.push(meta.tuning);
  if (meta.key) footerFallbackParts.push(`Key ${meta.key}`);
  if (statusInfo && footerFallbackParts.length < 2) footerFallbackParts.push(statusInfo.label);
  const footerLine2 =
    meta.artist || footerFallbackParts.join(' · ') || (showFolderBadge ? folder?.name ?? 'Unfiled' : '');

  return (
    <article
      data-testid={`song-grid-card-${song.id}`}
      className="group relative flex min-w-0 flex-col rounded-xl border border-border-subtle bg-surface-1 transition-colors hover:border-border-strong"
    >
      {/* Square Top Visual Slot (Link) */}
      <Link
        to={`/songs/${song.id}`}
        state={linkState}
        className="relative block aspect-square w-full overflow-hidden rounded-t-[11px] bg-inset focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
      >
        {hasCover && coverUrl ? (
          <>
            <img
              src={coverUrl}
              alt={`${song.title} cover`}
              data-testid="song-grid-cover-img"
              className="h-full w-full object-cover"
            />
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-white/10 light:ring-black/10"
            />
          </>
        ) : (
          <div
            data-testid="song-grid-spec-plate"
            data-plate-kind={primarySpec ? 'spec' : 'monogram'}
            className="flex h-full w-full flex-col justify-between bg-surface-2/45 p-3 text-left dark:bg-inset"
          >
            {/* Top-left subtle tinted folder glyph + optional status dot */}
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex min-w-0 items-center gap-1.5 text-[11px] font-medium text-ink-muted">
                {folder ? (
                  <FolderIconGlyph
                    icon={folder.icon}
                    color={folder.color}
                    className={`h-3.5 w-3.5 shrink-0 ${folder.color ? '' : 'text-ink-secondary'}`}
                  />
                ) : (
                  <FolderOpen className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
                )}
                {showFolderBadge && (
                  <span className="truncate">{folder ? folder.name : 'Unfiled'}</span>
                )}
              </span>

              {statusInfo && (
                <span
                  title={statusInfo.label}
                  className={`h-2 w-2 shrink-0 rounded-full ${statusInfo.dotClass}`}
                />
              )}
            </div>

            {/* Center musical spec or centered matte monogram plate */}
            {primarySpec ? (
              <div className="my-auto min-w-0 py-1">
                <p className="truncate text-xl font-semibold tracking-tight text-ink-primary tabular-nums">
                  {primarySpec}
                </p>
                {secondarySpecLine && (
                  <p className="mt-0.5 truncate text-[11px] font-medium text-ink-secondary tabular-nums">
                    {secondarySpecLine}
                  </p>
                )}
              </div>
            ) : (
              <div className="my-auto flex min-w-0 flex-col items-center justify-center py-1 text-center">
                <p className="max-w-full truncate text-xl font-semibold tracking-tight text-ink-secondary">
                  {buildTitleMonogram(song.title)}
                </p>
                {secondarySpecLine && (
                  <p className="mt-1 max-w-full truncate text-[11px] font-medium text-ink-muted tabular-nums">
                    {secondarySpecLine}
                  </p>
                )}
              </div>
            )}

            {/* Quiet bottom baseline */}
            <div className="flex min-h-[16px] items-center justify-between gap-1 text-[11px] text-ink-muted tabular-nums">
              <span className="truncate">{meta.duration ?? ''}</span>
            </div>
          </div>
        )}
      </Link>

      {/* Uniform 2-Line Footer + Non-Nested Sibling ... Button */}
      <div className="flex items-center gap-1 border-t border-border-subtle px-2.5 py-2 pr-1 md:px-3 md:py-2 md:pr-1.5">
        <Link
          to={`/songs/${song.id}`}
          state={linkState}
          className="min-w-0 flex-1 rounded-md py-0.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <p className="flex items-center gap-1 truncate text-sm font-medium leading-snug text-ink-primary group-hover:text-accent">
            <span className="min-w-0 truncate">{song.title}</span>
            {isLocalOnly && (
              <span
                data-testid={`song-grid-local-only-${song.id}`}
                title="Local only"
                aria-label="Local only"
                className="inline-flex shrink-0 items-center text-ink-muted"
              >
                <CloudOff className="h-3 w-3" aria-hidden="true" />
              </span>
            )}
          </p>
          <p className="mt-0.5 truncate text-xs leading-snug text-ink-secondary">
            {footerLine2 || '\u00A0'}
          </p>
        </Link>

        <SongActionMenu
          song={song}
          isDesktop={isDesktop}
          includeShareInDesktopMenu
          desktopTriggerTestId={`song-grid-more-${song.id}`}
          mobileTriggerTestId={`song-grid-more-${song.id}`}
          desktopTriggerClassName="touch-reveal inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-ink-muted opacity-75 transition-all hover:bg-surface-2 hover:text-ink-primary group-hover:opacity-100 focus-visible:opacity-100"
          mobileTriggerClassName="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary"
          onShareSong={onShareSong}
          onSetCover={onSetCover}
          onRemoveCover={onRemoveCover}
          onMoveFolder={onMoveFolder}
          onAddToSetlist={onAddToSetlist}
          onUseAsFolderDefault={onUseAsFolderDefault}
          onDeleteSong={onDeleteSong}
        />
      </div>
    </article>
  );
}
