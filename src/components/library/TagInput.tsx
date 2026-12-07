import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { X } from 'lucide-react';
import { useRegisterDismissibleDropdown } from '../../context/OverlayContext';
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
  const listboxId = `${inputId}-suggestions`;

  const inputRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<Array<HTMLLIElement | null>>([]);
  const escapeBlurRef = useRef(false);
  const enterConsumedUntilRef = useRef(0);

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

  const dropdownVisible = isOpen && filteredSuggestions.length > 0;

  // Layer 1 Esc registration: 1st Esc closes autocomplete dropdown BEFORE Layer 2 blurs input
  useRegisterDismissibleDropdown(`tag-input-dropdown-${inputId}`, dropdownVisible, () =>
    setIsOpen(false),
  );

  // Prevent Chromium/IME/CDP separate `keypress` Enter (\r / keyCode 13) or implicit
  // form `submit` events from submitting an enclosing <form> right after TagInput consumes Enter.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const form = el.form;
    const onKeyPress = (ev: globalThis.KeyboardEvent) => {
      if (
        (ev.key === 'Enter' || ev.key === '\r' || ev.keyCode === 13) &&
        Date.now() <= enterConsumedUntilRef.current
      ) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    };
    const onFormSubmit = (ev: Event) => {
      if (Date.now() <= enterConsumedUntilRef.current) {
        ev.preventDefault();
        ev.stopImmediatePropagation();
      }
    };
    el.addEventListener('keypress', onKeyPress);
    form?.addEventListener('submit', onFormSubmit, { capture: true });
    return () => {
      el.removeEventListener('keypress', onKeyPress);
      form?.removeEventListener('submit', onFormSubmit, { capture: true });
    };
  }, []);

  useEffect(() => {
    if (!dropdownVisible) return;
    const node = optionRefs.current[highlightIndex];
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'nearest' });
    }
  }, [dropdownVisible, highlightIndex]);

  const activeDescendantId =
    dropdownVisible && filteredSuggestions[highlightIndex]
      ? `${listboxId}-opt-${highlightIndex}`
      : undefined;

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

    if (e.key === 'ArrowDown' && dropdownVisible) {
      e.preventDefault();
      setHighlightIndex((i) => (i + 1) % filteredSuggestions.length);
      return;
    }

    if (e.key === 'ArrowUp' && dropdownVisible) {
      e.preventDefault();
      setHighlightIndex((i) => (i - 1 + filteredSuggestions.length) % filteredSuggestions.length);
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      if (dropdownVisible) {
        setIsOpen(false);
      } else {
        escapeBlurRef.current = true;
        updateDraft('');
        e.currentTarget.blur();
      }
      return;
    }

    if (e.key === 'Enter') {
      if (dropdownVisible) {
        enterConsumedUntilRef.current = Date.now() + 300;
        e.preventDefault();
        e.stopPropagation();
        const safeIndex = Math.min(highlightIndex, filteredSuggestions.length - 1);
        const highlighted = filteredSuggestions[safeIndex];
        if (highlighted) {
          commitTags(highlighted);
        } else if (draft.trim()) {
          commitTags(draft.trim());
        }
        setIsOpen(false);
        return;
      }

      const trimmed = draft.trim();
      if (trimmed) {
        enterConsumedUntilRef.current = Date.now() + 300;
        e.preventDefault();
        e.stopPropagation();
        commitTags(trimmed);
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
        className="flex min-h-[38px] flex-wrap items-center gap-1.5 rounded-md border border-border-subtle bg-canvas px-2.5 py-1.5 transition-colors focus-within:border-accent focus-within:ring-1 focus-within:ring-accent/30"
      >
        {value.map((tag) => (
          <span
            key={tag.toLowerCase()}
            className="inline-flex items-center gap-1 rounded-md bg-surface-2 px-2 py-0.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle"
          >
            <span>{tag}</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                removeTag(tag);
              }}
              aria-label={`Remove tag ${tag}`}
              className="rounded-md text-ink-secondary transition-colors hover:text-ink-primary"
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}

        <input
          ref={inputRef}
          id={inputId}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={dropdownVisible}
          aria-controls={listboxId}
          aria-activedescendant={activeDescendantId}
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
          onFocus={() => {
            escapeBlurRef.current = false;
            setIsOpen(true);
          }}
          onBlur={(e) => {
            const wasEscapeBlur =
              escapeBlurRef.current || e.currentTarget.dataset.escapeBlur === 'true';
            escapeBlurRef.current = false;
            if (wasEscapeBlur) {
              updateDraft('');
            } else if (draft.trim()) {
              commitTags(draft);
            }
            window.setTimeout(() => setIsOpen(false), 120);
          }}
          onKeyDown={handleKeyDown}
          placeholder={value.length === 0 ? placeholder : 'Add tag…'}
          autoComplete="off"
          className="min-w-[110px] flex-1 bg-transparent text-sm text-ink-primary placeholder:text-ink-muted focus:outline-none max-md:text-base"
        />
      </div>

      {dropdownVisible && (
        <ul
          id={listboxId}
          role="listbox"
          aria-label="Tag suggestions"
          className="absolute left-0 right-0 top-full z-30 mt-1 max-h-44 overflow-y-auto rounded-md border border-border-subtle bg-surface-1 py-1 shadow-xl"
        >
          {filteredSuggestions.map((suggestion, idx) => (
            <li
              key={suggestion.toLowerCase()}
              id={`${listboxId}-opt-${idx}`}
              ref={(el) => {
                optionRefs.current[idx] = el;
              }}
              role="option"
              aria-selected={idx === highlightIndex}
            >
              <button
                type="button"
                tabIndex={-1}
                onMouseDown={(e) => {
                  e.preventDefault();
                  commitTags(suggestion);
                  setIsOpen(false);
                  inputRef.current?.focus();
                }}
                onMouseEnter={() => setHighlightIndex(idx)}
                className={`flex w-full items-center justify-between px-3 py-1.5 text-left text-xs transition-colors ${
                  idx === highlightIndex
                    ? 'bg-accent-soft text-accent font-medium'
                    : 'text-ink-primary hover:bg-surface-2'
                }`}
              >
                <span>{suggestion}</span>
                <span className="text-[11px] text-ink-muted">existing</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
