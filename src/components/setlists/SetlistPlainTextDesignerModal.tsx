import { useMemo, useState } from 'react';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  GripVertical,
  Share2,
  SlidersHorizontal,
} from 'lucide-react';
import type { Setlist, Song } from '../../db/schema';
import { useMusicPrefs } from '../../context/MusicPrefsContext';
import {
  copyTextToClipboard,
  formatSetlistPlainText,
  sharePlainText,
} from '../../sync/plainTextShare';
import { formatUserError } from '../../utils/errors';
import {
  DEFAULT_SETLIST_EXPORT_CONFIG,
  getEffectiveSetlistFieldOrder,
  readSetlistExportConfig,
  readSetlistExportOverrides,
  writeSetlistExportConfig,
  writeSetlistExportOverrides,
  type SetlistExportConfig,
  type SetlistExportFieldId,
  type SetlistItemFieldOverrides,
  type SongFieldKey,
} from '../../utils/setlistExportPrefs';
import { analyzeSetlist } from '../../utils/setlistIntelligence';
import { Modal } from '../ui/Modal';

interface SetlistPlainTextDesignerModalProps {
  setlist: Setlist;
  songMap: Map<string, Song>;
  onClose: () => void;
}

type SetlistBooleanToggleKey =
  | 'counts'
  | 'setDuration'
  | 'dashes'
  | 'wallClockTimes'
  | 'tuningSwitches'
  | 'deletedSongs';

const SETLIST_TOGGLES: Array<{ key: SetlistBooleanToggleKey; label: string }> = [
  { key: 'counts', label: 'Counts' },
  { key: 'setDuration', label: 'Set Duration' },
  { key: 'dashes', label: 'Dashes' },
  { key: 'wallClockTimes', label: 'Wall-clock times' },
  { key: 'tuningSwitches', label: 'Tuning Switches' },
  { key: 'deletedSongs', label: 'Deleted Songs' },
];

const SONG_FIELD_LABELS: Record<SetlistExportFieldId, string> = {
  artist: 'Artist',
  length: 'Duration',
  key: 'Key',
  tuning: 'Tuning',
  capo: 'Capo',
  bpm: 'BPM',
  timeSignature: 'Time Sig',
  startingNote: 'Start Note',
  endingNote: 'End Note',
  instrument: 'Instrument',
  notes: 'Note',
};

interface SortableExportFieldRowProps {
  fieldId: SetlistExportFieldId;
  label: string;
  active: boolean;
  onToggle: (fieldId: SetlistExportFieldId) => void;
}

function SortableExportFieldRow({
  fieldId,
  label,
  active,
  onToggle,
}: SortableExportFieldRowProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: fieldId });

  const rowStyle = {
    transform: CSS.Translate.toString(transform),
    transition,
  };

  return (
    <div
      ref={setNodeRef}
      style={rowStyle}
      data-testid={`designer-field-row-${fieldId}`}
      className={`flex min-h-[44px] items-center gap-1 bg-canvas px-1.5 py-0.5 transition-colors md:min-h-[34px] ${
        isDragging ? 'opacity-35 bg-surface-2' : 'hover:bg-surface-2/50'
      }`}
    >
      <button
        type="button"
        {...attributes}
        {...listeners}
        data-testid={`designer-field-handle-${fieldId}`}
        aria-label={`Drag to reorder ${label}`}
        title={`Drag to reorder ${label}`}
        style={{
          touchAction: 'none',
          userSelect: 'none',
          WebkitUserSelect: 'none',
        }}
        className="grip-handle flex h-11 w-11 shrink-0 cursor-grab items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink-primary active:cursor-grabbing active:text-accent md:h-8 md:w-8"
      >
        <GripVertical className="h-4 w-4" />
      </button>

      <button
        type="button"
        data-testid={`designer-toggle-${fieldId}`}
        aria-pressed={active}
        onClick={() => onToggle(fieldId)}
        className="flex min-h-[44px] min-w-0 flex-1 select-none items-center justify-between gap-2 rounded-md px-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent md:min-h-[32px]"
      >
        <span
          className={`truncate text-xs ${
            active ? 'font-semibold text-ink-primary' : 'font-normal text-ink-secondary'
          }`}
        >
          {label}
        </span>

        <span
          aria-hidden="true"
          className={`inline-flex h-5 w-9 shrink-0 items-center rounded-full border p-0.5 transition-colors ${
            active
              ? 'justify-end border-border-strong bg-ink-primary'
              : 'justify-start border-border-subtle bg-surface-2'
          }`}
        >
          <span
            className={`h-3.5 w-3.5 rounded-full ${
              active ? 'bg-canvas' : 'bg-ink-muted'
            }`}
          />
        </span>
      </button>
    </div>
  );
}

