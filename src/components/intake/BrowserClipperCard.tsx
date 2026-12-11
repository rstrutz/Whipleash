import { useEffect, useMemo, useRef, useState } from 'react';
import { Bookmark } from 'lucide-react';
import { useIsDesktop } from '../../hooks/useMediaQuery';
import { buildBrowserClipperHref } from '../../utils/intake/clipperScript';

interface BrowserClipperCardProps {
  compact?: boolean;
}

/**
 * Desktop-only (>= 768px) Browser Clipper row surfaced quietly in Guide (?) and Settings.
 * Sets the `javascript:` href imperatively via ref to keep React 19 console-clean.
 */
export function BrowserClipperCard({ compact = false }: BrowserClipperCardProps) {
  const isDesktop = useIsDesktop();
  const anchorRef = useRef<HTMLAnchorElement>(null);
  const [clickedHint, setClickedHint] = useState(false);

  const clipperHref = useMemo(() => {
    const origin =
      typeof window !== 'undefined' ? window.location.origin : 'https://whipleash.app';
    return buildBrowserClipperHref(origin);
  }, []);

  useEffect(() => {
    const el = anchorRef.current;
    if (!el || !isDesktop) return;
    el.setAttribute('href', clipperHref);
  }, [clipperHref, isDesktop]);

  if (!isDesktop) return null;

  return (
    <div
      data-testid="browser-clipper-card"
      className={
        compact
          ? 'rounded-lg border border-border-subtle bg-canvas p-3.5'
          : 'px-4 py-3 sm:px-5'
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold text-ink-primary">Browser clipper</p>
          <p className="mt-0.5 text-[11px] leading-relaxed text-ink-secondary">
            Drag to your bookmarks bar to save charts, tabs, or videos from any page.
          </p>
        </div>

        <a
          ref={anchorRef}
          draggable
          data-testid="browser-clipper-link"
          onClick={(e) => {
            e.preventDefault();
            setClickedHint(true);
          }}
          className="inline-flex min-h-[32px] shrink-0 cursor-grab items-center gap-1.5 rounded-md border border-border-strong bg-surface-2 px-3 py-1 text-xs font-semibold text-ink-primary transition-colors hover:bg-surface-hover active:cursor-grabbing"
        >
          <Bookmark className="h-3.5 w-3.5 text-accent" />
          <span>Clip to Whipleash</span>
        </a>
      </div>

      {clickedHint && (
        <p role="status" className="mt-2 text-[11px] text-ink-secondary">
          Drag the button onto your browser&apos;s bookmarks bar, then click it while viewing a
          chart or video.
        </p>
      )}
    </div>
  );
}
