import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Loader2, Music2, Pause, Play, Search } from 'lucide-react';
import type { Song } from '../../db/schema';
import {
  addSongBlock,
  patchSongMetadata,
  setSongCover,
  updateSongTitle,
} from '../../db/mutations';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';
import { TapTempoTracker } from '../../music/tapTempo';
import { audioCoordinator } from '../../utils/audioCoordinator';
import { formatUserError } from '../../utils/errors';
import { adjustBpmOctave } from '../../utils/intake/bpmDetector';
import {
  detectBpmFromPreviewUrl,
  fetchAndDownscaleRemoteCover,
  searchItunesTracks,
  searchLrclibLyrics,
  type ItunesTrackCandidate,
  type LrclibLyricsCandidate,
} from '../../utils/intake/onlineAutoFill';
import { Modal } from '../ui/Modal';

export type OnlineAutoFillTab = 'details' | 'lyrics';

interface OnlineAutoFillModalProps {
  open: boolean;
  song: Song;
  initialTab?: OnlineAutoFillTab;
  onClose: () => void;
  onApplied: (message: string, addedBlockId?: string) => void;
}

const PREVIEW_COORDINATOR_ID = 'online-autofill-preview';

function OnlineAutoFillModalContent({
  song,
  initialTab = 'details',
  onClose,
  onApplied,
}: Omit<OnlineAutoFillModalProps, 'open'>) {
  const isOnline = useOnlineStatus();
  const [activeTab, setActiveTab] = useState<OnlineAutoFillTab>(initialTab);

  // Song Details (iTunes) state
  const [detailsQuery, setDetailsQuery] = useState(() =>
    [song.title, song.metadata.artist].filter(Boolean).join(' '),
  );
  const [candidates, setCandidates] = useState<ItunesTrackCandidate[]>([]);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [detailsSearched, setDetailsSearched] = useState(false);
  const [replaceExistingText, setReplaceExistingText] = useState(false);
  const [applyingId, setApplyingId] = useState<string | null>(null);

  // 30s preview playback + Tap Tempo + transient BPM detection
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playingId, setPlayingId] = useState<string | null>(null);
  const [detectingBpmId, setDetectingBpmId] = useState<string | null>(null);
  const [sessionBpm, setSessionBpm] = useState<number | null>(null);
  const [tapFlash, setTapFlash] = useState(false);
  const tapTrackerRef = useRef<TapTempoTracker | null>(null);
  if (!tapTrackerRef.current) {
    tapTrackerRef.current = new TapTempoTracker();
  }

  // Lyrics (LRCLIB) state
  const [lyricsTitle, setLyricsTitle] = useState(song.title);
  const [lyricsArtist, setLyricsArtist] = useState(song.metadata.artist ?? '');
  const [lyricsCandidates, setLyricsCandidates] = useState<LrclibLyricsCandidate[]>([]);
  const [selectedLyricsId, setSelectedLyricsId] = useState<string | null>(null);
  const [lyricsLoading, setLyricsLoading] = useState(false);
  const [lyricsError, setLyricsError] = useState<string | null>(null);
  const [lyricsSearched, setLyricsSearched] = useState(false);
  const [addingLyrics, setAddingLyrics] = useState(false);

  const searchAbortRef = useRef<AbortController | null>(null);
  const applyAbortRef = useRef<AbortController | null>(null);

  const stopPreview = useCallback(() => {
    const el = audioRef.current;
    if (el) {
      el.pause();
      el.removeAttribute('src');
      el.load();
      audioRef.current = null;
    }
    setPlayingId(null);
    audioCoordinator.notifyPause(PREVIEW_COORDINATOR_ID);
  }, []);

  useEffect(() => {
    const unregister = audioCoordinator.register(
      PREVIEW_COORDINATOR_ID,
      () => {
        if (audioRef.current) {
          audioRef.current.pause();
        }
        setPlayingId(null);
      },
      'media',
    );
    return () => {
      stopPreview();
      unregister();
      searchAbortRef.current?.abort();
      applyAbortRef.current?.abort();
    };
  }, [stopPreview]);

  const runDetailsSearch = useCallback(
    async (query: string) => {
      const trimmed = query.trim();
      if (!trimmed || !isOnline) return;
      stopPreview();
      searchAbortRef.current?.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;

      setDetailsLoading(true);
      setDetailsError(null);
      setDetailsSearched(true);
      try {
        const res = await searchItunesTracks(trimmed, { signal: controller.signal });
        if (!controller.signal.aborted) {
          setCandidates(res);
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setDetailsError(formatUserError(err, 'Could not search song details right now.'));
        }
      } finally {
        if (!controller.signal.aborted) {
          setDetailsLoading(false);
        }
      }
    },
    [isOnline, stopPreview],
  );

  const runLyricsSearch = useCallback(
    async (title: string, artist: string) => {
      const trimmed = title.trim();
      if (!trimmed || !isOnline) return;
      searchAbortRef.current?.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;

      setLyricsLoading(true);
      setLyricsError(null);
      setLyricsSearched(true);
      try {
        const res = await searchLrclibLyrics(
          { title: trimmed, artist: artist.trim() || undefined },
          { signal: controller.signal },
        );
        if (!controller.signal.aborted) {
          setLyricsCandidates(res);
          setSelectedLyricsId(res[0]?.id ?? null);
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setLyricsError(formatUserError(err, 'Could not search lyrics right now.'));
        }
      } finally {
        if (!controller.signal.aborted) {
          setLyricsLoading(false);
        }
      }
    },
    [isOnline],
  );

  // Explicit modal open triggers one initial lookup for the opened tab (never while typing)
  const initializedTabsRef = useRef<Set<OnlineAutoFillTab>>(new Set());
  useEffect(() => {
    if (!isOnline) return;
    if (initializedTabsRef.current.has(activeTab)) return;
    initializedTabsRef.current.add(activeTab);
    if (activeTab === 'details' && detailsQuery.trim()) {
      void runDetailsSearch(detailsQuery);
    } else if (activeTab === 'lyrics' && lyricsTitle.trim()) {
      void runLyricsSearch(lyricsTitle, lyricsArtist);
    }
  }, [activeTab, isOnline, detailsQuery, lyricsTitle, lyricsArtist, runDetailsSearch, runLyricsSearch]);

  const handleTogglePreview = (candidate: ItunesTrackCandidate) => {
    if (!candidate.previewUrl) return;
    if (playingId === candidate.id) {
      stopPreview();
      return;
    }

    stopPreview();
    const audio = new Audio(candidate.previewUrl);
    audio.preload = 'auto';
    audio.onended = () => {
      setPlayingId(null);
      audioCoordinator.notifyPause(PREVIEW_COORDINATOR_ID);
    };
    audio.onerror = () => {
      setPlayingId(null);
      audioCoordinator.notifyPause(PREVIEW_COORDINATOR_ID);
    };
    audioRef.current = audio;
    setPlayingId(candidate.id);
    audioCoordinator.notifyPlay(PREVIEW_COORDINATOR_ID);
    void audio.play().catch(() => {
      setPlayingId(null);
      audioCoordinator.notifyPause(PREVIEW_COORDINATOR_ID);
    });
  };

  const handleDetectPreviewBpm = async (candidate: ItunesTrackCandidate) => {
    if (!candidate.previewUrl || detectingBpmId) return;
    setDetectingBpmId(candidate.id);
    setDetailsError(null);
    try {
      const detected = await detectBpmFromPreviewUrl(candidate.previewUrl);
      if (detected) {
        setSessionBpm(detected.bpm);
      } else {
        setDetailsError('Could not measure tempo from that preview. Tap along instead.');
      }
    } finally {
      setDetectingBpmId(null);
    }
  };

  const handleTapTempoDown = () => {
    const res = tapTrackerRef.current?.tap(performance.now());
    setTapFlash(true);
    window.setTimeout(() => setTapFlash(false), 110);
    if (res && !res.ignored && res.bpm !== null) {
      setSessionBpm(res.bpm);
    }
  };

  const handleApplyCandidate = async (candidate: ItunesTrackCandidate) => {
    if (applyingId) return;
    setApplyingId(candidate.id);
    setDetailsError(null);
    stopPreview();

    applyAbortRef.current?.abort();
    const controller = new AbortController();
    applyAbortRef.current = controller;

    try {
      const metaPatch: Partial<Song['metadata']> = {};
      if (candidate.artistName && (replaceExistingText || !song.metadata.artist)) {
        metaPatch.artist = candidate.artistName;
      }
      if (candidate.duration && (replaceExistingText || !song.metadata.duration)) {
        metaPatch.duration = candidate.duration;
      }
      if (sessionBpm !== null && (replaceExistingText || song.metadata.bpm === undefined)) {
        metaPatch.bpm = sessionBpm;
      }

      if (replaceExistingText && candidate.trackName && candidate.trackName !== song.title) {
        await updateSongTitle(song.id, candidate.trackName);
      }

      if (Object.keys(metaPatch).length > 0) {
        await patchSongMetadata(song.id, metaPatch);
      }

      // Cover art (<= 30 KB Safari-safe; silently skipped if remote image fetch fails)
      let appliedCover = false;
      if (candidate.artworkUrl && (replaceExistingText || !song.coverMediaId)) {
        const processed = await fetchAndDownscaleRemoteCover(candidate.artworkUrl, {
          signal: controller.signal,
        });
        if (processed && !controller.signal.aborted) {
          const coverFile = new File([processed.data], processed.fileName, {
            type: processed.mimeType,
          });
          try {
            await setSongCover(song.id, coverFile);
            appliedCover = true;
          } catch {
            // Do not fail the rest of the match if cover write fails
          }
        }
      }

      const appliedCount = Object.keys(metaPatch).length + (appliedCover ? 1 : 0);
      onApplied(
        appliedCount > 0
          ? 'Applied song details.'
          : 'All matching details were already filled in.',
      );
      onClose();
    } catch (err) {
      if (!controller.signal.aborted) {
        setDetailsError(formatUserError(err, 'Could not apply song details.'));
      }
    } finally {
      setApplyingId(null);
    }
  };

  const handleApplySessionBpmOnly = async () => {
    if (sessionBpm === null || applyingId) return;
    setApplyingId('bpm-only');
    try {
      await patchSongMetadata(song.id, { bpm: sessionBpm });
      onApplied(`Set tempo to ${sessionBpm} BPM.`);
      onClose();
    } catch (err) {
      setDetailsError(formatUserError(err, 'Could not save tempo.'));
    } finally {
      setApplyingId(null);
    }
  };

  const selectedLyrics =
    lyricsCandidates.find((c) => c.id === selectedLyricsId) ?? lyricsCandidates[0] ?? null;

  const handleAddLyrics = async () => {
    if (!selectedLyrics || addingLyrics) return;
    setAddingLyrics(true);
    setLyricsError(null);
    try {
      const created = await addSongBlock(song.id, {
        type: 'lyrics',
        title: '',
        content: selectedLyrics.plainLyrics,
      });
      if (!song.metadata.duration && selectedLyrics.duration) {
        await patchSongMetadata(song.id, { duration: selectedLyrics.duration });
      }
      onApplied('Added lyrics to song.', created.id);
      onClose();
    } catch (err) {
      setLyricsError(formatUserError(err, 'Could not add lyrics block.'));
    } finally {
      setAddingLyrics(false);
    }
  };

  const handleDetailsSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runDetailsSearch(detailsQuery);
  };

  const handleLyricsSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runLyricsSearch(lyricsTitle, lyricsArtist);
  };

  const halfBpm = sessionBpm !== null ? adjustBpmOctave(sessionBpm, 0.5) : null;
  const doubleBpm = sessionBpm !== null ? adjustBpmOctave(sessionBpm, 2) : null;

  return (
    <Modal
      open
      onClose={onClose}
      title="Auto-fill online"
      description="Look up song details, 30s tempo preview, or plain lyrics when you choose."
      size="lg"
      mobileSheet
      modalId="online-autofill-modal"
      testId="online-autofill-modal"
    >
      <div className="space-y-4">
        {/* 2-Tab Switcher */}
        <div
          role="tablist"
          aria-label="Online lookup mode"
          className="grid grid-cols-2 gap-1 rounded-lg border border-border-subtle bg-canvas p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'details'}
            data-testid="autofill-tab-details"
            onClick={() => setActiveTab('details')}
            className={`min-h-[44px] rounded-md px-3 py-1.5 text-xs font-medium transition-colors md:min-h-[32px] ${
              activeTab === 'details'
                ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                : 'text-ink-secondary hover:bg-surface-2 hover:text-ink-primary'
            }`}
          >
            Song Details
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'lyrics'}
            data-testid="autofill-tab-lyrics"
            onClick={() => {
              stopPreview();
              setActiveTab('lyrics');
            }}
            className={`min-h-[44px] rounded-md px-3 py-1.5 text-xs font-medium transition-colors md:min-h-[32px] ${
              activeTab === 'lyrics'
                ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                : 'text-ink-secondary hover:bg-surface-2 hover:text-ink-primary'
            }`}
          >
            Lyrics
          </button>
        </div>

        {!isOnline ? (
          <p className="rounded-lg border border-border-subtle bg-canvas px-3 py-4 text-center text-xs text-ink-secondary">
            You are offline. Reconnect to look up song details or lyrics.
          </p>
        ) : activeTab === 'details' ? (
          <div data-testid="autofill-panel-details" className="space-y-3">
            <form onSubmit={handleDetailsSubmit} className="flex items-center gap-2">
              <input
                type="text"
                data-testid="autofill-details-query"
                value={detailsQuery}
                onChange={(e) => setDetailsQuery(e.target.value)}
                placeholder="Song title and artist…"
                aria-label="Search song title and artist"
                className="min-w-0 flex-1 rounded-md border border-border-subtle bg-canvas px-3 py-1.5 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base"
              />
              <button
                type="submit"
                data-testid="autofill-details-search-btn"
                disabled={detailsLoading || !detailsQuery.trim()}
                className="inline-flex min-h-[44px] shrink-0 items-center gap-1.5 rounded-md bg-accent-bg px-3.5 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:opacity-50 md:min-h-[32px]"
              >
                {detailsLoading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Search className="h-3.5 w-3.5" />
                )}
                <span>Search</span>
              </button>
            </form>

            {/* Tap Tempo & Measured Preview BPM Strip */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-subtle bg-canvas px-3 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="autofill-tap-tempo-btn"
                  onPointerDown={(e) => {
                    e.preventDefault();
                    handleTapTempoDown();
                  }}
                  className={`inline-flex min-h-[44px] select-none items-center rounded-md px-3 text-xs font-semibold transition-colors md:min-h-[30px] ${
                    tapFlash
                      ? 'bg-accent-bg text-accent-fg'
                      : 'bg-accent-soft text-accent ring-1 ring-accent-border'
                  }`}
                >
                  Tap tempo
                </button>
                <span className="text-xs text-ink-secondary tabular-nums">
                  {sessionBpm !== null ? `${sessionBpm} BPM` : 'Play a 30s preview and tap along'}
                </span>
              </div>

              {sessionBpm !== null && (
                <div className="flex items-center gap-1">
                  {halfBpm !== null && (
                    <button
                      type="button"
                      onClick={() => setSessionBpm(halfBpm)}
                      className="min-h-[36px] select-none rounded-md border border-border-subtle bg-surface-1 px-2 text-[11px] font-medium text-ink-secondary hover:bg-surface-2 hover:text-ink-primary md:min-h-[28px]"
                    >
                      ÷2
                    </button>
                  )}
                  {doubleBpm !== null && (
                    <button
                      type="button"
                      onClick={() => setSessionBpm(doubleBpm)}
                      className="min-h-[36px] select-none rounded-md border border-border-subtle bg-surface-1 px-2 text-[11px] font-medium text-ink-secondary hover:bg-surface-2 hover:text-ink-primary md:min-h-[28px]"
                    >
                      ×2
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="autofill-apply-bpm-btn"
                    disabled={applyingId !== null}
                    onClick={() => void handleApplySessionBpmOnly()}
                    className="min-h-[36px] rounded-md border border-border-subtle bg-surface-2 px-2.5 text-[11px] font-semibold text-ink-primary hover:bg-surface-hover md:min-h-[28px]"
                  >
                    Save BPM
                  </button>
                </div>
              )}
            </div>

            {detailsError && (
              <p role="alert" className="text-xs text-danger">
                {detailsError}
              </p>
            )}

            {candidates.length > 0 ? (
              <div className="divide-y divide-border-subtle rounded-lg border border-border-subtle bg-canvas">
                {candidates.map((cand) => {
                  const isPlaying = playingId === cand.id;
                  const isDetecting = detectingBpmId === cand.id;
                  const isApplying = applyingId === cand.id;
                  return (
                    <div
                      key={cand.id}
                      data-testid="autofill-candidate-row"
                      className="flex flex-col gap-2.5 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-2.5">
                        <div className="relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-md bg-surface-2 text-ink-muted">
                          {cand.artworkUrl ? (
                            <img
                              src={cand.artworkUrl}
                              alt=""
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <Music2 className="h-4 w-4" />
                          )}
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-inset ring-white/10 light:ring-black/10"
                          />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-semibold text-ink-primary">
                            {cand.trackName}
                          </p>
                          <p className="truncate text-[11px] text-ink-secondary tabular-nums">
                            {[cand.artistName, cand.duration].filter(Boolean).join(' · ')}
                          </p>
                        </div>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {cand.previewUrl && (
                          <>
                            <button
                              type="button"
                              aria-label={isPlaying ? `Pause preview of ${cand.trackName}` : `Play 30s preview of ${cand.trackName}`}
                              onClick={() => handleTogglePreview(cand)}
                              className="inline-flex h-11 w-11 items-center justify-center rounded-md border border-border-subtle bg-surface-2 text-ink-primary transition-colors hover:bg-surface-hover md:h-8 md:w-8"
                            >
                              {isPlaying ? (
                                <Pause className="h-3.5 w-3.5" />
                              ) : (
                                <Play className="ml-0.5 h-3.5 w-3.5" />
                              )}
                            </button>
                            <button
                              type="button"
                              disabled={detectingBpmId !== null}
                              onClick={() => void handleDetectPreviewBpm(cand)}
                              className="inline-flex min-h-[44px] items-center gap-1 rounded-md border border-border-subtle bg-surface-1 px-2 text-[11px] font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary disabled:opacity-50 md:min-h-[32px]"
                            >
                              {isDetecting && <Loader2 className="h-3 w-3 animate-spin" />}
                              <span>Detect BPM</span>
                            </button>
                          </>
                        )}

                        <button
                          type="button"
                          data-testid="autofill-apply-candidate-btn"
                          disabled={applyingId !== null}
                          onClick={() => void handleApplyCandidate(cand)}
                          className="inline-flex min-h-[44px] items-center gap-1 rounded-md border border-border-strong bg-surface-2 px-3 text-xs font-semibold text-ink-primary transition-colors hover:bg-surface-hover disabled:opacity-50 md:min-h-[32px]"
                        >
                          {isApplying && <Loader2 className="h-3 w-3 animate-spin" />}
                          <span>Apply</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : detailsSearched && !detailsLoading ? (
              <p className="py-4 text-center text-xs text-ink-secondary">
                No matching tracks found. Try adjusting the title or artist.
              </p>
            ) : null}

            <label className="inline-flex min-h-[36px] cursor-pointer items-center gap-2 text-xs text-ink-secondary">
              <input
                type="checkbox"
                checked={replaceExistingText}
                onChange={(e) => setReplaceExistingText(e.target.checked)}
                className="h-4 w-4 accent-[var(--accent-bg)]"
              />
              <span>Also update title &amp; artist (default fills only blank fields)</span>
            </label>
          </div>
        ) : (
          <div data-testid="autofill-panel-lyrics" className="space-y-3">
            <form onSubmit={handleLyricsSubmit} className="grid grid-cols-1 gap-2 sm:grid-cols-12">
              <input
                type="text"
                data-testid="autofill-lyrics-title"
                value={lyricsTitle}
                onChange={(e) => setLyricsTitle(e.target.value)}
                placeholder="Song title…"
                aria-label="Song title"
                className="rounded-md border border-border-subtle bg-canvas px-3 py-1.5 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base sm:col-span-5"
              />
              <input
                type="text"
                data-testid="autofill-lyrics-artist"
                value={lyricsArtist}
                onChange={(e) => setLyricsArtist(e.target.value)}
                placeholder="Artist (optional)…"
                aria-label="Artist"
                className="rounded-md border border-border-subtle bg-canvas px-3 py-1.5 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base sm:col-span-4"
              />
              <button
                type="submit"
                data-testid="autofill-lyrics-search-btn"
                disabled={lyricsLoading || !lyricsTitle.trim()}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-md bg-accent-bg px-3 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:opacity-50 md:min-h-[32px] sm:col-span-3"
              >
                {lyricsLoading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Search className="h-3.5 w-3.5" />
                )}
                <span>Search</span>
              </button>
            </form>

            {lyricsError && (
              <p role="alert" className="text-xs text-danger">
                {lyricsError}
              </p>
            )}

            {lyricsCandidates.length > 0 && selectedLyrics ? (
              <div className="space-y-2.5">
                {lyricsCandidates.length > 1 && (
                  <select
                    aria-label="Choose lyrics match"
                    value={selectedLyrics.id}
                    onChange={(e) => setSelectedLyricsId(e.target.value)}
                    className="min-h-[44px] w-full rounded-md border border-border-subtle bg-canvas px-2.5 py-1.5 text-xs text-ink-primary focus:border-accent focus:outline-none max-md:text-base md:min-h-[32px]"
                  >
                    {lyricsCandidates.map((c) => (
                      <option key={c.id} value={c.id}>
                        {[c.trackName, c.artistName, c.duration].filter(Boolean).join(' · ')}
                      </option>
                    ))}
                  </select>
                )}

                <div className="max-h-56 overflow-y-auto rounded-lg border border-border-subtle bg-canvas p-3">
                  <p className="mb-2 text-[11px] font-medium text-ink-secondary tabular-nums">
                    {[selectedLyrics.trackName, selectedLyrics.artistName, selectedLyrics.duration]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                  <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed text-ink-primary">
                    {selectedLyrics.plainLyrics}
                  </pre>
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    data-testid="autofill-add-lyrics-btn"
                    disabled={addingLyrics}
                    onClick={() => void handleAddLyrics()}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-accent-bg px-4 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:opacity-50 md:min-h-[32px]"
                  >
                    {addingLyrics && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>Add as Lyrics</span>
                  </button>
                </div>
              </div>
            ) : lyricsSearched && !lyricsLoading ? (
              <p className="py-4 text-center text-xs text-ink-secondary">
                No plain lyrics found for that search.
              </p>
            ) : null}
          </div>
        )}
      </div>
    </Modal>
  );
}

export function OnlineAutoFillModal({
  open,
  song,
  initialTab,
  onClose,
  onApplied,
}: OnlineAutoFillModalProps) {
  if (!open) return null;
  return (
    <OnlineAutoFillModalContent
      song={song}
      initialTab={initialTab}
      onClose={onClose}
      onApplied={onApplied}
    />
  );
}
