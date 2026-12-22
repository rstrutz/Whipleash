import { useCallback, useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import {
  CloudOff,
  Gauge,
  ImagePlus,
  Loader2,
  Trash2,
} from 'lucide-react';
import { FolderIconGlyph } from '../../config/folderIcons';
import { STATUS_STYLE } from '../../config/statusStyles';
import {
  SONG_STATUS_OPTIONS,
  TUNING_PRESETS,
  type Folder,
  type Song,
  type SongMetadata,
  type SongStatus,
} from '../../db/schema';
import { removeSongCover, setSongCover, updateSong, updateSongMetadata } from '../../db/mutations';
import { useMusicPrefs } from '../../context/MusicPrefsContext';
import { useSongTranspose } from '../../context/SongTransposeContext';
import { useMediaObjectUrl } from '../../hooks/useMediaObjectUrl';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { useTapTempo } from '../../hooks/useTapTempo';
import {
  formatKeyForDisplay,
  normalizeKeyToCanonical,
  type ChordNotation,
} from '../../music/pitch';
import {
  formatStartingNoteForDisplay,
  normalizeStartingNoteToCanonical,
} from '../../music/startingNote';
import { formatUserError } from '../../utils/errors';
import { TagInput } from '../library/TagInput';
import { SongTransposeTrigger } from './SongTransposeBar';

interface SongMetadataStripProps {
  song: Song;
  folders: Folder[];
  allTagSuggestions: string[];
  showCloudSyncToggle?: boolean;
  isLocalOnly?: boolean;
  cloudSyncBusy?: boolean;
  onToggleCloudSync?: () => void;
  onOpenMetronomeOptions?: () => void;
  onOpenAutoFill?: (tab: 'details' | 'lyrics') => void;
}

interface MetadataDraft {
  artist: string;
  tuning: string;
  key: string;
  bpm: string;
  capo: string;
  timeSignature: string;
  instrument: string;
  status: '' | SongStatus;
  duration: string;
  startingNote: string;
  endingNote: string;
}

function toDraft(meta: SongMetadata, notation: ChordNotation): MetadataDraft {
  return {
    artist: meta.artist ?? '',
    tuning: meta.tuning ?? '',
    key: meta.key ? (formatKeyForDisplay(meta.key, 0, notation) ?? meta.key) : '',
    bpm: meta.bpm !== undefined ? String(meta.bpm) : '',
    capo: meta.capo !== undefined ? String(meta.capo) : '',
    timeSignature: meta.timeSignature ?? '',
    instrument: meta.instrument ?? '',
    status: meta.status ?? '',
    duration: meta.duration ?? '',
    startingNote: meta.startingNote
      ? (formatStartingNoteForDisplay(meta.startingNote, 0, notation) ?? meta.startingNote)
      : '',
    endingNote: meta.endingNote
      ? (formatStartingNoteForDisplay(meta.endingNote, 0, notation) ?? meta.endingNote)
      : '',
  };
}

function toMetadata(draft: MetadataDraft, notation: ChordNotation): SongMetadata {
  const bpmNum = draft.bpm.trim() === '' ? undefined : Number(draft.bpm);
  const capoNum = draft.capo.trim() === '' ? undefined : Number(draft.capo);
  const roundedBpm =
    bpmNum !== undefined && Number.isFinite(bpmNum) ? Math.round(bpmNum) : undefined;
  const roundedCapo =
    capoNum !== undefined && Number.isFinite(capoNum) ? Math.round(capoNum) : undefined;

  return {
    artist: draft.artist.trim() || undefined,
    tuning: draft.tuning.trim() || undefined,
    key: normalizeKeyToCanonical(draft.key, notation),
    bpm:
      roundedBpm !== undefined && roundedBpm >= 30 && roundedBpm <= 300
        ? roundedBpm
        : undefined,
    capo:
      roundedCapo !== undefined && roundedCapo >= 0 && roundedCapo <= 15
        ? roundedCapo
        : undefined,
    timeSignature: draft.timeSignature.trim() || undefined,
    instrument: draft.instrument.trim() || undefined,
    status: draft.status || undefined,
    duration: draft.duration.trim() || undefined,
    startingNote: normalizeStartingNoteToCanonical(draft.startingNote, notation),
    endingNote: normalizeStartingNoteToCanonical(draft.endingNote, notation),
  };
}

interface SongMetadataEditorBodyProps {
  song: Song;
  folders: Folder[];
  allTagSuggestions: string[];
  showCloudSyncToggle?: boolean;
  isLocalOnly?: boolean;
  cloudSyncBusy?: boolean;
  onToggleCloudSync?: () => void;
  onOpenMetronomeOptions?: () => void;
  onOpenAutoFill?: (tab: 'details' | 'lyrics') => void;
}

/**
 * Shared metadata editor body mounted both inside Desktop collapsible
 * SongMetadataStrip and inside Mobile's `<Modal mobileSheet>` Info sheet.
 */
export function SongMetadataEditorBody({
  song,
  folders,
  allTagSuggestions,
  showCloudSyncToggle = false,
  isLocalOnly = false,
  cloudSyncBusy = false,
  onToggleCloudSync,
  onOpenMetronomeOptions,
  onOpenAutoFill,
}: SongMetadataEditorBodyProps) {
  const { chordNotation } = useMusicPrefs();
  const isOnline = useOnlineStatus();
  const notationRef = useRef(chordNotation);
  notationRef.current = chordNotation;
  const [draft, setDraft] = useState<MetadataDraft>(() =>
    toDraft(song.metadata, chordNotation),
  );
  const [saveError, setSaveError] = useState<string | null>(null);
  const [coverBusy, setCoverBusy] = useState(false);
  const [tapFlash, setTapFlash] = useState(false);

  const coverInputRef = useRef<HTMLInputElement>(null);
  const { url: coverUrl } = useMediaObjectUrl(song.coverMediaId);

  const songIdRef = useRef(song.id);
  const draftRef = useRef(draft);
  const dirtyRef = useRef(false);
  const timerRef = useRef<number | null>(null);

  const { handleTapPointerDown } = useTapTempo({
    songId: song.id,
    persistToSong: true,
    onBpmSample: (sampled) => {
      const next = { ...draftRef.current, bpm: String(sampled) };
      draftRef.current = next;
      setDraft(next);
    },
  });

  const flushMetadata = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (!dirtyRef.current) return;
    dirtyRef.current = false;
    setSaveError(null);
    void updateSongMetadata(
      songIdRef.current,
      toMetadata(draftRef.current, notationRef.current),
    ).catch((err) => {
      setSaveError(formatUserError(err, 'Failed to save song details.'));
    });
  }, []);

  useEffect(() => {
    if (songIdRef.current !== song.id) {
      flushMetadata();
      songIdRef.current = song.id;
      const next = toDraft(song.metadata, chordNotation);
      draftRef.current = next;
      setDraft(next);
      setSaveError(null);
    } else if (!dirtyRef.current) {
      const next = toDraft(song.metadata, chordNotation);
      draftRef.current = next;
      setDraft(next);
    }
  }, [song.id, song.metadata, chordNotation, flushMetadata]);

  useEffect(() => {
    const onVisChange = () => {
      if (document.visibilityState === 'hidden') flushMetadata();
    };
    const onPageHide = () => flushMetadata();
    const onBeforeUnload = () => flushMetadata();

    document.addEventListener('visibilitychange', onVisChange);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      document.removeEventListener('visibilitychange', onVisChange);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('beforeunload', onBeforeUnload);
      flushMetadata();
    };
  }, [flushMetadata]);

  const schedulePatch = (updater: (prev: MetadataDraft) => MetadataDraft, immediate = false) => {
    const next = updater(draftRef.current);
    draftRef.current = next;
    setDraft(next);
    dirtyRef.current = true;

    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }

    if (immediate) {
      flushMetadata();
    } else {
      timerRef.current = window.setTimeout(() => {
        flushMetadata();
      }, 350);
    }
  };

  const handleCoverFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || coverBusy) return;

    setCoverBusy(true);
    setSaveError(null);
    try {
      await setSongCover(song.id, file);
    } catch (err) {
      setSaveError(formatUserError(err, 'Failed to set song cover image.'));
    } finally {
      setCoverBusy(false);
    }
  };

  const handleRemoveCover = async () => {
    if (coverBusy || !song.coverMediaId) return;
    setCoverBusy(true);
    setSaveError(null);
    try {
      await removeSongCover(song.id);
    } catch (err) {
      setSaveError(formatUserError(err, 'Failed to remove song cover image.'));
    } finally {
      setCoverBusy(false);
    }
  };

  const inputClass =
    'w-full rounded-lg border border-border-subtle bg-surface-1 px-2.5 py-1.5 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base';

  return (
    <div className="space-y-4">
      {saveError && (
        <div
          role="alert"
          className="rounded-lg border border-danger-border bg-danger-soft px-3 py-2 text-xs text-danger"
        >
          {saveError}
        </div>
      )}

      {/* Quiet explicit opt-in online lookup controls (strictly hidden offline) */}
      {isOnline && onOpenAutoFill && song.title.trim().length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border-subtle bg-surface-1 px-3 py-2">
          <span className="text-xs text-ink-secondary">
            Look up duration, cover, or lyrics online
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              data-testid="metadata-autofill-details-btn"
              onClick={() => onOpenAutoFill('details')}
              className="inline-flex min-h-[44px] items-center rounded-md border border-border-subtle bg-surface-2 px-2.5 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover fine-md:min-h-[30px]"
            >
              Auto-fill details
            </button>
            <button
              type="button"
              data-testid="metadata-find-lyrics-btn"
              onClick={() => onOpenAutoFill('lyrics')}
              className="inline-flex min-h-[44px] items-center rounded-md border border-border-subtle bg-canvas px-2.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary fine-md:min-h-[30px]"
            >
              Find lyrics
            </button>
          </div>
        </div>
      )}

      {/* Song Cover Art Control (<= 30 KB Safari-Safe Pipeline) */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-subtle bg-surface-1 p-3">
        <div className="flex items-center gap-3">
          <div className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-canvas text-ink-muted">
            {coverUrl ? (
              <img
                src={coverUrl}
                alt={`${song.title} cover preview`}
                className="h-full w-full object-cover"
              />
            ) : (
              <ImagePlus className="h-5 w-5" />
            )}
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-white/10 light:ring-black/10"
            />
          </div>
          <div>
            <p className="text-xs font-semibold text-ink-primary">Cover Art</p>
            <p className="text-[11px] text-ink-secondary">
              Auto-cropped square thumbnail, synced across devices.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <input
            ref={coverInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            onChange={(e) => void handleCoverFileChange(e)}
            className="hidden"
            aria-hidden="true"
            tabIndex={-1}
          />
          <button
            type="button"
            data-testid="song-cover-upload-btn"
            disabled={coverBusy}
            onClick={() => coverInputRef.current?.click()}
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover disabled:opacity-50 fine-md:min-h-[36px]"
          >
            {coverBusy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
            ) : (
              <ImagePlus className="h-3.5 w-3.5 text-accent" />
            )}
            <span>{song.coverMediaId ? 'Change Cover' : 'Set Cover'}</span>
          </button>

          {song.coverMediaId && (
            <button
              type="button"
              data-testid="song-cover-remove-btn"
              disabled={coverBusy}
              onClick={() => void handleRemoveCover()}
              className="inline-flex min-h-[44px] items-center gap-1 rounded-lg border border-border-subtle bg-surface-2 px-2.5 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-danger-soft hover:text-danger disabled:opacity-50 fine-md:min-h-[36px]"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Remove</span>
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <div>
          <label
            htmlFor="meta-folder"
            className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-ink-secondary"
          >
            Folder
          </label>
          <select
            id="meta-folder"
            value={song.folderId ?? ''}
            onChange={(e) => {
              setSaveError(null);
              void updateSong(song.id, { folderId: e.target.value || null }).catch((err) => {
                setSaveError(formatUserError(err, 'Failed to update folder.'));
              });
            }}
            className={inputClass}
          >
            <option value="">Unfiled</option>
            {folders.map((folder) => (
              <option key={folder.id} value={folder.id}>
                {folder.name}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label
            htmlFor="meta-artist"
            className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-ink-secondary"
          >
            Artist
          </label>
          <input
            id="meta-artist"
            type="text"
            value={draft.artist}
            onChange={(e) => schedulePatch((prev) => ({ ...prev, artist: e.target.value }))}
            onBlur={flushMetadata}
            placeholder="Band or songwriter"
            className={inputClass}
          />
        </div>

        <div>
          <label
            htmlFor="meta-status"
            className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-ink-secondary"
          >
            Status
          </label>
          <select
            id="meta-status"
            value={draft.status}
            onChange={(e) =>
              schedulePatch(
                (prev) => ({ ...prev, status: e.target.value as '' | SongStatus }),
                true,
              )
            }
            className={inputClass}
          >
            <option value="">None</option>
            {SONG_STATUS_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="sm:col-span-2 lg:col-span-3">
          <label
            htmlFor="meta-tuning"
            className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-ink-secondary"
          >
            Tuning
          </label>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="flex flex-wrap gap-1">
              {TUNING_PRESETS.map((preset) => {
                const active = draft.tuning.trim().toLowerCase() === preset.toLowerCase();
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() =>
                      schedulePatch(
                        (prev) => ({
                          ...prev,
                          tuning: active ? '' : preset,
                        }),
                        true,
                      )
                    }
                    className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md px-2.5 py-1 text-xs font-medium transition-colors fine-md:min-h-0 fine-md:min-w-0 fine-md:px-2 ${
                      active
                        ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                        : 'bg-surface-2 text-ink-secondary ring-1 ring-border-subtle hover:bg-surface-hover hover:text-ink-primary'
                    }`}
                  >
                    {preset}
                  </button>
                );
              })}
            </div>
            <input
              id="meta-tuning"
              type="text"
              value={draft.tuning}
              onChange={(e) => schedulePatch((prev) => ({ ...prev, tuning: e.target.value }))}
              onBlur={flushMetadata}
              placeholder="Or custom tuning…"
              className={`${inputClass} sm:w-44`}
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="meta-key"
            className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-ink-secondary"
          >
            Key
          </label>
          <input
            id="meta-key"
            type="text"
            value={draft.key}
            onChange={(e) => schedulePatch((prev) => ({ ...prev, key: e.target.value }))}
            onBlur={flushMetadata}
            placeholder="e.g. Am, F#m, D"
            className={inputClass}
          />
        </div>

        <div>
          <label
            htmlFor="meta-bpm"
            className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-ink-secondary"
          >
            BPM (30–300)
          </label>
          <div className="flex items-center gap-1.5">
            <input
              id="meta-bpm"
              type="number"
              min={30}
              max={300}
              inputMode="numeric"
              value={draft.bpm}
              onChange={(e) => schedulePatch((prev) => ({ ...prev, bpm: e.target.value }))}
              onBlur={flushMetadata}
              placeholder="e.g. 120"
              className={`${inputClass} min-w-0 flex-1 tabular-nums`}
            />
            <button
              type="button"
              data-testid="metadata-tap-tempo-btn"
              onPointerDown={(e) => {
                e.preventDefault();
                handleTapPointerDown();
                setTapFlash(true);
                window.setTimeout(() => setTapFlash(false), 110);
              }}
              className={`inline-flex min-h-[44px] shrink-0 select-none items-center justify-center rounded-lg px-3 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[32px] fine-md:px-2.5 ${
                tapFlash
                  ? 'bg-accent-bg text-accent-fg'
                  : 'bg-accent-soft text-accent ring-1 ring-accent-border hover:opacity-90'
              }`}
            >
              Tap
            </button>
            {onOpenMetronomeOptions && (
              <button
                type="button"
                data-testid="song-info-metronome-options-btn"
                onClick={onOpenMetronomeOptions}
                title="Metronome options"
                aria-label="Metronome options"
                className="inline-flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border-subtle bg-surface-2 px-2.5 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[32px] fine-md:min-w-0 fine-md:px-2"
              >
                <Gauge className="h-4 w-4 shrink-0 text-accent md:h-3.5 md:w-3.5" />
                <span>Options</span>
              </button>
            )}
          </div>
        </div>

        <div>
          <label
            htmlFor="meta-capo"
            className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-ink-secondary"
          >
            Capo (0–15)
          </label>
          <input
            id="meta-capo"
            type="number"
            min={0}
            max={15}
            inputMode="numeric"
            value={draft.capo}
            onChange={(e) => schedulePatch((prev) => ({ ...prev, capo: e.target.value }))}
            onBlur={flushMetadata}
            placeholder="0–15"
            className={`${inputClass} tabular-nums`}
          />
        </div>

        <div>
          <label
            htmlFor="meta-time-sig"
            className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-ink-secondary"
          >
            Time Signature
          </label>
          <input
            id="meta-time-sig"
            type="text"
            value={draft.timeSignature}
            onChange={(e) =>
              schedulePatch((prev) => ({ ...prev, timeSignature: e.target.value }))
            }
            onBlur={flushMetadata}
            placeholder="e.g. 4/4, 6/8"
            className={inputClass}
          />
        </div>

        <div>
          <label
            htmlFor="meta-instrument"
            className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-ink-secondary"
          >
            Instrument
          </label>
          <input
            id="meta-instrument"
            type="text"
            value={draft.instrument}
            onChange={(e) => schedulePatch((prev) => ({ ...prev, instrument: e.target.value }))}
            onBlur={flushMetadata}
            placeholder="e.g. Lead Guitar, Bass"
            className={inputClass}
          />
        </div>

        <div>
          <label
            htmlFor="meta-duration"
            className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-ink-secondary"
          >
            Duration (m:ss)
          </label>
          <input
            id="meta-duration"
            type="text"
            value={draft.duration}
            onChange={(e) => schedulePatch((prev) => ({ ...prev, duration: e.target.value }))}
            onBlur={flushMetadata}
            placeholder="e.g. 3:45"
            className={`${inputClass} tabular-nums`}
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:col-span-2 sm:grid-cols-2 lg:col-span-3">
          <div>
            <label
              htmlFor="meta-starting-note"
              className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-ink-secondary"
            >
              Starting Note
            </label>
            <input
              id="meta-starting-note"
              type="text"
              value={draft.startingNote}
              onChange={(e) =>
                schedulePatch((prev) => ({ ...prev, startingNote: e.target.value }))
              }
              onBlur={flushMetadata}
              placeholder="e.g. F#4 (vocal)"
              className={inputClass}
            />
          </div>

          <div>
            <label
              htmlFor="meta-ending-note"
              className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-ink-secondary"
            >
              Ending Note
            </label>
            <input
              id="meta-ending-note"
              type="text"
              value={draft.endingNote}
              onChange={(e) =>
                schedulePatch((prev) => ({ ...prev, endingNote: e.target.value }))
              }
              onBlur={flushMetadata}
              placeholder="e.g. Em (hold)"
              className={inputClass}
            />
          </div>
        </div>

        <div className="sm:col-span-2 lg:col-span-3">
          <label
            htmlFor="meta-tags"
            className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-ink-secondary"
          >
            Tags
          </label>
          <TagInput
            id="meta-tags"
            value={song.tags}
            onChange={(nextTags) => {
              setSaveError(null);
              void updateSong(song.id, { tags: nextTags }).catch((err) => {
                setSaveError(formatUserError(err, 'Failed to update tags.'));
              });
            }}
            suggestions={allTagSuggestions}
          />
        </div>
      </div>

      {/* Per-Song Cloud Sync toggle (strictly visible only when a cloud provider is connected) */}
      {showCloudSyncToggle && onToggleCloudSync && (
        <div
          data-testid="song-info-cloud-sync-row"
          className="flex items-center justify-between gap-3 rounded-xl border border-border-subtle bg-surface-1 px-3 py-2.5"
        >
          <div className="min-w-0">
            <p className="text-xs font-semibold text-ink-primary">Sync to cloud</p>
            <p className="text-[11px] text-ink-secondary">
              {isLocalOnly
                ? 'Local only'
                : 'Included in your connected cloud sync.'}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={!isLocalOnly}
            aria-label="Sync to cloud"
            data-testid="song-info-cloud-sync-toggle"
            disabled={cloudSyncBusy}
            onClick={onToggleCloudSync}
            className="inline-flex min-h-[44px] min-w-[44px] shrink-0 select-none items-center justify-center rounded-md px-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 fine-md:min-h-[32px]"
          >
            <span
              className={`relative inline-flex h-6 w-11 items-center rounded-full border transition-colors ${
                !isLocalOnly
                  ? 'border-accent-border bg-accent-bg'
                  : 'border-border-strong bg-surface-2'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 rounded-full bg-canvas transition-transform ${
                  !isLocalOnly ? 'translate-x-5' : 'translate-x-1'
                }`}
              />
            </span>
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Compact 1-tap Tempo button used both beside the BPM pill in the collapsed Desktop
 * SongMetadataStrip and in Mobile's slim utility bar beside Transpose.
 */
export function CompactTapTempoButton({
  songId,
  compact = false,
  testId = 'strip-tap-tempo-btn',
}: {
  songId: string;
  compact?: boolean;
  testId?: string;
}) {
  const [tapFlash, setTapFlash] = useState(false);
  const { handleTapPointerDown } = useTapTempo({
    songId,
    persistToSong: true,
  });

  return (
    <button
      type="button"
      data-testid={testId}
      aria-label="Tap tempo"
      title="Tap steadily to set song BPM"
      onPointerDown={(e) => {
        e.preventDefault();
        handleTapPointerDown();
        setTapFlash(true);
        window.setTimeout(() => setTapFlash(false), 110);
      }}
      className={`inline-flex shrink-0 select-none items-center justify-center rounded-md font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
        compact
          ? 'min-h-[44px] min-w-[44px] px-3 py-1 text-xs fine-md:min-h-[28px]'
          : 'min-h-[44px] min-w-[44px] px-2.5 py-1 text-[11px] fine-md:min-h-0 fine-md:min-w-0 fine-md:px-2 fine-md:py-0.5'
      } ${
        tapFlash
          ? 'bg-accent-bg text-accent-fg'
          : 'border border-border-strong bg-surface-1 text-accent hover:bg-surface-2'
      }`}
    >
      {compact ? 'Tap BPM' : 'Tap'}
    </button>
  );
}

/**
 * Desktop Collapsible Song Metadata Strip (>= 768px).
 * On Mobile (< 768px), SongPage uses the slim Row 2 Info pill + Mobile Bottom Sheet.
 */
export function SongMetadataStrip({
  song,
  folders,
  allTagSuggestions,
  showCloudSyncToggle = false,
  isLocalOnly = false,
  cloudSyncBusy = false,
  onToggleCloudSync,
  onOpenMetronomeOptions,
  onOpenAutoFill,
}: SongMetadataStripProps) {
  const [expanded, setExpanded] = useState(false);
  const isOnline = useOnlineStatus();
  const { url: coverUrl } = useMediaObjectUrl(song.coverMediaId);
  const {
    semitones,
    capoFret,
    soundedKeyDisplay,
    shapeKeyDisplay,
    startingNoteDisplay,
    endingNoteDisplay,
  } = useSongTranspose();

  useEffect(() => {
    setExpanded(false);
  }, [song.id]);

  const currentFolder = song.folderId
    ? folders.find((f) => f.id === song.folderId) ?? null
    : null;

  const meta = song.metadata;
  const isSparseSong = !meta.artist || !meta.duration || !song.coverMediaId;
  const statusInfo = meta.status ? STATUS_STYLE[meta.status] : null;
  const hasAnyPopulatedInfo = Boolean(
    currentFolder ||
      meta.artist ||
      meta.tuning ||
      meta.key ||
      meta.bpm !== undefined ||
      meta.capo !== undefined ||
      meta.timeSignature ||
      meta.instrument ||
      meta.status ||
      meta.duration ||
      meta.startingNote ||
      meta.endingNote ||
      song.tags.length > 0,
  );

  const inlineSegments: Array<{ key: string; node: ReactNode }> = [];

  inlineSegments.push({
    key: 'folder',
    node: currentFolder ? (
      <span className="inline-flex items-center gap-1 font-medium text-ink-primary">
        <FolderIconGlyph
          icon={currentFolder.icon}
          color={currentFolder.color}
          className={`h-3.5 w-3.5 ${currentFolder.color ? '' : 'text-ink-secondary'}`}
        />
        <span>{currentFolder.name}</span>
      </span>
    ) : (
      <span className="text-ink-muted">Unfiled</span>
    ),
  });

  if (meta.artist) {
    inlineSegments.push({
      key: 'artist',
      node: <span className="text-ink-primary">{meta.artist}</span>,
    });
  }

  if (meta.tuning) {
    inlineSegments.push({
      key: 'tuning',
      node: <span className="font-medium text-ink-primary">{meta.tuning}</span>,
    });
  }

  if (meta.key) {
    inlineSegments.push({
      key: 'key',
      node: (
        <span
          data-testid="metadata-key-pill"
          className={
            semitones !== 0 ? 'font-semibold text-accent' : 'font-medium text-ink-primary'
          }
        >
          Key {soundedKeyDisplay ?? meta.key}
        </span>
      ),
    });
  }

  if (capoFret > 0) {
    inlineSegments.push({
      key: 'capo-helper',
      node: (
        <span data-testid="metadata-capo-helper-pill" className="font-semibold text-accent">
          Capo {capoFret}
          {shapeKeyDisplay ? ` (Play ${shapeKeyDisplay})` : ''}
        </span>
      ),
    });
  }

  if (meta.bpm !== undefined) {
    inlineSegments.push({
      key: 'bpm',
      node: (
        <span className="inline-flex items-center gap-1.5 tabular-nums">
          <span className="text-ink-primary">{meta.bpm} BPM</span>
          <CompactTapTempoButton songId={song.id} testId="strip-tap-tempo-btn" />
        </span>
      ),
    });
  }

  if (meta.capo !== undefined && meta.capo > 0) {
    inlineSegments.push({
      key: 'saved-capo',
      node: <span className="tabular-nums">Capo {meta.capo}</span>,
    });
  }

  if (meta.timeSignature) {
    inlineSegments.push({
      key: 'time-sig',
      node: <span className="tabular-nums">{meta.timeSignature}</span>,
    });
  }

  if (meta.instrument) {
    inlineSegments.push({
      key: 'instrument',
      node: <span>{meta.instrument}</span>,
    });
  }

  if (meta.duration) {
    inlineSegments.push({
      key: 'duration',
      node: <span className="tabular-nums">{meta.duration}</span>,
    });
  }

  if (meta.startingNote) {
    inlineSegments.push({
      key: 'starting-note',
      node: (
        <span
          data-testid="metadata-starting-note-pill"
          className={semitones !== 0 ? 'font-medium text-accent' : undefined}
        >
          Start: {startingNoteDisplay ?? meta.startingNote}
        </span>
      ),
    });
  }

  if (meta.endingNote) {
    inlineSegments.push({
      key: 'ending-note',
      node: (
        <span
          data-testid="metadata-ending-note-pill"
          className={semitones !== 0 ? 'font-medium text-accent' : undefined}
        >
          End: {endingNoteDisplay ?? meta.endingNote}
        </span>
      ),
    });
  }

  if (statusInfo) {
    inlineSegments.push({
      key: 'status',
      node: (
        <span className="inline-flex items-center gap-1.5 font-medium text-ink-primary">
          <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${statusInfo.dotClass}`} />
          <span>{statusInfo.label}</span>
        </span>
      ),
    });
  }

  if (song.tags.length > 0) {
    inlineSegments.push({
      key: 'tags',
      node: (
        <span className="text-ink-muted">
          {song.tags.map((tag) => `#${tag}`).join(' ')}
        </span>
      ),
    });
  }

  if (showCloudSyncToggle && isLocalOnly) {
    inlineSegments.push({
      key: 'local-only',
      node: (
        <span
          data-testid="song-local-only-indicator"
          title="Local only"
          className="inline-flex items-center gap-1 text-ink-muted"
        >
          <CloudOff className="h-3 w-3 shrink-0 text-ink-muted" aria-hidden="true" />
          <span>Local only</span>
        </span>
      ),
    });
  }

  return (
    <section
      aria-label="Song metadata"
      className="border-b border-border-subtle bg-surface-1/60"
    >
      <div className="flex items-center justify-between gap-3 px-4 py-2 md:px-6">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-ink-secondary">
          {coverUrl && (
            <span className="relative mr-1.5 h-8 w-8 shrink-0 overflow-hidden rounded-md bg-surface-2">
              <img
                src={coverUrl}
                alt={`${song.title} cover`}
                data-testid="song-cover-thumbnail"
                className="h-full w-full object-cover"
              />
              <span
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-white/10 light:ring-black/10"
              />
            </span>
          )}

          {hasAnyPopulatedInfo || (showCloudSyncToggle && isLocalOnly) ? (
            inlineSegments.map((seg, idx) => (
              <span key={seg.key} className="inline-flex items-center gap-1.5">
                {idx > 0 && (
                  <span aria-hidden="true" className="text-ink-muted">
                    ·
                  </span>
                )}
                {seg.node}
              </span>
            ))
          ) : (
            <span className="text-xs text-ink-secondary">No song details yet</span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {isOnline && onOpenAutoFill && isSparseSong && song.title.trim().length > 0 && !expanded && (
            <button
              type="button"
              data-testid="strip-sparse-autofill-btn"
              onClick={() => onOpenAutoFill('details')}
              className="inline-flex min-h-[44px] shrink-0 items-center rounded-md border border-border-subtle bg-canvas px-2.5 py-1 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary fine-md:min-h-[28px]"
            >
              Auto-fill
            </button>
          )}

          <SongTransposeTrigger />

          <button
            type="button"
            data-testid="desktop-edit-info-btn"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            className={`inline-flex min-h-[44px] shrink-0 select-none items-center rounded-md px-2.5 py-1 text-xs font-medium transition-colors fine-md:min-h-[28px] ${
              expanded
                ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                : 'bg-surface-2 text-ink-primary ring-1 ring-border-subtle hover:bg-surface-hover'
            }`}
          >
            <span>{expanded ? 'Done' : 'Edit Info'}</span>
          </button>
        </div>
      </div>

      {expanded && (
        <div className="border-t border-border-subtle bg-canvas/80 px-4 py-4 md:px-6">
          <SongMetadataEditorBody
            song={song}
            folders={folders}
            allTagSuggestions={allTagSuggestions}
            showCloudSyncToggle={showCloudSyncToggle}
            isLocalOnly={isLocalOnly}
            cloudSyncBusy={cloudSyncBusy}
            onToggleCloudSync={onToggleCloudSync}
            onOpenMetronomeOptions={onOpenMetronomeOptions}
            onOpenAutoFill={onOpenAutoFill}
          />
        </div>
      )}
    </section>
  );
}
