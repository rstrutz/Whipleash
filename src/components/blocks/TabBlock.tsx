import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Eye, Pencil, Plus } from 'lucide-react';
import type { Song, TabBlock as TabBlockType } from '../../db/schema';
import { useBlockContentAutoSave } from '../../hooks/useBlockContentAutoSave';
import { useTabFontSize } from '../../hooks/useTabFontSize';
import type { BlockReaderState } from '../../types/readerState';

interface TabBlockProps {
  song: Song;
  block: TabBlockType;
  defaultEdit?: boolean;
  readOnly?: boolean;
  headerSlotEl?: HTMLElement | null;
  initialReaderState?: BlockReaderState;
  onReaderStateChange?: (patch: Partial<BlockReaderState>) => void;
}

const MONOSPACE_STACK =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

function buildEmptyTabStaff(tuning?: string): string {
  const lower = (tuning ?? '').trim().toLowerCase();
  let strings: [string, string, string, string, string, string] = ['e', 'B', 'G', 'D', 'A', 'E'];

  if (lower.includes('drop d')) {
    strings = ['e', 'B', 'G', 'D', 'A', 'D'];
  } else if (lower.includes('drop c#')) {
    strings = ['d#', 'A#', 'F#', 'C#', 'G#', 'C#'];
  } else if (lower.includes('drop c')) {
    strings = ['d', 'A', 'F', 'C', 'G', 'C'];
  } else if (lower === 'eb' || lower.includes('eb std') || lower.includes('half step')) {
    strings = ['eb', 'Bb', 'Gb', 'Db', 'Ab', 'Eb'];
  } else if (lower.includes('d std')) {
    strings = ['d', 'A', 'F', 'C', 'G', 'D'];
  } else if (lower.includes('dadgad')) {
    strings = ['d', 'A', 'G', 'D', 'A', 'D'];
  } else if (lower.includes('open g')) {
    strings = ['d', 'B', 'G', 'D', 'G', 'D'];
  }

  const maxLabel = Math.max(...strings.map((s) => s.length));
  return strings
    .map((s) => `${s.padEnd(maxLabel, ' ')}|-----------------|-----------------|`)
    .join('\n');
}

