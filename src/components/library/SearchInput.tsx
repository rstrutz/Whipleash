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
    <div className="relative flex-1">
      <Search
        className={`pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500 ${
          compact ? 'h-3.5 w-3.5' : 'h-4 w-4'
        }`}
      />
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label="Search songs by title, artist, or tags"
        className={`w-full rounded-md border border-zinc-800 bg-[#18181b] text-zinc-100 placeholder:text-zinc-500 transition-colors focus:border-amber-500/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30 max-md:text-base [&::-webkit-search-cancel-button]:hidden ${
          compact
            ? 'py-1.5 pl-8 pr-7 text-[13px]'
            : 'py-1.5 pl-8.5 pr-8 text-sm'
        }`}
      />
      {value && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label="Clear search"
          className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-zinc-500 transition-colors hover:bg-zinc-700/70 hover:text-zinc-200"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
