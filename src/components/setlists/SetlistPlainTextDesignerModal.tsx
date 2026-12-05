import { useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  RotateCcw,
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
  readSetlistExportConfig,
  readSetlistExportOverrides,
  writeSetlistExportConfig,
  writeSetlistExportOverrides,
  type SetlistExportConfig,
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

const SETLIST_TOGGLES: Array<{ key: keyof SetlistExportConfig; label: string }> = [
  { key: 'counts', label: 'Counts' },
  { key: 'setDuration', label: 'Set Duration' },
  { key: 'dashes', label: 'Dashes' },
  { key: 'tuningSwitches', label: 'Tuning Switches' },
  { key: 'deletedSongs', label: 'Deleted Songs' },
];

const SONG_FIELD_PILLS: Array<{ key: SongFieldKey; label: string }> = [
  { key: 'length', label: 'Length' },
  { key: 'notes', label: 'Notes' },
  { key: 'artist', label: 'Artist' },
  { key: 'key', label: 'Key' },
  { key: 'tuning', label: 'Tuning' },
  { key: 'capo', label: 'Capo' },
  { key: 'bpm', label: 'BPM' },
  { key: 'timeSignature', label: 'Time Sig' },
  { key: 'startingNote', label: 'Start Note' },
  { key: 'instrument', label: 'Instrument' },
];

/**
 * English-Only Plain-Text Setlist Designer Modal:
 * - Global toggle pills persisted to `whipleash:setlistExportConfig`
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
  const [copied, setCopied] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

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

  const toggleGlobalKey = (key: keyof SetlistExportConfig) => {
    setConfig((prev) => writeSetlistExportConfig({ ...prev, [key]: !prev[key] }));
  };

  const handleResetDefaults = () => {
    setConfig(writeSetlistExportConfig({ ...DEFAULT_SETLIST_EXPORT_CONFIG }));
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
      description={`English-only gig text · ${chordNotation === 'euro' ? 'H / B' : 'B / Bb'} pitch spelling`}
      size="lg"
      mobileSheet
      modalId="setlist-plain-text-designer"
      testId="setlist-plain-text-designer-modal"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] rounded-md px-3 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary md:min-h-[34px]"
          >
            Done
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              data-testid="designer-share-text-btn"
              onClick={() => void handleShare()}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md border border-border-subtle bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover md:min-h-[34px]"
            >
              <Share2 className="h-3.5 w-3.5" />
              <span>Share</span>
            </button>

            <button
              type="button"
              data-testid="designer-copy-text-btn"
              onClick={() => void handleCopy()}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-accent-bg px-4 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover md:min-h-[34px]"
            >
              {copied ? (
                <>
                  <Check className="h-3.5 w-3.5" />
                  <span>Copied!</span>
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
          <div className="flex items-center justify-between text-[11px] text-ink-secondary">
            <span className="font-semibold uppercase tracking-wider">Live Preview</span>
            <span className="font-mono tabular-nums">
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

        {/* Global Toggle Pills separated by crisp Setlist & Song Fields micro-labels */}
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-ink-secondary">
              Include in Export
            </h3>
            <button
              type="button"
              data-testid="designer-reset-defaults-btn"
              onClick={handleResetDefaults}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-md px-2.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary md:min-h-[26px] md:min-w-0 md:px-2 md:text-[11px]"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Defaults</span>
            </button>
          </div>

          <div className="space-y-2.5">
            <div className="space-y-1.5">
              <p className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-muted">
                Setlist
              </p>
              <div className="flex flex-wrap gap-1.5">
                {SETLIST_TOGGLES.map((t) => {
                  const active = config[t.key];
                  return (
                    <button
                      key={t.key}
                      type="button"
                      data-testid={`designer-toggle-${t.key}`}
                      aria-pressed={active}
                      onClick={() => toggleGlobalKey(t.key)}
                      className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full px-3 py-1 text-xs font-medium ring-1 transition-colors md:min-h-[30px] md:min-w-0 md:px-2.5 md:text-[11.5px] ${
                        active
                          ? 'bg-accent-soft text-accent ring-accent-border'
                          : 'bg-canvas text-ink-secondary ring-border-subtle hover:bg-surface-2 hover:text-ink-primary'
                      }`}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <p className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-muted">
                Song Fields
              </p>
              <div className="flex flex-wrap gap-1.5">
                {SONG_FIELD_PILLS.map((f) => {
                  const active = config[f.key];
                  return (
                    <button
                      key={f.key}
                      type="button"
                      data-testid={`designer-toggle-${f.key}`}
                      aria-pressed={active}
                      onClick={() => toggleGlobalKey(f.key)}
                      className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full px-3 py-1 text-xs font-medium ring-1 transition-colors md:min-h-[30px] md:min-w-0 md:px-2.5 md:text-[11.5px] ${
                        active
                          ? 'bg-accent-soft text-accent ring-accent-border'
                          : 'bg-canvas text-ink-secondary ring-border-subtle hover:bg-surface-2 hover:text-ink-primary'
                      }`}
                    >
                      {f.label}
                    </button>
                  );
                })}
              </div>
            </div>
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
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-accent" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
                )}
                <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-accent" />
                <span>Per-Song Overrides</span>
                {totalOverrideCount > 0 && (
                  <span className="rounded-full bg-accent-soft px-1.5 py-0.5 text-[10.5px] font-semibold text-accent tabular-nums ring-1 ring-accent-border">
                    {totalOverrideCount}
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
                            <span className="shrink-0 rounded bg-accent-soft px-1.5 py-0.5 text-[10px] font-semibold text-accent tabular-nums ring-1 ring-accent-border">
                              {itemOvCount} custom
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
                        <div className="mt-2 flex flex-wrap gap-1.5 pl-1 sm:pl-7">
                          {SONG_FIELD_PILLS.map((f) => {
                            const hasOv = typeof itemOv[f.key] === 'boolean';
                            const effective = hasOv ? Boolean(itemOv[f.key]) : config[f.key];
                            return (
                              <button
                                key={f.key}
                                type="button"
                                data-testid={`designer-override-${itemId}-${f.key}`}
                                aria-pressed={effective}
                                onClick={() => handleToggleItemOverride(itemId, f.key)}
                                className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium ring-1 transition-colors md:min-h-[26px] md:min-w-0 md:text-[11px] ${
                                  effective
                                    ? 'bg-accent-soft text-accent ring-accent-border'
                                    : 'bg-surface-1 text-ink-muted ring-border-subtle hover:text-ink-primary'
                                } ${hasOv ? 'underline decoration-dotted underline-offset-2' : ''}`}
                              >
                                <span>{f.label}</span>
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
