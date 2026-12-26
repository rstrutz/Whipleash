import { useEffect, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, Minus, Plus } from 'lucide-react';
import type {
  DraftTabDocument,
  HandPosition,
  MeterId,
  MusicalTranscribeSettings,
} from '../../transcribe/draftDocument';
import type { TimingGrid, VocalClef } from '../../transcribe/prefs';
import { MAX_BPM, MIN_BPM } from '../../transcribe/quantizer';
import {
  getTuningPresetsForInstrument,
  isFrettedInstrument,
  isGuitarInstrument,
  resolveTuning,
  supportsCapo,
  type TuningSelectionId,
} from '../../transcribe/tunings';
import {
  applyCapoChange,
  applyDirectBpmChange,
  applyHandPositionChange,
  applyLetNotesRingToggle,
  applyMeterChange,
  applyRestoreDetectedFingerings,
  applySensitivitySlider,
  applyShowChordsToggle,
  applyTempoDriftToggle,
  applyTempoHalfOrDouble,
  applyTimingGridChange,
  applyTuningSelection,
  applyTwoVoiceGuitarToggle,
  applyVocalClefChange,
  formatBar1OffsetLabel,
  formatFineTuneTimingSummary,
  getEffectiveBpm,
  resetBar1Offset,
  sensitivityThresholdToSlider,
  stepBar1Offset,
  stepCustomTuningString,
} from '../../transcribe/workbenchLogic';

const CAPO_FRETS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;

const VOCAL_CLEFS: ReadonlyArray<{ id: VocalClef; label: string }> = [
  { id: 'treble', label: 'Treble' },
  { id: 'treble-8vb', label: 'Treble 8vb' },
];

const HAND_POSITIONS: ReadonlyArray<{ id: HandPosition; label: string }> = [
  { id: 'open', label: 'Open' },
  { id: 'low', label: 'Low' },
  { id: 'mid', label: 'Mid' },
  { id: 'high', label: 'High' },
];

const TIMING_GRIDS: ReadonlyArray<{ id: TimingGrid; label: string }> = [
  { id: '1/8', label: '1/8' },
  { id: '1/16', label: '1/16' },
  { id: 'triplets', label: 'Triplets' },
];

const METERS: readonly MeterId[] = ['3/4', '4/4', '5/4', '6/8', '7/8', '12/8'] as const;

interface Stage3ControlsPanelProps {
  settings: MusicalTranscribeSettings;
  draft: DraftTabDocument;
  detectedBpm: number | null;
  hasDetectedFingerings?: boolean;
  onChangeSettings: (
    next: MusicalTranscribeSettings,
    options?: { persistPrefs?: boolean; nonDestructive?: boolean },
  ) => void;
}

const SEGMENT_ACTIVE_CLASS = 'bg-surface-2 text-ink-primary';
const CAPO_ACTIVE_CLASS = 'bg-surface-2 text-ink-primary ring-1 ring-border-strong';
const NEUTRAL_IDLE_CLASS = 'text-ink-secondary hover:text-ink-primary';

/**
 * Flush 1px hairline-divided instant re-tuning controls shared by the Desktop
 * sticky Left Rail and Mobile/Tablet collapsible `Adjust tab` tray.
 */
