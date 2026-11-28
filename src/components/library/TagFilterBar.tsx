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
  // Ensure any active tag stays visible even if the current folder doesn't contain it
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
        <span className="mr-0.5 inline-flex items-center gap-1 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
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
            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors ${
              active
                ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/60'
                : 'bg-[#18181b] text-zinc-400 ring-1 ring-zinc-800 hover:bg-zinc-800 hover:text-zinc-200'
            }`}
          >
            <span>#{tag.label}</span>
            {!compact && tag.count > 0 && (
              <span className={`tabular-nums text-[10px] ${active ? 'text-amber-300/80' : 'text-zinc-500'}`}>
                {tag.count}
              </span>
            )}
          </button>
        );
      })}

      {hasActiveFilters && (
        <button
          type="button"
          onClick={onClearFilters}
          className="inline-flex items-center gap-1 rounded-full border border-zinc-700/80 bg-zinc-900 px-2 py-0.5 text-[11px] font-medium text-zinc-300 transition-colors hover:border-zinc-600 hover:bg-zinc-800 hover:text-zinc-100"
        >
          <X className="h-3 w-3" />
          <span>Clear filters</span>
        </button>
      )}
    </div>
  );
}
