import { useEffect, useState, type FormEvent } from 'react';
import { Check, Pencil, Repeat, Trash2, Undo2, X } from 'lucide-react';
import type { SavedAudioLoop } from '../../db/schema';
import { MAX_AUDIO_LOOP_LABEL_CHARS } from '../../sync/validators';
import { useSongAudioPool } from '../../context/SongAudioPoolContext';
import { formatCompactAudioTime, formatPreciseAudioTime } from '../../utils/audioSpeedPrefs';

interface AudioSavedLoopsBarProps {
  blockId: string;
  loops: readonly SavedAudioLoop[];
  activeLoopId: string | null;
  loopEnabled: boolean;
  readOnly?: boolean;
  onActivateLoop: (loop: SavedAudioLoop) => void;
  onDisarmLoop: () => void;
  onRenameLoop: (loopId: string, nextLabel: string) => Promise<void>;
  onDeleteLoop: (loop: SavedAudioLoop, index: number) => Promise<void>;
}

/**
 * Compact 1-tap Saved Loop pills bar:
 * - Default mode renders compact wrapping 1-tap pills (2–3 per row at 375px).
 * - Tapping an inactive pill jumps to Marker A, arms loop, and claims playback.
 * - Tapping the currently active pill disarms loop while keeping audio rolling.
 * - Inline rename (trimmed <= 40 chars) and delete (5-second Undo) live behind an "Edit" toggle
 *   (hidden completely when `readOnly` is true for Phase 7 Stage Mode).
 */
