import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Folder as FolderIcon,
  ImagePlus,
  Loader2,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import {
  SONG_STATUS_OPTIONS,
  TUNING_PRESETS,
  type Folder,
  type Song,
  type SongMetadata,
  type SongStatus,
} from '../../db/schema';
import { removeSongCover, setSongCover, updateSong, updateSongMetadata } from '../../db/mutations';
import { useMediaObjectUrl } from '../../hooks/useMediaObjectUrl';
import { formatUserError } from '../../utils/errors';
import { TagInput } from '../library/TagInput';

interface SongMetadataStripProps {
  song: Song;
  folders: Folder[];
  allTagSuggestions: string[];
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
}

function toDraft(meta: SongMetadata): MetadataDraft {
  return {
    artist: meta.artist ?? '',
    tuning: meta.tuning ?? '',
    key: meta.key ?? '',
    bpm: meta.bpm !== undefined ? String(meta.bpm) : '',
    capo: meta.capo !== undefined ? String(meta.capo) : '',
    timeSignature: meta.timeSignature ?? '',
    instrument: meta.instrument ?? '',
    status: meta.status ?? '',
    duration: meta.duration ?? '',
    startingNote: meta.startingNote ?? '',
  };
}

function toMetadata(draft: MetadataDraft): SongMetadata {
  const bpmNum = draft.bpm.trim() === '' ? undefined : Number(draft.bpm);
  const capoNum = draft.capo.trim() === '' ? undefined : Number(draft.capo);
  const roundedBpm =
    bpmNum !== undefined && Number.isFinite(bpmNum) ? Math.round(bpmNum) : undefined;
  const roundedCapo =
    capoNum !== undefined && Number.isFinite(capoNum) ? Math.round(capoNum) : undefined;

  return {
    artist: draft.artist.trim() || undefined,
    tuning: draft.tuning.trim() || undefined,
    key: draft.key.trim() || undefined,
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
    startingNote: draft.startingNote.trim() || undefined,
  };
}

const STATUS_PILL: Record<SongStatus, { label: string; className: string }> = {
  ready: {
    label: 'Ready',
    className: 'bg-emerald-500/15 text-emerald-400 ring-emerald-500/30',
  },
  learning: {
    label: 'Learning',
    className: 'bg-amber-500/15 text-amber-300 ring-amber-500/30',
  },
  idea: {
    label: 'Idea',
    className: 'bg-zinc-800 text-zinc-300 ring-zinc-700',
  },
};