/**
 * English-Only Plain-Text Setlist Designer Modal:
 * - Global toggle controls & drag-reorderable field order persisted to `whipleash:setlistExportConfig`
 * - Pinned Title row + single-column hairline-divided sortable fields (PointerSensor + KeyboardSensor)
 * - Per-song occurrence overrides persisted to `whipleash:setlistExportOverrides` (20-setlist cap)
 * - Pitch spelling respects `whipleash:chordNotation`
 * - Instant live preview + Copy / Web Share actions
 */
export function SetlistPlainTextDesignerModal({
  setlist,
  songMap,
  onClose,
}: SetlistPlainTextDesignerModalProps) {
  const { chordNotation } = useMusicPrefs();

  const [config, setConfig] = useState<SetlistExportConfig>(readSetlistExportConfig);
  const [overrides, setOverrides] = useState<Record<string, SetlistItemFieldOverrides>>(() =>
    readSetlistExportOverrides(setlist.id),
  );
  const [overridesOpen, setOverridesOpen] = useState(false);
  const [expandedItemId, setExpandedItemId] = useState<string | null>(null);
  const [activeDragField, setActiveDragField] = useState<SetlistExportFieldId | null>(null);
  const [copied, setCopied] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const effectiveFieldOrder = useMemo(
    () => getEffectiveSetlistFieldOrder(config),
    [config],
  );

  const analysis = useMemo(() => analyzeSetlist(setlist, songMap), [setlist, songMap]);

  const playableItems = useMemo(
    () =>
      analysis.items.filter(
        (entry): entry is typeof entry & { song: Song; songNumber: number } =>
          entry.item.type === 'song' && entry.status === 'playable' && Boolean(entry.song),
      ),
    [analysis.items],
  );

  const previewText = useMemo(
    () =>
      formatSetlistPlainText(setlist, songMap, {
        config,
        itemOverrides: overrides,
        notation: chordNotation,
      }),
    [setlist, songMap, config, overrides, chordNotation],
  );

  const totalOverrideCount = useMemo(
    () =>
      Object.values(overrides).reduce(
        (sum, fields) => sum + Object.keys(fields).length,
        0,
      ),
    [overrides],
  );

  const toggleSetlistOption = (key: SetlistBooleanToggleKey) => {
    setConfig((prev) => writeSetlistExportConfig({ ...prev, [key]: !prev[key] }));
  };

  const toggleSongField = (fieldId: SetlistExportFieldId) => {
    setConfig((prev) => writeSetlistExportConfig({ ...prev, [fieldId]: !prev[fieldId] }));
  };

  const handleResetDefaults = () => {
    setConfig(
      writeSetlistExportConfig({
        ...DEFAULT_SETLIST_EXPORT_CONFIG,
        fieldOrder: undefined,
      }),
    );
  };

  const handleFieldDragStart = (event: DragStartEvent) => {
    setActiveDragField(String(event.active.id) as SetlistExportFieldId);
  };

  const handleFieldDragCancel = () => {
    setActiveDragField(null);
  };

  const handleFieldDragEnd = (event: DragEndEvent) => {
    setActiveDragField(null);
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const oldIndex = effectiveFieldOrder.indexOf(String(active.id) as SetlistExportFieldId);
    const newIndex = effectiveFieldOrder.indexOf(String(over.id) as SetlistExportFieldId);
    if (oldIndex === -1 || newIndex === -1) return;

    const nextOrder = arrayMove(effectiveFieldOrder, oldIndex, newIndex);
    setConfig((prev) => writeSetlistExportConfig({ ...prev, fieldOrder: nextOrder }));
  };

  const handleToggleItemOverride = (itemId: string, field: SongFieldKey) => {
    setOverrides((prev) => {
      const itemMap = { ...(prev[itemId] ?? {}) };
      const globalVal = config[field];
      const currentVal = typeof itemMap[field] === 'boolean' ? itemMap[field] : globalVal;
      const nextVal = !currentVal;

      if (nextVal === globalVal) {
        delete itemMap[field];
      } else {
        itemMap[field] = nextVal;
      }

      const nextAll = { ...prev };
      if (Object.keys(itemMap).length === 0) {
        delete nextAll[itemId];
      } else {
        nextAll[itemId] = itemMap;
      }
      return writeSetlistExportOverrides(setlist.id, nextAll);
    });
  };

  const handleClearItemOverrides = (itemId: string) => {
    setOverrides((prev) => {
      const nextAll = { ...prev };
      delete nextAll[itemId];
      return writeSetlistExportOverrides(setlist.id, nextAll);
    });
  };

  const handleClearAllOverrides = () => {
    setOverrides(writeSetlistExportOverrides(setlist.id, {}));
  };

  const handleCopy = async () => {
    setActionError(null);
    try {
      await copyTextToClipboard(previewText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch (err) {
      setActionError(formatUserError(err, 'Could not copy setlist text to clipboard.'));
    }
  };

  const handleShare = async () => {
    setActionError(null);
    try {
      const result = await sharePlainText(setlist.name, previewText);
      if (result === 'clipboard') {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1800);
      }
    } catch (err) {
      setActionError(formatUserError(err, 'Could not share plain text.'));
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Plain-Text Setlist Designer"
      description={`${chordNotation === 'euro' ? 'H / B' : 'B / Bb'} chord spelling`}
      size="lg"
      mobileSheet
      modalId="setlist-plain-text-designer"
      testId="setlist-plain-text-designer-modal"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] rounded-md px-3 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary md:min-h-[32px]"
          >
            Done
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="designer-share-text-btn"
              onClick={() => void handleShare()}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md border border-border-subtle bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover md:min-h-[32px]"
            >
              <Share2 className="h-3.5 w-3.5" />
              <span>Share</span>
            </button>

            <button
              type="button"
              data-testid="designer-copy-text-btn"
              onClick={() => void handleCopy()}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-accent-bg px-4 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover md:min-h-[32px]"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  <span>Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  <span>Copy Plain Text</span>
                </>
              )}
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Compact Top Live Plain-Text Preview (immediately visible above the fold on 375x812) */}
        <section className="space-y-1.5">
          <div className="flex items-center justify-between text-xs text-ink-secondary">
            <span data-testid="designer-preview-heading" className="font-medium text-ink-secondary">
              Live preview
            </span>
            <span className="font-mono text-[11px] tabular-nums">
              {previewText.split('\n').length} lines · {previewText.length} chars
            </span>
          </div>
          <pre
            data-testid="designer-live-preview"
            className="max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border-subtle bg-inset p-3 font-mono text-xs leading-relaxed text-ink-primary sm:max-h-56"
          >
            {previewText}
          </pre>
        </section>

        {/* Setlist-Level Toggles + Reset defaults */}
        <section className="space-y-3">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <p
                data-testid="designer-setlist-heading"
                className="text-xs font-medium text-ink-secondary"
              >
                Setlist
              </p>
              <button
                type="button"
                data-testid="designer-reset-defaults-btn"
                onClick={handleResetDefaults}
                className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md px-2.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary md:min-h-[28px] md:min-w-0 md:px-2 md:text-[11px]"
              >
                <span>Reset defaults</span>
              </button>
            </div>
            <div
              data-testid="designer-setlist-toggles-grid"
              className="grid grid-cols-2 gap-1.5 sm:grid-cols-3"
            >
              {SETLIST_TOGGLES.map((t) => {
                const active = config[t.key];
                return (
                  <button
                    key={t.key}
                    type="button"
                    data-testid={`designer-toggle-${t.key}`}
                    aria-pressed={active}
                    onClick={() => toggleSetlistOption(t.key)}
                    className={`inline-flex min-h-[44px] w-full select-none items-center justify-center rounded-full px-3 py-1 text-xs ring-1 transition-colors md:min-h-[30px] md:px-2.5 ${
                      active
                        ? 'bg-surface-2 font-semibold text-ink-primary ring-border-strong'
                        : 'bg-canvas font-medium text-ink-secondary ring-border-subtle hover:bg-surface-2 hover:text-ink-primary'
                    }`}
                  >
                    <span className="truncate">{t.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Single-Column Hairline-Divided Sortable Song Fields Rack */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <p
                data-testid="designer-song-fields-heading"
                className="text-xs font-medium text-ink-secondary"
              >
                Song fields
              </p>
              <span className="text-[11px] text-ink-muted">Drag handles to reorder</span>
            </div>

            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragStart={handleFieldDragStart}
              onDragEnd={handleFieldDragEnd}
              onDragCancel={handleFieldDragCancel}
            >
              <SortableContext
                items={effectiveFieldOrder}
                strategy={verticalListSortingStrategy}
              >
                <div
                  data-testid="designer-field-list"
                  className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle bg-canvas"
                >
                  {/* Pinned Title Row (Always Enabled) */}
                  <div
                    data-testid="designer-field-row-title"
                    className="flex min-h-[44px] items-center gap-1 bg-surface-1/60 px-1.5 py-0.5 md:min-h-[34px]"
                  >
                    <span
                      aria-hidden="true"
                      className="flex h-11 w-11 shrink-0 items-center justify-center text-[11px] font-mono text-ink-muted md:h-8 md:w-8"
                    >
                      1
                    </span>
                    <div className="flex min-w-0 flex-1 items-center justify-between gap-2 px-2">
                      <span className="truncate text-xs font-semibold text-ink-primary">
                        Title
                      </span>
                      <span className="shrink-0 text-[11px] text-ink-muted">Always on</span>
                    </div>
                  </div>

                  {effectiveFieldOrder.map((fieldId) => (
                    <SortableExportFieldRow
                      key={fieldId}
                      fieldId={fieldId}
                      label={SONG_FIELD_LABELS[fieldId]}
                      active={config[fieldId]}
                      onToggle={toggleSongField}
                    />
                  ))}
                </div>
              </SortableContext>

              <DragOverlay dropAnimation={null}>
                {activeDragField ? (
                  <div className="flex min-h-[44px] items-center gap-2 rounded-lg border border-border-strong bg-surface-1 px-3 py-1.5 text-xs font-semibold text-ink-primary shadow-2xl md:min-h-[34px]">
                    <GripVertical className="h-4 w-4 text-accent" />
                    <span>{SONG_FIELD_LABELS[activeDragField]}</span>
                  </div>
                ) : null}
              </DragOverlay>
            </DndContext>
          </div>
        </section>

        {/* Per-Song Field Overrides */}
        {playableItems.length > 0 && (
          <section className="rounded-lg border border-border-subtle bg-canvas">
            <div className="flex items-center justify-between gap-2 px-3 py-1.5">
              <button
                type="button"
                data-testid="designer-overrides-accordion-btn"
                aria-expanded={overridesOpen}
                onClick={() => setOverridesOpen((v) => !v)}
                className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2 text-left text-xs font-semibold text-ink-primary md:min-h-[30px]"
              >
                {overridesOpen ? (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-secondary" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
                )}
                <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-ink-secondary" />
                <span>Per-Song Overrides</span>
                {totalOverrideCount > 0 && (
                  <span className="text-[11px] font-medium text-accent tabular-nums">
                    · {totalOverrideCount}
                  </span>
                )}
              </button>

              {totalOverrideCount > 0 && (
                <button
                  type="button"
                  data-testid="designer-clear-all-overrides-btn"
                  onClick={handleClearAllOverrides}
                  className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-md px-2.5 text-xs font-medium text-ink-secondary hover:bg-surface-2 hover:text-ink-primary md:min-h-[26px] md:min-w-0 md:px-2 md:text-[11px]"
                >
                  Clear all
                </button>
              )}
            </div>

            {overridesOpen && (
              <div className="divide-y divide-border-subtle border-t border-border-subtle">
                {playableItems.map((entry) => {
                  const itemId = entry.item.id;
                  const itemOv = overrides[itemId] ?? {};
                  const itemOvCount = Object.keys(itemOv).length;
                  const isOpen = expandedItemId === itemId;

                  return (
                    <div key={itemId} className="px-3 py-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          data-testid={`designer-override-song-${itemId}`}
                          aria-expanded={isOpen}
                          onClick={() => setExpandedItemId(isOpen ? null : itemId)}
                          className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2 text-left text-xs font-medium text-ink-primary md:min-h-[28px]"
                        >
                          <span className="w-5 shrink-0 font-mono text-[11px] text-ink-muted tabular-nums">
                            {entry.songNumber}.
                          </span>
                          <span className="truncate">{entry.song.title}</span>
                          {itemOvCount > 0 && (
                            <span className="shrink-0 text-[11px] font-medium text-accent tabular-nums">
                              · {itemOvCount} custom
                            </span>
                          )}
                        </button>

                        {itemOvCount > 0 && (
                          <button
                            type="button"
                            data-testid={`designer-override-reset-${itemId}`}
                            onClick={() => handleClearItemOverrides(itemId)}
                            className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-md px-2.5 py-1 text-xs font-medium text-ink-secondary hover:bg-surface-2 hover:text-ink-primary md:min-h-[26px] md:min-w-0 md:px-2 md:text-[11px]"
                          >
                            Reset
                          </button>
                        )}
                      </div>

                      {isOpen && (
                        <div className="mt-2 flex flex-wrap gap-1.5 sm:pl-7">
                          {effectiveFieldOrder.map((fieldKey) => {
                            const hasOv = typeof itemOv[fieldKey] === 'boolean';
                            const effective = hasOv ? Boolean(itemOv[fieldKey]) : config[fieldKey];
                            return (
                              <button
                                key={fieldKey}
                                type="button"
                                data-testid={`designer-override-${itemId}-${fieldKey}`}
                                aria-pressed={effective}
                                onClick={() => handleToggleItemOverride(itemId, fieldKey)}
                                className={`inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md px-2.5 py-1 text-xs ring-1 transition-colors md:min-h-[28px] md:min-w-0 md:px-2 md:text-[11px] ${
                                  effective
                                    ? 'bg-surface-2 font-semibold text-ink-primary ring-border-strong'
                                    : 'bg-surface-1 font-medium text-ink-muted ring-border-subtle hover:text-ink-primary'
                                } ${hasOv ? 'underline decoration-dotted underline-offset-2' : ''}`}
                              >
                                <span>{SONG_FIELD_LABELS[fieldKey]}</span>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {actionError && (
          <p role="alert" className="text-xs text-danger">
            {actionError}
          </p>
        )}
      </div>
    </Modal>
  );
}
