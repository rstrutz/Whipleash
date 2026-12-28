import { useEffect, useId, useRef, useState } from 'react';
import { Check, Minus, Plus, Undo2, X } from 'lucide-react';
import { useMusicPrefs } from '../../context/MusicPrefsContext';
import { useRegisterDismissibleDropdown } from '../../context/OverlayContext';
import { useSongTranspose } from '../../context/SongTransposeContext';
import { TEXT_SCALES, type TextScale } from '../../utils/musicPreferences';

const CAPO_FRETS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;

const TEXT_SCALE_LABELS: Record<TextScale, string> = {
  sm: 'S',
  md: 'M',
  lg: 'L',
  xl: 'XL',
};

interface SongTransposeControlsProps {
  readOnly?: boolean;
  onBaked?: () => void;
}

/**
 * Shared Transpose Semitone Stepper + Non-Destructive Capo Helper + Chart Text Size body.
 * Renders cleanly inside both the Desktop Layer-1 popover and inline inside Mobile Stage Sheet.
 */
export function SongTransposeControls({
  readOnly = false,
  onBaked,
}: SongTransposeControlsProps) {
  const { textScale, setTextScale } = useMusicPrefs();
  const {
    semitones,
    capoFret,
    hasActiveShift,
    soundedKeyDisplay,
    shapeKeyDisplay,
    startingNoteDisplay,
    endingNoteDisplay,
    baking,
    bakeError,
    stepSemitones,
    setSemitones,
    setCapoFret,
    resetAll,
    bakeTranspose,
    clearBakeError,
  } = useSongTranspose();

  const signedSemi = semitones > 0 ? `+${semitones}` : `${semitones}`;
  const hasPreviewChanges = hasActiveShift || textScale !== 'md';

  const handleResetPreview = () => {
    resetAll();
    if (textScale !== 'md') {
      setTextScale('md');
    }
  };

  return (
    <div className="space-y-3.5" data-testid="transpose-controls-body">
      {/* Semitone Transpose Stepper */}
      <div>
        <div className="mb-1.5 flex items-center justify-between text-xs">
          <span className="font-medium text-ink-secondary">
            Transpose
          </span>
          {soundedKeyDisplay && (
            <span
              data-testid="transpose-sounded-key-preview"
              className="font-semibold text-ink-primary"
            >
              Key {soundedKeyDisplay}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="transpose-down-btn"
            disabled={semitones <= -11}
            onClick={() => stepSemitones(-1)}
            aria-label="Transpose down 1 semitone"
            className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-lg border border-border-subtle bg-canvas text-ink-primary transition-colors hover:bg-surface-2 disabled:opacity-40 fine-md:min-h-[32px] fine-md:min-w-[32px]"
          >
            <Minus className="h-4 w-4" />
          </button>

          <button
            type="button"
            data-testid="transpose-zero-btn"
            onClick={() => setSemitones(0)}
            title="Reset transpose to 0"
            className="flex min-h-[44px] flex-1 select-none items-center justify-center rounded-lg border border-border-subtle bg-canvas px-3 text-sm font-semibold text-ink-primary tabular-nums transition-colors hover:bg-surface-2 fine-md:min-h-[32px] fine-md:text-xs"
          >
            {semitones === 0
              ? 'Original'
              : `${signedSemi} semitone${Math.abs(semitones) === 1 ? '' : 's'}`}
          </button>

          <button
            type="button"
            data-testid="transpose-up-btn"
            disabled={semitones >= 11}
            onClick={() => stepSemitones(1)}
            aria-label="Transpose up 1 semitone"
            className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-lg border border-border-subtle bg-canvas text-ink-primary transition-colors hover:bg-surface-2 disabled:opacity-40 fine-md:min-h-[32px] fine-md:min-w-[32px]"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>

        {startingNoteDisplay && (
          <p
            data-testid="transpose-starting-note-preview"
            className="mt-1.5 text-[11px] text-ink-secondary"
          >
            Starting Note:{' '}
            <strong className="font-medium text-ink-primary">{startingNoteDisplay}</strong>
          </p>
        )}

        {endingNoteDisplay && (
          <p
            data-testid="transpose-ending-note-preview"
            className="mt-1 text-[11px] text-ink-secondary"
          >
            Ending Note:{' '}
            <strong className="font-medium text-ink-primary">{endingNoteDisplay}</strong>
          </p>
        )}
      </div>

      {/* Non-Destructive Capo Helper */}
      <div>
        <div className="mb-1.5 flex items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2">
            <span className="font-medium text-ink-secondary">
              Capo
            </span>
            {capoFret > 0 && shapeKeyDisplay && (
              <span
                data-testid="capo-shape-preview"
                className="font-semibold text-accent"
              >
                Play {shapeKeyDisplay} shapes
              </span>
            )}
          </div>
          <button
            type="button"
            data-testid="capo-helper-0"
            aria-pressed={capoFret === 0}
            onClick={() => setCapoFret(0)}
            className={`inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md px-2.5 text-xs font-medium transition-colors fine-md:min-h-[28px] fine-md:min-w-[36px] fine-md:px-2 ${
              capoFret === 0
                ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                : 'bg-canvas text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-2 hover:text-ink-primary'
            }`}
          >
            Off
          </button>
        </div>

        <div className="grid grid-cols-6 gap-1">
          {CAPO_FRETS.map((fret) => {
            const active = capoFret === fret;
            return (
              <button
                key={fret}
                type="button"
                data-testid={`capo-helper-${fret}`}
                aria-pressed={active}
                onClick={() => setCapoFret(fret)}
                className={`inline-flex min-h-[44px] w-full select-none items-center justify-center rounded-md text-xs font-medium tabular-nums transition-colors md:min-h-[32px] ${
                  active
                    ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                    : 'bg-canvas text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-2 hover:text-ink-primary'
                }`}
              >
                {fret}
              </button>
            );
          })}
        </div>
        <p className="mt-1.5 text-[11px] leading-snug text-ink-muted">
          Preview only. Does not change score tabs or PDFs.
        </p>
      </div>

      {/* Lyrics & Chords Text Scale */}
      <div className="border-t border-border-subtle pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-medium text-ink-secondary">
            Chart text size
          </span>
          <div
            role="radiogroup"
            aria-label="Chart text size"
            className="inline-flex rounded-lg border border-border-subtle bg-canvas p-0.5"
          >
            {TEXT_SCALES.map((scale) => (
              <button
                key={scale}
                type="button"
                role="radio"
                aria-checked={textScale === scale}
                data-testid={`text-scale-${scale}`}
                onClick={() => setTextScale(scale)}
                className={`inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md px-2 text-xs font-medium transition-colors md:min-h-[28px] md:min-w-[30px] ${
                  textScale === scale
                    ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                    : 'text-ink-secondary hover:text-ink-primary'
                }`}
              >
                {TEXT_SCALE_LABELS[scale]}
              </button>
            ))}
          </div>
        </div>
      </div>

      {bakeError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-lg border border-danger-border bg-danger-soft px-2.5 py-2 text-[11px] text-danger"
        >
          <span>{bakeError}</span>
          <button
            type="button"
            onClick={clearBakeError}
            aria-label="Dismiss error"
            className="rounded-md p-0.5 hover:bg-surface-2"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Bake Transpose & Reset Actions (Bake hidden in Stage Mode readOnly lockout; Reset hidden at defaults) */}
      {(!readOnly || hasPreviewChanges) && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border-subtle pt-3">
          {!readOnly && (
            <button
              type="button"
              data-testid="bake-transpose-btn"
              disabled={semitones === 0 || baking}
              onClick={() => {
                void bakeTranspose().then((ok) => {
                  if (ok) onBaked?.();
                });
              }}
              className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-lg bg-accent-bg px-3 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:cursor-not-allowed disabled:opacity-45 fine-md:min-h-[32px]"
            >
              <Check className="h-3.5 w-3.5" />
              <span>
                {baking
                  ? 'Baking…'
                  : semitones !== 0
                    ? `Bake ${signedSemi} st`
                    : 'Bake Transpose'}
              </span>
            </button>
          )}

          {hasPreviewChanges && (
            <button
              type="button"
              data-testid="transpose-reset-btn"
              onClick={handleResetPreview}
              className={`inline-flex min-h-[44px] items-center justify-center rounded-lg border border-border-subtle bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover fine-md:min-h-[32px] ${
                readOnly ? 'flex-1' : ''
              }`}
            >
              <span>Reset Preview</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

interface SongTransposeTriggerProps {
  compact?: boolean;
  align?: 'left' | 'right';
  readOnly?: boolean;
}

/**
 * Compact Transpose + Non-Destructive Capo Helper + Text Scale trigger & Layer-1 popover.
 * Mounts cleanly inside Desktop SongMetadataStrip and Mobile Song Workspace without crowding
 * the 375px header.
 */
export function SongTransposeTrigger({
  compact = false,
  align = 'right',
  readOnly = false,
}: SongTransposeTriggerProps) {
  const { chordNotation } = useMusicPrefs();
  const { semitones, capoFret, hasActiveShift } = useSongTranspose();

  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const reactId = useId();
  const popoverId = `transpose-popover-${reactId}`;

  useRegisterDismissibleDropdown(popoverId, open, () => setOpen(false));

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  const signedSemi = semitones > 0 ? `+${semitones}` : `${semitones}`;
  const badgeParts: string[] = [];
  if (semitones !== 0) badgeParts.push(`${signedSemi} st`);
  if (capoFret > 0) badgeParts.push(`Capo ${capoFret}`);

  return (
    <div ref={containerRef} className="relative inline-flex shrink-0">
      <button
        type="button"
        data-testid="transpose-popover-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex items-center gap-1.5 rounded-md font-medium transition-colors ${
          compact
            ? 'min-h-[44px] px-2.5 py-1 text-xs fine-md:min-h-[30px]'
            : 'min-h-[44px] px-2.5 py-1 text-xs fine-md:min-h-[28px]'
        } ${
          hasActiveShift || open
            ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
            : 'bg-surface-2 text-ink-primary ring-1 ring-border-subtle hover:bg-surface-hover'
        }`}
      >
        <span className="truncate">
          {badgeParts.length > 0 ? badgeParts.join(' · ') : 'Transpose'}
        </span>
      </button>

      {open && (
        <div
          id={popoverId}
          role="dialog"
          aria-label="Transpose, Capo Helper, and Text Scale"
          data-testid="transpose-popover"
          className={`absolute top-full z-50 mt-1.5 w-[min(320px,calc(100vw-1.5rem))] rounded-xl border border-border-subtle bg-surface-1 p-3.5 shadow-2xl ${
            align === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          <div className="flex items-center justify-between gap-2 border-b border-border-subtle pb-2">
            <div>
              <p className="text-xs font-semibold text-ink-primary">Transpose &amp; Capo</p>
              <p className="text-[11px] text-ink-secondary">
                {chordNotation === 'euro' ? 'H / B' : 'B / Bb'} ·{' '}
                {readOnly ? 'Stage preview only' : 'Preview until baked'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close transpose controls"
              className="inline-flex h-11 w-11 items-center justify-center rounded-md text-ink-secondary hover:bg-surface-2 hover:text-ink-primary md:h-8 md:w-8"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-3">
            <SongTransposeControls readOnly={readOnly} onBaked={() => setOpen(false)} />
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Song-level 5-second Undo toast shown immediately after an atomic Bake Transpose.
 */
export function BakeTransposeUndoToast() {
  const { pendingBakeUndo, undoBake, dismissBakeUndo } = useSongTranspose();

  if (!pendingBakeUndo) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="undo-bake-transpose-toast"
      className="fixed left-1/2 z-40 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 rounded-xl border border-border-strong bg-surface-1 px-4 py-2.5 text-xs shadow-2xl"
      style={{
        bottom: 'calc(1rem + env(safe-area-inset-bottom))',
      }}
    >
      <span className="truncate font-medium text-ink-primary">{pendingBakeUndo.label}</span>
      <button
        type="button"
        data-testid="undo-bake-transpose-btn"
        onClick={() => void undoBake()}
        className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center gap-1 rounded-md bg-accent-bg px-3 py-1 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover md:min-h-[32px] md:min-w-0 md:px-2.5"
      >
        <Undo2 className="h-3.5 w-3.5" />
        <span>Undo</span>
      </button>
      <button
        type="button"
        onClick={dismissBakeUndo}
        aria-label="Dismiss bake undo notice"
        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-secondary hover:bg-surface-2 hover:text-ink-primary md:h-7 md:w-7"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
