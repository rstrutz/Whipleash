import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  Bold,
  Check,
  Eye,
  Italic,
  Music,
  Pencil,
  RotateCcw,
  X,
} from 'lucide-react';
import type { CanonicalPitch, LyricsBlock as LyricsBlockType, Song } from '../../db/schema';
import { useMusicPrefs } from '../../context/MusicPrefsContext';
import { useRegisterDismissibleDropdown } from '../../context/OverlayContext';
import { useSongTranspose } from '../../context/SongTransposeContext';
import { useBlockContentAutoSave } from '../../hooks/useBlockContentAutoSave';
import {
  DEFAULT_PAD_ROOTS,
  formatChordSymbol,
  formatPitchForNotation,
  transposeParsedChord,
} from '../../music/pitch';
import {
  convertTwoLinePasteToChordPro,
  parseChordPro,
  type InlineTextSegment,
} from '../../music/chordPro';
import type { BlockReaderState } from '../../types/readerState';
import { TEXT_SCALE_CLASSES } from '../../utils/musicPreferences';

const QUICK_CHORD_SUFFIXES = ['', 'm', '7', 'maj7', 'm7', 'sus4', 'add9', '5'] as const;
const PART_PRESETS = ['Verse', 'Pre-Chorus', 'Chorus', 'Bridge', 'Solo', 'Outro'] as const;

interface LyricsBlockProps {
  song: Song;
  block: LyricsBlockType;
  defaultEdit?: boolean;
  readOnly?: boolean;
  headerSlotEl?: HTMLElement | null;
  initialReaderState?: BlockReaderState;
  onReaderStateChange?: (patch: Partial<BlockReaderState>) => void;
}

function renderSegments(segments: InlineTextSegment[]) {
  return segments.map((seg, idx) => {
    if (seg.bold) {
      return (
        <strong key={idx} className="font-semibold text-ink-primary">
          {seg.text}
        </strong>
      );
    }
    if (seg.italic) {
      return (
        <em key={idx} className="italic text-ink-secondary">
          {seg.text}
        </em>
      );
    }
    return <span key={idx}>{seg.text}</span>;
  });
}