export function AudioSavedLoopsBar({
  blockId,
  loops,
  activeLoopId,
  loopEnabled,
  readOnly = false,
  onActivateLoop,
  onDisarmLoop,
  onRenameLoop,
  onDeleteLoop,
}: AudioSavedLoopsBarProps) {
  const [editMode, setEditMode] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (readOnly || loops.length === 0) {
      setEditMode(false);
      setEditingId(null);
    }
  }, [readOnly, loops.length]);

  if (loops.length === 0) return null;

  const isEditMode = !readOnly && editMode;

  const startEdit = (loop: SavedAudioLoop) => {
    setEditingId(loop.id);
    setEditDraft(loop.label);
  };

  const commitRename = async (e: FormEvent, loopId: string) => {
    e.preventDefault();
    const trimmed = editDraft.trim().slice(0, MAX_AUDIO_LOOP_LABEL_CHARS);
    if (!trimmed) {
      setEditingId(null);
      return;
    }
    setBusyId(loopId);
    try {
      await onRenameLoop(loopId, trimmed);
      setEditingId(null);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div
      data-testid={`audio-saved-loops-${blockId}`}
      className="space-y-1.5 border-t border-border-subtle pt-2"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-muted">
          Saved Loops ({loops.length})
        </span>

        {!readOnly && (
          <button
            type="button"
            data-testid={`audio-loops-edit-toggle-${blockId}`}
            aria-pressed={isEditMode}
            onClick={() => {
              setEditMode((v) => !v);
              setEditingId(null);
            }}
            className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md px-2.5 text-[11px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-[24px] md:min-w-0 md:px-2 ${
              isEditMode
                ? 'border border-border-strong bg-surface-1 text-accent hover:bg-surface-2'
                : 'text-ink-secondary hover:bg-surface-2 hover:text-ink-primary'
            }`}
          >
            {isEditMode ? 'Done' : 'Edit'}
          </button>
        )}
      </div>

      <div className="flex flex-wrap gap-1.5">
        {loops.map((loop, idx) => {
          const isActive = loopEnabled && activeLoopId === loop.id;
          const isEditing = isEditMode && editingId === loop.id;
          const compactRange = `${formatCompactAudioTime(loop.start)}–${formatCompactAudioTime(loop.end)}`;
          const preciseRange = `${formatPreciseAudioTime(loop.start)}–${formatPreciseAudioTime(loop.end)}`;

          if (isEditing) {
            return (
              <form
                key={loop.id}
                onSubmit={(e) => void commitRename(e, loop.id)}
                className="flex max-w-full items-center gap-1 rounded-lg border border-accent-border bg-surface-1 p-1"
              >
                <input
                  type="text"
                  data-testid={`audio-loop-rename-input-${loop.id}`}
                  autoFocus
                  maxLength={MAX_AUDIO_LOOP_LABEL_CHARS}
                  value={editDraft}
                  onChange={(e) => setEditDraft(e.target.value)}
                  aria-label="Rename saved loop"
                  className="min-h-[44px] w-36 min-w-0 rounded bg-canvas px-2.5 text-xs text-ink-primary focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base md:min-h-[28px] md:w-32 md:px-2"
                />
                <button
                  type="submit"
                  data-testid={`audio-loop-rename-save-${loop.id}`}
                  disabled={busyId === loop.id}
                  aria-label="Save loop name"
                  className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md bg-accent-bg text-accent-fg hover:bg-accent-bg-hover md:h-7 md:w-7"
                >
                  <Check className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setEditingId(null)}
                  aria-label="Cancel rename"
                  className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-secondary hover:bg-surface-2 hover:text-ink-primary md:h-7 md:w-7"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </form>
            );
          }

          if (!isEditMode) {
            return (
              <button
                key={loop.id}
                type="button"
                data-testid={`audio-loop-chip-${loop.id}`}
                data-active={String(isActive)}
                aria-pressed={isActive}
                onClick={() => {
                  if (isActive) {
                    onDisarmLoop();
                  } else {
                    onActivateLoop(loop);
                  }
                }}
                title={
                  isActive
                    ? `Disarm "${loop.label}" loop (keeps audio rolling)`
                    : `Play "${loop.label}" (${preciseRange})`
                }
                className={`inline-flex min-h-[44px] max-w-full flex-col items-start justify-center gap-0.5 rounded-xl border px-2.5 py-1 text-left text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:flex-row sm:items-center sm:gap-1 sm:rounded-full md:min-h-[30px] ${
                  isActive
                    ? 'border-accent-border bg-accent-soft text-accent'
                    : 'border-border-subtle bg-surface-1 text-ink-primary hover:bg-surface-2'
                }`}
              >
                <span className="inline-flex max-w-full items-center gap-1 leading-tight">
                  <Repeat
                    className={`h-3 w-3 shrink-0 ${isActive ? 'text-accent' : 'text-ink-muted'}`}
                  />
                  <span className="max-w-[96px] truncate sm:max-w-[140px]">
                    {loop.label || 'Loop'}
                  </span>
                </span>
                <span className="shrink-0 font-mono text-[9.5px] leading-tight opacity-75 tabular-nums sm:text-[10px]">
                  {compactRange}
                </span>
              </button>
            );
          }

          return (
            <div
              key={loop.id}
              data-testid={`audio-loop-chip-wrap-${loop.id}`}
              className={`inline-flex max-w-full items-center overflow-hidden rounded-lg border transition-colors ${
                isActive
                  ? 'border-accent-border bg-accent-soft text-accent'
                  : 'border-border-subtle bg-surface-1 text-ink-primary'
              }`}
            >
              <button
                type="button"
                data-testid={`audio-loop-chip-${loop.id}`}
                data-active={String(isActive)}
                aria-pressed={isActive}
                onClick={() => {
                  if (isActive) {
                    onDisarmLoop();
                  } else {
                    onActivateLoop(loop);
                  }
                }}
                title={
                  isActive
                    ? `Disarm "${loop.label}" loop (keeps audio rolling)`
                    : `Play "${loop.label}" (${preciseRange})`
                }
                className="inline-flex min-h-[44px] min-w-0 items-center gap-1.5 px-2.5 py-1 text-left text-xs font-medium transition-colors hover:bg-surface-hover/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent md:min-h-[30px]"
              >
                <Repeat
                  className={`h-3 w-3 shrink-0 ${isActive ? 'text-accent' : 'text-ink-muted'}`}
                />
                <span className="max-w-[110px] truncate sm:max-w-[140px]">
                  {loop.label || 'Loop'}
                </span>
                <span className="shrink-0 font-mono text-[10.5px] opacity-80 tabular-nums">
                  {compactRange}
                </span>
              </button>

              <button
                type="button"
                data-testid={`audio-loop-rename-btn-${loop.id}`}
                onClick={() => startEdit(loop)}
                aria-label={`Rename loop ${loop.label || 'Loop'}`}
                title="Rename loop"
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center border-l border-border-subtle/70 text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent md:h-[30px] md:w-7"
              >
                <Pencil className="h-3 w-3" />
              </button>

              <button
                type="button"
                data-testid={`audio-loop-delete-btn-${loop.id}`}
                onClick={() => void onDeleteLoop(loop, idx)}
                aria-label={`Delete loop ${loop.label || 'Loop'}`}
                title="Delete loop (5s Undo)"
                className="inline-flex h-11 w-11 shrink-0 items-center justify-center border-l border-border-subtle/70 text-ink-muted transition-colors hover:bg-danger-soft hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent md:h-[30px] md:w-7"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Calm disabled preview of synced `loops[]` displayed below LargeMediaDownloadCard
 * when an AudioBlock's binary blob is currently `remote-only` or `error`.
 */
export function RemoteAudioLoopsPreview({ loops }: { loops?: readonly SavedAudioLoop[] }) {
  if (!loops || loops.length === 0) return null;

  return (
    <div
      data-testid="remote-audio-loops-preview"
      aria-disabled="true"
      className="mt-2.5 rounded-lg border border-border-subtle/80 bg-surface-1/60 px-3 py-2.5"
    >
      <p className="text-[10.5px] font-semibold uppercase tracking-wider text-ink-muted">
        Synced Saved Loops ({loops.length}) · Download track to play
      </p>
      <div className="mt-1.5 flex flex-wrap gap-1.5 opacity-70">
        {loops.map((loop) => (
          <span
            key={loop.id}
            className="inline-flex items-center gap-1.5 rounded-md border border-border-subtle bg-canvas px-2 py-1 text-[11px] text-ink-secondary"
          >
            <Repeat className="h-3 w-3 shrink-0 text-ink-muted" />
            <span className="max-w-[140px] truncate font-medium">{loop.label || 'Loop'}</span>
            <span className="font-mono text-[10px] tabular-nums">
              {formatPreciseAudioTime(loop.start)}–{formatPreciseAudioTime(loop.end)}
            </span>
          </span>
        ))}
      </div>
    </div>
  );
}

/**
 * Song-level 5-second Undo toast for deleted SavedAudioLoop presets.
 */
export function AudioLoopUndoToast() {
  const { pendingLoopUndo, undoDeletedLoop, dismissLoopUndo } = useSongAudioPool();

  if (!pendingLoopUndo) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="undo-delete-loop-toast"
      className="fixed left-1/2 z-40 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-3 rounded-xl border border-border-strong bg-surface-1 px-4 py-2.5 text-xs shadow-2xl"
      style={{
        bottom: 'calc(1rem + env(safe-area-inset-bottom))',
      }}
    >
      <span className="truncate text-ink-primary">
        Deleted loop <strong className="font-semibold">{pendingLoopUndo.loop.label || 'Loop'}</strong>
      </span>
      <button
        type="button"
        data-testid="undo-delete-loop-btn"
        onClick={() => void undoDeletedLoop()}
        className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center gap-1 rounded-md bg-accent-bg px-3 py-1 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover md:min-h-[34px] md:min-w-0 md:px-2.5"
      >
        <Undo2 className="h-3.5 w-3.5" />
        <span>Undo</span>
      </button>
      <button
        type="button"
        onClick={dismissLoopUndo}
        aria-label="Dismiss loop undo notice"
        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded text-ink-secondary hover:bg-surface-2 hover:text-ink-primary md:h-7 md:w-7"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