export function SongMetadataStrip({
  song,
  folders,
  allTagSuggestions,
}: SongMetadataStripProps) {
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState<MetadataDraft>(() => toDraft(song.metadata));
  const [saveError, setSaveError] = useState<string | null>(null);
  const [coverBusy, setCoverBusy] = useState(false);

  const coverInputRef = useRef<HTMLInputElement>(null);
  const { url: coverUrl } = useMediaObjectUrl(song.coverMediaId);

  const songIdRef = useRef(song.id);
  const draftRef = useRef(draft);
  const dirtyRef = useRef(false);
  const timerRef = useRef<number | null>(null);

  const flushMetadata = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (!dirtyRef.current) return;
    dirtyRef.current = false;
    setSaveError(null);
    void updateSongMetadata(songIdRef.current, toMetadata(draftRef.current)).catch((err) => {
      setSaveError(formatUserError(err, 'Failed to save song details.'));
    });
  }, []);

  useEffect(() => {
    if (songIdRef.current !== song.id) {
      flushMetadata();
      songIdRef.current = song.id;
      const next = toDraft(song.metadata);
      draftRef.current = next;
      setDraft(next);
      setExpanded(false);
      setSaveError(null);
    } else if (!dirtyRef.current) {
      const next = toDraft(song.metadata);
      draftRef.current = next;
      setDraft(next);
    }
  }, [song.id, song.metadata, flushMetadata]);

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

  const currentFolder = song.folderId
    ? folders.find((f) => f.id === song.folderId) ?? null
    : null;

  const meta = song.metadata;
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
      song.tags.length > 0,
  );

  const toggleExpanded = () => {
    if (expanded) {
      flushMetadata();
    }
    setExpanded((v) => !v);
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

  return (
    <section
      aria-label="Song metadata"
      className="border-b border-zinc-800/80 bg-[#111113]/60"
    >
      <div className="flex items-start justify-between gap-3 px-4 py-2.5 md:px-6">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {coverUrl && (
            <img
              src={coverUrl}
              alt={`${song.title} cover`}
              data-testid="song-cover-thumbnail"
              className="mr-1 h-8 w-8 shrink-0 rounded-md border border-zinc-700/80 object-cover"
            />
          )}
          {currentFolder ? (
            <span className="inline-flex items-center gap-1.5 rounded-md bg-[#18181b] px-2 py-0.5 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800">
              <FolderIcon className="h-3 w-3 text-amber-400" />
              {currentFolder.name}
            </span>
          ) : (
            <span className="inline-flex items-center rounded-md bg-[#18181b]/70 px-2 py-0.5 text-xs text-zinc-400 ring-1 ring-zinc-800/80">
              Unfiled
            </span>
          )}

          {meta.artist && (
            <span className="inline-flex items-center rounded-md bg-[#18181b] px-2 py-0.5 text-xs text-zinc-200 ring-1 ring-zinc-800">
              {meta.artist}
            </span>
          )}

          {meta.tuning && (
            <span className="inline-flex items-center rounded-md bg-amber-500/10 px-2 py-0.5 text-xs font-medium text-amber-300 ring-1 ring-amber-500/25">
              {meta.tuning}
            </span>
          )}

          {meta.key && (
            <span className="inline-flex items-center rounded-md bg-[#18181b] px-2 py-0.5 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800">
              Key {meta.key}
            </span>
          )}

          {meta.bpm !== undefined && (
            <span className="inline-flex items-center rounded-md bg-[#18181b] px-2 py-0.5 text-xs text-zinc-300 tabular-nums ring-1 ring-zinc-800">
              {meta.bpm} BPM
            </span>
          )}

          {meta.capo !== undefined && (
            <span className="inline-flex items-center rounded-md bg-[#18181b] px-2 py-0.5 text-xs text-zinc-300 tabular-nums ring-1 ring-zinc-800">
              Capo {meta.capo}
            </span>
          )}

          {meta.timeSignature && (
            <span className="inline-flex items-center rounded-md bg-[#18181b] px-2 py-0.5 text-xs text-zinc-300 tabular-nums ring-1 ring-zinc-800">
              {meta.timeSignature}
            </span>
          )}

          {meta.instrument && (
            <span className="inline-flex items-center rounded-md bg-[#18181b] px-2 py-0.5 text-xs text-zinc-300 ring-1 ring-zinc-800">
              {meta.instrument}
            </span>
          )}

          {meta.duration && (
            <span className="inline-flex items-center rounded-md bg-[#18181b] px-2 py-0.5 text-xs text-zinc-300 tabular-nums ring-1 ring-zinc-800">
              {meta.duration}
            </span>
          )}

          {meta.startingNote && (
            <span className="inline-flex items-center rounded-md bg-[#18181b] px-2 py-0.5 text-xs text-zinc-300 ring-1 ring-zinc-800">
              Start: {meta.startingNote}
            </span>
          )}

          {meta.status && (
            <span
              className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium ring-1 ${STATUS_PILL[meta.status].className}`}
            >
              {STATUS_PILL[meta.status].label}
            </span>
          )}

          {song.tags.map((tag) => (
            <span
              key={tag.toLowerCase()}
              className="inline-flex items-center rounded-md bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-400 ring-1 ring-zinc-800"
            >
              #{tag}
            </span>
          ))}

          {!hasAnyPopulatedInfo && (
            <span className="text-xs text-zinc-400">No song details yet</span>
          )}
        </div>

        <button
          type="button"
          onClick={toggleExpanded}
          aria-expanded={expanded}
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
            expanded
              ? 'bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/40'
              : 'bg-[#18181b] text-zinc-300 ring-1 ring-zinc-800 hover:bg-zinc-800 hover:text-zinc-100'
          }`}
        >
          <SlidersHorizontal className="h-3.5 w-3.5" />
          <span>{expanded ? 'Done' : 'Edit Info'}</span>
          {expanded ? (
            <ChevronUp className="h-3.5 w-3.5" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" />
          )}
        </button>
      </div>

      {saveError && (
        <div role="alert" className="px-4 pb-2 text-xs text-rose-400 md:px-6">
          {saveError}
        </div>
      )}

      {expanded && (
        <div className="border-t border-zinc-800/70 bg-[#0d0d10] px-4 py-4 md:px-6">
          {/* Song Cover Art Control (<= 30 KB Safari-Safe Pipeline) */}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-800/80 bg-[#111113] p-3">
            <div className="flex items-center gap-3">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-zinc-800 bg-[#09090b] text-zinc-500">
                {coverUrl ? (
                  <img
                    src={coverUrl}
                    alt={`${song.title} cover preview`}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <ImagePlus className="h-5 w-5" />
                )}
              </div>
              <div>
                <p className="text-xs font-medium text-zinc-200">Cover Art</p>
                <p className="text-[11px] text-zinc-400">
                  Auto-cropped square thumbnail (≤ 30 KB, syncs offline).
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
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-md bg-[#18181b] px-3 py-1.5 text-xs font-medium text-zinc-200 ring-1 ring-zinc-700 transition-colors hover:bg-zinc-800 disabled:opacity-50"
              >
                {coverBusy ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                ) : (
                  <ImagePlus className="h-3.5 w-3.5 text-amber-400" />
                )}
                <span>{song.coverMediaId ? 'Change Cover' : 'Set Cover'}</span>
              </button>

              {song.coverMediaId && (
                <button
                  type="button"
                  data-testid="song-cover-remove-btn"
                  disabled={coverBusy}
                  onClick={() => void handleRemoveCover()}
                  className="inline-flex min-h-[36px] items-center gap-1 rounded-md bg-[#18181b] px-2.5 py-1.5 text-xs font-medium text-zinc-400 ring-1 ring-zinc-800 transition-colors hover:bg-zinc-800 hover:text-rose-300 disabled:opacity-50"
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
                className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-zinc-400"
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
                className="w-full rounded-md border border-zinc-800 bg-[#18181b] px-2.5 py-1.5 text-sm text-zinc-100 focus:border-amber-500/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30 max-md:text-base"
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
                className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-zinc-400"
              >
                Artist
              </label>
              <input
                id="meta-artist"
                type="text"
                value={draft.artist}
                onChange={(e) =>
                  schedulePatch((prev) => ({ ...prev, artist: e.target.value }))
                }
                onBlur={flushMetadata}
                placeholder="Band or songwriter"
                className="w-full rounded-md border border-zinc-800 bg-[#18181b] px-2.5 py-1.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-amber-500/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30 max-md:text-base"
              />
            </div>

            <div>
              <label
                htmlFor="meta-status"
                className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-zinc-400"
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
                className="w-full rounded-md border border-zinc-800 bg-[#18181b] px-2.5 py-1.5 text-sm text-zinc-100 focus:border-amber-500/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30 max-md:text-base"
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
                className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-zinc-400"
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
                        className={`rounded px-2 py-1 text-xs font-medium transition-colors ${
                          active
                            ? 'bg-amber-500/20 text-amber-300 ring-1 ring-amber-500/60'
                            : 'bg-[#18181b] text-zinc-400 ring-1 ring-zinc-800 hover:bg-zinc-800 hover:text-zinc-200'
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
                  onChange={(e) =>
                    schedulePatch((prev) => ({ ...prev, tuning: e.target.value }))
                  }
                  onBlur={flushMetadata}
                  placeholder="Or custom tuning…"
                  className="w-full rounded-md border border-zinc-800 bg-[#18181b] px-2.5 py-1.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-amber-500/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30 sm:w-44 max-md:text-base"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="meta-key"
                className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-zinc-400"
              >
                Key
              </label>
              <input
                id="meta-key"
                type="text"
                value={draft.key}
                onChange={(e) =>
                  schedulePatch((prev) => ({ ...prev, key: e.target.value }))
                }
                onBlur={flushMetadata}
                placeholder="e.g. Am, F#m, D"
                className="w-full rounded-md border border-zinc-800 bg-[#18181b] px-2.5 py-1.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-amber-500/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30 max-md:text-base"
              />
            </div>

            <div>
              <label
                htmlFor="meta-bpm"
                className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-zinc-400"
              >
                BPM (30–300)
              </label>
              <input
                id="meta-bpm"
                type="number"
                min={30}
                max={300}
                inputMode="numeric"
                value={draft.bpm}
                onChange={(e) =>
                  schedulePatch((prev) => ({ ...prev, bpm: e.target.value }))
                }
                onBlur={flushMetadata}
                placeholder="e.g. 120"
                className="w-full rounded-md border border-zinc-800 bg-[#18181b] px-2.5 py-1.5 text-sm text-zinc-100 tabular-nums placeholder:text-zinc-600 focus:border-amber-500/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30 max-md:text-base"
              />
            </div>

            <div>
              <label
                htmlFor="meta-capo"
                className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-zinc-400"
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
                onChange={(e) =>
                  schedulePatch((prev) => ({ ...prev, capo: e.target.value }))
                }
                onBlur={flushMetadata}
                placeholder="0–15"
                className="w-full rounded-md border border-zinc-800 bg-[#18181b] px-2.5 py-1.5 text-sm text-zinc-100 tabular-nums placeholder:text-zinc-600 focus:border-amber-500/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30 max-md:text-base"
              />
            </div>

            <div>
              <label
                htmlFor="meta-time-sig"
                className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-zinc-400"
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
                className="w-full rounded-md border border-zinc-800 bg-[#18181b] px-2.5 py-1.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-amber-500/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30 max-md:text-base"
              />
            </div>

            <div>
              <label
                htmlFor="meta-instrument"
                className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-zinc-400"
              >
                Instrument
              </label>
              <input
                id="meta-instrument"
                type="text"
                value={draft.instrument}
                onChange={(e) =>
                  schedulePatch((prev) => ({ ...prev, instrument: e.target.value }))
                }
                onBlur={flushMetadata}
                placeholder="e.g. Lead Guitar, Bass"
                className="w-full rounded-md border border-zinc-800 bg-[#18181b] px-2.5 py-1.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-amber-500/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30 max-md:text-base"
              />
            </div>

            <div>
              <label
                htmlFor="meta-duration"
                className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-zinc-400"
              >
                Duration (m:ss)
              </label>
              <input
                id="meta-duration"
                type="text"
                value={draft.duration}
                onChange={(e) =>
                  schedulePatch((prev) => ({ ...prev, duration: e.target.value }))
                }
                onBlur={flushMetadata}
                placeholder="e.g. 3:45"
                className="w-full rounded-md border border-zinc-800 bg-[#18181b] px-2.5 py-1.5 text-sm text-zinc-100 tabular-nums placeholder:text-zinc-600 focus:border-amber-500/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30 max-md:text-base"
              />
            </div>

            <div>
              <label
                htmlFor="meta-starting-note"
                className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-zinc-400"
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
                className="w-full rounded-md border border-zinc-800 bg-[#18181b] px-2.5 py-1.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-amber-500/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30 max-md:text-base"
              />
            </div>

            <div className="sm:col-span-2 lg:col-span-3">
              <label
                htmlFor="meta-tags"
                className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-zinc-400"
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
        </div>
      )}
    </section>
  );
}
