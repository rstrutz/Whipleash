import { useMemo, useRef } from 'react';
import { ExternalLink, X } from 'lucide-react';
import { useHorizontalScrollMask } from '../../hooks/useHorizontalScrollMask';
import { buildTemplateTabLookupLinks } from '../../utils/intake/findOnlineLinks';

interface TemplateTabLookupBarProps {
  songTitle: string;
  songArtist?: string;
  onDismiss: () => void;
}

/**
 * Quiet, template-only dismissable bottom horizontal tab lookup bar on SongPage.
 * Matte hairline rack (zero amber callouts, zero border stripes), auto-hidden in
 * Stage Mode, Pop-Out / Dual / Fullscreen, and `@media print`.
 */
export function TemplateTabLookupBar({
  songTitle,
  songArtist,
  onDismiss,
}: TemplateTabLookupBarProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const links = useMemo(
    () => buildTemplateTabLookupLinks({ title: songTitle, artist: songArtist }),
    [songTitle, songArtist],
  );
  const { maskStyle, handleScroll } = useHorizontalScrollMask(
    scrollRef,
    `${songTitle}|${songArtist ?? ''}`,
  );

  if (links.length === 0) return null;

  return (
    <aside
      aria-label="Find tabs"
      data-testid="template-tab-lookup-bar"
      className="no-print shrink-0 border-t border-border-subtle bg-surface-1"
      style={{
        paddingBottom: 'env(safe-area-inset-bottom)',
        paddingLeft: 'env(safe-area-inset-left)',
        paddingRight: 'env(safe-area-inset-right)',
      }}
    >
      <div className="flex items-center gap-2 px-3 py-1.5 md:gap-2.5 md:px-4">
        <span className="hidden shrink-0 text-xs font-medium text-ink-muted md:inline">
          Find tabs
        </span>

        <div
          ref={scrollRef}
          onScroll={handleScroll}
          style={maskStyle}
          data-testid="template-lookup-scroll-strip"
          className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {links.map((link) => (
            <a
              key={link.id}
              href={link.href}
              target="_blank"
              rel="noopener noreferrer"
              data-testid={`template-lookup-link-${link.id}`}
              className="inline-flex min-h-[44px] shrink-0 select-none items-center gap-1 whitespace-nowrap rounded-md border border-border-subtle bg-canvas px-3 text-xs font-medium text-ink-primary transition-colors hover:border-border-strong hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[32px] fine-md:px-2.5"
            >
              <span>{link.label}</span>
              <ExternalLink className="h-3 w-3 shrink-0 text-ink-muted" aria-hidden="true" />
            </a>
          ))}
        </div>

        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss tab links"
          data-testid="template-lookup-dismiss-btn"
          className="inline-flex h-11 w-11 shrink-0 select-none items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:h-8 fine-md:w-8"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
}
