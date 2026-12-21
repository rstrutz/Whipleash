import { useRef } from 'react';
import { INSTRUMENT_ROLE_LABELS, type InstrumentRoleId } from '../../db/schema';
import { useHorizontalScrollMask } from '../../hooks/useHorizontalScrollMask';
import type { EffectiveSongInstrumentFilter } from '../../utils/songInstrumentFilter';

interface SongInstrumentFilterBarProps {
  filter: EffectiveSongInstrumentFilter;
  onSelectAll: () => void;
  onToggleRole: (role: InstrumentRoleId) => void;
  onToggleHideUntagged: () => void;
}

/**
 * Lean 1-row hairline-divided in-song instrument filter strip.
 * - Auto-hidden (returns null / 0px) when 0 elements in the song have instrument tags.
 * - Shows `All` + strictly the roles tagged on >= 1 element in this song.
 * - Matte neutral active toggles (`bg-surface-2 text-ink-primary ring-1 ring-border-strong`).
 * - Horizontal scroll with dynamic edge fade mask on 375px phones; >= 44x44px coarse-pointer targets.
 */
export function SongInstrumentFilterBar({
  filter,
  onSelectAll,
  onToggleRole,
  onToggleHideUntagged,
}: SongInstrumentFilterBarProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const depsKey = `${filter.presentRoles.join(',')}:${filter.isFiltering ? '1' : '0'}`;
  const { maskStyle, handleScroll } = useHorizontalScrollMask(scrollRef, depsKey);

  if (!filter.isVisible) {
    return null;
  }

  const activeSet = new Set<InstrumentRoleId>(filter.activeRoles);

  return (
    <div
      data-testid="song-instrument-filter-bar"
      role="region"
      aria-label="Filter song elements by instrument"
      className="no-print border-b border-border-subtle bg-surface-1/40"
    >
      <div className="mx-auto flex w-full max-w-4xl items-center px-3 sm:px-5">
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          style={maskStyle}
          className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden fine-md:py-1.5"
        >
          <button
            type="button"
            data-testid="song-instrument-filter-all"
            aria-pressed={!filter.isFiltering}
            onClick={onSelectAll}
            className={`inline-flex min-h-[44px] min-w-[44px] shrink-0 select-none items-center justify-center rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[28px] fine-md:min-w-0 fine-md:px-2 fine-md:text-[11px] ${
              !filter.isFiltering
                ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                : 'text-ink-secondary hover:bg-surface-2 hover:text-ink-primary'
            }`}
          >
            All
          </button>

          {filter.presentRoles.map((role) => {
            const active = activeSet.has(role);
            return (
              <button
                key={role}
                type="button"
                data-testid={`song-instrument-filter-${role}`}
                aria-pressed={active}
                onClick={() => onToggleRole(role)}
                className={`inline-flex min-h-[44px] min-w-[44px] shrink-0 select-none items-center justify-center rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[28px] fine-md:min-w-0 fine-md:px-2 fine-md:text-[11px] ${
                  active
                    ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                    : 'text-ink-secondary hover:bg-surface-2 hover:text-ink-primary'
                }`}
              >
                {INSTRUMENT_ROLE_LABELS[role]}
              </button>
            );
          })}

          {filter.isFiltering && (
            <>
              <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-border-subtle" />
              <button
                type="button"
                data-testid="song-instrument-filter-hide-untagged"
                aria-pressed={filter.hideUntagged}
                onClick={onToggleHideUntagged}
                className={`inline-flex min-h-[44px] min-w-[44px] shrink-0 select-none items-center justify-center rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[28px] fine-md:min-w-0 fine-md:px-2 fine-md:text-[11px] ${
                  filter.hideUntagged
                    ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                    : 'text-ink-muted hover:bg-surface-2 hover:text-ink-primary'
                }`}
              >
                Hide untagged
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
