import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Check, Loader2, Search } from 'lucide-react';
import { hasDetectedChords } from '../../transcribe/chordExport';
import type { DraftTabDocument } from '../../transcribe/draftDocument';
import { cleanSongTitleFromFileName } from '../../transcribe/exportDraft';
import {
  formatAutoFillMetadataSummary,
  loadWhipleashSaveTargets,
  saveDraftToWhipleash,
  type GuitarInstrumentRole,
  type SaveDraftToWhipleashResult,
  type SaveTargetFolderSummary,
  type SaveTargetSongSummary,
  type SaveTrackPayload,
} from '../../transcribe/saveToWhipleash';
import { isGuitarInstrument, type TranscribeInstrument } from '../../transcribe/tunings';
import { getTrackShortName } from '../../transcribe/workbenchLogic';
import { Modal } from '../ui/Modal';

type SaveModalTab = 'existing' | 'new';

interface AddToWhipleashModalProps {
  draft: DraftTabDocument;
  scoreNotation: string;
  asciiTab: string;
  multiTracks?: SaveTrackPayload[];
  sourceFileName: string;
  fromSongId?: string | null;
  onClose: () => void;
  onSaved: (result: SaveDraftToWhipleashResult) => void;
}

const ACTIVE_TAB_CLASS = 'bg-surface-2 text-ink-primary';
const IDLE_TAB_CLASS = 'text-ink-secondary hover:text-ink-primary';

/**
 * Unified 2-Tab Lazy-Dexie Save Modal:
 * - Conditionally mounted ONLY when open (sole trigger that lazily opens WhipleashDB on cold visits)
 * - Never mounts WelcomeModal, never seeds demo songs, holds zero live queries when closed
 * - Smart default tab: `Add to existing song` (pre-selected when `?fromSong=` or when songs exist)
 *   vs `Create new song` (when library has 0 songs)
 */
