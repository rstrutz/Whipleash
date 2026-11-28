import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronUp, SlidersHorizontal } from 'lucide-react';
import {
  SONG_STATUS_OPTIONS,
  TUNING_PRESETS,
  type Folder,
  type Song,
  type SongMetadata,
  type SongStatus,
} from '../../db/schema';
import { updateSong } from '../../db/mutations';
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
  instrumentRole: string;
  status: '' | SongStatus;
  duration: string;
}

function toDraft(meta: SongMetadata): MetadataDraft {
  return {
    artist: meta.artist ?? '',
    tuning: meta.tuning ?? '',
    key: meta.key ?? '',
    bpm: meta.bpm !== undefined ? String(meta.bpm) : '',
    capo: meta.capo !== undefined ? String(meta.capo) : '',
    timeSignature: meta.timeSignature ?? '',
    instrumentRole: meta.instrumentRole ?? '',
    status: meta.status ?? '',
    duration: meta.duration ?? '',
  };
}

function toMetadata(draft: MetadataDraft): SongMetadata {
  const bpmNum = draft.bpm.trim() === '' ? undefined : Number(draft.bpm);
  const capoNum = draft.capo.trim() === '' ? undefined : Number(draft.capo);

  return {
    artist: draft.artist.trim() || undefined,
    tuning: draft.tuning.trim() || undefined,
    key: draft.key.trim() || undefined,
    bpm: bpmNum !== undefined && Number.isFinite(bpmNum) && bpmNum > 0 ? Math.round(bpmNum) : undefined,
    capo:
      capoNum !== undefined && Number.isFinite(capoNum) && capoNum >= 0 && capoNum <= 15
        ? Math.round(capoNum)
        : undefined,
    timeSignature: draft.timeSignature.trim() || undefined,
    instrumentRole: draft.instrumentRole.trim() || undefined,
    status: draft.status || undefined,
    duration: draft.duration.trim() || undefined,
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
    void updateSong(songIdRef.current, { metadata: toMetadata(draftRef.current) });
  }, []);

  // Reset collapse state and sync draft whenever switching songs
  useEffect(() => {
    if (songIdRef.current !== song.id) {
      flushMetadata();
      songIdRef.current = song.id;
      const next = toDraft(song.metadata);
      draftRef.current = next;
      setDraft(next);
      setExpanded(false);
    } else if (!dirtyRef.current) {
      const next = toDraft(song.metadata);
      draftRef.current = next;
      setDraft(next);
    }
  }, [song.id, song.metadata, flushMetadata]);

  // Flush pending edits on visibilitychange, pagehide, and unmount
  useEffect(() => {
    const onVisChange = () => {
      if (document.visibilityState === 'hidden') flushMetadata();
    };
    const onPageHide = () => flushMetadata();

    document.addEventListener('visibilitychange', onVisChange);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      document.removeEventListener('visibilitychange', onVisChange);
      window.removeEventListener('pagehide', onPageHide);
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
      meta.instrumentRole ||
      meta.status ||
      meta.duration ||
      song.tags.length > 0,
  );

  const toggleExpanded = () => {
    if (expanded) {
      flushMetadata();
    }
    setExpanded((v) => !v);
  };

  return (
    <section
      aria-label="Song metadata"
      className="border-b border-zinc-800/80 bg-[#111113]/60"
    >
      {/* Collapsed Summary Strip + Toggle */}
      <div className="flex items-start justify-between gap-3 px-4 py-2.5 md:px-6">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          {/* Folder pill */}
          {currentFolder ? (
            <span className="inline-flex items-center gap-1.5 rounded-md bg-[#18181b] px-2 py-0.5 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800">
              <span
                className="h-2 w-2 rounded-full"
                style={{ backgroundColor: currentFolder.color }}
              />
              {currentFolder.name}
            </span>
          ) : (
            <span className="inline-flex items-center rounded-md bg-[#18181b]/70 px-2 py-0.5 text-xs text-zinc-500 ring-1 ring-zinc-800/80">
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

          {meta.instrumentRole && (
            <span className="inline-flex items-center rounded-md bg-[#18181b] px-2 py-0.5 text-xs text-zinc-300 ring-1 ring-zinc-800">
              {meta.instrumentRole}
            </span>
          )}

          {meta.duration && (
            <span className="inline-flex items-center rounded-md bg-[#18181b] px-2 py-0.5 text-xs text-zinc-300 tabular-nums ring-1 ring-zinc-800">
              {meta.duration}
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
            <span className="text-xs text-zinc-500">No song details yet</span>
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

      {/* Expanded Compact Form Grid */}
      {expanded && (
        <div className="border-t border-zinc-800/70 bg-[#0d0d10] px-4 py-4 md:px-6">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {/* Folder */}
            <div>
              <label
                htmlFor="meta-folder"
                className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-zinc-500"
              >
                Folder
              </label>
              <select
                id="meta-folder"
                value={song.folderId ?? ''}
                onChange={(e) => {
                  void updateSong(song.id, { folderId: e.target.value || null });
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

            {/* Artist */}
            <div>
              <label
                htmlFor="meta-artist"
                className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-zinc-500"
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

            {/* Status */}
            <div>
              <label
                htmlFor="meta-status"
                className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-zinc-500"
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

            {/* Tuning (Presets + Custom Input) */}
            <div className="sm:col-span-2 lg:col-span-3">
              <label
                htmlFor="meta-tuning"
                className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-zinc-500"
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

            {/* Key */}
            <div>
              <label
                htmlFor="meta-key"
                className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-zinc-500"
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

            {/* BPM */}
            <div>
              <label
                htmlFor="meta-bpm"
                className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-zinc-500"
              >
                BPM
              </label>
              <input
                id="meta-bpm"
                type="number"
                min={20}
                max={350}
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

            {/* Capo (0–15) */}
            <div>
              <label
                htmlFor="meta-capo"
                className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-zinc-500"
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

            {/* Time Signature */}
            <div>
              <label
                htmlFor="meta-time-sig"
                className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-zinc-500"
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

            {/* Instrument / Role */}
            <div>
              <label
                htmlFor="meta-role"
                className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-zinc-500"
              >
                Instrument / Role
              </label>
              <input
                id="meta-role"
                type="text"
                value={draft.instrumentRole}
                onChange={(e) =>
                  schedulePatch((prev) => ({ ...prev, instrumentRole: e.target.value }))
                }
                onBlur={flushMetadata}
                placeholder="e.g. Lead Guitar, Bass"
                className="w-full rounded-md border border-zinc-800 bg-[#18181b] px-2.5 py-1.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-amber-500/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30 max-md:text-base"
              />
            </div>

            {/* Duration */}
            <div>
              <label
                htmlFor="meta-duration"
                className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-zinc-500"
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

            {/* Tag Editor */}
            <div className="sm:col-span-2 lg:col-span-3">
              <label
                htmlFor="meta-tags"
                className="mb-1 block text-[11px] font-medium uppercase tracking-wider text-zinc-500"
              >
                Tags
              </label>
              <TagInput
                id="meta-tags"
                value={song.tags}
                onChange={(nextTags) => {
                  void updateSong(song.id, { tags: nextTags });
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
