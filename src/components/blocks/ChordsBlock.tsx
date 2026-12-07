import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Copy,
  CornerDownLeft,
  Delete,
  Minus,
  Plus,
  Trash2,
} from 'lucide-react';
import type {
  CanonicalPitch,
  ChordItem,
  ChordSection,
  ChordsBlock as ChordsBlockType,
  Song,
} from '../../db/schema';
import { updateChordsBlockSections } from '../../db/mutations';
import { useMusicPrefs } from '../../context/MusicPrefsContext';
import { useSongTranspose } from '../../context/SongTransposeContext';
import { useHorizontalScrollMask } from '../../hooks/useHorizontalScrollMask';
import {
  CHORD_SUFFIX_PRESETS,
  DEFAULT_PAD_ROOTS,
  FLAT_PAD_ROOTS,
  SHARP_PAD_ROOTS,
  formatChordSymbol,
  formatPitchForNotation,
  parseChordSymbol,
  transposeChordItem,
  type ChordNotation,
} from '../../music/pitch';
import type { BlockReaderState } from '../../types/readerState';
import { formatUserError } from '../../utils/errors';
import { TEXT_SCALE_CLASSES } from '../../utils/musicPreferences';

const DEBOUNCE_MS = 250;

const SECTION_LABEL_PRESETS = [
  'Intro',
  'Verse',
  'Pre-Chorus',
  'Chorus',
  'Bridge',
  'Solo',
  'Outro',
] as const;

interface ChordsBlockProps {
  song: Song;
  block: ChordsBlockType;
  defaultEdit?: boolean;
  readOnly?: boolean;
  headerSlotEl?: HTMLElement | null;
  initialReaderState?: BlockReaderState;
  onReaderStateChange?: (patch: Partial<BlockReaderState>) => void;
}

function createEmptySection(label = 'Verse'): ChordSection {
  return {
    id: crypto.randomUUID(),
    label,
    items: [],
  };
}

function splitSectionIntoRows(items: ChordItem[]): ChordItem[][] {
  const rows: ChordItem[][] = [[]];
  for (const item of items) {
    if (item.kind === 'break') {
      rows.push([]);
    } else {
      rows[rows.length - 1].push(item);
    }
  }
  return rows;
}

function parseQuickTypeTokens(raw: string, notation: ChordNotation): ChordItem[] {
  const tokens = raw.trim().split(/\s+/).filter(Boolean);
  const items: ChordItem[] = [];

  for (const token of tokens) {
    if (token === '|' || token === '||') {
      items.push({ kind: 'bar', id: crypto.randomUUID() });
      continue;
    }
    if (token === '%') {
      items.push({ kind: 'repeat', id: crypto.randomUUID() });
      continue;
    }
    if (/^(?:n\.?c\.?|nc)$/i.test(token)) {
      items.push({ kind: 'nc', id: crypto.randomUUID() });
      continue;
    }
    if (token === '/' || token === '\\n') {
      items.push({ kind: 'break', id: crypto.randomUUID() });
      continue;
    }

    const parsed = parseChordSymbol(token, notation, { allowLowercaseRoot: true });
    if (parsed) {
      const chord: Extract<ChordItem, { kind: 'chord' }> = {
        kind: 'chord',
        id: crypto.randomUUID(),
        root: parsed.root,
        suffix: parsed.suffix,
      };
      if (parsed.bass) chord.bass = parsed.bass;
      items.push(chord);
    }
  }

  return items;
}