export function AddToWhipleashModal({
  draft,
  scoreNotation,
  asciiTab,
  multiTracks,
  sourceFileName,
  fromSongId,
  onClose,
  onSaved,
}: AddToWhipleashModalProps) {
  const isMultiTrack = Boolean(multiTracks && multiTracks.length > 1);
  const [loadingTargets, setLoadingTargets] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [songs, setSongs] = useState<SaveTargetSongSummary[]>([]);
  const [folders, setFolders] = useState<SaveTargetFolderSummary[]>([]);
  const [hasCloudSyncConnected, setHasCloudSyncConnected] = useState(false);

  const [activeTab, setActiveTab] = useState<SaveModalTab>('existing');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSongId, setSelectedSongId] = useState<string | null>(null);

  const [newSongTitle, setNewSongTitle] = useState<string>(() =>
    cleanSongTitleFromFileName(sourceFileName),
  );
  const [newSongFolderId, setNewSongFolderId] = useState<string | null>(null);
  const [keepLocalOnly, setKeepLocalOnly] = useState(false);
  const [guitarRole, setGuitarRole] = useState<GuitarInstrumentRole>('lead-guitar');

  const [selectedTracks, setSelectedTracks] = useState<
    Partial<Record<TranscribeInstrument, boolean>>
  >(() => {
    const initial: Partial<Record<TranscribeInstrument, boolean>> = {};
    if (multiTracks && multiTracks.length > 1) {
      const anyNonEmpty = multiTracks.some((t) => t.draft.totalNoteCount > 0);
      for (const t of multiTracks) {
        initial[t.instrument] = anyNonEmpty ? t.draft.totalNoteCount > 0 : true;
      }
    }
    return initial;
  });

  const [includeGp, setIncludeGp] = useState(true);
  const [includeText, setIncludeText] = useState(false);
  const [includeChords, setIncludeChords] = useState(false);

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Lazily open WhipleashDB on mount ONLY (one-shot read, zero live queries)
  useEffect(() => {
    let active = true;
    setLoadingTargets(true);
    setLoadError(null);

    void loadWhipleashSaveTargets()
      .then((targets) => {
        if (!active) return;
        setSongs(targets.songs);
        setFolders(targets.folders);
        setHasCloudSyncConnected(targets.hasCloudSyncConnected);

        const matchedFromSong = fromSongId
          ? targets.songs.find((s) => s.id === fromSongId)
          : undefined;

        if (matchedFromSong) {
          setActiveTab('existing');
          setSelectedSongId(matchedFromSong.id);
        } else if (targets.songs.length > 0) {
          setActiveTab('existing');
          setSelectedSongId(null);
        } else {
          setActiveTab('new');
          setSelectedSongId(null);
        }
        setLoadingTargets(false);
      })
      .catch(() => {
        if (!active) return;
        setLoadError('Could not open your songbook on this device. Try reloading the page.');
        setLoadingTargets(false);
      });

    return () => {
      active = false;
    };
  }, [fromSongId]);

  const filteredSongs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return songs;
    return songs.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        (s.artist ? s.artist.toLowerCase().includes(q) : false),
    );
  }, [songs, searchQuery]);

  const selectedMultiTrackPayloads = useMemo(() => {
    if (!isMultiTrack || !multiTracks) return [];
    return multiTracks.filter((t) => selectedTracks[t.instrument]);
  }, [isMultiTrack, multiTracks, selectedTracks]);

  const metadataSummary = useMemo(() => {
    if (isMultiTrack && selectedMultiTrackPayloads.length > 0) {
      return formatAutoFillMetadataSummary(
        selectedMultiTrackPayloads[0].draft,
        selectedMultiTrackPayloads.map((t) => t.draft),
      );
    }
    return formatAutoFillMetadataSummary(draft);
  }, [draft, isMultiTrack, selectedMultiTrackPayloads]);

  const supportsTextFormat = useMemo(() => {
    if (isMultiTrack) {
      return selectedMultiTrackPayloads.some(
        (t) => t.instrument !== 'vocals' && t.instrument !== 'piano' && t.asciiTab.trim().length > 0,
      );
    }
    return draft.instrument !== 'vocals' && draft.instrument !== 'piano' && asciiTab.trim().length > 0;
  }, [isMultiTrack, selectedMultiTrackPayloads, draft.instrument, asciiTab]);

  const supportsChordsFormat = useMemo(() => {
    if (isMultiTrack) {
      return selectedMultiTrackPayloads.some(
        (t) => t.instrument !== 'drums' && hasDetectedChords(t.draft),
      );
    }
    return draft.instrument !== 'drums' && hasDetectedChords(draft);
  }, [isMultiTrack, selectedMultiTrackPayloads, draft]);

  const includesGuitarTrack = useMemo(() => {
    if (isMultiTrack) {
      return selectedMultiTrackPayloads.some((t) => isGuitarInstrument(t.instrument));
    }
    return isGuitarInstrument(draft.instrument);
  }, [isMultiTrack, selectedMultiTrackPayloads, draft.instrument]);

  useEffect(() => {
    if (!supportsTextFormat && includeText) {
      setIncludeText(false);
      if (!includeChords) {
        setIncludeGp(true);
      }
    }
  }, [supportsTextFormat, includeText, includeChords]);

  useEffect(() => {
    if (!supportsChordsFormat && includeChords) {
      setIncludeChords(false);
      if (!includeText) {
        setIncludeGp(true);
      }
    }
  }, [supportsChordsFormat, includeChords, includeText]);

  const effectiveIncludeText = supportsTextFormat && includeText;
  const effectiveIncludeChords = supportsChordsFormat && includeChords;
  const gpCheckboxLabel =
    !isMultiTrack &&
    (draft.instrument === 'piano' ||
      draft.instrument === 'vocals' ||
      draft.instrument === 'drums')
      ? 'Interactive score (.gp)'
      : 'Interactive tab (.gp)';

  const hasValidTracks = !isMultiTrack || selectedMultiTrackPayloads.length > 0;
  const hasValidFormat = includeGp || effectiveIncludeText || effectiveIncludeChords;
  const hasValidTarget =
    activeTab === 'existing' ? Boolean(selectedSongId) : newSongTitle.trim().length > 0;
  const canSave =
    !loadingTargets && !loadError && !saving && hasValidTracks && hasValidFormat && hasValidTarget;

  const handleSubmit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!canSave) return;

    setSaving(true);
    setSaveError(null);

    try {
      const result = await saveDraftToWhipleash({
        target:
          activeTab === 'existing'
            ? { mode: 'existing', songId: selectedSongId! }
            : {
                mode: 'new',
                title: newSongTitle.trim(),
                folderId: newSongFolderId,
                ...(hasCloudSyncConnected && keepLocalOnly ? { localOnly: true } : {}),
              },
        includeGp,
        includeText: effectiveIncludeText,
        includeChords: effectiveIncludeChords,
        guitarRole,
        draft: isMultiTrack ? selectedMultiTrackPayloads[0].draft : draft,
        scoreNotation: isMultiTrack ? selectedMultiTrackPayloads[0].scoreNotation : scoreNotation,
        asciiTab: isMultiTrack ? selectedMultiTrackPayloads[0].asciiTab : asciiTab,
        ...(isMultiTrack
          ? { tracks: selectedMultiTrackPayloads, isMultiTrack: true }
          : {}),
        sourceFileName,
      });
      onSaved(result);
    } catch (err) {
      setSaveError(
        err instanceof Error && err.message
          ? err.message
          : 'Could not save your draft tab. Please try again.',
      );
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={fromSongId ? 'Add to song' : 'Add to Whipleash'}
      size="md"
      mobileSheet
      modalId="audio-to-tab-save-modal"
      testId="add-to-whipleash-modal"
      footer={
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            data-testid="save-modal-cancel-btn"
            disabled={saving}
            onClick={onClose}
            className="inline-flex min-h-[44px] select-none items-center justify-center rounded-lg border border-border-subtle bg-surface-2 px-4 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-45 fine-md:min-h-[36px]"
          >
            Cancel
          </button>

          <button
            type="button"
            data-testid="save-modal-submit-btn"
            disabled={!canSave}
            onClick={() => void handleSubmit()}
            className="inline-flex min-h-[44px] select-none items-center justify-center gap-1.5 rounded-lg bg-accent-bg px-4 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-inset disabled:cursor-not-allowed disabled:opacity-45 fine-md:min-h-[36px]"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
            <span>{saving ? 'Saving...' : 'Save'}</span>
          </button>
        </div>
      }
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        {/* 2-Tab Switch: Add to existing song | Create new song */}
        <div
          role="tablist"
          aria-label="Save destination"
          className="grid grid-cols-2 rounded-lg border border-border-subtle bg-canvas p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'existing'}
            data-testid="save-tab-existing"
            onClick={() => {
              setActiveTab('existing');
              setSaveError(null);
            }}
            className={`inline-flex min-h-[44px] select-none items-center justify-center rounded-md px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[32px] ${
              activeTab === 'existing' ? ACTIVE_TAB_CLASS : IDLE_TAB_CLASS
            }`}
          >
            Add to existing song
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'new'}
            data-testid="save-tab-new"
            onClick={() => {
              setActiveTab('new');
              setSaveError(null);
            }}
            className={`inline-flex min-h-[44px] select-none items-center justify-center rounded-md px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[32px] ${
              activeTab === 'new' ? ACTIVE_TAB_CLASS : IDLE_TAB_CLASS
            }`}
          >
            Create new song
          </button>
        </div>

        {/* Loading / Storage Error States */}
        {loadingTargets ? (
          <div
            data-testid="save-modal-loading"
            className="flex items-center justify-center gap-2 py-8 text-xs text-ink-secondary"
          >
            <Loader2 className="h-4 w-4 animate-spin text-accent" />
            <span>Loading your songbook...</span>
          </div>
        ) : loadError ? (
          <div
            role="alert"
            data-testid="save-modal-load-error"
            className="rounded-lg border border-danger-border bg-danger-soft px-3.5 py-3 text-xs leading-relaxed text-danger"
          >
            {loadError}
          </div>
        ) : activeTab === 'existing' ? (
          /* Tab 1: Add to existing song */
          <div data-testid="save-panel-existing" className="space-y-2.5">
            {songs.length === 0 ? (
              <div className="rounded-lg border border-border-subtle bg-canvas px-4 py-6 text-center">
                <p className="text-xs text-ink-secondary">No songs in your songbook yet.</p>
                <button
                  type="button"
                  onClick={() => setActiveTab('new')}
                  className="mt-2 inline-flex min-h-[44px] select-none items-center justify-center rounded-lg border border-border-strong bg-surface-2 px-3 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover fine-md:min-h-[32px]"
                >
                  Create new song
                </button>
              </div>
            ) : (
              <>
                <div className="relative">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    aria-label="Search existing songs"
                    data-testid="save-existing-search-input"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search by title or artist"
                    className="min-h-[44px] w-full rounded-lg border border-border-subtle bg-canvas pl-8 pr-3 text-xs text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base fine-md:min-h-[34px]"
                  />
                </div>

                <div
                  role="listbox"
                  aria-label="Songs"
                  data-testid="save-existing-song-list"
                  className="max-h-52 divide-y divide-border-subtle overflow-y-auto rounded-lg border border-border-subtle bg-canvas"
                >
                  {filteredSongs.length === 0 ? (
                    <div className="px-3.5 py-5 text-center text-xs text-ink-secondary">
                      No matching songs.
                    </div>
                  ) : (
                    filteredSongs.map((song) => {
                      const selected = song.id === selectedSongId;
                      return (
                        <button
                          key={song.id}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          data-testid={`save-song-option-${song.id}`}
                          onClick={() => setSelectedSongId(song.id)}
                          className={`flex min-h-[44px] w-full select-none items-center justify-between gap-2 px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent fine-md:min-h-[38px] ${
                            selected ? 'bg-surface-2' : 'hover:bg-surface-2/60'
                          }`}
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-xs font-medium text-ink-primary">
                              {song.title}
                            </span>
                            {song.artist && (
                              <span className="block truncate text-[11px] text-ink-secondary">
                                {song.artist}
                              </span>
                            )}
                          </span>
                          {selected && (
                            <Check className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
                          )}
                        </button>
                      );
                    })
                  )}
                </div>
              </>
            )}
          </div>
        ) : (
          /* Tab 2: Create new song */
          <div data-testid="save-panel-new" className="space-y-3">
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-ink-secondary">
                Song title
              </span>
              <input
                type="text"
                data-testid="save-new-title-input"
                value={newSongTitle}
                onChange={(e) => setNewSongTitle(e.target.value)}
                placeholder="Song title"
                className="min-h-[44px] w-full rounded-lg border border-border-subtle bg-canvas px-3 text-xs text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base fine-md:min-h-[36px]"
              />
            </label>

            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-ink-secondary">Folder</span>
              <select
                aria-label="Folder"
                data-testid="save-new-folder-select"
                value={newSongFolderId ?? ''}
                onChange={(e) => setNewSongFolderId(e.target.value || null)}
                className="min-h-[44px] w-full rounded-lg border border-border-subtle bg-canvas px-3 text-xs text-ink-primary focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base fine-md:min-h-[36px]"
              >
                <option value="">Unfiled</option>
                {folders.map((folder) => (
                  <option key={folder.id} value={folder.id}>
                    {folder.name}
                  </option>
                ))}
              </select>
            </label>

            <p
              data-testid="save-new-metadata-summary"
              className="text-xs text-ink-secondary tabular-nums"
            >
              {metadataSummary}
            </p>

            {/* Cloud-connected Keep on this device only checkbox (5B1; strictly hidden when no cloud sync is connected) */}
            {hasCloudSyncConnected && (
              <div className="overflow-hidden rounded-lg border border-border-subtle bg-canvas">
                <label className="flex min-h-[44px] cursor-pointer select-none items-center gap-3 px-3 py-2 fine-md:min-h-[38px]">
                  <input
                    type="checkbox"
                    data-testid="save-new-local-only-checkbox"
                    checked={keepLocalOnly}
                    onChange={(e) => setKeepLocalOnly(e.target.checked)}
                    className="h-4 w-4 shrink-0 accent-[var(--accent-bg)]"
                  />
                  <span className="min-w-0 flex-1 text-xs font-medium text-ink-primary">
                    Keep on this device only
                  </span>
                </label>
              </div>
            )}
          </div>
        )}

        {/* Quiet Inline Lead Guitar | Rhythm Guitar Role Choice (3D1) */}
        {includesGuitarTrack && !loadingTargets && !loadError && (
          <div
            data-testid="save-guitar-role-section"
            className="flex flex-wrap items-center justify-between gap-2"
          >
            <span className="text-xs font-medium text-ink-secondary">Guitar part</span>
            <div
              role="radiogroup"
              aria-label="Guitar part"
              className="inline-flex shrink-0 items-center rounded-lg border border-border-subtle bg-canvas p-0.5"
            >
              <button
                type="button"
                role="radio"
                aria-checked={guitarRole === 'lead-guitar'}
                data-testid="save-guitar-role-lead"
                onClick={() => setGuitarRole('lead-guitar')}
                className={`inline-flex min-h-[44px] select-none items-center justify-center rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[30px] ${
                  guitarRole === 'lead-guitar' ? ACTIVE_TAB_CLASS : IDLE_TAB_CLASS
                }`}
              >
                Lead Guitar
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={guitarRole === 'rhythm-guitar'}
                data-testid="save-guitar-role-rhythm"
                onClick={() => setGuitarRole('rhythm-guitar')}
                className={`inline-flex min-h-[44px] select-none items-center justify-center rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[30px] ${
                  guitarRole === 'rhythm-guitar' ? ACTIVE_TAB_CLASS : IDLE_TAB_CLASS
                }`}
              >
                Rhythm Guitar
              </button>
            </div>
          </div>
        )}

        {/* Multi-Track Selection Checkboxes (Guitar / Bass saved strictly as separate blocks) */}
        {isMultiTrack && multiTracks && (
          <div data-testid="save-tracks-section" className="space-y-1.5">
            <div className="text-xs font-medium text-ink-secondary">Tracks</div>
            <div className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle bg-canvas">
              {multiTracks.map((track) => {
                const isEmptyTrack = track.draft.totalNoteCount === 0;
                const checked = Boolean(selectedTracks[track.instrument]);
                return (
                  <label
                    key={track.instrument}
                    className={`flex min-h-[44px] select-none items-center gap-3 px-3 py-2 fine-md:min-h-[38px] ${
                      isEmptyTrack ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
                    }`}
                  >
                    <input
                      type="checkbox"
                      data-testid={`save-track-${track.instrument}-checkbox`}
                      checked={checked}
                      disabled={isEmptyTrack}
                      onChange={(e) =>
                        setSelectedTracks((prev) => ({
                          ...prev,
                          [track.instrument]: e.target.checked,
                        }))
                      }
                      className="h-4 w-4 shrink-0 accent-[var(--accent-bg)]"
                    />
                    <span className="min-w-0 flex-1 text-xs font-medium text-ink-primary">
                      {getTrackShortName(track.instrument)}
                    </span>
                    <span className="shrink-0 text-[11px] text-ink-secondary tabular-nums">
                      {isEmptyTrack
                        ? track.instrument === 'drums'
                          ? 'No hits'
                          : 'No notes'
                        : track.instrument === 'drums'
                          ? `${track.draft.totalNoteCount} ${track.draft.totalNoteCount === 1 ? 'hit' : 'hits'}`
                          : `${track.draft.totalNoteCount} ${track.draft.totalNoteCount === 1 ? 'note' : 'notes'}`}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        {/* Shared Format Checkboxes */}
        <div className="space-y-1.5">
          <div className="text-xs font-medium text-ink-secondary">Include formats</div>
          <div className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle bg-canvas">
            <label className="flex min-h-[44px] cursor-pointer select-none items-center gap-3 px-3 py-2 fine-md:min-h-[38px]">
              <input
                type="checkbox"
                data-testid="save-format-gp-checkbox"
                checked={includeGp}
                onChange={(e) => setIncludeGp(e.target.checked)}
                className="h-4 w-4 shrink-0 accent-[var(--accent-bg)]"
              />
              <span className="min-w-0 flex-1 text-xs font-medium text-ink-primary">
                {gpCheckboxLabel}
              </span>
            </label>

            {supportsTextFormat && (
              <label className="flex min-h-[44px] cursor-pointer select-none items-center gap-3 px-3 py-2 fine-md:min-h-[38px]">
                <input
                  type="checkbox"
                  data-testid="save-format-text-checkbox"
                  checked={effectiveIncludeText}
                  onChange={(e) => setIncludeText(e.target.checked)}
                  className="h-4 w-4 shrink-0 accent-[var(--accent-bg)]"
                />
                <span className="min-w-0 flex-1 text-xs font-medium text-ink-primary">
                  Editable text tab
                </span>
              </label>
            )}

            {supportsChordsFormat && (
              <label className="flex min-h-[44px] cursor-pointer select-none items-center gap-3 px-3 py-2 fine-md:min-h-[38px]">
                <input
                  type="checkbox"
                  data-testid="save-format-chords-checkbox"
                  checked={effectiveIncludeChords}
                  onChange={(e) => setIncludeChords(e.target.checked)}
                  className="h-4 w-4 shrink-0 accent-[var(--accent-bg)]"
                />
                <span className="min-w-0 flex-1 text-xs font-medium text-ink-primary">
                  Chord progression
                </span>
              </label>
            )}
          </div>
        </div>

        {/* Save Error Banner */}
        {saveError && (
          <div
            role="alert"
            data-testid="save-modal-error"
            className="rounded-lg border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs leading-relaxed text-danger"
          >
            {saveError}
          </div>
        )}
      </form>
    </Modal>
  );
}
