import { Search, X } from 'lucide-react';

interface SearchInputProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  compact?: boolean;
}

export function SearchInput({
  value,
  onChange,
  placeholder = 'Search title, artist, or tags…',
  compact = false,
}: SearchInputProps) {
  return (
    <div className="relative flex-1 min-w-0">
      <Search
        className={`pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-muted ${
          compact ? 'h-3.5 w-3.5' : 'h-4 w-4'
        }`}
        aria-hidden="true"
      />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label="Search songs by title, artist, or tags"
        className={`w-full rounded-lg border border-border-subtle bg-canvas text-ink-primary placeholder:text-ink-muted transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30 max-md:text-base [&::-webkit-search-cancel-button]:hidden ${
          compact ? 'py-1.5 pl-8 pr-7 text-[13px]' : 'py-1.5 pl-8.5 pr-8 text-sm'
        }`}
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label="Clear search"
          className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink-primary"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
