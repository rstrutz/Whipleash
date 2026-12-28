import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronDown, ChevronUp, ImagePlus, Music2, Plus, Search, Trash2 } from 'lucide-react';
import { useAllTags, useFolders, useSongs } from '../../db/hooks';
import { TUNING_PRESETS, type KnownSongBlock } from '../../db/schema';
import { createSong, setSongCover, setSongProcessedCover } from '../../db/mutations';
import {
  useLibraryFilter,
  type NewSongModalMode,
} from '../../context/LibraryFilterContext';
import { useMusicPrefs } from '../../context/MusicPrefsContext';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { normalizeKeyToCanonical } from '../../music/pitch';
import { normalizeStartingNoteToCanonical } from '../../music/startingNote';
import { formatUserError } from '../../utils/errors';
import { createEmptyBlueprintBlocks, formatBlueprintSummary } from '../../utils/folderBlueprint';
import {
  analyzePreviewAudioUrl,
  fetchAndDownscaleRemoteCover,
  pickBestLrclibMatch,
  searchItunesTracks,
  searchLrclibLyrics,
  type ItunesTrackCandidate,
} from '../../utils/intake/onlineAutoFill';
import { markTemplateLookupPending } from '../../utils/templateLookupPending';
import { Modal } from '../ui/Modal';
import { TagInput } from './TagInput';

const TEMPLATE_SEARCH_DEBOUNCE_MS = 280;
const TEMPLATE_SEARCH_MIN_CHARS = 2;

/**
 * Isolated tag suggestions child so `useSongs()` is subscribed ONLY while
 * Blank song "+ More Details" is actively expanded (Guardrail #6).
 */
function BlankSongTagsField({
  value,
  onChange,
  onDraftChange,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  onDraftChange: (draft: string) => void;
}) {
  const songs = useSongs();
  const allTags = useAllTags(songs);
  const suggestionLabels = useMemo(() => allTags.map((t) => t.label), [allTags]);

  return (
    <TagInput
      id="new-song-tags"
      value={value}
      onChange={onChange}
      suggestions={suggestionLabels}
      onDraftChange={onDraftChange}
    />
  );
}

function TemplateSearchSkeleton() {
  return (
    <div
      data-testid="template-search-skeleton"
      aria-busy="true"
      aria-label="Searching songs"
      className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle bg-canvas"
    >
      {[0, 1, 2, 3].map((idx) => (
        <div key={idx} className="flex min-h-[56px] items-center gap-3 px-3 py-2">
          <div className="h-10 w-10 shrink-0 rounded-md bg-surface-2" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="h-3.5 w-3/5 rounded bg-surface-2" />
            <div className="h-3 w-2/5 rounded bg-surface-2" />
          </div>
          <div className="h-3 w-8 shrink-0 rounded bg-surface-2" />
        </div>
      ))}
    </div>
  );
}

/**
 * Merges optional starter lyrics with optional Folder blueprint blocks without
 * ever creating a duplicate Lyrics block.
 */
function buildTemplateSongBlocks(
  blueprintBlocks: KnownSongBlock[] | undefined,
  starterLyrics: string | null,
): KnownSongBlock[] | undefined {
  const base = blueprintBlocks ? blueprintBlocks.slice() : [];
  const trimmedLyrics = starterLyrics?.trim() ?? '';

  if (trimmedLyrics) {
    const existingLyricsIdx = base.findIndex((b) => b.type === 'lyrics');
    if (existingLyricsIdx >= 0) {
      const existing = base[existingLyricsIdx];
      if (existing.type === 'lyrics') {
        base[existingLyricsIdx] = { ...existing, content: trimmedLyrics };
      }
    } else {
      base.unshift({
        id: crypto.randomUUID(),
        type: 'lyrics',
        title: '',
        content: trimmedLyrics,
      });
    }
  }

  return base.length > 0 ? base : undefined;
}