export function Stage3ControlsPanel({
  settings,
  draft,
  detectedBpm,
  hasDetectedFingerings = false,
  onChangeSettings,
}: Stage3ControlsPanelProps) {
  const [fineTuneOpen, setFineTuneOpen] = useState(false);

  const effectiveBpm = getEffectiveBpm(settings, detectedBpm);
  const [bpmDraft, setBpmDraft] = useState<string>(() => String(effectiveBpm));

  useEffect(() => {
    setBpmDraft(String(effectiveBpm));
  }, [effectiveBpm]);

  const isFretted = isFrettedInstrument(settings.instrument);
  const isVocals = settings.instrument === 'vocals';
  const isDrums = settings.instrument === 'drums';
  const activeVocalClef: VocalClef = settings.vocalClef === 'treble-8vb' ? 'treble-8vb' : 'treble';

  const sliderVal = sensitivityThresholdToSlider(settings.sensitivity);
  const presets = isFretted ? getTuningPresetsForInstrument(settings.instrument) : [];
  const resolvedTuning = isFretted
    ? resolveTuning({
        instrument: settings.instrument,
        tuningId: settings.tuningId,
        customTuning: settings.customTuning,
        capo: settings.capo,
      })
    : null;
  const customStringsLowToHigh =
    isFretted && settings.tuningId === 'custom' && resolvedTuning
      ? settings.customTuning ?? [...resolvedTuning.notesHighToLow].reverse()
      : null;

  const commitBpmDraft = () => {
    const parsed = Number(bpmDraft.trim());
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setBpmDraft(String(effectiveBpm));
      return;
    }
    const next = applyDirectBpmChange(settings, parsed);
    onChangeSettings(next);
    setBpmDraft(String(getEffectiveBpm(next, detectedBpm)));
  };

  const handleBpmKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitBpmDraft();
      e.currentTarget.blur();
    }
  };

  const fineTuneSummary = formatFineTuneTimingSummary(settings, draft);
  const bar1OffsetLabel = formatBar1OffsetLabel(
    settings.bar1OffsetSteps,
    settings.meter,
    settings.timingGrid,
  );

  return (
    <div
      data-testid="stage3-controls-panel"
      className="divide-y divide-border-subtle"
    >
      {/* Tuning Dropdown + Inline Custom String Steppers (Fretted tracks only) */}
      {isFretted && (
        <div className="px-3.5 py-2.5">
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-ink-secondary">Tuning</span>
            <select
              aria-label="Tuning"
              data-testid="control-tuning-select"
              value={settings.tuningId}
              onChange={(e) =>
                onChangeSettings(
                  applyTuningSelection(settings, e.target.value as TuningSelectionId),
                  { persistPrefs: true },
                )
              }
              className="min-h-[44px] w-full rounded-lg border border-border-subtle bg-canvas px-2.5 text-xs font-medium text-ink-primary transition-colors focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base fine-md:min-h-[32px]"
            >
              {presets.map((preset) => (
                <option key={preset.id} value={preset.id}>
                  {preset.label} ({preset.shortNotesLowToHigh})
                </option>
              ))}
              <option value="custom">Custom...</option>
            </select>
          </label>

          {customStringsLowToHigh && (
            <div
              data-testid="control-custom-tuning-grid"
              className={`mt-2.5 grid gap-1.5 ${
                customStringsLowToHigh.length <= 4 ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-3'
              }`}
            >
              {customStringsLowToHigh.map((noteToken, idx) => {
                const stringNumber = customStringsLowToHigh.length - idx;
                return (
                  <div
                    key={`${settings.instrument}-str-${stringNumber}`}
                    data-testid={`custom-string-${stringNumber}`}
                    className="flex flex-col rounded-lg border border-border-subtle bg-canvas p-0.5"
                  >
                    <span className="pt-0.5 text-center text-[11px] text-ink-muted tabular-nums">
                      Str {stringNumber}
                    </span>
                    <div className="mt-0.5 flex items-center justify-between gap-0.5">
                      <button
                        type="button"
                        data-testid={`custom-string-${stringNumber}-down`}
                        aria-label={`Lower string ${stringNumber} one semitone`}
                        onClick={() =>
                          onChangeSettings(stepCustomTuningString(settings, idx, -1), {
                            persistPrefs: true,
                          })
                        }
                        className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[26px] fine-md:min-w-[24px]"
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                      <span
                        data-testid={`custom-string-${stringNumber}-value`}
                        className="font-mono text-xs font-semibold text-ink-primary tabular-nums"
                      >
                        {noteToken}
                      </span>
                      <button
                        type="button"
                        data-testid={`custom-string-${stringNumber}-up`}
                        aria-label={`Raise string ${stringNumber} one semitone`}
                        onClick={() =>
                          onChangeSettings(stepCustomTuningString(settings, idx, 1), {
                            persistPrefs: true,
                          })
                        }
                        className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[26px] fine-md:min-w-[24px]"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Capo Picker (Guitar & Ukulele: Whipleash Off + 2x6 grid 1-12) */}
      {isFretted && supportsCapo(settings.instrument) && (
        <div data-testid="control-capo-section" className="px-3.5 py-2.5">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-ink-secondary">Capo</span>
            <button
              type="button"
              data-testid="control-capo-0"
              aria-pressed={settings.capo === 0}
              onClick={() => onChangeSettings(applyCapoChange(settings, 0))}
              className={`inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[26px] fine-md:min-w-[36px] md:px-2 ${
                settings.capo === 0
                  ? CAPO_ACTIVE_CLASS
                  : 'bg-canvas text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-2 hover:text-ink-primary'
              }`}
            >
              Off
            </button>
          </div>

          <div className="grid grid-cols-6 gap-1">
            {CAPO_FRETS.map((fret) => {
              const active = settings.capo === fret;
              return (
                <button
                  key={fret}
                  type="button"
                  data-testid={`control-capo-${fret}`}
                  aria-pressed={active}
                  onClick={() => onChangeSettings(applyCapoChange(settings, fret))}
                  className={`inline-flex min-h-[44px] w-full select-none items-center justify-center rounded-md text-xs font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[28px] ${
                    active
                      ? CAPO_ACTIVE_CLASS
                      : 'bg-canvas text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-2 hover:text-ink-primary'
                  }`}
                >
                  {fret}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Hand Position (Fretted tracks only) */}
      {isFretted && (
        <div className="px-3.5 py-2.5">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-ink-secondary">Hand position</span>
            {settings.useDetectedFingerings && hasDetectedFingerings ? (
              <span
                data-testid="control-hand-matched-label"
                className="text-[11px] text-ink-muted"
              >
                Matched
              </span>
            ) : (
              hasDetectedFingerings &&
              settings.instrument === 'guitar-6' &&
              settings.tuningId === 'guitar-standard' &&
              settings.capo === 0 && (
                <button
                  type="button"
                  data-testid="control-hand-reset"
                  onClick={() => onChangeSettings(applyRestoreDetectedFingerings(settings))}
                  className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md px-1.5 text-[11px] font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[24px] fine-md:min-w-0"
                >
                  Reset
                </button>
              )
            )}
          </div>
          <div
            role="radiogroup"
            aria-label="Hand position"
            className="grid grid-cols-4 rounded-lg border border-border-subtle bg-canvas p-0.5"
          >
            {HAND_POSITIONS.map((pos) => {
              const active = !settings.useDetectedFingerings && settings.handPosition === pos.id;
              return (
                <button
                  key={pos.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-testid={`control-hand-${pos.id}`}
                  onClick={() => onChangeSettings(applyHandPositionChange(settings, pos.id))}
                  className={`inline-flex min-h-[44px] select-none items-center justify-center rounded-md px-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[30px] ${
                    active ? SEGMENT_ACTIVE_CLASS : NEUTRAL_IDLE_CLASS
                  }`}
                >
                  {pos.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Vocal Clef Switch (Vocals track only: Treble | Treble 8vb) */}
      {isVocals && (
        <div data-testid="control-clef-section" className="px-3.5 py-2.5">
          <div className="mb-1.5 text-xs font-medium text-ink-secondary">Clef</div>
          <div
            role="radiogroup"
            aria-label="Clef"
            className="grid grid-cols-2 rounded-lg border border-border-subtle bg-canvas p-0.5"
          >
            {VOCAL_CLEFS.map((clef) => {
              const active = activeVocalClef === clef.id;
              return (
                <button
                  key={clef.id}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  data-testid={`control-clef-${clef.id}`}
                  onClick={() =>
                    onChangeSettings(applyVocalClefChange(settings, clef.id), {
                      persistPrefs: true,
                      nonDestructive: true,
                    })
                  }
                  className={`inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md px-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[30px] fine-md:min-w-0 ${
                    active ? SEGMENT_ACTIVE_CLASS : NEUTRAL_IDLE_CLASS
                  }`}
                >
                  {clef.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Note / Hit Sensitivity Slider */}
      <div className="px-3.5 py-2.5">
        <div className="mb-1.5 flex items-center justify-between gap-2 text-xs">
          <label
            htmlFor="audio-to-tab-sensitivity"
            data-testid="control-sensitivity-label"
            className="font-medium text-ink-secondary"
          >
            {isDrums ? 'Hit sensitivity' : 'Note sensitivity'}
          </label>
          <span
            data-testid="control-sensitivity-value"
            className="font-mono font-medium text-ink-primary tabular-nums"
          >
            {sliderVal}%
          </span>
        </div>

        <input
          id="audio-to-tab-sensitivity"
          type="range"
          min={0}
          max={100}
          step={1}
          data-testid="control-sensitivity-slider"
          value={sliderVal}
          onChange={(e) =>
            onChangeSettings(applySensitivitySlider(settings, Number(e.target.value)))
          }
          style={{ '--slider-fill': `${sliderVal}%` } as CSSProperties}
          className="studio-mix-slider h-11 w-full cursor-pointer fine-md:my-1 fine-md:h-4"
        />

        <div className="flex items-center justify-between text-[11px] text-ink-muted">
          <span>Fewer</span>
          <span>More</span>
        </div>
      </div>

      {/* Timing Grid */}
      <div className="px-3.5 py-2.5">
        <div className="mb-1.5 text-xs font-medium text-ink-secondary">Timing grid</div>
        <div
          role="radiogroup"
          aria-label="Timing grid"
          className="grid grid-cols-3 rounded-lg border border-border-subtle bg-canvas p-0.5"
        >
          {TIMING_GRIDS.map((grid) => {
            const active = settings.timingGrid === grid.id;
            return (
              <button
                key={grid.id}
                type="button"
                role="radio"
                aria-checked={active}
                data-testid={`control-grid-${grid.id}`}
                onClick={() =>
                  onChangeSettings(applyTimingGridChange(settings, grid.id), {
                    persistPrefs: true,
                  })
                }
                className={`inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md px-1.5 text-xs font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[30px] fine-md:min-w-0 ${
                  active ? SEGMENT_ACTIVE_CLASS : NEUTRAL_IDLE_CLASS
                }`}
              >
                {grid.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Show Chords Toggle (Harmonic tracks only; 0 worker re-runs, non-destructive to note cleanup) */}
      {!isDrums && (
        <div className="px-3.5 py-2">
          <label className="flex min-h-[44px] w-full cursor-pointer select-none items-center justify-between gap-3 fine-md:min-h-[32px]">
            <span className="text-xs font-medium text-ink-secondary">Show chords</span>
            <button
              type="button"
              role="switch"
              aria-checked={settings.showChords !== false}
              aria-label="Show chords"
              data-testid="control-show-chords-toggle"
              onClick={() =>
                onChangeSettings(applyShowChordsToggle(settings, !(settings.showChords !== false)), {
                  persistPrefs: true,
                  nonDestructive: true,
                })
              }
              className="inline-flex min-h-[44px] min-w-[44px] shrink-0 select-none items-center justify-end rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[32px]"
            >
              <span
                aria-hidden="true"
                className={`relative inline-flex h-6 w-11 items-center rounded-full border transition-colors ${
                  settings.showChords !== false
                    ? 'border-border-strong bg-ink-primary'
                    : 'border-border-subtle bg-canvas'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 rounded-full transition-transform ${
                    settings.showChords !== false
                      ? 'translate-x-5 bg-canvas'
                      : 'translate-x-1 bg-ink-secondary'
                  }`}
                />
              </span>
            </button>
          </label>
        </div>
      )}

      {/* Collapsible Fine-Tune Timing Sub-Drawer */}
      <div>
        <button
          type="button"
          data-testid="fine-tune-timing-toggle"
          aria-expanded={fineTuneOpen}
          aria-controls="fine-tune-timing-body"
          onClick={() => setFineTuneOpen((v) => !v)}
          className="flex min-h-[44px] w-full select-none items-center justify-between gap-2 px-3.5 py-2 text-left transition-colors hover:bg-surface-2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent fine-md:min-h-[38px]"
        >
          <span className="shrink-0 text-xs font-medium text-ink-primary">Fine-tune timing</span>
          <span className="flex min-w-0 items-center gap-1 text-[11px] text-ink-secondary tabular-nums">
            <span data-testid="fine-tune-timing-summary" className="truncate">
              {fineTuneSummary}
            </span>
            <ChevronDown
              className={`h-3.5 w-3.5 shrink-0 transition-transform ${
                fineTuneOpen ? 'rotate-180' : ''
              }`}
              aria-hidden="true"
            />
          </span>
        </button>

        {fineTuneOpen && (
          <div
            id="fine-tune-timing-body"
            data-testid="fine-tune-timing-body"
            className="space-y-3 border-t border-border-subtle bg-inset px-3.5 py-3"
          >
            {/* Tempo Row: - / BPM input / + / ÷2 / ×2 */}
            <div>
              <div className="mb-1.5 text-xs font-medium text-ink-secondary">Tempo</div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="control-bpm-down"
                  aria-label="Decrease tempo by 1 BPM"
                  disabled={effectiveBpm <= MIN_BPM}
                  onClick={() =>
                    onChangeSettings(applyDirectBpmChange(settings, effectiveBpm - 1))
                  }
                  className="inline-flex min-h-[44px] min-w-[44px] shrink-0 select-none items-center justify-center rounded-lg border border-border-subtle bg-canvas text-ink-primary transition-colors hover:bg-surface-2 disabled:opacity-40 fine-md:min-h-[32px] fine-md:min-w-[30px]"
                >
                  <Minus className="h-3.5 w-3.5" />
                </button>

                <input
                  type="text"
                  inputMode="numeric"
                  aria-label="Tempo in BPM"
                  data-testid="control-bpm-input"
                  value={bpmDraft}
                  onChange={(e) => setBpmDraft(e.target.value)}
                  onBlur={commitBpmDraft}
                  onKeyDown={handleBpmKeyDown}
                  className="min-h-[44px] min-w-0 flex-1 rounded-lg border border-border-subtle bg-canvas px-2 text-center font-mono text-xs font-medium text-ink-primary tabular-nums focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base fine-md:min-h-[32px]"
                />

                <button
                  type="button"
                  data-testid="control-bpm-up"
                  aria-label="Increase tempo by 1 BPM"
                  disabled={effectiveBpm >= MAX_BPM}
                  onClick={() =>
                    onChangeSettings(applyDirectBpmChange(settings, effectiveBpm + 1))
                  }
                  className="inline-flex min-h-[44px] min-w-[44px] shrink-0 select-none items-center justify-center rounded-lg border border-border-subtle bg-canvas text-ink-primary transition-colors hover:bg-surface-2 disabled:opacity-40 fine-md:min-h-[32px] fine-md:min-w-[30px]"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>

                <button
                  type="button"
                  data-testid="control-bpm-half"
                  aria-label="Halve tempo"
                  disabled={effectiveBpm <= MIN_BPM}
                  onClick={() =>
                    onChangeSettings(applyTempoHalfOrDouble(settings, 'half', detectedBpm))
                  }
                  className="inline-flex min-h-[44px] min-w-[44px] shrink-0 select-none items-center justify-center rounded-lg border border-border-subtle bg-canvas px-2 text-xs font-medium text-ink-secondary tabular-nums transition-colors hover:bg-surface-2 hover:text-ink-primary disabled:opacity-40 fine-md:min-h-[32px] fine-md:min-w-[34px]"
                >
                  ÷2
                </button>

                <button
                  type="button"
                  data-testid="control-bpm-double"
                  aria-label="Double tempo"
                  disabled={effectiveBpm >= MAX_BPM}
                  onClick={() =>
                    onChangeSettings(applyTempoHalfOrDouble(settings, 'double', detectedBpm))
                  }
                  className="inline-flex min-h-[44px] min-w-[44px] shrink-0 select-none items-center justify-center rounded-lg border border-border-subtle bg-canvas px-2 text-xs font-medium text-ink-secondary tabular-nums transition-colors hover:bg-surface-2 hover:text-ink-primary disabled:opacity-40 fine-md:min-h-[32px] fine-md:min-w-[34px]"
                >
                  ×2
                </button>
              </div>
            </div>

            {/* Meter Switch */}
            <div>
              <div className="mb-1.5 text-xs font-medium text-ink-secondary">Meter</div>
              <div
                role="radiogroup"
                aria-label="Meter"
                className="grid grid-cols-3 gap-0.5 rounded-lg border border-border-subtle bg-canvas p-0.5"
              >
                {METERS.map((meter) => {
                  const active = settings.meter === meter;
                  return (
                    <button
                      key={meter}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      data-testid={`control-meter-${meter.replace('/', '-')}`}
                      onClick={() => onChangeSettings(applyMeterChange(settings, meter))}
                      className={`inline-flex min-h-[44px] select-none items-center justify-center rounded-md text-xs font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[30px] ${
                        active ? SEGMENT_ACTIVE_CLASS : NEUTRAL_IDLE_CLASS
                      }`}
                    >
                      {meter}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Follow Tempo Drift Toggle */}
            <label className="flex min-h-[44px] w-full cursor-pointer select-none items-center justify-between gap-3 fine-md:min-h-[32px]">
              <span className="text-xs font-medium text-ink-secondary">Follow tempo drift</span>
              <button
                type="button"
                role="switch"
                aria-checked={settings.followTempoDrift}
                aria-label="Follow tempo drift"
                data-testid="control-tempo-drift-toggle"
                onClick={() =>
                  onChangeSettings(applyTempoDriftToggle(settings, !settings.followTempoDrift))
                }
                className="inline-flex min-h-[44px] min-w-[44px] shrink-0 select-none items-center justify-end rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[32px]"
              >
                <span
                  aria-hidden="true"
                  className={`relative inline-flex h-6 w-11 items-center rounded-full border transition-colors ${
                    settings.followTempoDrift
                      ? 'border-border-strong bg-ink-primary'
                      : 'border-border-subtle bg-canvas'
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 rounded-full transition-transform ${
                      settings.followTempoDrift
                        ? 'translate-x-5 bg-canvas'
                        : 'translate-x-1 bg-ink-secondary'
                    }`}
                  />
                </span>
              </button>
            </label>

            {/* Let Notes Ring Toggle (Fretted & Vocals; hidden for Drums) */}
            {!isDrums && (
              <label className="flex min-h-[44px] w-full cursor-pointer select-none items-center justify-between gap-3 fine-md:min-h-[32px]">
                <span className="text-xs font-medium text-ink-secondary">Let notes ring</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={Boolean(settings.letNotesRing)}
                  aria-label="Let notes ring"
                  data-testid="control-let-notes-ring-toggle"
                  onClick={() =>
                    onChangeSettings(
                      applyLetNotesRingToggle(settings, !settings.letNotesRing),
                      { persistPrefs: true },
                    )
                  }
                  className="inline-flex min-h-[44px] min-w-[44px] shrink-0 select-none items-center justify-end rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[32px]"
                >
                  <span
                    aria-hidden="true"
                    className={`relative inline-flex h-6 w-11 items-center rounded-full border transition-colors ${
                      settings.letNotesRing
                        ? 'border-border-strong bg-ink-primary'
                        : 'border-border-subtle bg-canvas'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full transition-transform ${
                        settings.letNotesRing
                          ? 'translate-x-5 bg-canvas'
                          : 'translate-x-1 bg-ink-secondary'
                      }`}
                    />
                  </span>
                </button>
              </label>
            )}

            {/* Split Bass Voice Toggle (6-string & 7-string Guitar, default ON, non-destructive) */}
            {isGuitarInstrument(settings.instrument) && (
              <label className="flex min-h-[44px] w-full cursor-pointer select-none items-center justify-between gap-3 fine-md:min-h-[32px]">
                <span className="text-xs font-medium text-ink-secondary">Split bass voice</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.twoVoiceGuitar !== false}
                  aria-label="Split bass voice"
                  data-testid="control-two-voice-guitar-toggle"
                  onClick={() =>
                    onChangeSettings(
                      applyTwoVoiceGuitarToggle(settings, !(settings.twoVoiceGuitar !== false)),
                      { persistPrefs: true, nonDestructive: true },
                    )
                  }
                  className="inline-flex min-h-[44px] min-w-[44px] shrink-0 select-none items-center justify-end rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[32px]"
                >
                  <span
                    aria-hidden="true"
                    className={`relative inline-flex h-6 w-11 items-center rounded-full border transition-colors ${
                      settings.twoVoiceGuitar !== false
                        ? 'border-border-strong bg-ink-primary'
                        : 'border-border-subtle bg-canvas'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 rounded-full transition-transform ${
                        settings.twoVoiceGuitar !== false
                          ? 'translate-x-5 bg-canvas'
                          : 'translate-x-1 bg-ink-secondary'
                      }`}
                    />
                  </span>
                </button>
              </label>
            )}

            {/* Shift Bar 1 Row */}
            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink-secondary">Shift bar 1</span>
                {settings.bar1OffsetSteps !== 0 && (
                  <button
                    type="button"
                    data-testid="control-bar1-reset"
                    onClick={() => onChangeSettings(resetBar1Offset(settings))}
                    className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md px-2 text-[11px] font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary fine-md:min-h-[32px] fine-md:min-w-0 md:px-1.5"
                  >
                    Reset
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  data-testid="control-bar1-prev"
                  aria-label="Shift bar 1 earlier"
                  onClick={() => onChangeSettings(stepBar1Offset(settings, -1))}
                  className="inline-flex min-h-[44px] min-w-[44px] shrink-0 select-none items-center justify-center rounded-lg border border-border-subtle bg-canvas text-ink-primary transition-colors hover:bg-surface-2 fine-md:min-h-[32px] fine-md:min-w-[32px]"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>

                <span
                  data-testid="control-bar1-value"
                  className="flex min-h-[44px] flex-1 items-center justify-center rounded-lg border border-border-subtle bg-canvas px-2 font-mono text-xs font-medium text-ink-primary tabular-nums fine-md:min-h-[32px]"
                >
                  {bar1OffsetLabel}
                </span>

                <button
                  type="button"
                  data-testid="control-bar1-next"
                  aria-label="Shift bar 1 later"
                  onClick={() => onChangeSettings(stepBar1Offset(settings, 1))}
                  className="inline-flex min-h-[44px] min-w-[44px] shrink-0 select-none items-center justify-center rounded-lg border border-border-subtle bg-canvas text-ink-primary transition-colors hover:bg-surface-2 fine-md:min-h-[32px] fine-md:min-w-[32px]"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