export function LyricsBlock({
  song,
  block,
  defaultEdit = false,
  readOnly = false,
  headerSlotEl,
  initialReaderState,
  onReaderStateChange,
}: LyricsBlockProps) {
  const { chordNotation, textScale } = useMusicPrefs();
  const { chordShift, shapePreferFlats, registerFlushBeforeBake } = useSongTranspose();

  const initialContent = block.content;
  const [isEditing, setIsEditing] = useState<boolean>(
    !readOnly && (defaultEdit || initialContent.trim().length === 0),
  );
  const [showChords, setShowChords] = useState<boolean>(
    initialReaderState?.showChords ?? true,
  );
  const [chordPickerOpen, setChordPickerOpen] = useState(false);
  const [chordPickerSuffix, setChordPickerSuffix] = useState<string>('');
  const [partPickerOpen, setPartPickerOpen] = useState(false);
  const [pasteUndoRaw, setPasteUndoRaw] = useState<string | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const readContainerRef = useRef<HTMLDivElement>(null);
  const popoverContainerRef = useRef<HTMLDivElement>(null);
  const onReaderStateChangeRef = useRef(onReaderStateChange);
  onReaderStateChangeRef.current = onReaderStateChange;

  const reactId = useId();
  useRegisterDismissibleDropdown(
    `lyrics-chord-picker-${reactId}`,
    chordPickerOpen,
    () => setChordPickerOpen(false),
  );
  useRegisterDismissibleDropdown(
    `lyrics-part-picker-${reactId}`,
    partPickerOpen,
    () => setPartPickerOpen(false),
  );

  const { draft, handleChange, flush, saveState, saveError } = useBlockContentAutoSave(
    song,
    block.id,
    initialContent,
  );

  // Flush before atomic Bake Transpose
  useEffect(() => registerFlushBeforeBake(flush), [registerFlushBeforeBake, flush]);

  // Flush & exit edit mode immediately on entering Stage Mode readOnly lockout
  useEffect(() => {
    if (!readOnly) return;
    flush();
    setChordPickerOpen(false);
    setPartPickerOpen(false);
    setPasteUndoRaw(null);
    setIsEditing(false);
  }, [readOnly, flush]);

  // Persist showChords toggle across Inline <-> Pop-Out transitions
  useEffect(() => {
    onReaderStateChangeRef.current?.({ showChords });
  }, [showChords]);

  // Close inline pickers on outside pointer click
  useEffect(() => {
    if (!chordPickerOpen && !partPickerOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (
        popoverContainerRef.current &&
        !popoverContainerRef.current.contains(e.target as Node)
      ) {
        setChordPickerOpen(false);
        setPartPickerOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [chordPickerOpen, partPickerOpen]);

  // Auto-focus newly inserted top-of-stack element
  useEffect(() => {
    if (defaultEdit && isEditing) {
      const raf = window.requestAnimationFrame(() => textareaRef.current?.focus());
      return () => window.cancelAnimationFrame(raf);
    }
  }, [defaultEdit, isEditing]);

  // Restore saved scrollTop across Inline <-> Pop-Out transitions
  useEffect(() => {
    const saved = initialReaderState?.scrollTop;
    if (!isEditing && typeof saved === 'number' && saved > 0 && readContainerRef.current) {
      readContainerRef.current.scrollTop = saved;
    }
  }, [isEditing, initialReaderState?.scrollTop]);

  const parsedLines = useMemo(() => parseChordPro(draft), [draft]);
  const hasAnyChords = useMemo(
    () =>
      parsedLines.some(
        (line) =>
          line.kind === 'chords-only' || (line.kind === 'lyric' && line.hasChords),
      ),
    [parsedLines],
  );

  const scaleClasses = TEXT_SCALE_CLASSES[textScale];

  const exitEdit = () => {
    flush();
    setChordPickerOpen(false);
    setPartPickerOpen(false);
    setPasteUndoRaw(null);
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

  /**
   * Mutates textarea value at current selection while preserving exact caret/selection
   * and NEVER dropping iOS soft-keyboard focus.
   */
  const applyTextEdit = useCallback(
    (
      transform: (
        value: string,
        selStart: number,
        selEnd: number,
      ) => { nextValue: string; nextStart: number; nextEnd: number },
    ) => {
      const el = textareaRef.current;
      const current = draft;
      const start = el ? el.selectionStart : current.length;
      const end = el ? el.selectionEnd : current.length;
      const { nextValue, nextStart, nextEnd } = transform(current, start, end);
      handleChange(nextValue);
      setPasteUndoRaw(null);
      window.requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.focus();
          textareaRef.current.setSelectionRange(nextStart, nextEnd);
        }
      });
    },
    [draft, handleChange],
  );

  const wrapSelection = useCallback(
    (prefix: string, suffix: string, emptyPlaceholder = '') => {
      applyTextEdit((value, start, end) => {
        const selected = value.slice(start, end);
        const inner = selected || emptyPlaceholder;
        const inserted = `${prefix}${inner}${suffix}`;
        const nextValue = `${value.slice(0, start)}${inserted}${value.slice(end)}`;
        if (selected) {
          return {
            nextValue,
            nextStart: start + prefix.length,
            nextEnd: start + prefix.length + selected.length,
          };
        }
        return {
          nextValue,
          nextStart: start + prefix.length,
          nextEnd: start + prefix.length + emptyPlaceholder.length,
        };
      });
    },
    [applyTextEdit],
  );

  const insertTextAtCursor = useCallback(
    (snippet: string) => {
      applyTextEdit((value, start, end) => {
        const nextValue = `${value.slice(0, start)}${snippet}${value.slice(end)}`;
        const caret = start + snippet.length;
        return { nextValue, nextStart: caret, nextEnd: caret };
      });
    },
    [applyTextEdit],
  );

  const handleInsertChordFromPicker = (root: CanonicalPitch) => {
    const canonical = formatChordSymbol(root, chordPickerSuffix, undefined, 'intl');
    insertTextAtCursor(`[${canonical}]`);
    setChordPickerOpen(false);
  };

  const handleInsertPart = (label: string) => {
    applyTextEdit((value, start, end) => {
      const before = value.slice(0, start);
      const after = value.slice(end);
      const leadingNewline = before.length > 0 && !before.endsWith('\n') ? '\n\n' : before.endsWith('\n\n') || before.length === 0 ? '' : '\n';
      const snippet = `${leadingNewline}### ${label}\n`;
      const nextValue = `${before}${snippet}${after}`;
      const caret = before.length + snippet.length;
      return { nextValue, nextStart: caret, nextEnd: caret };
    });
    setPartPickerOpen(false);
  };

  // Preserve iOS soft-keyboard focus on toolbar tap
  const keepKeyboardFocus = (e: PointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
  };

  const handleTextareaKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.metaKey || e.ctrlKey) {
      const key = e.key.toLowerCase();
      if (key === 'enter') {
        e.preventDefault();
        exitEdit();
      } else if (key === 'b') {
        e.preventDefault();
        wrapSelection('**', '**');
      } else if (key === 'i') {
        e.preventDefault();
        wrapSelection('*', '*');
      }
    }
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const rawPasted = e.clipboardData?.getData('text/plain');
    if (!rawPasted) return;
    const { converted, didConvert } = convertTwoLinePasteToChordPro(
      rawPasted,
      chordNotation,
    );
    if (!didConvert) return;

    e.preventDefault();
    const el = e.currentTarget;
    const start = el.selectionStart;
    const end = el.selectionEnd;
    const rawFallback = `${draft.slice(0, start)}${rawPasted}${draft.slice(end)}`;
    const nextValue = `${draft.slice(0, start)}${converted}${draft.slice(end)}`;

    handleChange(nextValue);
    setPasteUndoRaw(rawFallback);

    const caret = start + converted.length;
    window.requestAnimationFrame(() => {
      if (textareaRef.current) {
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(caret, caret);
      }
    });
  };

  const headerControls = (
    <div className="flex items-center gap-1.5">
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

      {!isEditing && hasAnyChords && (
        <button
          type="button"
          data-testid={`lyrics-chords-toggle-${block.id}`}
          aria-pressed={showChords}
          aria-label={showChords ? 'Hide chords' : 'Show chords'}
          title={showChords ? 'Hide chords' : 'Show chords'}
          onClick={() => setShowChords((v) => !v)}
          className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-md px-2.5 text-xs font-medium ring-1 transition-colors md:min-h-[28px] md:min-w-0 md:px-2 ${
            showChords
              ? 'bg-accent-soft text-accent ring-accent-border'
              : 'bg-surface-2 text-ink-secondary ring-border-subtle hover:bg-surface-hover hover:text-ink-primary'
          }`}
        >
          <Music className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">{showChords ? 'Chords On' : 'Chords Off'}</span>
        </button>
      )}

      {!readOnly && (
        <button
          type="button"
          data-testid={`lyrics-toggle-edit-${block.id}`}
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
    <div className="min-w-0" data-testid={`lyrics-block-${block.id}`}>
      {headerSlotEl ? createPortal(headerControls, headerSlotEl) : null}

      {isEditing ? (
        <div ref={popoverContainerRef} className="space-y-2">
          {/* Single-Row 5-Button Focus-Preserving Edit Toolbar */}
          <div className="relative">
            <div
              role="toolbar"
              aria-label="ChordPro formatting toolbar"
              data-testid="lyrics-edit-toolbar"
              className="flex items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-1 p-1"
            >
              <button
                type="button"
                data-testid="lyrics-tb-brackets"
                onPointerDown={keepKeyboardFocus}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => wrapSelection('[', ']')}
                title="Insert chord brackets [ ]"
                aria-label="Insert chord brackets"
                className="inline-flex min-h-[44px] min-w-[44px] flex-1 select-none items-center justify-center rounded-md bg-canvas px-2 font-mono text-xs font-semibold text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-2 md:min-h-[32px] md:flex-none md:px-2.5"
              >
                [ ]
              </button>

              <button
                type="button"
                data-testid="lyrics-tb-chord-picker"
                onPointerDown={keepKeyboardFocus}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setPartPickerOpen(false);
                  setChordPickerOpen((v) => !v);
                }}
                aria-expanded={chordPickerOpen}
                title="Quick insert chord"
                aria-label="Quick insert chord"
                className={`inline-flex min-h-[44px] min-w-[44px] flex-1 items-center justify-center rounded-md px-2 text-sm font-semibold ring-1 transition-colors md:min-h-[32px] md:flex-none md:px-2.5 ${
                  chordPickerOpen
                    ? 'bg-accent-soft text-accent ring-accent-border'
                    : 'bg-canvas text-ink-primary ring-border-subtle hover:bg-surface-2'
                }`}
              >
                ♫
              </button>

              <button
                type="button"
                data-testid="lyrics-tb-part"
                onPointerDown={keepKeyboardFocus}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setChordPickerOpen(false);
                  setPartPickerOpen((v) => !v);
                }}
                aria-expanded={partPickerOpen}
                title="Insert song part heading"
                aria-label="Insert song part heading"
                className={`inline-flex min-h-[44px] min-w-[44px] flex-1 items-center justify-center rounded-md px-2 text-xs font-semibold ring-1 transition-colors md:min-h-[32px] md:flex-none md:px-2.5 ${
                  partPickerOpen
                    ? 'bg-accent-soft text-accent ring-accent-border'
                    : 'bg-canvas text-ink-primary ring-border-subtle hover:bg-surface-2'
                }`}
              >
                Part
              </button>

              <button
                type="button"
                data-testid="lyrics-tb-bold"
                onPointerDown={keepKeyboardFocus}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => wrapSelection('**', '**')}
                title="Bold (Cmd/Ctrl+B)"
                aria-label="Bold"
                className="inline-flex min-h-[44px] min-w-[44px] flex-1 select-none items-center justify-center rounded-md bg-canvas px-2 text-xs font-semibold text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-2 md:min-h-[32px] md:flex-none md:px-2.5"
              >
                <Bold className="h-3.5 w-3.5" />
              </button>

              <button
                type="button"
                data-testid="lyrics-tb-italic"
                onPointerDown={keepKeyboardFocus}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => wrapSelection('*', '*')}
                title="Italic (Cmd/Ctrl+I)"
                aria-label="Italic"
                className="inline-flex min-h-[44px] min-w-[44px] flex-1 items-center justify-center rounded-md bg-canvas px-2 text-xs font-semibold text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-2 md:min-h-[32px] md:flex-none md:px-2.5"
              >
                <Italic className="h-3.5 w-3.5" />
              </button>

              {chordNotation === 'euro' && (
                <span className="ml-auto hidden px-1.5 text-[11px] text-ink-muted md:inline">
                  Stored canonical (B/Bb) · View H/B
                </span>
              )}
            </div>

            {chordNotation === 'euro' && (
              <p
                data-testid="lyrics-euro-mobile-hint"
                className="mt-1 px-1 text-[11px] text-ink-muted md:hidden"
              >
                Stored canonical (B/Bb) · Displays H/B
              </p>
            )}

            {/* Quick Chord Picker Popover (Esc Layer 1) */}
            {chordPickerOpen && (
              <div
                data-testid="lyrics-chord-picker-popover"
                className="mt-1.5 space-y-2 rounded-xl border border-border-subtle bg-surface-1 p-2.5 shadow-xl"
              >
                <div className="flex items-center gap-1 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                  {QUICK_CHORD_SUFFIXES.map((sfx) => {
                    const active = chordPickerSuffix === sfx;
                    return (
                      <button
                        key={sfx || 'maj'}
                        type="button"
                        onPointerDown={keepKeyboardFocus}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => setChordPickerSuffix(sfx)}
                        className={`min-h-[44px] min-w-[44px] shrink-0 rounded-md px-2.5 text-xs font-semibold transition-colors md:min-h-[28px] md:min-w-0 ${
                          active
                            ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                            : 'bg-canvas text-ink-secondary ring-1 ring-border-subtle hover:text-ink-primary'
                        }`}
                      >
                        {sfx || 'maj'}
                      </button>
                    );
                  })}
                </div>
                <div className="grid grid-cols-6 gap-1">
                  {DEFAULT_PAD_ROOTS.map((root) => (
                    <button
                      key={root}
                      type="button"
                      onPointerDown={keepKeyboardFocus}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => handleInsertChordFromPicker(root)}
                      className="flex min-h-[44px] select-none items-center justify-center rounded-lg bg-canvas text-xs font-semibold text-ink-primary ring-1 ring-border-subtle hover:bg-surface-2 md:min-h-[32px]"
                    >
                      {formatPitchForNotation(root, chordNotation)}
                      {chordPickerSuffix}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Quick Part Picker Popover (Esc Layer 1) */}
            {partPickerOpen && (
              <div
                data-testid="lyrics-part-picker-popover"
                className="mt-1.5 flex flex-wrap gap-1.5 rounded-xl border border-border-subtle bg-surface-1 p-2.5 shadow-xl"
              >
                {PART_PRESETS.map((part) => (
                  <button
                    key={part}
                    type="button"
                    onPointerDown={keepKeyboardFocus}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => handleInsertPart(part)}
                    className="min-h-[44px] rounded-lg bg-canvas px-3 text-xs font-semibold text-ink-primary ring-1 ring-border-subtle hover:bg-surface-2 md:min-h-[32px]"
                  >
                    {part}
                  </button>
                ))}
              </div>
            )}
          </div>

          {pasteUndoRaw !== null && (
            <div
              role="status"
              data-testid="lyrics-paste-converted-banner"
              className="flex items-center justify-between gap-2 rounded-lg border border-accent-border bg-accent-soft px-3 py-1.5 text-xs text-ink-primary"
            >
              <span>Converted pasted 2-line chords into ChordPro.</span>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  data-testid="lyrics-paste-undo-btn"
                  onClick={() => {
                    handleChange(pasteUndoRaw);
                    setPasteUndoRaw(null);
                  }}
                  className="inline-flex min-h-[44px] items-center gap-1 rounded-md bg-surface-1 px-2.5 py-0.5 text-xs font-semibold text-accent ring-1 ring-accent-border hover:bg-surface-2 md:min-h-[28px] md:px-2 md:text-[11px]"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>Keep raw</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPasteUndoRaw(null)}
                  aria-label="Dismiss paste notice"
                  className="inline-flex h-11 w-11 items-center justify-center rounded-md text-ink-secondary hover:text-ink-primary md:h-7 md:w-7"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          <textarea
            ref={textareaRef}
            data-testid="lyrics-textarea"
            value={draft}
            onChange={(e) => handleChange(e.target.value)}
            onBlur={flush}
            onKeyDown={handleTextareaKeyDown}
            onPaste={handlePaste}
            rows={8}
            placeholder="Write ChordPro lyrics like [Dm]Streetlights [Bb]humming… or paste 2-line chords above lyrics (Cmd/Ctrl+B bold, Cmd/Ctrl+I italic, Cmd/Ctrl+Enter view)"
            aria-label="Lyrics ChordPro editor"
            className="min-h-[180px] w-full resize-y rounded-lg border border-border-subtle bg-canvas p-3 font-mono text-sm leading-relaxed text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30 max-md:text-base"
          />
        </div>
      ) : draft.trim().length === 0 ? (
        readOnly ? (
          <div className="w-full rounded-lg border border-border-subtle bg-inset px-4 py-4 text-center text-xs text-ink-muted">
            No lyrics added yet.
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
            Empty lyrics. Click to write lyrics or paste a chord sheet.
          </button>
        )
      ) : (
        <div
          ref={readContainerRef}
          data-testid="lyrics-chordpro-view"
          onDoubleClick={() => {
            if (readOnly) return;
            setIsEditing(true);
            window.requestAnimationFrame(() => textareaRef.current?.focus());
          }}
          onScroll={(e) =>
            onReaderStateChangeRef.current?.({ scrollTop: e.currentTarget.scrollTop })
          }
          title={readOnly ? undefined : 'Double-click to edit'}
          className={`${readOnly ? '' : 'cursor-text '}space-y-1.5 rounded-lg p-1 ${scaleClasses.lyric} text-ink-primary`}
        >
          {parsedLines.map((line, lineIdx) => {
            if (line.kind === 'blank') {
              return <div key={lineIdx} className="h-2.5" aria-hidden="true" />;
            }

            if (line.kind === 'heading') {
              return (
                <h4
                  key={lineIdx}
                  className="pt-2 text-xs font-semibold uppercase tracking-wider text-accent first:pt-0"
                >
                  {line.text}
                </h4>
              );
            }

            if (line.kind === 'chords-only') {
              if (!showChords) return null;
              return (
                <div key={lineIdx} className="flex flex-wrap items-center gap-2 py-0.5">
                  {line.chords.map((c, idx) => {
                    const label = c.chord
                      ? (() => {
                          const shifted = transposeParsedChord(
                            c.chord,
                            chordShift,
                            shapePreferFlats,
                          );
                          return formatChordSymbol(
                            shifted.root,
                            shifted.suffix,
                            shifted.bass,
                            chordNotation,
                          );
                        })()
                      : c.rawLabel ?? '';
                    return (
                      <span
                        key={idx}
                        className={`font-semibold text-accent ${scaleClasses.chord}`}
                      >
                        {label}
                      </span>
                    );
                  })}
                </div>
              );
            }

            // Lyric line
            if (!showChords || !line.hasChords) {
              return (
                <p key={lineIdx} className="whitespace-pre-wrap break-words">
                  {line.runs.map((run, rIdx) => (
                    <span key={rIdx}>{renderSegments(run.segments)}</span>
                  ))}
                </p>
              );
            }

            return (
              <div
                key={lineIdx}
                className="flex flex-wrap items-end gap-y-1 pt-0.5 leading-snug"
              >
                {line.runs.map((run, rIdx) => {
                  const chordLabel = run.chord
                    ? (() => {
                        const shifted = transposeParsedChord(
                          run.chord,
                          chordShift,
                          shapePreferFlats,
                        );
                        return formatChordSymbol(
                          shifted.root,
                          shifted.suffix,
                          shifted.bass,
                          chordNotation,
                        );
                      })()
                    : run.rawChordLabel ?? '';

                  return (
                    <span key={rIdx} className="inline-flex flex-col items-start">
                      <span
                        aria-hidden={!chordLabel || undefined}
                        className={`min-h-[1.15em] pr-1.5 font-semibold leading-none text-accent select-none ${scaleClasses.chord}`}
                      >
                        {chordLabel || '\u00A0'}
                      </span>
                      <span className="whitespace-pre-wrap">
                        {run.segments.length > 0 ? renderSegments(run.segments) : '\u00A0'}
                      </span>
                    </span>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