function NewSongModalContent({ initialMode }: { initialMode: NewSongModalMode }) {
  const navigate = useNavigate();
  const folders = useFolders();
  const { closeNewSongModal, activeFolderId } = useLibraryFilter();
  const { chordNotation } = useMusicPrefs();
  const isOnline = useOnlineStatus();

  const [mode, setMode] = useState<NewSongModalMode>(initialMode);

  const titleInputRef = useRef<HTMLInputElement>(null);
  const templateSearchInputRef = useRef<HTMLInputElement>(null);
  const confirmTitleInputRef = useRef<HTMLInputElement>(null);
  const coverInputRef = useRef<HTMLInputElement>(null);
  const pendingTagRef = useRef('');

  // Shared Folder + Blueprint state
  const [folderId, setFolderId] = useState<string | null>(() =>
    activeFolderId === 'all' || activeFolderId === 'unfiled' ? null : activeFolderId,
  );
  const [useBlankBlueprint, setUseBlankBlueprint] = useState(false);

  const selectedFolder = useMemo(
    () => (folderId ? folders.find((f) => f.id === folderId) ?? null : null),
    [folderId, folders],
  );
  const activeBlueprint = selectedFolder?.defaultBlueprint ?? null;
  const blueprintSummary = useMemo(
    () => (activeBlueprint ? formatBlueprintSummary(activeBlueprint) : ''),
    [activeBlueprint],
  );

  useEffect(() => {
    setFolderId(activeFolderId === 'all' || activeFolderId === 'unfiled' ? null : activeFolderId);
  }, [activeFolderId]);

  useEffect(() => {
    setUseBlankBlueprint(false);
  }, [folderId]);

  // Blank song fields
  const [title, setTitle] = useState('');
  const [moreDetailsOpen, setMoreDetailsOpen] = useState(false);
  const [artist, setArtist] = useState('');
  const [keySignature, setKeySignature] = useState('');
  const [bpm, setBpm] = useState('');
  const [duration, setDuration] = useState('');
  const [tuning, setTuning] = useState('');
  const [startingNote, setStartingNote] = useState('');
  const [endingNote, setEndingNote] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [coverPreviewUrl, setCoverPreviewUrl] = useState<string | null>(null);

  // Search template state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<ItunesTrackCandidate[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchCompleted, setSearchCompleted] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [highlightedIdx, setHighlightedIdx] = useState(-1);

  // Template confirm state (inline swap in the same modal panel)
  const [selectedCandidate, setSelectedCandidate] = useState<ItunesTrackCandidate | null>(null);
  const [confirmTitle, setConfirmTitle] = useState('');
  const [confirmArtist, setConfirmArtist] = useState('');
  const [confirmDuration, setConfirmDuration] = useState('');
  const [confirmBpm, setConfirmBpm] = useState('');
  const [confirmKey, setConfirmKey] = useState('');
  const [starterLyrics, setStarterLyrics] = useState<string | null>(null);
  const [includeLyrics, setIncludeLyrics] = useState(true);

  const confirmBpmTouchedRef = useRef(false);
  const confirmKeyTouchedRef = useRef(false);
  const searchAbortRef = useRef<AbortController | null>(null);
  const lyricsAbortRef = useRef<AbortController | null>(null);
  const previewAbortRef = useRef<AbortController | null>(null);

  const [creating, setCreating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const abortTemplateEnrichment = useCallback(() => {
    lyricsAbortRef.current?.abort();
    lyricsAbortRef.current = null;
    previewAbortRef.current?.abort();
    previewAbortRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      searchAbortRef.current?.abort();
      abortTemplateEnrichment();
    };
  }, [abortTemplateEnrichment]);

  useEffect(() => {
    if (!coverFile) {
      setCoverPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(coverFile);
    setCoverPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [coverFile]);

  // Execute catalog search with stale-request abort
  const runTemplateSearch = useCallback(
    async (rawQuery: string) => {
      const trimmed = rawQuery.trim();
      searchAbortRef.current?.abort();

      if (trimmed.length < TEMPLATE_SEARCH_MIN_CHARS || !isOnline) {
        setSearchLoading(false);
        setSearchCompleted(false);
        setSearchResults([]);
        setSearchError(null);
        setHighlightedIdx(-1);
        return;
      }

      const controller = new AbortController();
      searchAbortRef.current = controller;
      setSearchLoading(true);
      setSearchError(null);

      try {
        const results = await searchItunesTracks(trimmed, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setSearchResults(results);
        setSearchCompleted(true);
        setHighlightedIdx(results.length > 0 ? 0 : -1);
      } catch (err) {
        if (controller.signal.aborted) return;
        setSearchResults([]);
        setSearchCompleted(false);
        setSearchError(formatUserError(err, 'Could not search songs right now.'));
      } finally {
        if (!controller.signal.aborted) {
          setSearchLoading(false);
        }
      }
    },
    [isOnline],
  );

  // Debounced search effect (only when actively on Search step & online)
  useEffect(() => {
    if (mode !== 'template' || selectedCandidate !== null || !isOnline) return;
    const trimmed = searchQuery.trim();
    if (trimmed.length < TEMPLATE_SEARCH_MIN_CHARS) {
      searchAbortRef.current?.abort();
      setSearchLoading(false);
      setSearchCompleted(false);
      setSearchResults([]);
      setSearchError(null);
      setHighlightedIdx(-1);
      return;
    }

    const timer = window.setTimeout(() => {
      void runTemplateSearch(trimmed);
    }, TEMPLATE_SEARCH_DEBOUNCE_MS);

    return () => window.clearTimeout(timer);
  }, [mode, selectedCandidate, isOnline, searchQuery, runTemplateSearch]);

  // Focus active mode's primary field when switching modes or steps
  const handleSwitchMode = (nextMode: NewSongModalMode) => {
    if (nextMode === mode) return;
    setErrorMsg(null);
    if (nextMode === 'blank') {
      searchAbortRef.current?.abort();
      abortTemplateEnrichment();
    }
    setMode(nextMode);
    window.requestAnimationFrame(() => {
      if (nextMode === 'blank') {
        titleInputRef.current?.focus();
      } else if (selectedCandidate) {
        confirmTitleInputRef.current?.focus();
      } else {
        templateSearchInputRef.current?.focus();
      }
    });
  };

  const handleSelectCandidate = useCallback(
    (cand: ItunesTrackCandidate) => {
      abortTemplateEnrichment();
      setErrorMsg(null);
      setSelectedCandidate(cand);
      setConfirmTitle(cand.trackName);
      setConfirmArtist(cand.artistName);
      setConfirmDuration(cand.duration ?? '');
      setConfirmBpm('');
      setConfirmKey('');
      confirmBpmTouchedRef.current = false;
      confirmKeyTouchedRef.current = false;
      setStarterLyrics(null);
      setIncludeLyrics(true);

      // 1. Quiet background starter lyrics lookup (shows checkbox ONLY if found)
      const lyricsController = new AbortController();
      lyricsAbortRef.current = lyricsController;
      void searchLrclibLyrics(
        { title: cand.trackName, artist: cand.artistName || undefined },
        { signal: lyricsController.signal },
      )
        .then((candidates) => {
          if (lyricsController.signal.aborted) return;
          const best = pickBestLrclibMatch(candidates, {
            title: cand.trackName,
            artist: cand.artistName || undefined,
            duration: cand.duration,
          });
          if (best?.plainLyrics.trim()) {
            setStarterLyrics(best.plainLyrics.trim());
            setIncludeLyrics(true);
          }
        })
        .catch(() => {
          // Omit checkbox silently when lyrics lookup fails
        });

      // 2. Quiet background local BPM + key estimation from 30s preview (never blocks Create song)
      if (cand.previewUrl) {
        const previewController = new AbortController();
        previewAbortRef.current = previewController;
        void analyzePreviewAudioUrl(cand.previewUrl, { signal: previewController.signal })
          .then((analysis) => {
            if (previewController.signal.aborted || !analysis) return;
            if (analysis.bpm !== undefined && !confirmBpmTouchedRef.current) {
              setConfirmBpm(String(analysis.bpm));
            }
            if (analysis.key && !confirmKeyTouchedRef.current) {
              setConfirmKey(analysis.key);
            }
          })
          .catch(() => {
            // Silent fallback when preview is unavailable or blocked
          });
      }

      window.requestAnimationFrame(() => {
        confirmTitleInputRef.current?.focus();
      });
    },
    [abortTemplateEnrichment],
  );

  const handleBackToResults = () => {
    abortTemplateEnrichment();
    setSelectedCandidate(null);
    setStarterLyrics(null);
    setErrorMsg(null);
    window.requestAnimationFrame(() => {
      templateSearchInputRef.current?.focus();
    });
  };

  const handleSearchInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' && searchResults.length > 0) {
      e.preventDefault();
      setHighlightedIdx((prev) => (prev + 1) % searchResults.length);
    } else if (e.key === 'ArrowUp' && searchResults.length > 0) {
      e.preventDefault();
      setHighlightedIdx((prev) =>
        prev <= 0 ? searchResults.length - 1 : prev - 1,
      );
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (highlightedIdx >= 0 && highlightedIdx < searchResults.length) {
        handleSelectCandidate(searchResults[highlightedIdx]);
      } else if (searchQuery.trim().length >= TEMPLATE_SEARCH_MIN_CHARS) {
        void runTemplateSearch(searchQuery);
      }
    }
  };

  const handleCoverPick = (e: ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0] ?? null;
    e.target.value = '';
    if (picked) {
      setCoverFile(picked);
    }
  };

  const handleBlankSubmit = async (e: FormEvent) => {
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
      const applyBlueprint = activeBlueprint !== null && !useBlankBlueprint;

      const song = await createSong({
        title: trimmedTitle,
        folderId,
        tags: finalTags,
        blocks: applyBlueprint ? createEmptyBlueprintBlocks(activeBlueprint) : undefined,
        metadata: {
          artist: artist.trim() || undefined,
          key: normalizeKeyToCanonical(keySignature, chordNotation),
          bpm: bpmNum !== undefined && Number.isFinite(bpmNum) ? bpmNum : undefined,
          duration: duration.trim() || undefined,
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

  const handleTemplateSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedTitle = confirmTitle.trim();
    if (!trimmedTitle || !selectedCandidate || creating) return;

    // Never wait for background preview audio or lyrics requests on commit
    abortTemplateEnrichment();
    setCreating(true);
    setErrorMsg(null);

    try {
      const applyBlueprint = activeBlueprint !== null && !useBlankBlueprint;
      const blueprintBlocks = applyBlueprint
        ? createEmptyBlueprintBlocks(activeBlueprint)
        : undefined;
      const finalBlocks = buildTemplateSongBlocks(
        blueprintBlocks,
        starterLyrics && includeLyrics ? starterLyrics : null,
      );

      const bpmNum = confirmBpm.trim() === '' ? undefined : Number(confirmBpm);

      const song = await createSong({
        title: trimmedTitle,
        folderId,
        blocks: finalBlocks,
        metadata: {
          artist: confirmArtist.trim() || undefined,
          duration: confirmDuration.trim() || undefined,
          bpm: bpmNum !== undefined && Number.isFinite(bpmNum) ? bpmNum : undefined,
          key: normalizeKeyToCanonical(confirmKey, chordNotation),
          tuning: applyBlueprint ? activeBlueprint.tuning : undefined,
          instrument: applyBlueprint ? activeBlueprint.instrument : undefined,
          timeSignature: applyBlueprint ? activeBlueprint.timeSignature : undefined,
        },
      });

      // Fetch and downscale cover art (<= 30 KB via coverImage.ts) strictly on Create song
      if (selectedCandidate.artworkUrl) {
        try {
          const processed = await fetchAndDownscaleRemoteCover(selectedCandidate.artworkUrl);
          if (processed) {
            await setSongProcessedCover(song.id, processed);
          }
        } catch (coverErr) {
          console.error('Failed to save template cover:', coverErr);
        }
      }

      // Mark device-local pending tab lookup strictly for Search template songs
      markTemplateLookupPending(song.id);

      closeNewSongModal();
      navigate(`/songs/${song.id}`);
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Failed to create song.'));
    } finally {
      setCreating(false);
    }
  };

  const showCreateFooter =
    mode === 'blank' || (mode === 'template' && selectedCandidate !== null);
  const activeFormId = mode === 'blank' ? 'new-song-form' : 'template-song-form';
  const canSubmit =
    mode === 'blank'
      ? title.trim().length > 0 && !creating
      : confirmTitle.trim().length > 0 && selectedCandidate !== null && !creating;

  const initialFocusRef =
    initialMode === 'template' ? templateSearchInputRef : titleInputRef;

  return (
    <Modal
      open
      onClose={closeNewSongModal}
      title="New Song"
      size="lg"
      mobileSheet
      modalId="new-song-modal"
      testId="new-song-modal"
      initialFocusRef={initialFocusRef}
      footer={
        showCreateFooter ? (
          <div className="flex items-center justify-between gap-2">
            <span className="hidden text-[11px] text-ink-secondary sm:inline">
              Press Enter to create &amp; open
            </span>
            <div className="flex w-full items-center justify-end gap-2 sm:w-auto">
              <button
                type="button"
                onClick={closeNewSongModal}
                className="min-h-[44px] rounded-md px-3 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary fine-md:min-h-[32px]"
              >
                Cancel
              </button>
              <button
                type="submit"
                form={activeFormId}
                data-testid="new-song-submit-btn"
                disabled={!canSubmit}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-accent-bg px-3.5 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:cursor-not-allowed disabled:opacity-50 fine-md:min-h-[32px]"
              >
                <Plus className="h-3.5 w-3.5 stroke-[2.5]" />
                <span>{creating ? 'Creating…' : 'Create song'}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-end">
            <button
              type="button"
              onClick={closeNewSongModal}
              className="min-h-[44px] rounded-md px-3 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary fine-md:min-h-[32px]"
            >
              Cancel
            </button>
          </div>
        )
      }
    >
      <div className="space-y-4">
        {/* Neutral 2-Way Mode Switch: Blank song | Search template */}
        <div
          role="tablist"
          aria-label="New song mode"
          className="grid grid-cols-2 gap-1 rounded-lg border border-border-subtle bg-inset p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'blank'}
            data-testid="new-song-mode-blank"
            onClick={() => handleSwitchMode('blank')}
            className={`min-h-[44px] select-none rounded-md px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[32px] ${
              mode === 'blank'
                ? 'bg-surface-2 text-ink-primary ring-1 ring-inset ring-border-strong'
                : 'text-ink-secondary hover:bg-surface-1 hover:text-ink-primary'
            }`}
          >
            Blank song
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'template'}
            data-testid="new-song-mode-template"
            onClick={() => handleSwitchMode('template')}
            className={`min-h-[44px] select-none rounded-md px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:min-h-[32px] ${
              mode === 'template'
                ? 'bg-surface-2 text-ink-primary ring-1 ring-inset ring-border-strong'
                : 'text-ink-secondary hover:bg-surface-1 hover:text-ink-primary'
            }`}
          >
            Search template
          </button>
        </div>

        {mode === 'blank' ? (
          <form id="new-song-form" onSubmit={(e) => void handleBlankSubmit(e)} className="space-y-3.5">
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
                    {useBlankBlueprint
                      ? 'Creating a blank song'
                      : `Folder default: ${blueprintSummary}`}
                  </span>
                  <button
                    type="button"
                    data-testid="new-song-blueprint-blank-toggle"
                    onClick={() => setUseBlankBlueprint((v) => !v)}
                    className="min-h-[44px] shrink-0 select-none rounded-md px-2 text-xs font-medium text-accent transition-colors hover:bg-surface-2 fine-md:min-h-[24px] fine-md:px-1.5"
                  >
                    {useBlankBlueprint ? 'Use default' : 'Blank'}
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
                className="flex min-h-[44px] w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-ink-secondary transition-colors hover:text-ink-primary fine-md:min-h-[36px]"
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
                        htmlFor="new-song-duration"
                        className="mb-1 block text-xs font-medium text-ink-secondary"
                      >
                        Duration (m:ss)
                      </label>
                      <input
                        id="new-song-duration"
                        type="text"
                        value={duration}
                        onChange={(e) => setDuration(e.target.value)}
                        placeholder="e.g. 3:45"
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
                    <BlankSongTagsField
                      value={tags}
                      onChange={setTags}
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
                              width={40}
                              height={40}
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
        ) : !isOnline ? (
          <p
            data-testid="template-search-offline"
            className="py-6 text-sm text-ink-secondary"
          >
            Song search needs an internet connection.
          </p>
        ) : selectedCandidate === null ? (
          /* Step 1: Search step */
          <div className="space-y-3">
            <div className="relative">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted"
              />
              <input
                ref={templateSearchInputRef}
                id="template-search-input"
                type="search"
                data-testid="template-search-input"
                aria-label="Search by song or artist"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={handleSearchInputKeyDown}
                placeholder="Search by song or artist"
                className="min-h-[44px] w-full rounded-md border border-border-subtle bg-canvas py-2 pl-9 pr-3 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30 max-md:text-base fine-md:min-h-[36px] [&::-webkit-search-cancel-button]:appearance-none"
              />
            </div>

            {searchError && (
              <p role="alert" className="text-xs text-danger">
                {searchError}
              </p>
            )}

            {searchLoading ? (
              <TemplateSearchSkeleton />
            ) : searchResults.length > 0 ? (
              <div
                role="listbox"
                aria-label="Song results"
                data-testid="template-search-results"
                className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle bg-canvas"
              >
                {searchResults.map((cand, idx) => {
                  const isHighlighted = idx === highlightedIdx;
                  return (
                    <button
                      key={cand.id}
                      type="button"
                      role="option"
                      aria-selected={isHighlighted}
                      data-testid="template-search-row"
                      onClick={() => handleSelectCandidate(cand)}
                      onMouseEnter={() => setHighlightedIdx(idx)}
                      className={`flex min-h-[56px] w-full select-none items-center gap-3 px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${
                        isHighlighted ? 'bg-surface-2' : 'hover:bg-surface-2'
                      }`}
                    >
                      <div className="relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-md bg-surface-2 text-ink-muted">
                        <Music2 className="h-4 w-4" aria-hidden="true" />
                        {cand.artworkUrl && (
                          <img
                            src={cand.artworkUrl}
                            alt=""
                            width={40}
                            height={40}
                            loading="lazy"
                            decoding="async"
                            onError={(e) => {
                              e.currentTarget.style.display = 'none';
                            }}
                            className="absolute inset-0 h-full w-full object-cover"
                          />
                        )}
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-white/10 light:ring-black/10"
                        />
                      </div>

                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-ink-primary">
                          {cand.trackName}
                        </p>
                        {cand.artistName && (
                          <p className="truncate text-xs text-ink-secondary">
                            {cand.artistName}
                          </p>
                        )}
                      </div>

                      {cand.duration && (
                        <span className="shrink-0 text-xs text-ink-secondary tabular-nums">
                          {cand.duration}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ) : searchCompleted ? (
              <p
                data-testid="template-search-empty"
                className="py-6 text-sm text-ink-secondary"
              >
                No matching songs found.
              </p>
            ) : null}
          </div>
        ) : (
          /* Step 2: Inline Confirm step (zero nested modals) */
          <form
            id="template-song-form"
            data-testid="template-confirm-form"
            onSubmit={(e) => void handleTemplateSubmit(e)}
            className="space-y-3.5"
          >
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                data-testid="template-back-btn"
                onClick={handleBackToResults}
                className="inline-flex min-h-[44px] select-none items-center rounded-md px-1.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary fine-md:min-h-[32px]"
              >
                ‹ Back to results
              </button>
            </div>

            <div className="space-y-2.5">
              <div className="flex items-end gap-3">
                <div
                  data-testid="template-confirm-cover"
                  className="relative flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-surface-2 text-ink-muted"
                >
                  <Music2 className="h-5 w-5" aria-hidden="true" />
                  {selectedCandidate.artworkUrl && (
                    <img
                      src={selectedCandidate.artworkUrl}
                      alt=""
                      width={48}
                      height={48}
                      decoding="async"
                      onError={(e) => {
                        e.currentTarget.style.display = 'none';
                      }}
                      className="absolute inset-0 h-full w-full object-cover"
                    />
                  )}
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-white/10 light:ring-black/10"
                  />
                </div>

                <div className="min-w-0 flex-1">
                  <label
                    htmlFor="template-song-title"
                    className="mb-1 block text-xs font-medium text-ink-primary"
                  >
                    Title <span className="text-accent">*</span>
                  </label>
                  <input
                    ref={confirmTitleInputRef}
                    id="template-song-title"
                    type="text"
                    required
                    value={confirmTitle}
                    onChange={(e) => setConfirmTitle(e.target.value)}
                    className="min-h-[44px] w-full rounded-md border border-border-subtle bg-canvas px-3 py-1.5 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30 max-md:text-base fine-md:min-h-[36px]"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="template-song-artist"
                  className="mb-1 block text-xs font-medium text-ink-secondary"
                >
                  Artist
                </label>
                <input
                  id="template-song-artist"
                  type="text"
                  value={confirmArtist}
                  onChange={(e) => setConfirmArtist(e.target.value)}
                  placeholder="Band or artist…"
                  className="min-h-[44px] w-full rounded-md border border-border-subtle bg-canvas px-3 py-1.5 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30 max-md:text-base fine-md:min-h-[36px]"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <div>
                <label
                  htmlFor="template-song-duration"
                  className="mb-1 block text-xs font-medium text-ink-secondary"
                >
                  Duration
                </label>
                <input
                  id="template-song-duration"
                  type="text"
                  value={confirmDuration}
                  onChange={(e) => setConfirmDuration(e.target.value)}
                  placeholder="3:45"
                  className="min-h-[44px] w-full rounded-md border border-border-subtle bg-canvas px-2.5 py-1.5 text-sm text-ink-primary tabular-nums placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30 max-md:text-base fine-md:min-h-[36px]"
                />
              </div>

              <div>
                <label
                  htmlFor="template-song-bpm"
                  className="mb-1 block text-xs font-medium text-ink-secondary"
                >
                  BPM
                </label>
                <input
                  id="template-song-bpm"
                  type="number"
                  min={30}
                  max={300}
                  inputMode="numeric"
                  value={confirmBpm}
                  onChange={(e) => {
                    confirmBpmTouchedRef.current = true;
                    setConfirmBpm(e.target.value);
                  }}
                  placeholder="120"
                  className="min-h-[44px] w-full rounded-md border border-border-subtle bg-canvas px-2.5 py-1.5 text-sm text-ink-primary tabular-nums placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30 max-md:text-base fine-md:min-h-[36px]"
                />
              </div>

              <div>
                <label
                  htmlFor="template-song-key"
                  className="mb-1 block text-xs font-medium text-ink-secondary"
                >
                  Key
                </label>
                <input
                  id="template-song-key"
                  type="text"
                  value={confirmKey}
                  onChange={(e) => {
                    confirmKeyTouchedRef.current = true;
                    setConfirmKey(e.target.value);
                  }}
                  placeholder="Am"
                  className="min-h-[44px] w-full rounded-md border border-border-subtle bg-canvas px-2.5 py-1.5 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30 max-md:text-base fine-md:min-h-[36px]"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="template-song-folder"
                className="mb-1 block text-xs font-medium text-ink-secondary"
              >
                Folder
              </label>
              <select
                id="template-song-folder"
                value={folderId ?? ''}
                onChange={(e) => setFolderId(e.target.value || null)}
                className="min-h-[44px] w-full rounded-md border border-border-subtle bg-canvas px-2.5 py-2 text-sm text-ink-primary focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30 max-md:text-base fine-md:min-h-[36px]"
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
                  data-testid="template-blueprint-summary"
                  className="mt-1.5 flex items-center justify-between gap-2 text-xs text-ink-secondary"
                >
                  <span className="min-w-0 truncate">
                    {useBlankBlueprint
                      ? 'Creating without folder default'
                      : `Folder default: ${blueprintSummary}`}
                  </span>
                  <button
                    type="button"
                    data-testid="template-blueprint-blank-toggle"
                    onClick={() => setUseBlankBlueprint((v) => !v)}
                    className="min-h-[44px] shrink-0 select-none rounded-md px-2 text-xs font-medium text-accent transition-colors hover:bg-surface-2 fine-md:min-h-[24px] fine-md:px-1.5"
                  >
                    {useBlankBlueprint ? 'Use default' : 'Skip'}
                  </button>
                </div>
              )}
            </div>

            {/* Conditional Starter Lyrics Toggle (omitted completely unless plain lyrics found) */}
            {starterLyrics && (
              <label className="flex min-h-[44px] cursor-pointer select-none items-center gap-2.5 rounded-lg border border-border-subtle bg-canvas px-3 py-2 text-xs font-medium text-ink-primary fine-md:min-h-[36px]">
                <input
                  type="checkbox"
                  data-testid="template-include-lyrics-checkbox"
                  checked={includeLyrics}
                  onChange={(e) => setIncludeLyrics(e.target.checked)}
                  className="h-4 w-4 rounded accent-[var(--accent-bg)]"
                />
                <span>Include lyrics</span>
              </label>
            )}

            {errorMsg && (
              <p role="alert" className="text-xs text-danger">
                {errorMsg}
              </p>
            )}
          </form>
        )}
      </div>
    </Modal>
  );
}

export function NewSongModal() {
  const { isNewSongOpen, newSongInitialMode } = useLibraryFilter();
  if (!isNewSongOpen) return null;
  return <NewSongModalContent initialMode={newSongInitialMode} />;
}
