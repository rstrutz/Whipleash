import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, HelpCircle, Loader2, Moon, Sun } from 'lucide-react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import { OverlayProvider, useOverlay } from '../context/OverlayContext';
import { useTheme } from '../context/ThemeContext';
import { useIsDesktop } from '../hooks/useMediaQuery';
import { useShortcuts } from '../hooks/useShortcuts';
import { WhipleashMarkSvg } from '../components/WhipleashMarkSvg';
import { AudioToTabIntroModal } from '../components/transcribe/AudioToTabIntroModal';
import { AudioTrimmerRack } from '../components/transcribe/AudioTrimmerRack';
import {
  AUDIO_DECODE_ERROR_MESSAGE,
  AudioLoadError,
  decodeAudioForTrimmer,
  fetchSampleRiffFile,
} from '../transcribe/audioDecode';
import { loadSongAudioHandoff } from '../transcribe/songHandoff';
import {
  TRANSCRIBE_DOWNLOADING_MESSAGE,
  TRANSCRIBE_NO_NOTES_MESSAGE,
  TRANSCRIBE_OFFLINE_MESSAGE,
  TRANSCRIBE_RUNNING_MESSAGE,
  TRANSCRIBE_WORKER_FAILED_MESSAGE,
  hasLocalTranscribeCacheQuick,
} from '../transcribe/messages';
import {
  ACCEPTED_AUDIO_INPUT_ACCEPT,
  hasSeenAudioToTabIntro,
  markAudioToTabIntroSeen,
  parseAudioToTabQuery,
} from '../transcribe/trimmerLogic';
import type { TranscribeProgress } from '../transcribe/engine/types';
import type { RunSelectionTranscriptionResult } from '../transcribe/runTranscription';
import type {
  LoadedAudioSource,
  SongHandoffContext,
  TranscribeSelectionPayload,
} from '../transcribe/types';

interface AudioToTabLocationState {
  fromTools?: boolean;
  returnTo?: string;
}

/**
 * Lightweight Esc bridge for standalone /audio-to-tab:
 * Routes Esc strictly through OverlayContext (Layer 1 Modal -> Layer 2 Blur Input).
 */
function StandaloneEscBridge() {
  const { dismissTopLayer } = useOverlay();
  useShortcuts({
    DISMISS_OVERLAY: dismissTopLayer,
  });
  return null;
}

