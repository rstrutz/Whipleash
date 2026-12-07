import { useRef, useState } from 'react';
import { Play, Save } from 'lucide-react';
import type { Song } from '../../db/schema';
import { patchSongMetadata } from '../../db/mutations';
import {
  DEFAULT_METRONOME_BPM,
  MAX_METRONOME_BPM,
  MIN_METRONOME_BPM,
  TIME_SIGNATURE_PRESETS,
  clampBpm,
  parseTimeSignature,
} from '../../music/metronomeMeter';
import { useTapTempo } from '../../hooks/useTapTempo';
import { formatUserError } from '../../utils/errors';
import { metronomeEngine } from '../../utils/metronomeEngine';
import { Modal } from '../ui/Modal';

interface SetSongTempoModalProps {
  song: Song;
  readOnly?: boolean;
  onClose: () => void;
}

/**
 * Song-Native Tempo setup modal opened when clicking Metronome or pressing `M`
 * on a song that has no `metadata.bpm` yet (conditionally mounted when open).
 * In Stage Mode (`readOnly`), starts an ephemeral session click with zero Dexie writes.
 */
export function SetSongTempoModal({
  song,
  readOnly = false,
  onClose,
}: SetSongTempoModalProps) {
  const initialMeter = parseTimeSignature(song.metadata.timeSignature).label;
  const [bpmDraft, setBpmDraft] = useState<string>(
    song.metadata.bpm !== undefined ? String(song.metadata.bpm) : String(DEFAULT_METRONOME_BPM),
  );
  const [timeSig, setTimeSig] = useState<string>(initialMeter);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [tapFlash, setTapFlash] = useState(false);
  const bpmInputRef = useRef<HTMLInputElement>(null);

  const { tapCount, handleTapPointerDown } = useTapTempo({
    songId: song.id,
    persistToSong: false,
    onBpmSample: (sampled) => {
      setBpmDraft(String(sampled));
      setErrorMsg(null);
    },
  });

  const parsedBpmNum = Number(bpmDraft.trim());
  const isBpmValid =
    bpmDraft.trim().length > 0 &&
    Number.isFinite(parsedBpmNum) &&
    Math.round(parsedBpmNum) >= MIN_METRONOME_BPM &&
    Math.round(parsedBpmNum) <= MAX_METRONOME_BPM;

  const commitTempo = async (startAfterSave: boolean) => {
    if (saving) return;
    if (!isBpmValid) {
      setErrorMsg(`Enter a BPM between ${MIN_METRONOME_BPM} and ${MAX_METRONOME_BPM}.`);
      bpmInputRef.current?.focus();
      return;
    }

    const cleanBpm = clampBpm(parsedBpmNum);
    const cleanMeter = parseTimeSignature(timeSig).label;

    setSaving(true);
    setErrorMsg(null);

    try {
      if (readOnly) {
        // Ephemeral Stage Mode click: NEVER write to Dexie or flip localDirty
        await metronomeEngine.start(cleanBpm, cleanMeter);
        onClose();
        return;
      }

      // Start Web Audio inside the direct user gesture before awaiting IndexedDB
      const startPromise = startAfterSave
        ? metronomeEngine.start(cleanBpm, cleanMeter)
        : Promise.resolve(true);

      await patchSongMetadata(song.id, {
        bpm: cleanBpm,
        timeSignature: cleanMeter,
      });
      await startPromise;
      onClose();
    } catch (err) {
      setErrorMsg(formatUserError(err, readOnly ? 'Failed to start metronome.' : 'Failed to save song tempo.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={readOnly ? 'Session Metronome' : 'Set Song Tempo'}
      description={
        readOnly
          ? `${song.title} · Stage Mode (ephemeral, won't save to song)`
          : song.title
      }
      size="sm"
      mobileSheet
      initialFocusRef={bpmInputRef}
      modalId="set-song-tempo-modal"
      testId="set-song-tempo-modal"
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          {!readOnly && (
            <button
              type="button"
              data-testid="set-tempo-save-only-btn"
              disabled={saving || !isBpmValid}
              onClick={() => void commitTempo(false)}
              className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-2 px-3.5 py-2 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover disabled:opacity-45 md:min-h-[36px]"
            >
              <Save className="h-3.5 w-3.5" />
              <span>Save Only</span>
            </button>
          )}

          <button
            type="button"
            data-testid={readOnly ? 'set-tempo-start-ephemeral-btn' : 'set-tempo-save-start-btn'}
            disabled={saving || !isBpmValid}
            onClick={() => void commitTempo(true)}
            className="inline-flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-lg bg-accent-bg px-4 py-2 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:opacity-45 sm:flex-initial md:min-h-[36px]"
          >
            <Play className="ml-0.5 h-3.5 w-3.5 fill-current" />
            <span>
              {readOnly ? (saving ? 'Starting…' : 'Start Click') : saving ? 'Saving…' : 'Save & Start'}
            </span>
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {errorMsg && (
          <div
            role="alert"
            className="rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger"
          >
            {errorMsg}
          </div>
        )}

        {/* 16px Numeric BPM Input (zero iOS Safari zoom) */}
        <div>
          <label
            htmlFor="set-song-tempo-bpm"
            className="mb-1.5 block text-[11px] font-semibold uppercase tracking-wider text-ink-secondary"
          >
            Tempo (BPM · {MIN_METRONOME_BPM}–{MAX_METRONOME_BPM})
          </label>
          <div className="flex items-center gap-2">
            <input
              ref={bpmInputRef}
              id="set-song-tempo-bpm"
              data-testid="set-tempo-bpm-input"
              type="number"
              min={MIN_METRONOME_BPM}
              max={MAX_METRONOME_BPM}
              inputMode="numeric"
              value={bpmDraft}
              onChange={(e) => {
                setBpmDraft(e.target.value);
                if (errorMsg) setErrorMsg(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void commitTempo(true);
                }
              }}
              className="min-h-[44px] w-full rounded-lg border border-border-subtle bg-canvas px-3 py-2 text-base font-semibold text-ink-primary tabular-nums focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/40"
            />
            <span className="shrink-0 text-xs font-semibold uppercase tracking-wider text-ink-secondary">
              BPM
            </span>
          </div>
        </div>

        {/* Large >= 56px Tactile TAP TEMPO Pad (onPointerDown for zero click latency) */}
        <div>
          <button
            type="button"
            data-testid="set-tempo-tap-pad"
            onPointerDown={(e) => {
              e.preventDefault();
              handleTapPointerDown();
              setTapFlash(true);
              window.setTimeout(() => setTapFlash(false), 110);
            }}
            className={`flex min-h-[58px] w-full select-none flex-col items-center justify-center rounded-xl border-2 px-4 py-2.5 text-center transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
              tapFlash
                ? 'border-accent bg-accent-soft text-accent'
                : 'border-accent-border bg-canvas text-ink-primary hover:bg-surface-2'
            }`}
          >
            <span className="text-sm font-semibold tracking-wide text-accent">TAP TEMPO</span>
            <span className="mt-0.5 text-[11px] text-ink-secondary tabular-nums">
              {tapCount === 0
                ? 'Tap steadily on the beat'
                : tapCount === 1
                  ? 'Tap again to measure…'
                  : `${tapCount} taps · ${bpmDraft} BPM`}
            </span>
          </button>
        </div>

        {/* Quick Time Signature Chips */}
        <div>
          <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-ink-secondary">
            Time Signature
          </p>
          <div
            data-testid="set-tempo-meter-grid"
            className="grid grid-cols-4 gap-1.5 md:grid-cols-7 md:gap-1"
          >
            {TIME_SIGNATURE_PRESETS.map((preset) => {
              const active = timeSig === preset;
              return (
                <button
                  key={preset}
                  type="button"
                  data-testid={`set-tempo-sig-${preset.replace('/', '-')}`}
                  aria-pressed={active}
                  onClick={() => setTimeSig(preset)}
                  className={`inline-flex min-h-[44px] items-center justify-center rounded-lg px-1.5 text-xs font-semibold tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-[32px] md:px-1 ${
                    active
                      ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                      : 'bg-canvas text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-2 hover:text-ink-primary'
                  }`}
                >
                  {preset}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </Modal>
  );
}