export function TabBlock({
  song,
  block,
  defaultEdit = false,
  readOnly = false,
  headerSlotEl,
  initialReaderState,
  onReaderStateChange,
}: TabBlockProps) {
  const initialContent = block.content;
  const [isEditing, setIsEditing] = useState<boolean>(
    !readOnly && (defaultEdit || initialContent.trim().length === 0),
  );
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const readContainerRef = useRef<HTMLDivElement>(null);
  const onReaderStateChangeRef = useRef(onReaderStateChange);
  onReaderStateChangeRef.current = onReaderStateChange;

  const { draft, handleChange, flush, saveState, saveError } = useBlockContentAutoSave(
    song,
    block.id,
    initialContent,
  );

  useEffect(() => {
    if (!readOnly) return;
    flush();
    setIsEditing(false);
  }, [readOnly, flush]);

  const { fontSize, decrease, increase, canDecrease, canIncrease } = useTabFontSize(song.id);

  useEffect(() => {
    if (defaultEdit && isEditing) {
      const raf = window.requestAnimationFrame(() => textareaRef.current?.focus());
      return () => window.cancelAnimationFrame(raf);
    }
  }, [defaultEdit, isEditing]);

  useEffect(() => {
    const saved = initialReaderState?.scrollTop;
    if (!isEditing && typeof saved === 'number' && saved > 0 && readContainerRef.current) {
      readContainerRef.current.scrollTop = saved;
    }
  }, [isEditing, initialReaderState?.scrollTop]);

  const exitEdit = () => {
    flush();
    setIsEditing(false);
  };

  const toggleMode = () => {
    if (isEditing) {
      exitEdit();
    } else {
      setIsEditing(true);
      window.requestAnimationFrame(() => textareaRef.current?.focus());
    }
  };

  const handleInsertEmptyStaff = () => {
    const staff = buildEmptyTabStaff(song.metadata.tuning);
    const next = draft.trim().length === 0 ? staff : `${draft.trimEnd()}\n\n${staff}`;
    handleChange(next);
    window.requestAnimationFrame(() => textareaRef.current?.focus());
  };

  const headerControls = (
    <div className="flex items-center gap-1">
      {saveState === 'pending' && (
        <span className="hidden text-[11px] text-ink-muted sm:inline">Saving…</span>
      )}
      {saveState === 'saved' && (
        <span className="hidden items-center gap-0.5 text-[11px] text-success sm:inline-flex">
          <Check className="h-3 w-3" />
          <span>Saved</span>
        </span>
      )}
      {saveState === 'error' && (
        <span className="text-[11px] text-danger">{saveError ?? 'Save failed'}</span>
      )}

      <div
        role="group"
        aria-label="Tab font size"
        className="inline-flex min-h-[44px] items-center rounded-md border border-border-subtle bg-canvas md:min-h-[28px]"
      >
        <button
          type="button"
          onClick={decrease}
          disabled={!canDecrease}
          aria-label="Decrease tab font size"
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center px-2 py-1 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-40 md:min-h-[28px] md:min-w-[28px] md:px-1.5"
        >
          A-
        </button>
        <span className="border-x border-border-subtle px-1.5 py-0.5 text-[10.5px] text-ink-secondary tabular-nums">
          {fontSize}
        </span>
        <button
          type="button"
          onClick={increase}
          disabled={!canIncrease}
          aria-label="Increase tab font size"
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center px-2 py-1 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-40 md:min-h-[28px] md:min-w-[28px] md:px-1.5"
        >
          A+
        </button>
      </div>

      {!readOnly && (
        <button
          type="button"
          onClick={toggleMode}
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-md bg-surface-2 px-2.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover md:min-h-[28px] md:min-w-0 md:px-2"
        >
          {isEditing ? (
            <>
              <Eye className="h-3.5 w-3.5 text-accent" />
              <span>View</span>
            </>
          ) : (
            <>
              <Pencil className="h-3.5 w-3.5 text-accent" />
              <span>Edit</span>
            </>
          )}
        </button>
      )}
    </div>
  );

  return (
    <div className="min-w-0">
      {headerSlotEl ? createPortal(headerControls, headerSlotEl) : null}

      {isEditing ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              data-testid="tab-insert-empty-staff-btn"
              onClick={handleInsertEmptyStaff}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md border border-border-subtle bg-surface-2 px-3 py-1 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover md:min-h-[30px]"
            >
              <Plus className="h-3.5 w-3.5 text-accent" />
              <span>Insert Empty Staff{song.metadata.tuning ? ` (${song.metadata.tuning})` : ''}</span>
            </button>
          </div>

          <textarea
            ref={textareaRef}
            value={draft}
            onChange={(e) => handleChange(e.target.value)}
            onBlur={flush}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                exitEdit();
              }
            }}
            wrap="off"
            spellCheck={false}
            autoCorrect="off"
            autoCapitalize="off"
            rows={10}
            placeholder={`e|-----------------------------------|\nB|-----------------------------------|\nG|-----------------------------------|\nD|--2--2--5--2-----------------------|\nA|--2--2--5--2-----------------------|\nE|--0--0--3--0-----------------------|`}
            aria-label="ASCII tab editor"
            style={{
              fontFamily: MONOSPACE_STACK,
              whiteSpace: 'pre',
              overflowX: 'auto',
              overflowWrap: 'normal',
              wordBreak: 'normal',
            }}
            className="min-h-[200px] w-full resize-y rounded-lg border border-border-subtle bg-canvas p-3 text-[13px] leading-snug text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30 max-md:text-base"
          />
        </div>
      ) : draft.trim().length === 0 ? (
        readOnly ? (
          <div className="w-full rounded-lg border border-border-subtle bg-inset px-4 py-4 text-center text-xs text-ink-muted">
            No tablature added yet.
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              setIsEditing(true);
              window.requestAnimationFrame(() => textareaRef.current?.focus());
            }}
            className="w-full rounded-lg border border-dashed border-border-strong bg-inset px-4 py-6 text-center text-xs text-ink-secondary transition-colors hover:border-accent hover:text-ink-primary"
          >
            Empty tab — click or double-click to paste or write ASCII tablature.
          </button>
        )
      ) : (
        <div
          ref={readContainerRef}
          onDoubleClick={() => {
            if (readOnly) return;
            setIsEditing(true);
            window.requestAnimationFrame(() => textareaRef.current?.focus());
          }}
          onScroll={(e) =>
            onReaderStateChangeRef.current?.({ scrollTop: e.currentTarget.scrollTop })
          }
          title={readOnly ? undefined : 'Double-click to edit'}
          className={`min-w-0 max-w-full ${readOnly ? '' : 'cursor-text '}overflow-x-auto rounded-lg border border-border-subtle bg-canvas p-3 print:overflow-visible print:border-0 print:p-0`}
        >
          <pre
            data-testid="tab-pre"
            style={{
              fontFamily: MONOSPACE_STACK,
              fontSize: `${fontSize}px`,
              lineHeight: 1.45,
              whiteSpace: 'pre',
              overflowX: 'auto',
              overflowWrap: 'normal',
              wordBreak: 'normal',
              margin: 0,
            }}
            className="text-ink-primary"
          >
            {draft}
          </pre>
        </div>
      )}
    </div>
  );
}
