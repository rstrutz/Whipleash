import { Tag, X } from 'lucide-react';
import type { TagSummary } from '../../db/hooks';

interface TagFilterBarProps {
  tags: TagSummary[];
  selectedTags: string[];
  onToggleTag: (tag: string) => void;
  hasActiveFilters: boolean;
  onClearFilters: () => void;
  compact?: boolean;
}

export function TagFilterBar({
  tags,
  selectedTags,
  onToggleTag,
  hasActiveFilters,
  onClearFilters,
  compact = false,
}: TagFilterBarProps) {
  const mergedTags = [...tags];
  const presentKeys = new Set(tags.map((t) => t.key));
  for (const selected of selectedTags) {
    const key = selected.toLowerCase();
    if (!presentKeys.has(key)) {
      mergedTags.unshift({ label: selected, key, count: 0 });
      presentKeys.add(key);
    }
  }

  if (mergedTags.length === 0 && !hasActiveFilters) {
    return null;
  }

  const selectedKeys = new Set(selectedTags.map((t) => t.toLowerCase()));

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {!compact && mergedTags.length > 0 && (
        <span className="mr-0.5 inline-flex items-center gap-1 text-[11px] font-medium uppercase tracking-wider text-ink-muted">
          <Tag className="h-3 w-3" />
          Tags
        </span>
      )}

      {mergedTags.map((tag) => {
        const active = selectedKeys.has(tag.key);
        return (
          <button
            key={tag.key}
            type="button"
            onClick={() => onToggleTag(tag.label)}
            aria-pressed={active}
            className={`inline-flex min-h-[44px] items-center gap-1 rounded-full px-3 py-1 text-xs font-medium transition-colors md:min-h-[30px] md:px-2.5 md:py-0.5 md:text-[11px] ${
              active
                ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                : 'bg-surface-2 text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-hover hover:text-ink-primary'
            }`}
          >
            <span>#{tag.label}</span>
            {!compact && tag.count > 0 && (
              <span className="tabular-nums text-[10px] opacity-75">{tag.count}</span>
            )}
          </button>
        );
      })}

      {hasActiveFilters && (
        <button
          type="button"
          onClick={onClearFilters}
          className="inline-flex min-h-[44px] items-center gap-1 rounded-full border border-border-strong bg-canvas px-3 py-1 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary md:min-h-[30px] md:px-2.5 md:py-0.5 md:text-[11px]"
        >
          <X className="h-3 w-3" />
          <span>Clear all</span>
        </button>
      )}
    </div>
  );
}
