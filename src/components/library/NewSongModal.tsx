import { useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronDown, ChevronUp, ImagePlus, Plus, Trash2 } from 'lucide-react';
import { useAllTags, useFolders, useSongs } from '../../db/hooks';
import { TUNING_PRESETS } from '../../db/schema';
import { createSong, setSongCover } from '../../db/mutations';
import { useLibraryFilter } from '../../context/LibraryFilterContext';
import { useMusicPrefs } from '../../context/MusicPrefsContext';
import { normalizeKeyToCanonical } from '../../music/pitch';
import { normalizeStartingNoteToCanonical } from '../../music/startingNote';
import { formatUserError } from '../../utils/errors';
import { createEmptyBlueprintBlocks, formatBlueprintSummary } from '../../utils/folderBlueprint';
import { Modal } from '../ui/Modal';
import { TagInput } from './TagInput';

function NewSongModalContent() {
  const navigate = useNavigate();
  const folders = useFolders();
  const songs = useSongs();
  const allTags = useAllTags(songs);
  const { closeNewSongModal, activeFolderId } = useLibraryFilter();
  const { chordNotation } = useMusicPrefs();

  const titleInputRef = useRef<HTMLInputElement>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);
  const pendingTagRef = useRef('');

  const [title, setTitle] = useState('');
  const [folderId, setFolderId] = useState<string | null>(() =>
    activeFolderId === 'all' || activeFolderId === 'unfiled' ? null : activeFolderId,
  );
  const [useBlankSong, setUseBlankSong] = useState(false);

  const selectedFolder = useMemo(
    () => (folderId ? folders.find((f) => f.id === folderId) ?? null : null),
    [folderId, folders],
  );
  const activeBlueprint = selectedFolder?.defaultBlueprint ?? null;
  const blueprintSummary = useMemo(
    () => (activeBlueprint ? formatBlueprintSummary(activeBlueprint) : ''),
    [activeBlueprint],
  );

  // Reset one-off Blank toggle whenever the user picks a different folder
  useEffect(() => {
    setUseBlankSong(false);
  }, [folderId]);

  // Collapsible "+ More Details" drawer (fast <10s Title + Folder default)
  const [moreDetailsOpen, setMoreDetailsOpen] = useState(false);
  const [artist, setArtist] = useState('');
  const [keySignature, setKeySignature] = useState('');
  const [bpm, setBpm] = useState('');
  const [tuning, setTuning] = useState('');
  const [startingNote, setStartingNote] = useState('');
  const [endingNote, setEndingNote] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [coverPreviewUrl, setCoverPreviewUrl] = useState<string | null>(null);

  const [creating, setCreating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setFolderId(activeFolderId === 'all' || activeFolderId === 'unfiled' ? null : activeFolderId);
  }, [activeFolderId]);

  useEffect(() => {
    if (!coverFile) {
      setCoverPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(coverFile);
    setCoverPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [coverFile]);

  const suggestionLabels = allTags.map((t) => t.label);

  const handleCoverPick = (e: ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0] ?? null;
    e.target.value = '';
    if (picked) {
      setCoverFile(picked);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedTitle = title.trim();
    if (!trimmedTitle || creating) return;

    setCreating(true);
    setErrorMsg(null);
    try {
      const pendingParts = pendingTagRef.current
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      const finalTags = [...tags, ...pendingParts];

      const bpmNum = bpm.trim() === '' ? undefined : Number(bpm);
      const applyBlueprint = activeBlueprint !== null && !useBlankSong;

      const song = await createSong({
        title: trimmedTitle,
        folderId,
        tags: finalTags,
        blocks: applyBlueprint ? createEmptyBlueprintBlocks(activeBlueprint) : undefined,
        metadata: {
          artist: artist.trim() || undefined,
          key: normalizeKeyToCanonical(keySignature, chordNotation),
          bpm: bpmNum !== undefined && Number.isFinite(bpmNum) ? bpmNum : undefined,
          tuning: tuning.trim() || (applyBlueprint ? activeBlueprint.tuning : undefined),
          instrument: applyBlueprint ? activeBlueprint.instrument : undefined,
          timeSignature: applyBlueprint ? activeBlueprint.timeSignature : undefined,
          startingNote: normalizeStartingNoteToCanonical(startingNote, chordNotation),
          endingNote: normalizeStartingNoteToCanonical(endingNote, chordNotation),
        },
      });

      if (coverFile) {
        try {
          await setSongCover(song.id, coverFile);
        } catch (coverErr) {
          // Song is already saved safely; report cover error before closing? Better to log & open song
          console.error('Failed to set initial song cover:', coverErr);
        }
      }

      closeNewSongModal();
      navigate(`/songs/${song.id}`);
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Failed to create song.'));
    } finally {
      setCreating(false);
    }
  };

  return (
    <Modal
      open
      onClose={closeNewSongModal}
      title="New Song"
      size="md"
      mobileSheet
      modalId="new-song-modal"
      testId="new-song-modal"
      initialFocusRef={titleInputRef}
      footer={
        <div className="flex items-center justify-between gap-2">
          <span className="hidden text-[11px] text-ink-secondary sm:inline">
            Press Enter to create &amp; open
          </span>
          <div className="flex w-full items-center justify-end gap-2 sm:w-auto">
            <button
              type="button"
              onClick={closeNewSongModal}
              className="min-h-[44px] rounded-md px-3 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary md:min-h-[32px]"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="new-song-form"
              data-testid="new-song-submit-btn"
              disabled={!title.trim() || creating}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-accent-bg px-3.5 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:cursor-not-allowed disabled:opacity-50 md:min-h-[32px]"
            >
              <Plus className="h-3.5 w-3.5 stroke-[2.5]" />
              <span>{creating ? 'Creating…' : 'Create Song'}</span>
            </button>
          </div>
        </div>
      }
    >
      <form id="new-song-form" onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
        {/* Fast <10s Default Capture: Title + Folder */}
        <div>
          <label
            htmlFor="new-song-title"
            className="mb-1 block text-xs font-medium text-ink-primary"
          >
            Title <span className="text-accent">*</span>
          </label>
          <input
            ref={titleInputRef}
            id="new-song-title"
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Song title…"
            className="w-full rounded-md border border-border-subtle bg-canvas px-3 py-2 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30 max-md:text-base"
          />
        </div>

        <div>
          <label
            htmlFor="new-song-folder"
            className="mb-1 block text-xs font-medium text-ink-secondary"
          >
            Folder
          </label>
          <select
            id="new-song-folder"
            value={folderId ?? ''}
            onChange={(e) => setFolderId(e.target.value || null)}
            className="w-full rounded-md border border-border-subtle bg-canvas px-2.5 py-2 text-sm text-ink-primary focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30 max-md:text-base"
          >
            <option value="">Unfiled</option>
            {folders.map((folder) => (
              <option key={folder.id} value={folder.id}>
                {folder.name}
              </option>
            ))}
          </select>

          {activeBlueprint && blueprintSummary && (
            <div
              data-testid="new-song-blueprint-summary"
              className="mt-1.5 flex items-center justify-between gap-2 text-xs text-ink-secondary"
            >
              <span className="min-w-0 truncate">
                {useBlankSong ? 'Creating a blank song' : `Folder default: ${blueprintSummary}`}
              </span>
              <button
                type="button"
                data-testid="new-song-blueprint-blank-toggle"
                onClick={() => setUseBlankSong((v) => !v)}
                className="min-h-[44px] shrink-0 select-none rounded-md px-2 text-xs font-medium text-accent transition-colors hover:bg-surface-2 md:min-h-[24px] md:px-1.5"
              >
                {useBlankSong ? 'Use default' : 'Blank'}
              </button>
            </div>
          )}
        </div>

        {/* 1-Click Collapsible "+ More Details" Drawer */}
        <div className="rounded-lg border border-border-subtle bg-inset">
          <button
            type="button"
            data-testid="new-song-more-details-toggle"
            aria-expanded={moreDetailsOpen}
            onClick={() => setMoreDetailsOpen((v) => !v)}
            className="flex min-h-[44px] w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-ink-secondary transition-colors hover:text-ink-primary md:min-h-[36px]"
          >
            <span>+ More Details (Artist, Key, BPM, Tuning, Start/End Note, Cover)</span>
            {moreDetailsOpen ? (
              <ChevronUp className="h-4 w-4 shrink-0 text-ink-muted" />
            ) : (
              <ChevronDown className="h-4 w-4 shrink-0 text-ink-muted" />
            )}
          </button>

          {moreDetailsOpen && (
            <div className="space-y-3 border-t border-border-subtle p-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label
                    htmlFor="new-song-artist"
                    className="mb-1 block text-xs font-medium text-ink-secondary"
                  >
                    Artist
                  </label>
                  <input
                    id="new-song-artist"
                    type="text"
                    value={artist}
                    onChange={(e) => setArtist(e.target.value)}
                    placeholder="Band or artist…"
                    className="w-full rounded-md border border-border-subtle bg-canvas px-2.5 py-1.5 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30 max-md:text-base"
                  />
                </div>

                <div>
                  <label
                    htmlFor="new-song-key"
                    className="mb-1 block text-xs font-medium text-ink-secondary"
                  >
                    Key
                  </label>
                  <input
                    id="new-song-key"
                    type="text"
                    value={keySignature}
                    onChange={(e) => setKeySignature(e.target.value)}
                    placeholder="e.g. Am, F#m, D"
                    className="w-full rounded-md border border-border-subtle bg-canvas px-2.5 py-1.5 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30 max-md:text-base"
                  />
                </div>

                <div>
                  <label
                    htmlFor="new-song-bpm"
                    className="mb-1 block text-xs font-medium text-ink-secondary"
                  >
                    BPM (30–300)
                  </label>
                  <input
                    id="new-song-bpm"
                    type="number"
                    min={30}
                    max={300}
                    inputMode="numeric"
                    value={bpm}
                    onChange={(e) => setBpm(e.target.value)}
                    placeholder="e.g. 120"
                    className="w-full rounded-md border border-border-subtle bg-canvas px-2.5 py-1.5 text-sm text-ink-primary tabular-nums placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30 max-md:text-base"
                  />
                </div>

                <div>
                  <label
                    htmlFor="new-song-starting-note"
                    className="mb-1 block text-xs font-medium text-ink-secondary"
                  >
                    Starting Note
                  </label>
                  <input
                    id="new-song-starting-note"
                    type="text"
                    value={startingNote}
                    onChange={(e) => setStartingNote(e.target.value)}
                    placeholder="e.g. F#4 (vocal)"
                    className="w-full rounded-md border border-border-subtle bg-canvas px-2.5 py-1.5 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30 max-md:text-base"
                  />
                </div>

                <div>
                  <label
                    htmlFor="new-song-ending-note"
                    className="mb-1 block text-xs font-medium text-ink-secondary"
                  >
                    Ending Note
                  </label>
                  <input
                    id="new-song-ending-note"
                    type="text"
                    value={endingNote}
                    onChange={(e) => setEndingNote(e.target.value)}
                    placeholder="e.g. Em (hold)"
                    className="w-full rounded-md border border-border-subtle bg-canvas px-2.5 py-1.5 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30 max-md:text-base"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="new-song-tuning"
                  className="mb-1 block text-xs font-medium text-ink-secondary"
                >
                  Tuning
                </label>
                <div className="mb-1.5 flex flex-wrap gap-1">
                  {TUNING_PRESETS.map((preset) => {
                    const active = tuning.trim().toLowerCase() === preset.toLowerCase();
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setTuning(active ? '' : preset)}
                        className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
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
                  id="new-song-tuning"
                  type="text"
                  value={tuning}
                  onChange={(e) => setTuning(e.target.value)}
                  placeholder="Or custom tuning…"
                  className="w-full rounded-md border border-border-subtle bg-canvas px-2.5 py-1.5 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30 max-md:text-base"
                />
              </div>

              <div>
                <label
                  htmlFor="new-song-tags"
                  className="mb-1 block text-xs font-medium text-ink-secondary"
                >
                  Tags <span className="text-ink-muted">(comma or Enter)</span>
                </label>
                <TagInput
                  id="new-song-tags"
                  value={tags}
                  onChange={setTags}
                  suggestions={suggestionLabels}
                  onDraftChange={(d) => {
                    pendingTagRef.current = d;
                  }}
                />
              </div>

              {/* Optional Cover Art Picker */}
              <div className="flex items-center justify-between gap-3 rounded-lg border border-border-subtle bg-canvas p-2.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <div className="relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border-subtle bg-surface-2 text-ink-muted">
                    {coverPreviewUrl ? (
                      <>
                        <img
                          src={coverPreviewUrl}
                          alt="Cover preview"
                          className="h-full w-full object-cover"
                        />
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 rounded-md ring-1 ring-inset ring-white/10 light:ring-black/10"
                        />
                      </>
                    ) : (
                      <ImagePlus className="h-4 w-4" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-ink-primary">Cover Art</p>
                    <p className="truncate text-[11px] text-ink-secondary">
                      {coverFile ? coverFile.name : 'Optional square thumbnail'}
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <input
                    ref={coverInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif"
                    onChange={handleCoverPick}
                    className="hidden"
                    aria-hidden="true"
                    tabIndex={-1}
                  />
                  <button
                    type="button"
                    data-testid="new-song-cover-pick-btn"
                    onClick={() => coverInputRef.current?.click()}
                    className="rounded-md border border-border-subtle bg-surface-2 px-2.5 py-1.5 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover"
                  >
                    {coverFile ? 'Change' : 'Choose'}
                  </button>
                  {coverFile && (
                    <button
                      type="button"
                      onClick={() => setCoverFile(null)}
                      aria-label="Remove chosen cover"
                      className="rounded-md p-1.5 text-ink-secondary hover:bg-surface-2 hover:text-danger"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        {errorMsg && (
          <p role="alert" className="text-xs text-danger">
            {errorMsg}
          </p>
        )}
      </form>
    </Modal>
  );
}

export function NewSongModal() {
  const { isNewSongOpen } = useLibraryFilter();
  if (!isNewSongOpen) return null;
  return <NewSongModalContent />;
}