export function ChordsBlock({
  song,
  block,
  defaultEdit = false,
  readOnly = false,
  headerSlotEl,
  initialReaderState,
  onReaderStateChange,
}: ChordsBlockProps) {
  const { chordNotation, textScale } = useMusicPrefs();
  const { chordShift, hasActiveShift, shapePreferFlats, registerFlushBeforeBake } =
    useSongTranspose();

  const [sections, setSections] = useState<ChordSection[]>(() =>
    block.sections.length > 0 ? block.sections : [createEmptySection('Verse')],
  );
  const [isEditing, setIsEditing] = useState<boolean>(
    !readOnly &&
      (defaultEdit ||
        block.sections.length === 0 ||
        block.sections.every((s) => s.items.length === 0)),
  );
  const [activeSectionId, setActiveSectionId] = useState<string>(
    () => (block.sections[0]?.id ?? ''),
  );
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [padSpelling, setPadSpelling] = useState<'default' | 'sharp' | 'flat'>('default');
  const [bassPickerOpen, setBassPickerOpen] = useState(false);
  const [quickType, setQuickType] = useState('');
  const [quickTypeError, setQuickTypeError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<'idle' | 'pending' | 'saved' | 'error'>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);

  const sectionInputRef = useRef<HTMLInputElement>(null);
  const readContainerRef = useRef<HTMLDivElement>(null);
  const suffixStripRef = useRef<HTMLDivElement>(null);
  const { maskStyle: suffixStripMaskStyle, handleScroll: handleSuffixStripScroll } =
    useHorizontalScrollMask(suffixStripRef, isEditing ? activeSectionId : '');

  const songIdRef = useRef(song.id);
  const blockIdRef = useRef(block.id);
  const sectionsRef = useRef(sections);
  const lastSavedJsonRef = useRef(JSON.stringify(block.sections));
  const dirtyRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const onReaderStateChangeRef = useRef(onReaderStateChange);
  onReaderStateChangeRef.current = onReaderStateChange;

  const flush = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (!dirtyRef.current) return;

    const currentSections = sectionsRef.current;
    const serialized = JSON.stringify(currentSections);
    if (serialized === lastSavedJsonRef.current) {
      dirtyRef.current = false;
      return;
    }

    dirtyRef.current = false;
    lastSavedJsonRef.current = serialized;
    setSaveError(null);
    setSaveState('saved');

    void updateChordsBlockSections(
      songIdRef.current,
      blockIdRef.current,
      currentSections,
    ).catch((err) => {
      dirtyRef.current = true;
      lastSavedJsonRef.current = '';
      setSaveState('error');
      setSaveError(formatUserError(err, 'Failed to save chord chart.'));
    });
  }, []);

  // Register flush hook so atomic Bake Transpose captures any pending edits
  useEffect(() => registerFlushBeforeBake(flush), [registerFlushBeforeBake, flush]);

  // Flush & exit edit mode immediately on entering Stage Mode readOnly lockout
  useEffect(() => {
    if (!readOnly) return;
    flush();
    setBassPickerOpen(false);
    setSelectedItemId(null);
    setIsEditing(false);
  }, [readOnly, flush]);

  // Sync external DB updates (e.g. Bake Transpose, Undo, Sync pull)
  useEffect(() => {
    const switched = songIdRef.current !== song.id || blockIdRef.current !== block.id;
    const incomingJson = JSON.stringify(block.sections);

    if (switched) {
      flush();
      songIdRef.current = song.id;
      blockIdRef.current = block.id;
      const next = block.sections.length > 0 ? block.sections : [createEmptySection('Verse')];
      sectionsRef.current = next;
      lastSavedJsonRef.current = incomingJson;
      dirtyRef.current = false;
      setSections(next);
      setActiveSectionId(next[0]?.id ?? '');
      setSelectedItemId(null);
      setSaveState('idle');
      setSaveError(null);
    } else if (!dirtyRef.current && incomingJson !== lastSavedJsonRef.current) {
      const next = block.sections.length > 0 ? block.sections : [createEmptySection('Verse')];
      sectionsRef.current = next;
      lastSavedJsonRef.current = incomingJson;
      setSections(next);
    }
  }, [song.id, block.id, block.sections, flush]);

  // Unload & unmount flush
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    const onPageHide = () => flush();
    const onBeforeUnload = () => flush();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onBeforeUnload);
      flush();
    };
  }, [flush]);

  // Ensure activeSectionId stays valid
  const activeSection = useMemo(() => {
    return sections.find((s) => s.id === activeSectionId) ?? sections[0];
  }, [sections, activeSectionId]);

  useEffect(() => {
    if (activeSection && activeSection.id !== activeSectionId) {
      setActiveSectionId(activeSection.id);
    }
  }, [activeSection, activeSectionId]);

  // Auto-focus section label input on newly inserted ChordsBlock
  useEffect(() => {
    if (defaultEdit && isEditing) {
      const raf = window.requestAnimationFrame(() => sectionInputRef.current?.focus());
      return () => window.cancelAnimationFrame(raf);
    }
  }, [defaultEdit, isEditing]);

  // Restore saved scrollTop across Inline <-> Pop-Out
  useEffect(() => {
    const saved = initialReaderState?.scrollTop;
    if (!isEditing && typeof saved === 'number' && saved > 0 && readContainerRef.current) {
      readContainerRef.current.scrollTop = saved;
    }
  }, [isEditing, initialReaderState?.scrollTop]);

  const scheduleUpdate = useCallback(
    (updater: (prev: ChordSection[]) => ChordSection[]) => {
      const next = updater(sectionsRef.current);
      sectionsRef.current = next;
      setSections(next);
      dirtyRef.current = true;
      setSaveState('pending');
      setSaveError(null);

      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
      timerRef.current = window.setTimeout(() => {
        flush();
      }, DEBOUNCE_MS);
    },
    [flush],
  );

  const padRoots: readonly CanonicalPitch[] =
    padSpelling === 'sharp'
      ? SHARP_PAD_ROOTS
      : padSpelling === 'flat'
        ? FLAT_PAD_ROOTS
        : DEFAULT_PAD_ROOTS;

  const updateActiveSection = useCallback(
    (updater: (section: ChordSection) => ChordSection) => {
      const targetId = activeSection?.id;
      if (!targetId) return;
      scheduleUpdate((prev) =>
        prev.map((sec) => (sec.id === targetId ? updater(sec) : sec)),
      );
    },
    [activeSection?.id, scheduleUpdate],
  );

  const appendItemsToActiveSection = useCallback(
    (newItems: ChordItem[]) => {
      if (newItems.length === 0) return;
      const lastNew = newItems[newItems.length - 1];
      updateActiveSection((sec) => {
        if (!selectedItemId) {
          return { ...sec, items: [...sec.items, ...newItems] };
        }
        const idx = sec.items.findIndex((i) => i.id === selectedItemId);
        if (idx === -1) {
          return { ...sec, items: [...sec.items, ...newItems] };
        }
        const nextItems = sec.items.slice();
        nextItems.splice(idx + 1, 0, ...newItems);
        return { ...sec, items: nextItems };
      });
      setSelectedItemId(lastNew.id);
    },
    [selectedItemId, updateActiveSection],
  );

  const handleTapRoot = (root: CanonicalPitch) => {
    const newItem: Extract<ChordItem, { kind: 'chord' }> = {
      kind: 'chord',
      id: crypto.randomUUID(),
      root,
      suffix: '',
    };
    appendItemsToActiveSection([newItem]);
  };

  const getTargetChordItem = (): Extract<ChordItem, { kind: 'chord' }> | null => {
    if (!activeSection || activeSection.items.length === 0) return null;
    if (selectedItemId) {
      const found = activeSection.items.find((i) => i.id === selectedItemId);
      if (found && found.kind === 'chord') return found;
    }
    for (let i = activeSection.items.length - 1; i >= 0; i -= 1) {
      const candidate = activeSection.items[i];
      if (candidate.kind === 'chord') return candidate;
    }
    return null;
  };

  const targetChordItem = getTargetChordItem();

  const handleTapSuffix = (suffix: string) => {
    if (!targetChordItem) return;
    const targetId = targetChordItem.id;
    updateActiveSection((sec) => ({
      ...sec,
      items: sec.items.map((item) =>
        item.id === targetId && item.kind === 'chord' ? { ...item, suffix } : item,
      ),
    }));
    setSelectedItemId(targetId);
  };

  const handleTapBass = (bass: CanonicalPitch | undefined) => {
    if (!targetChordItem) return;
    const targetId = targetChordItem.id;
    updateActiveSection((sec) => ({
      ...sec,
      items: sec.items.map((item) => {
        if (item.id !== targetId || item.kind !== 'chord') return item;
        if (!bass) {
          return { kind: 'chord', id: item.id, root: item.root, suffix: item.suffix };
        }
        return { ...item, bass };
      }),
    }));
    setSelectedItemId(targetId);
    setBassPickerOpen(false);
  };

  const handleTapToken = (kind: 'bar' | 'repeat' | 'nc' | 'break') => {
    appendItemsToActiveSection([{ kind, id: crypto.randomUUID() }]);
  };

  const handleBackspace = () => {
    if (!activeSection || activeSection.items.length === 0) return;
    updateActiveSection((sec) => {
      if (selectedItemId) {
        const idx = sec.items.findIndex((i) => i.id === selectedItemId);
        if (idx !== -1) {
          const next = sec.items.slice();
          next.splice(idx, 1);
          const nextSel = next[idx - 1]?.id ?? next[idx]?.id ?? null;
          setSelectedItemId(nextSel);
          return { ...sec, items: next };
        }
      }
      const next = sec.items.slice(0, -1);
      setSelectedItemId(next[next.length - 1]?.id ?? null);
      return { ...sec, items: next };
    });
  };

  const handleAddSection = () => {
    const nextLabel =
      SECTION_LABEL_PRESETS[sections.length % SECTION_LABEL_PRESETS.length] ?? 'Section';
    const created = createEmptySection(nextLabel);
    scheduleUpdate((prev) => [...prev, created]);
    setActiveSectionId(created.id);
    setSelectedItemId(null);
  };

  const handleDuplicateSection = () => {
    if (!activeSection) return;
    const duplicated: ChordSection = {
      id: crypto.randomUUID(),
      label: activeSection.label ? `${activeSection.label} (Copy)` : 'Section',
      ...(activeSection.repeat ? { repeat: activeSection.repeat } : {}),
      items: activeSection.items.map((item) => ({
        ...item,
        id: crypto.randomUUID(),
      })),
    };
    scheduleUpdate((prev) => {
      const idx = prev.findIndex((s) => s.id === activeSection.id);
      const next = prev.slice();
      next.splice(idx + 1, 0, duplicated);
      return next;
    });
    setActiveSectionId(duplicated.id);
    setSelectedItemId(null);
  };

  const handleDeleteSection = (sectionId: string) => {
    if (sections.length <= 1) {
      scheduleUpdate(() => [createEmptySection('Verse')]);
      setSelectedItemId(null);
      return;
    }
    const idx = sections.findIndex((s) => s.id === sectionId);
    const remaining = sections.filter((s) => s.id !== sectionId);
    scheduleUpdate(() => remaining);
    const fallback = remaining[Math.max(0, idx - 1)] ?? remaining[0];
    setActiveSectionId(fallback?.id ?? '');
    setSelectedItemId(null);
  };

  const handleRepeatStep = (delta: number) => {
    if (!activeSection) return;
    const current = activeSection.repeat ?? 1;
    const next = Math.max(1, Math.min(16, current + delta));
    updateActiveSection((sec) => {
      if (next <= 1) {
        const copy: ChordSection = { id: sec.id, label: sec.label, items: sec.items };
        return copy;
      }
      return { ...sec, repeat: next };
    });
  };

  const handleQuickTypeCommit = () => {
    setQuickTypeError(null);
    if (!quickType.trim()) return;
    const parsed = parseQuickTypeTokens(quickType, chordNotation);
    if (parsed.length === 0) {
      setQuickTypeError('No valid chords recognized. Example: Dm7 | Bbmaj7 | Gm7 | A7');
      return;
    }
    appendItemsToActiveSection(parsed);
    setQuickType('');
  };

  const handleQuickTypeKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleQuickTypeCommit();
    }
  };

  const scaleClasses = TEXT_SCALE_CLASSES[textScale];
  const hasAnyItems = sections.some((s) => s.items.length > 0);

  const toggleMode = () => {
    if (isEditing) {
      flush();
      setIsEditing(false);
    } else {
      setIsEditing(true);
    }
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

      {!readOnly && (
        <button
          type="button"
          data-testid={`chords-toggle-edit-${block.id}`}
          onClick={toggleMode}
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md bg-surface-2 px-2.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover md:min-h-[28px] md:min-w-0 md:px-2"
        >
          <span>{isEditing ? 'View' : 'Edit'}</span>
        </button>
      )}
    </div>
  );

  const renderReadItem = (item: ChordItem) => {
    if (item.kind === 'bar') {
      return (
        <span
          aria-hidden="true"
          className="px-1 font-mono text-sm font-normal text-ink-muted select-none"
        >
          |
        </span>
      );
    }
    if (item.kind === 'repeat') {
      return (
        <span className={`font-mono font-medium text-ink-secondary ${scaleClasses.chip}`}>
          %
        </span>
      );
    }
    if (item.kind === 'nc') {
      return (
        <span className="text-xs font-semibold uppercase tracking-wide text-ink-secondary">
          N.C.
        </span>
      );
    }
    if (item.kind === 'break') {
      return null;
    }

    const shifted = transposeChordItem(item, chordShift, shapePreferFlats);
    const symbol =
      shifted.kind === 'chord'
        ? formatChordSymbol(shifted.root, shifted.suffix, shifted.bass, chordNotation)
        : '';

    return (
      <span className={`font-semibold tracking-tight text-ink-primary ${scaleClasses.chip}`}>
        {symbol}
      </span>
    );
  };

  const renderItemChip = (item: ChordItem, applyShift: boolean) => {
    if (item.kind === 'bar') {
      return (
        <span className="px-1 font-mono text-base font-normal text-ink-muted select-none">
          |
        </span>
      );
    }
    if (item.kind === 'repeat') {
      return (
        <span className="rounded-md bg-surface-2 px-2 py-1 font-mono text-xs font-semibold text-ink-secondary ring-1 ring-border-subtle">
          %
        </span>
      );
    }
    if (item.kind === 'nc') {
      return (
        <span className="rounded-md bg-surface-2 px-2 py-1 text-xs font-semibold uppercase tracking-wide text-ink-secondary ring-1 ring-border-subtle">
          N.C.
        </span>
      );
    }
    if (item.kind === 'break') {
      return (
        <span className="rounded-md bg-surface-2 px-1.5 py-0.5 text-[11px] font-medium text-ink-muted">
          ↵
        </span>
      );
    }

    const shifted = applyShift
      ? transposeChordItem(item, chordShift, shapePreferFlats)
      : item;
    const symbol =
      shifted.kind === 'chord'
        ? formatChordSymbol(shifted.root, shifted.suffix, shifted.bass, chordNotation)
        : '';

    return (
      <span
        className={`inline-flex items-center rounded-lg border border-border-subtle bg-surface-1 px-2.5 py-1 font-semibold text-ink-primary shadow-2xs ${scaleClasses.chip}`}
      >
        {symbol}
      </span>
    );
  };

  return (
    <div className="min-w-0" data-testid={`chords-block-${block.id}`}>
      {headerSlotEl ? createPortal(headerControls, headerSlotEl) : null}

      {!isEditing ? (
        !hasAnyItems ? (
          readOnly ? (
            <div className="w-full rounded-lg border border-border-subtle bg-inset px-4 py-4 text-center text-xs text-ink-muted">
              No chords added yet.
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setIsEditing(true)}
              className="w-full rounded-lg border border-dashed border-border-strong bg-inset px-4 py-6 text-center text-xs text-ink-secondary transition-colors hover:border-accent hover:text-ink-primary"
            >
              Empty chord chart. Click to add chords.
            </button>
          )
        ) : (
          <div
            ref={readContainerRef}
            onDoubleClick={() => {
              if (readOnly) return;
              setIsEditing(true);
            }}
            onScroll={(e) =>
              onReaderStateChangeRef.current?.({ scrollTop: e.currentTarget.scrollTop })
            }
            title={readOnly ? undefined : 'Double-click to edit chord chart'}
            className={`${readOnly ? '' : 'cursor-text '}divide-y divide-border-subtle`}
          >
            {sections.map((section) => {
              const rows = splitSectionIntoRows(section.items);
              return (
                <div
                  key={section.id}
                  data-testid={`chord-section-view-${section.id}`}
                  className="space-y-1.5 py-2.5 first:pt-0.5 last:pb-0.5"
                >
                  <div className="flex items-baseline gap-2">
                    <h4 className="text-xs font-semibold text-accent">
                      {section.label || 'Section'}
                    </h4>
                    {section.repeat && section.repeat > 1 && (
                      <span className="text-xs font-medium text-ink-secondary tabular-nums">
                        ×{section.repeat}
                      </span>
                    )}
                  </div>

                  {section.items.length === 0 ? (
                    <p className="text-xs italic text-ink-muted">No chords in this section yet.</p>
                  ) : (
                    <div className="space-y-1.5">
                      {rows.map((row, rowIdx) => (
                        <div
                          key={`${section.id}-row-${rowIdx}`}
                          className="flex flex-wrap items-baseline gap-x-2 gap-y-1"
                        >
                          {row.map((item) => (
                            <span key={item.id}>{renderReadItem(item)}</span>
                          ))}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )
      ) : (
        <div className="space-y-3" data-testid="chords-builder-editor">
          {/* Section Tabs */}
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {sections.map((sec) => {
              const active = sec.id === activeSection?.id;
              return (
                <button
                  key={sec.id}
                  type="button"
                  onClick={() => {
                    setActiveSectionId(sec.id);
                    setSelectedItemId(null);
                  }}
                  className={`inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-medium transition-colors md:min-h-[32px] ${
                    active
                      ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                      : 'bg-surface-2 text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-hover hover:text-ink-primary'
                  }`}
                >
                  <span className="max-w-[120px] truncate">{sec.label || 'Section'}</span>
                  {sec.repeat && sec.repeat > 1 && (
                    <span className="text-[11px] opacity-85 tabular-nums">×{sec.repeat}</span>
                  )}
                </button>
              );
            })}

            <button
              type="button"
              data-testid="chords-add-section-btn"
              onClick={handleAddSection}
              className="inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-lg border border-dashed border-border-strong bg-canvas px-3 py-1 text-xs font-medium text-ink-secondary transition-colors hover:border-accent hover:text-accent md:min-h-[32px]"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Section</span>
            </button>
          </div>

          {activeSection && (
            <div className="divide-y divide-border-subtle/60 overflow-hidden rounded-lg border border-border-subtle/70 bg-canvas/70">
              {/* Active Section Header Controls */}
              <div className="space-y-2 p-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    ref={sectionInputRef}
                    type="text"
                    value={activeSection.label}
                    onChange={(e) =>
                      updateActiveSection((sec) => ({ ...sec, label: e.target.value }))
                    }
                    onBlur={flush}
                    placeholder="Section name (e.g. Verse)"
                    aria-label="Section label"
                    data-testid="chords-section-label-input"
                    className="min-w-[140px] flex-1 rounded-md border border-border-subtle bg-surface-1 px-2.5 py-1.5 text-sm font-medium text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base"
                  />

                  {/* Repeat Multiplier (1–16) */}
                  <div
                    role="group"
                    aria-label="Section repeat multiplier"
                    className="inline-flex items-center rounded-md border border-border-subtle bg-surface-1"
                  >
                    <button
                      type="button"
                      data-testid="chords-repeat-dec"
                      disabled={(activeSection.repeat ?? 1) <= 1}
                      onClick={() => handleRepeatStep(-1)}
                      aria-label="Decrease section repeat"
                      className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center text-ink-secondary hover:bg-surface-2 hover:text-ink-primary disabled:opacity-35 md:min-h-[32px] md:min-w-[30px]"
                    >
                      <Minus className="h-3.5 w-3.5" />
                    </button>
                    <span
                      data-testid="chords-repeat-value"
                      className="border-x border-border-subtle px-2 text-xs font-semibold text-ink-primary tabular-nums"
                    >
                      ×{activeSection.repeat ?? 1}
                    </span>
                    <button
                      type="button"
                      data-testid="chords-repeat-inc"
                      disabled={(activeSection.repeat ?? 1) >= 16}
                      onClick={() => handleRepeatStep(1)}
                      aria-label="Increase section repeat"
                      className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center text-ink-secondary hover:bg-surface-2 hover:text-ink-primary disabled:opacity-35 md:min-h-[32px] md:min-w-[30px]"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {/* Duplicate Section */}
                  <button
                    type="button"
                    data-testid="chords-duplicate-section-btn"
                    onClick={handleDuplicateSection}
                    title="Duplicate section"
                    aria-label="Duplicate section"
                    className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-md border border-border-subtle bg-surface-2 px-2.5 text-xs font-medium text-ink-primary hover:bg-surface-hover md:min-h-[32px] md:min-w-0"
                  >
                    <Copy className="h-3.5 w-3.5 text-accent" />
                    <span className="hidden sm:inline">Duplicate</span>
                  </button>

                  {/* Delete Section */}
                  <button
                    type="button"
                    data-testid="chords-delete-section-btn"
                    onClick={() => handleDeleteSection(activeSection.id)}
                    title="Remove section"
                    aria-label="Remove section"
                    className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md border border-border-subtle bg-surface-2 text-ink-secondary hover:bg-danger-soft hover:text-danger md:min-h-[32px] md:min-w-[32px]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>

                {/* Quick Part Presets */}
                <div className="flex items-center gap-1 overflow-x-auto pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                  {SECTION_LABEL_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() =>
                        updateActiveSection((sec) => ({ ...sec, label: preset }))
                      }
                      className="inline-flex min-h-[44px] min-w-[44px] shrink-0 select-none items-center justify-center rounded-md bg-surface-2 px-2.5 py-0.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary md:min-h-[28px] md:min-w-0 md:px-2 md:text-[11px]"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>

              {/* Interactive Progression Strip */}
              <div
                data-testid="chords-progression-strip"
                className="min-h-[60px] bg-inset/80 p-2.5"
              >
                {hasActiveShift && (
                  <p
                    data-testid="chords-editing-original-key-hint"
                    className="mb-1.5 text-[11px] text-ink-secondary"
                  >
                    Editing original key · transpose/capo preview applies in View mode
                  </p>
                )}

                {activeSection.items.length === 0 ? (
                  <p className="py-2 text-center text-xs text-ink-muted">
                    Tap roots on the 2×6 pad below to build chords (no keyboard needed).
                  </p>
                ) : (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {activeSection.items.map((item) => {
                      const isSelected = item.id === selectedItemId;
                      const isImplicitTarget =
                        !selectedItemId && targetChordItem?.id === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          data-target-chord={
                            isSelected || isImplicitTarget ? 'true' : undefined
                          }
                          onClick={() =>
                            setSelectedItemId((prev) => (prev === item.id ? null : item.id))
                          }
                          className={`inline-flex min-h-[44px] items-center rounded-lg px-1 transition-all md:min-h-[34px] ${
                            isSelected
                              ? 'ring-2 ring-accent bg-accent-soft/50'
                              : isImplicitTarget
                                ? 'ring-1 ring-accent-border bg-accent-soft/20'
                                : 'hover:bg-surface-2/60'
                          }`}
                        >
                          {renderItemChip(item, false)}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 2x6 Chromatic Root Pad */}
              <div className="space-y-2 p-2 sm:p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-secondary">
                    Chromatic Root Pad ({chordNotation === 'euro' ? 'H / B' : 'B / Bb'})
                  </span>
                  <div className="inline-flex rounded-lg border border-border-subtle bg-surface-1 p-0.5 text-[11px]">
                    {(['default', 'sharp', 'flat'] as const).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setPadSpelling(mode)}
                        className={`inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md px-2 text-xs font-medium transition-colors md:min-h-[28px] md:min-w-[30px] md:text-[11px] ${
                          padSpelling === mode
                            ? 'bg-surface-2 text-ink-primary ring-1 ring-border-strong'
                            : 'text-ink-secondary hover:text-ink-primary'
                        }`}
                      >
                        {mode === 'default' ? 'Std' : mode === 'sharp' ? '#' : 'b'}
                      </button>
                    ))}
                  </div>
                </div>

                <div
                  data-testid="chords-root-pad"
                  className="grid grid-cols-6 gap-1 sm:gap-1.5"
                >
                  {padRoots.map((root) => {
                    const label = formatPitchForNotation(root, chordNotation);
                    const isActiveRoot = targetChordItem?.root === root;
                    return (
                      <button
                        key={root}
                        type="button"
                        data-testid={`chord-root-${root}`}
                        onClick={() => handleTapRoot(root)}
                        className={`flex min-h-[44px] w-full select-none items-center justify-center rounded-lg text-sm font-semibold transition-colors active:scale-95 md:min-h-[36px] ${
                          isActiveRoot
                            ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                            : 'bg-surface-2 text-ink-primary ring-1 ring-border-subtle hover:bg-surface-hover'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>

                {/* Horizontal-Scroll Suffix / Extension Strip */}
                <div
                  ref={suffixStripRef}
                  onScroll={handleSuffixStripScroll}
                  style={suffixStripMaskStyle}
                  data-testid="chords-suffix-strip"
                  className="flex items-center gap-1.5 overflow-x-auto pb-0.5 pt-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                >
                  {CHORD_SUFFIX_PRESETS.map(({ suffix, label }) => {
                    const active = targetChordItem?.suffix === suffix;
                    return (
                      <button
                        key={label}
                        type="button"
                        data-testid={`chord-suffix-${label}`}
                        disabled={!targetChordItem}
                        onClick={() => handleTapSuffix(suffix)}
                        className={`min-h-[44px] min-w-[44px] shrink-0 select-none rounded-lg px-2.5 text-xs font-semibold transition-colors disabled:opacity-35 md:min-h-[32px] md:min-w-[36px] ${
                          active
                            ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                            : 'bg-surface-1 text-ink-primary ring-1 ring-border-subtle hover:bg-surface-2'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>

                {/* Structural Tokens + Slash Bass Toggle */}
                <div className="flex flex-wrap items-center gap-1 border-t border-border-subtle/70 pt-2 sm:gap-1.5">
                  <button
                    type="button"
                    data-testid="chord-bass-toggle"
                    disabled={!targetChordItem}
                    onClick={() => setBassPickerOpen((v) => !v)}
                    className={`min-h-[44px] min-w-[44px] select-none rounded-lg px-2 text-xs font-semibold transition-colors disabled:opacity-35 sm:px-3 md:min-h-[32px] md:min-w-0 ${
                      bassPickerOpen || targetChordItem?.bass
                        ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                        : 'bg-surface-2 text-ink-primary ring-1 ring-border-subtle hover:bg-surface-hover'
                    }`}
                  >
                    {targetChordItem?.bass
                      ? `/${formatPitchForNotation(targetChordItem.bass, chordNotation)}`
                      : '/Bass'}
                  </button>

                  <button
                    type="button"
                    data-testid="chord-token-bar"
                    onClick={() => handleTapToken('bar')}
                    className="min-h-[44px] min-w-[44px] select-none rounded-lg bg-surface-2 px-2 font-mono text-sm font-semibold text-ink-primary ring-1 ring-border-subtle hover:bg-surface-hover sm:px-2.5 md:min-h-[32px] md:min-w-[36px]"
                  >
                    |
                  </button>

                  <button
                    type="button"
                    data-testid="chord-token-repeat"
                    onClick={() => handleTapToken('repeat')}
                    className="min-h-[44px] min-w-[44px] select-none rounded-lg bg-surface-2 px-2 font-mono text-xs font-semibold text-ink-primary ring-1 ring-border-subtle hover:bg-surface-hover sm:px-2.5 md:min-h-[32px] md:min-w-[36px]"
                  >
                    %
                  </button>

                  <button
                    type="button"
                    data-testid="chord-token-nc"
                    onClick={() => handleTapToken('nc')}
                    className="min-h-[44px] min-w-[44px] select-none rounded-lg bg-surface-2 px-2 text-xs font-semibold text-ink-primary ring-1 ring-border-subtle hover:bg-surface-hover sm:px-2.5 md:min-h-[32px] md:min-w-0"
                  >
                    N.C.
                  </button>

                  <button
                    type="button"
                    data-testid="chord-token-break"
                    onClick={() => handleTapToken('break')}
                    title="New line"
                    aria-label="Insert line break"
                    className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-lg bg-surface-2 px-2 text-xs font-medium text-ink-primary ring-1 ring-border-subtle hover:bg-surface-hover sm:px-2.5 md:min-h-[32px] md:min-w-[36px]"
                  >
                    <CornerDownLeft className="h-3.5 w-3.5" />
                  </button>

                  <button
                    type="button"
                    data-testid="chord-token-backspace"
                    disabled={activeSection.items.length === 0}
                    onClick={handleBackspace}
                    title="Delete selected or last item"
                    aria-label="Delete selected or last chord item"
                    className="ml-auto inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center gap-1 rounded-lg bg-surface-2 px-2 text-xs font-medium text-ink-secondary ring-1 ring-border-subtle hover:bg-danger-soft hover:text-danger disabled:opacity-35 sm:px-2.5 md:min-h-[32px] md:min-w-[36px]"
                  >
                    <Delete className="h-4 w-4" />
                  </button>
                </div>

                {/* Horizontal-Scroll Slash-Bass Strip */}
                {bassPickerOpen && targetChordItem && (
                  <div
                    data-testid="chords-bass-strip"
                    className="flex items-center gap-1.5 overflow-x-auto rounded-lg border border-accent-border/60 bg-surface-1 p-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                  >
                    <button
                      type="button"
                      onClick={() => handleTapBass(undefined)}
                      className="min-h-[44px] shrink-0 select-none rounded-md bg-surface-2 px-2.5 text-xs font-medium text-ink-secondary hover:text-ink-primary md:min-h-[30px]"
                    >
                      No bass
                    </button>
                    {padRoots.map((bass) => {
                      const label = formatPitchForNotation(bass, chordNotation);
                      const active = targetChordItem.bass === bass;
                      return (
                        <button
                          key={bass}
                          type="button"
                          data-testid={`chord-bass-${bass}`}
                          onClick={() => handleTapBass(bass)}
                          className={`min-h-[44px] min-w-[44px] shrink-0 select-none rounded-md px-2 text-xs font-semibold transition-colors md:min-h-[30px] md:min-w-[34px] ${
                            active
                              ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                              : 'bg-canvas text-ink-primary ring-1 ring-border-subtle hover:bg-surface-2'
                          }`}
                        >
                          /{label}
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Desktop Inline Quick-Type Input */}
                <div className="hidden items-center gap-2 border-t border-border-subtle/70 pt-2 md:flex">
                  <input
                    type="text"
                    value={quickType}
                    onChange={(e) => {
                      setQuickType(e.target.value);
                      if (quickTypeError) setQuickTypeError(null);
                    }}
                    onKeyDown={handleQuickTypeKeyDown}
                    placeholder={
                      chordNotation === 'euro'
                        ? 'Quick-type: Dm7 | B | Gm7 | H7  (Enter to append)'
                        : 'Quick-type: Dm7 | Bbmaj7 | Gm7 | A7  (Enter to append)'
                    }
                    aria-label="Quick-type chord progression"
                    data-testid="chords-quick-type-input"
                    className="min-w-0 flex-1 rounded-md border border-border-subtle bg-surface-1 px-2.5 py-1.5 font-mono text-xs text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                  <button
                    type="button"
                    data-testid="chords-quick-type-add"
                    onClick={handleQuickTypeCommit}
                    disabled={!quickType.trim()}
                    className="inline-flex h-8 shrink-0 items-center rounded-md bg-surface-2 px-3 text-xs font-medium text-ink-primary ring-1 ring-border-subtle hover:bg-surface-hover disabled:opacity-40"
                  >
                    Add
                  </button>
                </div>
                {quickTypeError && (
                  <p role="alert" className="text-[11px] text-danger">
                    {quickTypeError}
                  </p>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
