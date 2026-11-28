import { useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { X } from 'lucide-react';
import { normalizeTags } from '../../db/mutations';

interface TagInputProps {
  value: string[];
  onChange: (next: string[]) => void;
  suggestions: string[];
  placeholder?: string;
  id?: string;
  /** Optional ref-like callback exposing current uncommitted input text */
  onDraftChange?: (draft: string) => void;
}

export function TagInput({
  value,
  onChange,
  suggestions,
  placeholder = 'Add tag (Enter or comma)…',
  id,
  onDraftChange,
}: TagInputProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const inputRef = useRef<HTMLInputElement>(null);

  const [draft, setDraft] = useState('');
  const [isOpen, setIsOpen] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(0);

  const updateDraft = (next: string) => {
    setDraft(next);
    onDraftChange?.(next);
  };

  const existingKeys = useMemo(
    () => new Set(value.map((t) => t.toLowerCase())),
    [value],
  );

  const filteredSuggestions = useMemo(() => {
    const q = draft.trim().toLowerCase();
    return suggestions
      .filter((s) => !existingKeys.has(s.toLowerCase()))
      .filter((s) => (q ? s.toLowerCase().includes(q) : true))
      .slice(0, 8);
  }, [suggestions, existingKeys, draft]);

  const commitTags = (raw: string) => {
    const parts = raw
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    if (parts.length === 0) return;

    const next = normalizeTags([...value, ...parts]);
    onChange(next);
    updateDraft('');
    setHighlightIndex(0);
  };

  const removeTag = (tagToRemove: string) => {
    const key = tagToRemove.toLowerCase();
    onChange(value.filter((t) => t.toLowerCase() !== key));
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === ',') {
      e.preventDefault();
      if (draft.trim()) {
        commitTags(draft);
      }
      return;
    }

    if (e.key === 'ArrowDown' && isOpen && filteredSuggestions.length > 0) {
      e.preventDefault();
      setHighlightIndex((i) => (i + 1) % filteredSuggestions.length);
      return;
    }

    if (e.key === 'ArrowUp' && isOpen && filteredSuggestions.length > 0) {
      e.preventDefault();
      setHighlightIndex((i) => (i - 1 + filteredSuggestions.length) % filteredSuggestions.length);
      return;
    }

    if (e.key === 'Enter') {
      const trimmed = draft.trim();
      if (trimmed) {
        e.preventDefault();
        // If user navigated suggestions or typed an exact prefix match while open
        const exactSuggestion =
          isOpen && filteredSuggestions[highlightIndex]
            ? filteredSuggestions[highlightIndex]
            : null;
        if (exactSuggestion && exactSuggestion.toLowerCase() === trimmed.toLowerCase()) {
          commitTags(exactSuggestion);
        } else {
          commitTags(trimmed);
        }
        setIsOpen(false);
      } else if (isOpen && filteredSuggestions[highlightIndex]) {
        // Empty input + Enter submits parent form naturally instead of picking random suggestion
        setIsOpen(false);
      }
      return;
    }

    if (e.key === 'Backspace' && draft === '' && value.length > 0) {
      onChange(value.slice(0, -1));
    }
  };

  return (
    <div className="relative">
      <div
        onClick={() => inputRef.current?.focus()}
        className="flex min-h-[38px] flex-wrap items-center gap-1.5 rounded-md border border-zinc-800 bg-[#09090b] px-2.5 py-1.5 transition-colors focus-within:border-amber-500/70 focus-within:ring-1 focus-within:ring-amber-500/30"
      >
        {value.map((tag) => (
          <span
            key={tag.toLowerCase()}
            className="inline-flex items-center gap-1 rounded bg-zinc-800/90 px-2 py-0.5 text-xs font-medium text-zinc-200 ring-1 ring-zinc-700/60"
          >
            <span>{tag}</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                removeTag(tag);
              }}
              aria-label={`Remove tag ${tag}`}
              className="rounded-sm text-zinc-400 transition-colors hover:text-zinc-100"
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}

        <input
          ref={inputRef}
          id={inputId}
          type="text"
          value={draft}
          onChange={(e) => {
            const nextVal = e.target.value;
            if (nextVal.includes(',')) {
              commitTags(nextVal);
            } else {
              updateDraft(nextVal);
              setIsOpen(true);
              setHighlightIndex(0);
            }
          }}
          onFocus={() => setIsOpen(true)}
          onBlur={() => {
            if (draft.trim()) {
              commitTags(draft);
            }
            window.setTimeout(() => setIsOpen(false), 120);
          }}
          onKeyDown={handleKeyDown}
          placeholder={value.length === 0 ? placeholder : 'Add tag…'}
          autoComplete="off"
          className="min-w-[110px] flex-1 bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 focus:outline-none max-md:text-base"
        />
      </div>

      {isOpen && filteredSuggestions.length > 0 && (
        <ul
          role="listbox"
          className="absolute left-0 right-0 top-full z-30 mt-1 max-h-44 overflow-y-auto rounded-md border border-zinc-700/80 bg-[#18181b] py-1 shadow-xl"
        >
          {filteredSuggestions.map((suggestion, idx) => (
            <li key={suggestion.toLowerCase()} role="option" aria-selected={idx === highlightIndex}>
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  commitTags(suggestion);
                  setIsOpen(false);
                  inputRef.current?.focus();
                }}
                onMouseEnter={() => setHighlightIndex(idx)}
                className={`flex w-full items-center justify-between px-3 py-1.5 text-left text-xs transition-colors ${
                  idx === highlightIndex
                    ? 'bg-amber-500/15 text-amber-300'
                    : 'text-zinc-300 hover:bg-zinc-800'
                }`}
              >
                <span>{suggestion}</span>
                <span className="text-[10px] text-zinc-500">existing</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
