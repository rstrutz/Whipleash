import { useState, type FormEvent } from 'react';
import { BookmarkPlus, Repeat } from 'lucide-react';
import type { SavedAudioLoop } from '../../db/schema';
import { MAX_AUDIO_LOOP_LABEL_CHARS, MIN_AUDIO_LOOP_DURATION_SEC } from '../../sync/validators';
import type { AudioChannelControls, AudioChannelSnapshot } from '../../context/SongAudioPoolContext';
import { formatPreciseAudioTime, SOFT_MAX_SAVED_LOOPS } from '../../utils/audioSpeedPrefs';

interface AudioLoopTrayProps {
  blockId: string;
  snapshot: AudioChannelSnapshot;
  controls: AudioChannelControls;
  savedLoops: readonly SavedAudioLoop[];
  readOnly?: boolean;
  onSaveLoop: (label: string, start: number, end: number) => Promise<void>;
}

/**
 * Collapsible inline A-B Loop Nudge & Preset Save tray (`±0.5s` on A & B).
 */
export function AudioLoopTray({
  blockId,
  snapshot,
  controls,
  savedLoops,
  readOnly = false,
  onSaveLoop,
}: AudioLoopTrayProps) {
  const { metadataLoaded, loopA, loopB, loopEnabled } = snapshot;
  const [labelDraft, setLabelDraft] = useState('');
  const [saving, setSaving] = useState(false);

  if (readOnly) return null;

  const hasValidRange =
    loopA !== null && loopB !== null && loopB > loopA + MIN_AUDIO_LOOP_DURATION_SEC;
  const atSoftCap = savedLoops.length >= SOFT_MAX_SAVED_LOOPS;

  const handleSaveSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!hasValidRange || atSoftCap || saving || loopA === null || loopB === null) return;
    const trimmed = labelDraft.trim().slice(0, MAX_AUDIO_LOOP_LABEL_CHARS);
    const label = trimmed || `Loop ${savedLoops.length + 1}`;
    setSaving(true);
    try {
      await onSaveLoop(label, Math.round(loopA * 10) / 10, Math.round(loopB * 10) / 10);
      setLabelDraft('');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      data-testid={`audio-ab-tray-${blockId}`}
      className="space-y-2.5 border-t border-border-subtle pt-2.5"
    >
      {/* Compact 2-Column [Set A ±] / [Set B ±] Layout on Mobile & Desktop */}
      <div className="grid grid-cols-2 gap-1.5 sm:gap-2">
        <div className="flex flex-col gap-1 rounded-lg border border-border-subtle bg-surface-1/70 p-1 sm:flex-row sm:items-center">
          <button
            type="button"
            data-testid={`audio-set-a-${blockId}`}
            disabled={!metadataLoaded}
            onClick={controls.setLoopA}
            className="min-h-[44px] w-full select-none truncate rounded-md bg-surface-2 px-2 text-xs font-semibold text-ink-primary tabular-nums transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40 sm:w-auto sm:flex-1 sm:px-2.5 md:min-h-[32px]"
          >
            Set A{loopA !== null ? ` · ${formatPreciseAudioTime(loopA)}` : ''}
          </button>
          <div className="grid grid-cols-2 gap-1 sm:flex sm:shrink-0 sm:items-center">
            <button
              type="button"
              data-testid={`audio-nudge-a-minus-${blockId}`}
              disabled={!metadataLoaded || loopA === null}
              onClick={() => controls.nudgeLoopA(-0.5)}
              aria-label="Nudge marker A back 0.5 seconds"
              className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md bg-canvas px-1 text-[11px] font-medium text-ink-secondary tabular-nums ring-1 ring-border-subtle transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-35 sm:px-1.5 md:min-h-[32px] md:min-w-[38px]"
            >
              -0.5s
            </button>
            <button
              type="button"
              data-testid={`audio-nudge-a-plus-${blockId}`}
              disabled={!metadataLoaded || loopA === null}
              onClick={() => controls.nudgeLoopA(0.5)}
              aria-label="Nudge marker A forward 0.5 seconds"
              className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md bg-canvas px-1 text-[11px] font-medium text-ink-secondary tabular-nums ring-1 ring-border-subtle transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-35 sm:px-1.5 md:min-h-[32px] md:min-w-[38px]"
            >
              +0.5s
            </button>
          </div>
        </div>

        <div className="flex flex-col gap-1 rounded-lg border border-border-subtle bg-surface-1/70 p-1 sm:flex-row sm:items-center">
          <button
            type="button"
            data-testid={`audio-set-b-${blockId}`}
            disabled={!metadataLoaded}
            onClick={controls.setLoopB}
            className="min-h-[44px] w-full select-none truncate rounded-md bg-surface-2 px-2 text-xs font-semibold text-ink-primary tabular-nums transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40 sm:w-auto sm:flex-1 sm:px-2.5 md:min-h-[32px]"
          >
            Set B{loopB !== null ? ` · ${formatPreciseAudioTime(loopB)}` : ''}
          </button>
          <div className="grid grid-cols-2 gap-1 sm:flex sm:shrink-0 sm:items-center">
            <button
              type="button"
              data-testid={`audio-nudge-b-minus-${blockId}`}
              disabled={!metadataLoaded || loopB === null}
              onClick={() => controls.nudgeLoopB(-0.5)}
              aria-label="Nudge marker B back 0.5 seconds"
              className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md bg-canvas px-1 text-[11px] font-medium text-ink-secondary tabular-nums ring-1 ring-border-subtle transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-35 sm:px-1.5 md:min-h-[32px] md:min-w-[38px]"
            >
              -0.5s
            </button>
            <button
              type="button"
              data-testid={`audio-nudge-b-plus-${blockId}`}
              disabled={!metadataLoaded || loopB === null}
              onClick={() => controls.nudgeLoopB(0.5)}
              aria-label="Nudge marker B forward 0.5 seconds"
              className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center rounded-md bg-canvas px-1 text-[11px] font-medium text-ink-secondary tabular-nums ring-1 ring-border-subtle transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-35 sm:px-1.5 md:min-h-[32px] md:min-w-[38px]"
            >
              +0.5s
            </button>
          </div>
        </div>
      </div>

      {/* Loop Toggle + Clear on One Shared Row & Save Preset Form */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid={`audio-loop-toggle-${blockId}`}
            onClick={controls.toggleLoop}
            disabled={!hasValidRange}
            aria-pressed={loopEnabled}
            className={`inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-40 sm:flex-initial md:min-h-[32px] md:px-2.5 ${
              loopEnabled
                ? 'bg-accent-bg text-accent-fg hover:bg-accent-bg-hover'
                : 'border border-border-subtle bg-surface-2 text-ink-primary hover:bg-surface-hover'
            }`}
          >
            <Repeat className="h-3.5 w-3.5" />
            <span>{loopEnabled ? 'Loop ON' : 'Loop OFF'}</span>
          </button>

          <button
            type="button"
            data-testid={`audio-loop-clear-${blockId}`}
            disabled={loopA === null && loopB === null}
            onClick={controls.clearLoop}
            className="inline-flex min-h-[44px] min-w-[44px] shrink-0 select-none items-center justify-center rounded-lg border border-border-subtle bg-surface-1 px-2.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-35 md:min-h-[32px]"
          >
            Clear
          </button>
        </div>

        <form
          onSubmit={(e) => void handleSaveSubmit(e)}
          className="flex min-w-0 flex-1 items-center gap-1.5"
        >
          <input
            type="text"
            data-testid={`audio-save-loop-input-${blockId}`}
            maxLength={MAX_AUDIO_LOOP_LABEL_CHARS}
            value={labelDraft}
            disabled={!hasValidRange || atSoftCap}
            onChange={(e) => setLabelDraft(e.target.value)}
            placeholder={atSoftCap ? 'Max 20 loops' : 'Name loop...'}
            aria-label="Saved loop label"
            className="min-h-[44px] w-full min-w-0 flex-1 rounded-lg border border-border-subtle bg-surface-1 px-2.5 py-1 text-xs text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent disabled:opacity-50 max-md:text-base md:min-h-[32px]"
          />
          <button
            type="submit"
            data-testid={`audio-save-loop-btn-${blockId}`}
            disabled={!hasValidRange || atSoftCap || saving}
            className="inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded-lg border border-border-strong bg-surface-1 px-3 text-xs font-semibold text-accent transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-40 md:min-h-[32px]"
          >
            <BookmarkPlus className="h-3.5 w-3.5" />
            <span>{saving ? 'Saving…' : 'Save Loop'}</span>
          </button>
        </form>
      </div>

      {atSoftCap && (
        <p className="text-[11px] text-ink-secondary">
          Soft limit reached ({SOFT_MAX_SAVED_LOOPS} saved loops per track). Delete an older loop to
          save a new section.
        </p>
      )}
    </div>
  );
}
