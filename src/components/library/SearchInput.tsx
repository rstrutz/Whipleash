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
    <div className="relative w-full min-w-0 sm:flex-1">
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
          compact
            ? 'min-h-[44px] py-1.5 pl-8 pr-8 text-sm fine-md:min-h-[36px] fine-md:pr-7'
            : 'min-h-[44px] py-2 pl-9 pr-9 text-sm fine-md:min-h-[36px] fine-md:py-1.5 fine-md:pr-8'
        }`}
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label="Clear search"
          className="absolute right-1 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink-primary fine-md:right-2 fine-md:h-6 fine-md:w-6"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