function AudioToTabWorkspace() {
  const location = useLocation();
  const navigate = useNavigate();
  const isDesktop = useIsDesktop();
  const { theme, toggleTheme } = useTheme();

  const locationState = (location.state ?? null) as AudioToTabLocationState | null;
  const query = useMemo(() => parseAudioToTabQuery(location.search), [location.search]);
  const isSongHandoff = Boolean(query.fromSongId && query.blockId);

  const [introOpen, setIntroOpen] = useState<boolean>(() => !hasSeenAudioToTabIntro());
  const [loadedSource, setLoadedSource] = useState<LoadedAudioSource | null>(null);
  const [songHeaderTitle, setSongHeaderTitle] = useState<string | null>(null);
  const [busyLabel, setBusyLabel] = useState<string | null>(() =>
    isSongHandoff ? 'Loading song audio…' : null,
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);

  // Stage 2 transcription state (retained in memory for Phase 2.2-3 live workbench seam)
  const [transcribeProgress, setTranscribeProgress] = useState<TranscribeProgress | null>(null);
  const [transcribeNotice, setTranscribeNotice] = useState<{
    kind: 'offline' | 'empty' | 'error';
    message: string;
  } | null>(null);
  const [transcriptionResult, setTranscriptionResult] =
    useState<RunSelectionTranscriptionResult | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const loadGenRef = useRef(0);
  const transcribeGenRef = useRef(0);
  const transcribeAbortRef = useRef<AbortController | null>(null);

  const cancelActiveTranscription = useCallback(() => {
    transcribeGenRef.current += 1;
    if (transcribeAbortRef.current) {
      transcribeAbortRef.current.abort();
      transcribeAbortRef.current = null;
    }
    setTranscribeProgress(null);
  }, []);

  // Register Service Worker on standalone cold visits so /audio-to-tab works 100% offline on reload
  // (zero Dexie open, zero model precache, respects prompt-based SW updates).
  useRegisterSW();

  useEffect(() => {
    return () => {
      if (transcribeAbortRef.current) {
        transcribeAbortRef.current.abort();
        transcribeAbortRef.current = null;
      }
    };
  }, []);

  const handleCloseIntro = useCallback(() => {
    markAudioToTabIntroSeen();
    setIntroOpen(false);
  }, []);

  const decodeAndSetFile = useCallback(
    async (
      file: File,
      options?: {
        fileName?: string;
        isSampleRiff?: boolean;
        songContext?: SongHandoffContext;
      },
    ) => {
      const gen = ++loadGenRef.current;
      cancelActiveTranscription();
      setTranscribeNotice(null);
      setTranscriptionResult(null);
      setLoadError(null);
      setBusyLabel('Reading audio…');

      try {
        const decoded = await decodeAudioForTrimmer(file);
        if (gen !== loadGenRef.current) return;

        setLoadedSource({
          file,
          fileName: options?.fileName || file.name || 'Audio Track',
          sizeBytes: file.size,
          durationSec: decoded.durationSec,
          peaks: decoded.peaks,
          isSampleRiff: options?.isSampleRiff,
          songContext: options?.songContext,
        });
        setBusyLabel(null);
      } catch (err) {
        if (gen !== loadGenRef.current) return;
        setBusyLabel(null);
        if (err instanceof AudioLoadError) {
          setLoadError(err.message);
        } else {
          setLoadError(AUDIO_DECODE_ERROR_MESSAGE);
        }
      }
    },
    [cancelActiveTranscription],
  );

  const handleTranscribeSelection = useCallback(
    async (payload: TranscribeSelectionPayload) => {
      cancelActiveTranscription();
      const runGen = ++transcribeGenRef.current;
      const controller = new AbortController();
      transcribeAbortRef.current = controller;

      setTranscribeNotice(null);
      setTranscriptionResult(null);

      const alreadyCached = await hasLocalTranscribeCacheQuick();
      if (runGen !== transcribeGenRef.current || controller.signal.aborted) return;

      setTranscribeProgress({
        phase: alreadyCached ? 'transcribing' : 'downloading',
        percent: 0,
      });

      try {
        const { runSelectionTranscription } = await import('../transcribe/runTranscription');
        if (runGen !== transcribeGenRef.current || controller.signal.aborted) return;

        const output = await runSelectionTranscription(payload, {
          signal: controller.signal,
          onProgress: (p) => {
            if (runGen !== transcribeGenRef.current || controller.signal.aborted) return;
            setTranscribeProgress(p);
          },
        });

        if (runGen !== transcribeGenRef.current || controller.signal.aborted) return;

        transcribeAbortRef.current = null;
        setTranscribeProgress(null);

        if (output.draft.totalNoteCount === 0) {
          setTranscribeNotice({
            kind: 'empty',
            message: TRANSCRIBE_NO_NOTES_MESSAGE,
          });
          return;
        }

        setTranscriptionResult(output);
      } catch (err) {
        if (runGen !== transcribeGenRef.current || controller.signal.aborted) return;
        if (
          (err instanceof DOMException && err.name === 'AbortError') ||
          (err instanceof Error && err.name === 'AbortError')
        ) {
          transcribeAbortRef.current = null;
          setTranscribeProgress(null);
          return;
        }

        transcribeAbortRef.current = null;
        setTranscribeProgress(null);

        const isOfflineErr =
          (err instanceof Error && err.name === 'TranscribeOfflineError') ||
          (typeof navigator !== 'undefined' && navigator.onLine === false);

        if (isOfflineErr) {
          setTranscribeNotice({
            kind: 'offline',
            message: TRANSCRIBE_OFFLINE_MESSAGE,
          });
        } else {
          setTranscribeNotice({
            kind: 'error',
            message: TRANSCRIBE_WORKER_FAILED_MESSAGE,
          });
        }
      }
    },
    [cancelActiveTranscription],
  );

  // Lazy song handoff loader: ONLY opens WhipleashDB when ?fromSong=<songId>&block=<blockId> is present
  useEffect(() => {
    if (!query.fromSongId || !query.blockId) return;

    const gen = ++loadGenRef.current;
    let cancelled = false;
    setLoadError(null);
    setBusyLabel('Loading song audio…');

    void loadSongAudioHandoff(query.fromSongId, query.blockId)
      .then(async (result) => {
        if (cancelled || gen !== loadGenRef.current) return;

        if (result.status === 'ready') {
          setSongHeaderTitle(result.songContext.songTitle);
          await decodeAndSetFile(result.file, {
            fileName: result.fileName,
            songContext: result.songContext,
          });
          return;
        }

        if (result.songTitle) {
          setSongHeaderTitle(result.songTitle);
        }
        setBusyLabel(null);
        if (result.status === 'remote-only') {
          setLoadError(
            'Download this audio file in your song first, or choose an audio file below.',
          );
        } else {
          setLoadError(
            'Could not load audio from that song. Choose an audio file below to continue.',
          );
        }
      })
      .catch(() => {
        if (cancelled || gen !== loadGenRef.current) return;
        setBusyLabel(null);
        setLoadError(
          'Could not load audio from that song. Choose an audio file below to continue.',
        );
      });

    return () => {
      cancelled = true;
    };
  }, [query.fromSongId, query.blockId, decodeAndSetFile]);

  const handleOpenFilePicker = () => {
    fileInputRef.current?.click();
  };

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    void decodeAndSetFile(file);
  };

  const handleLoadSampleRiff = async () => {
    if (busyLabel) return;
    const gen = ++loadGenRef.current;
    setLoadError(null);
    setBusyLabel('Loading sample riff…');

    try {
      const sampleFile = await fetchSampleRiffFile();
      if (gen !== loadGenRef.current) return;
      await decodeAndSetFile(sampleFile, {
        fileName: sampleFile.name,
        isSampleRiff: true,
      });
    } catch (err) {
      if (gen !== loadGenRef.current) return;
      setBusyLabel(null);
      if (err instanceof AudioLoadError) {
        setLoadError(err.message);
      } else {
        setLoadError(AUDIO_DECODE_ERROR_MESSAGE);
      }
    }
  };

  const handleDropzoneDragOver = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (!isDragOver) setIsDragOver(true);
  };

  const handleDropzoneDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setIsDragOver(false);
    }
  };

  const handleDropzoneDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragOver(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      void decodeAndSetFile(file);
    }
  };

  const handleToolsBack = () => {
    if (locationState?.returnTo) {
      navigate(locationState.returnTo);
      return;
    }
    navigate('/library');
  };

  const showEmptyIntro = !loadedSource && !isSongHandoff;
  const resolvedSongTitle = loadedSource?.songContext?.songTitle || songHeaderTitle;

  return (
    <div
      data-testid="audio-to-tab-page"
      className="flex h-dvh w-full flex-col overflow-hidden bg-canvas text-ink-primary"
    >
      {/* Shared Hidden Audio File Picker */}
      <input
        ref={fileInputRef}
        type="file"
        accept={ACCEPTED_AUDIO_INPUT_ACCEPT}
        onChange={handleFileInputChange}
        data-testid="audio-to-tab-file-input"
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
      />

      {/* Minimal Quiet Top Nav Bar (Desktop 56px, Mobile 52px; zero Settings, Setlists, or Sync LED) */}
      <header
        data-testid="audio-to-tab-nav"
        className="shrink-0 border-b border-border-subtle bg-surface-1"
        style={{
          paddingTop: 'env(safe-area-inset-top)',
          paddingLeft: 'env(safe-area-inset-left)',
          paddingRight: 'env(safe-area-inset-right)',
        }}
      >
        <div className="mx-auto flex h-[52px] w-full max-w-5xl items-center justify-between gap-2 px-3 md:h-14 sm:px-5">
          {/* Left Navigation */}
          <div className="flex min-w-0 items-center gap-2">
            {isSongHandoff && query.fromSongId ? (
              <Link
                to={`/songs/${query.fromSongId}`}
                data-testid="audio-to-tab-back-to-song"
                className="inline-flex min-h-[44px] min-w-0 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-[36px]"
              >
                <ArrowLeft className="h-4 w-4 shrink-0" aria-hidden="true" />
                {isDesktop && resolvedSongTitle ? (
                  <span className="max-w-[260px] truncate">Back to {resolvedSongTitle}</span>
                ) : (
                  <span className="whitespace-nowrap">Back to song</span>
                )}
              </Link>
            ) : (
              <>
                <Link
                  to="/"
                  aria-label="Whipleash"
                  className="inline-flex shrink-0 items-center rounded-lg p-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-surface-2">
                    <WhipleashMarkSvg className="h-5 w-5" />
                  </span>
                </Link>

                {locationState?.fromTools ? (
                  <button
                    type="button"
                    data-testid="audio-to-tab-back-btn"
                    onClick={handleToolsBack}
                    className="inline-flex min-h-[44px] select-none items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-[36px]"
                  >
                    <ArrowLeft className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>Back</span>
                  </button>
                ) : (
                  <Link
                    to="/library"
                    data-testid="audio-to-tab-library-link"
                    className="inline-flex min-h-[44px] items-center rounded-lg px-2.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:min-h-[36px]"
                  >
                    Library
                  </Link>
                )}
              </>
            )}
          </div>

          {/* Right Utilities: ? (Intro Modal) + 1-Frame Theme Toggle */}
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              data-testid="audio-to-tab-help-btn"
              onClick={() => setIntroOpen(true)}
              aria-label="About Audio to Tab"
              title="About Audio to Tab"
              className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-border-subtle bg-surface-2 text-ink-secondary transition-colors hover:border-border-strong hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:h-9 md:w-9"
            >
              <HelpCircle className="h-4 w-4" />
            </button>

            <button
              type="button"
              data-testid="audio-to-tab-theme-btn"
              onClick={toggleTheme}
              title={
                theme === 'dark' ? 'Switch to Outdoor Light theme' : 'Switch to Dark Studio theme'
              }
              aria-label={
                theme === 'dark' ? 'Switch to Outdoor Light theme' : 'Switch to Dark Studio theme'
              }
              className="inline-flex h-11 w-11 items-center justify-center rounded-lg border border-border-subtle bg-surface-2 text-ink-secondary transition-colors hover:border-border-strong hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:h-9 md:w-9"
            >
              {theme === 'dark' ? (
                <Sun className="h-4 w-4 text-accent" />
              ) : (
                <Moon className="h-4 w-4 text-ink-primary" />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Main Scrollable Workspace */}
      <main
        className="min-h-0 flex-1 overflow-y-auto"
        style={{
          paddingBottom: 'max(2.5rem, env(safe-area-inset-bottom))',
          paddingLeft: 'env(safe-area-inset-left)',
          paddingRight: 'env(safe-area-inset-right)',
        }}
      >
        <div className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-5 sm:py-8">
          {/* Empty-State Intro Title + 1-Line Subtitle (hidden once audio loads or on song handoff) */}
          {showEmptyIntro && (
            <div data-testid="audio-to-tab-empty-intro" className="mx-auto mb-6 max-w-3xl">
              <h1 className="text-balance text-xl font-semibold tracking-tight text-ink-primary">
                Audio to Tab
              </h1>
              <p className="mt-1 text-pretty text-sm text-ink-secondary">
                Turn a guitar or bass recording into a draft tab
              </p>
            </div>
          )}

          {/* Inline Error Recovery Banner */}
          {loadError && (
            <div
              role="alert"
              data-testid="audio-to-tab-error"
              className={`mx-auto mb-4 rounded-lg border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs leading-relaxed text-danger ${
                loadedSource ? 'max-w-5xl' : 'max-w-3xl'
              }`}
            >
              {loadError}
            </div>
          )}

          {/* Stage 2: Full-Width Trimmer Rack + Calm Progress / Temporary Read-Only Result Seam */}
          {loadedSource ? (
            <div className="space-y-4">
              <AudioTrimmerRack
                source={loadedSource}
                initialStartSec={loadedSource.songContext ? query.startSec : null}
                initialEndSec={loadedSource.songContext ? query.endSec : null}
                isTranscribing={Boolean(transcribeProgress)}
                onRequestChangeAudio={handleOpenFilePicker}
                onDropNewFile={(file) => void decodeAndSetFile(file)}
                onTranscribe={(payload) => void handleTranscribeSelection(payload)}
              />

              {/* Calm Matte Progress Rack with tabular-nums percentage and >= 44px mobile Cancel */}
              {transcribeProgress && (
                <section
                  aria-label="Transcription progress"
                  aria-live="polite"
                  data-testid="transcribe-progress-rack"
                  className="rounded-xl border border-border-subtle bg-surface-1 px-4 py-3.5 sm:px-5"
                >
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 flex-1 space-y-2">
                      <div className="flex items-center justify-between gap-3 text-xs">
                        <span
                          data-testid="transcribe-progress-label"
                          className="font-medium text-ink-primary"
                        >
                          {transcribeProgress.phase === 'downloading'
                            ? TRANSCRIBE_DOWNLOADING_MESSAGE
                            : TRANSCRIBE_RUNNING_MESSAGE}
                        </span>
                        <span
                          data-testid="transcribe-progress-percent"
                          className="shrink-0 font-mono font-medium text-ink-secondary tabular-nums"
                        >
                          {Math.max(0, Math.min(100, Math.round(transcribeProgress.percent)))}%
                        </span>
                      </div>

                      <div
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={Math.max(
                          0,
                          Math.min(100, Math.round(transcribeProgress.percent)),
                        )}
                        className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2"
                      >
                        <div
                          className="h-full rounded-full bg-accent-bg transition-[width] duration-150"
                          style={{
                            width: `${Math.max(
                              2,
                              Math.min(100, Math.round(transcribeProgress.percent)),
                            )}%`,
                          }}
                        />
                      </div>
                    </div>

                    <button
                      type="button"
                      data-testid="transcribe-cancel-btn"
                      onClick={cancelActiveTranscription}
                      className="inline-flex min-h-[44px] w-full shrink-0 select-none items-center justify-center rounded-lg border border-border-strong bg-surface-2 px-4 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent sm:w-auto md:min-h-[36px]"
                    >
                      Cancel
                    </button>
                  </div>
                </section>
              )}

              {/* Inline Offline / No-Notes / Worker-Failure Recovery Note (zero amber callout boxes) */}
              {transcribeNotice && !transcribeProgress && (
                <div
                  role={transcribeNotice.kind === 'error' ? 'alert' : 'status'}
                  data-testid={`transcribe-notice-${transcribeNotice.kind}`}
                  className={`rounded-xl border px-4 py-3 text-xs leading-relaxed ${
                    transcribeNotice.kind === 'error'
                      ? 'border-danger-border bg-danger-soft text-danger'
                      : 'border-border-subtle bg-surface-1 text-ink-secondary'
                  }`}
                >
                  {transcribeNotice.message}
                </div>
              )}

              {/* Quiet Temporary Read-Only Result Card (clean seam for Phase 2.2-3 workbench) */}
              {transcriptionResult && !transcribeProgress && (
                <section
                  aria-label="Draft tab preview"
                  data-testid="transcribe-result-card"
                  data-notation-ready={transcriptionResult.scoreNotation.length > 0 ? 'true' : 'false'}
                  className="overflow-hidden rounded-xl border border-border-subtle bg-surface-1"
                >
                  <div className="flex flex-col gap-1 border-b border-border-subtle px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                    <h2 className="text-xs font-semibold text-ink-primary">Draft tab</h2>
                    <p
                      data-testid="transcribe-result-meta"
                      className="text-xs text-ink-secondary tabular-nums"
                    >
                      {transcriptionResult.draft.bpm} BPM · {transcriptionResult.draft.bars.length}{' '}
                      {transcriptionResult.draft.bars.length === 1 ? 'bar' : 'bars'} ·{' '}
                      {transcriptionResult.draft.totalNoteCount}{' '}
                      {transcriptionResult.draft.totalNoteCount === 1 ? 'note' : 'notes'} ·{' '}
                      {transcriptionResult.draft.tuningLabel} (
                      {transcriptionResult.draft.shortTuningLowToHigh})
                      {transcriptionResult.draft.capo > 0
                        ? ` · Capo ${transcriptionResult.draft.capo}`
                        : ''}
                    </p>
                  </div>

                  <pre
                    data-testid="transcribe-ascii-preview"
                    className="overflow-x-auto bg-canvas px-4 py-3.5 font-mono text-xs leading-relaxed text-ink-primary sm:px-5"
                  >
                    {transcriptionResult.asciiTab}
                  </pre>
                </section>
              )}
            </div>
          ) : busyLabel && isSongHandoff ? (
            <div
              data-testid="audio-to-tab-handoff-loading"
              className="mx-auto flex max-w-3xl items-center justify-center gap-2 rounded-xl border border-border-subtle bg-surface-1 px-6 py-12 text-xs text-ink-secondary"
            >
              <Loader2 className="h-4 w-4 animate-spin text-accent" />
              <span>{busyLabel}</span>
            </div>
          ) : (
            /* Stage 1: Centered max-w-3xl Empty Dropzone (zero empty score skeleton) */
            <div className="mx-auto max-w-3xl">
              <div
                data-testid="audio-to-tab-dropzone"
                onDragOver={handleDropzoneDragOver}
                onDragLeave={handleDropzoneDragLeave}
                onDrop={handleDropzoneDrop}
                className={`rounded-xl border border-dashed px-6 py-10 text-center transition-colors sm:py-12 ${
                  isDragOver
                    ? 'border-accent bg-accent-soft/40'
                    : 'border-border-strong bg-surface-1'
                }`}
              >
                <p className="text-balance text-sm font-semibold text-ink-primary">
                  Drop an audio file here or choose a file
                </p>
                <p className="mx-auto mt-1.5 max-w-md text-pretty text-xs leading-relaxed text-ink-secondary">
                  MP3, WAV, M4A, OGG, or FLAC up to 25 MB. Best results with clean solo guitar or
                  bass recordings.
                </p>

                <div className="mt-5 flex justify-center">
                  <button
                    type="button"
                    data-testid="audio-to-tab-choose-file-btn"
                    disabled={Boolean(busyLabel)}
                    onClick={handleOpenFilePicker}
                    className="inline-flex min-h-[44px] select-none items-center justify-center gap-2 rounded-lg border border-border-strong bg-surface-2 px-4 py-2 text-xs font-semibold text-ink-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 md:min-h-[36px]"
                  >
                    {busyLabel && !busyLabel.includes('sample') ? (
                      <>
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" />
                        <span>{busyLabel}</span>
                      </>
                    ) : (
                      <span>Choose a file</span>
                    )}
                  </button>
                </div>
              </div>

              <div className="mt-3 flex justify-center">
                <button
                  type="button"
                  data-testid="audio-to-tab-sample-riff-btn"
                  disabled={Boolean(busyLabel)}
                  onClick={() => void handleLoadSampleRiff()}
                  className="inline-flex min-h-[44px] select-none items-center gap-1.5 rounded-md px-3 text-xs font-medium text-accent underline-offset-2 transition-opacity hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50 md:min-h-[32px]"
                >
                  {busyLabel && busyLabel.includes('sample') ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>Loading sample riff…</span>
                    </>
                  ) : (
                    <span>Or try a sample riff</span>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      </main>

      {/* First-Visit Intro Modal (reopenable anytime via ?) */}
      <AudioToTabIntroModal open={introOpen} onClose={handleCloseIntro} />
    </div>
  );
}

export function AudioToTabPage() {
  return (
    <OverlayProvider>
      <StandaloneEscBridge />
      <AudioToTabWorkspace />
    </OverlayProvider>
  );
}

export default AudioToTabPage;
