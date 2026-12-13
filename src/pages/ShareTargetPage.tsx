import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, Loader2 } from 'lucide-react';
import { useFolders, useSongs } from '../db/hooks';
import {
  addSongBlock,
  createSong,
  patchSongMetadata,
  type NewSongBlockInput,
} from '../db/mutations';
import type { KnownSongBlock } from '../db/schema';
import { useMusicPrefs } from '../context/MusicPrefsContext';
import { useOverlay } from '../context/OverlayContext';
import { useSync } from '../context/SyncContext';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { formatUserError } from '../utils/errors';
import { commitFolderIntake } from '../utils/intake/batchCommit';
import {
  buildIntakePlan,
  formatIntakeKindLabel,
  normalizeSongMatchKey,
} from '../utils/intake/filenameGrouping';
import { filterBlankMetadataPatch } from '../utils/intake/headerMetadata';
import { fetchYouTubeMetadata } from '../utils/intake/onlineAutoFill';
import { sanitizeAndClassifyWorkspacePaste } from '../utils/intake/pasteSanitizer';
import {
  consumeShareHandoff,
  parseShareQueryParams,
  type ConsumedSharePayload,
} from '../utils/intake/shareHandoff';
import { parseYouTubeUrl } from '../utils/youtube';

export function ShareTargetPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const folders = useFolders();
  const songs = useSongs();
  const isOnline = useOnlineStatus();
  const { defaultInstrument, chordNotation } = useMusicPrefs();
  const { isConnected, syncNow } = useSync();
  const { openImportFile, showGlobalNotice } = useOverlay();

  const [loading, setLoading] = useState(true);
  const [incoming, setIncoming] = useState<ConsumedSharePayload | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [artistDraft, setArtistDraft] = useState('');
  const [mode, setMode] = useState<'new' | 'attach'>('new');
  const [targetFolderId, setTargetFolderId] = useState<string | null>(null);
  const [attachSongId, setAttachSongId] = useState('');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const consumedKeyRef = useRef<string | null>(null);
  const ytAbortRef = useRef<AbortController | null>(null);
  const activeSongs = useMemo(() => songs ?? [], [songs]);

  const incomingId = searchParams.get('incoming');
  const queryError = searchParams.get('error');
  const querySig = searchParams.toString();

  useEffect(() => {
    if (consumedKeyRef.current === querySig) return;
    consumedKeyRef.current = querySig;

    let active = true;
    setLoading(true);
    setErrorMsg(null);

    const load = async () => {
      try {
        if (queryError) {
          if (active) setErrorMsg('Could not read the shared items. Try sharing again.');
          return;
        }
        if (incomingId) {
          const payload = await consumeShareHandoff(incomingId);
          if (!active) return;
          setIncoming(payload);
          if (!payload) {
            setErrorMsg('That shared item has already been handled or expired.');
          }
          return;
        }
        const fromQuery = parseShareQueryParams(searchParams);
        if (active) {
          setIncoming(fromQuery);
        }
      } catch (err) {
        if (active) {
          setErrorMsg(formatUserError(err, 'Could not load shared item.'));
        }
      } finally {
        if (active) setLoading(false);
      }
    };

    void load();
    return () => {
      active = false;
      ytAbortRef.current?.abort();
    };
  }, [incomingId, queryError, querySig, searchParams]);

  const filePlan = useMemo(() => {
    if (!incoming || incoming.files.length === 0) return null;
    return buildIntakePlan(incoming.files, targetFolderId, activeSongs, folders);
  }, [incoming, targetFolderId, activeSongs, folders]);

  const sanitizedTextRoute = useMemo(() => {
    if (!incoming) return null;
    const combined = [incoming.text, incoming.url].filter(Boolean).join('\n').trim();
    if (!combined) return null;
    if (incoming.url && parseYouTubeUrl(incoming.url)) {
      const yt = parseYouTubeUrl(incoming.url);
      if (yt) {
        return {
          kind: 'youtube' as const,
          url: incoming.url,
          startSeconds: yt.startSeconds,
          peeledMetadata: {},
        };
      }
    }
    return sanitizeAndClassifyWorkspacePaste(combined, chordNotation);
  }, [incoming, chordNotation]);

  // Initialize title/artist & Smart Attach defaults once incoming data is loaded
  useEffect(() => {
    if (!incoming) return;
    if (filePlan && filePlan.groups.length > 0) {
      setTitleDraft(incoming.title || filePlan.groups[0].title);
      setArtistDraft(filePlan.groups[0].artist);
      if (filePlan.groups[0].defaultAction.mode === 'attach') {
        setMode('attach');
        setAttachSongId(filePlan.groups[0].defaultAction.songId);
      }
      return;
    }

    const baseTitle =
      incoming.title ||
      (sanitizedTextRoute?.kind === 'youtube' ? 'YouTube Reference' : 'Shared Song');
    setTitleDraft(baseTitle);

    const key = normalizeSongMatchKey(baseTitle);
    const match = key
      ? activeSongs.find((s) => normalizeSongMatchKey(s.title) === key)
      : undefined;
    if (match) {
      setAttachSongId(match.id);
    }

    // Best-effort online YouTube title lookup when sharing a bare YouTube URL
    if (
      sanitizedTextRoute?.kind === 'youtube' &&
      isOnline &&
      (!incoming.title || incoming.title === 'YouTube Reference')
    ) {
      ytAbortRef.current?.abort();
      const controller = new AbortController();
      ytAbortRef.current = controller;
      void fetchYouTubeMetadata(sanitizedTextRoute.url, { signal: controller.signal })
        .then((meta) => {
          if (!meta || controller.signal.aborted) return;
          setTitleDraft((prev) =>
            !prev || prev === 'YouTube Reference' ? meta.title : prev,
          );
        })
        .catch(() => {});
    }
  }, [incoming, filePlan, sanitizedTextRoute, activeSongs, isOnline]);

  const handleOpenSharedBundle = () => {
    const bundle = filePlan?.bundleFiles[0];
    if (!bundle) return;
    openImportFile(bundle, targetFolderId);
    navigate('/', { replace: true });
  };

  const handleConfirm = async () => {
    if (!incoming || saving) return;
    setSaving(true);
    setErrorMsg(null);

    try {
      // 1. Raw files flow (reuses Phase 2.1-2 quota pre-check + sequential one-by-one reader)
      if (filePlan && filePlan.groups.length > 0) {
        const inputs = filePlan.groups.map((g, idx) => ({
          id: g.id,
          included: true,
          title: idx === 0 && titleDraft.trim() ? titleDraft.trim() : g.title,
          artist: idx === 0 ? artistDraft.trim() : g.artist,
          action:
            mode === 'attach' && attachSongId
              ? ({ mode: 'attach', songId: attachSongId } as const)
              : ({ mode: 'new' } as const),
          files: g.files,
        }));

        const res = await commitFolderIntake(inputs, {
          targetFolderId,
          defaultInstrument,
          chordNotation,
        });

        if (isConnected && isOnline) {
          void syncNow('post-edit');
        }

        const targetId = res.createdSongIds[0] ?? res.updatedSongIds[0];
        showGlobalNotice(
          'success',
          mode === 'attach' ? 'Attached shared files to song.' : 'Saved shared song.',
        );
        navigate(targetId ? `/songs/${targetId}` : '/library', { replace: true });
        return;
      }

      // 2. Text / URL flow
      if (!sanitizedTextRoute) {
        setErrorMsg('No supported content was found in this share.');
        setSaving(false);
        return;
      }

      const blockInput: NewSongBlockInput =
        sanitizedTextRoute.kind === 'youtube'
          ? {
              type: 'youtube',
              title: titleDraft.trim(),
              url: sanitizedTextRoute.url,
              ...(sanitizedTextRoute.startSeconds > 0
                ? { startSeconds: sanitizedTextRoute.startSeconds }
                : {}),
            }
          : sanitizedTextRoute.kind === 'chords'
            ? {
                type: 'chords',
                title: '',
                sections: sanitizedTextRoute.sections,
              }
            : {
                type: sanitizedTextRoute.kind,
                title: '',
                content: sanitizedTextRoute.content,
              };

      const incomingMeta = {
        ...sanitizedTextRoute.peeledMetadata,
        ...(artistDraft.trim() ? { artist: artistDraft.trim() } : {}),
      };

      if (mode === 'attach') {
        const target = activeSongs.find((s) => s.id === attachSongId);
        if (!target) {
          setErrorMsg('Choose an existing song to attach to.');
          setSaving(false);
          return;
        }
        await addSongBlock(target.id, blockInput);
        const blankOnly = filterBlankMetadataPatch(incomingMeta, target.metadata);
        if (Object.keys(blankOnly).length > 0) {
          await patchSongMetadata(target.id, blankOnly);
        }
        if (isConnected && isOnline) {
          void syncNow('post-edit');
        }
        showGlobalNotice('success', `Attached to “${target.title}”.`);
        navigate(`/songs/${target.id}`, { replace: true });
        return;
      }

      const created = await createSong({
        title: titleDraft.trim() || 'Shared Song',
        folderId: targetFolderId,
        metadata: incomingMeta,
        blocks: [{ ...blockInput, id: crypto.randomUUID() } as KnownSongBlock],
      });
      if (isConnected && isOnline) {
        void syncNow('post-edit');
      }
      showGlobalNotice('success', `Saved “${created.title}”.`);
      navigate(`/songs/${created.id}`, { replace: true });
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Could not save shared content.'));
    } finally {
      setSaving(false);
    }
  };

  const isBundleOnly = Boolean(
    filePlan && filePlan.groups.length === 0 && filePlan.bundleFiles.length > 0,
  );

  return (
    <div
      data-testid="share-target-page"
      className="flex h-full w-full flex-col overflow-y-auto bg-canvas px-4 py-6 md:px-6"
    >
      <div className="mx-auto w-full max-w-2xl space-y-5">
        <header className="flex items-center justify-between gap-3 border-b border-border-subtle pb-4">
          <div>
            <h1 className="text-base font-semibold text-ink-primary">Shared to Whipleash</h1>
            <p className="mt-0.5 text-xs text-ink-secondary">
              Confirm where to save before anything is added to your library.
            </p>
          </div>
          <Link
            to="/"
            className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md border border-border-subtle bg-surface-2 px-3 text-xs font-medium text-ink-primary hover:bg-surface-hover md:min-h-[32px]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>Back</span>
          </Link>
        </header>

        {errorMsg && (
          <div
            role="alert"
            className="rounded-lg border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs text-danger"
          >
            {errorMsg}
          </div>
        )}

        {incoming?.skippedReason && (
          <p
            role="status"
            className="rounded-lg border border-border-strong bg-surface-1 px-3.5 py-2.5 text-xs text-ink-secondary"
          >
            {incoming.skippedReason}
          </p>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-12 text-xs text-ink-secondary">
            Loading shared item…
          </div>
        ) : !incoming ? (
          <div className="rounded-xl border border-border-subtle bg-surface-1 p-5 text-center">
            <p className="text-sm font-medium text-ink-primary">No shared item waiting</p>
            <p className="mt-1 text-xs text-ink-secondary">
              Use your device&apos;s Share menu from another app to send charts, audio, scores, or
              links into Whipleash.
            </p>
          </div>
        ) : isBundleOnly ? (
          <div className="space-y-3 rounded-xl border border-border-subtle bg-surface-1 p-5">
            <p className="text-sm font-medium text-ink-primary">
              Shared bundle: {filePlan?.bundleFiles[0].name}
            </p>
            <p className="text-xs text-ink-secondary">
              Open the bundle preview to choose which songs or folders to import.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => navigate('/', { replace: true })}
                className="min-h-[44px] rounded-md px-3 text-xs font-medium text-ink-secondary hover:bg-surface-2 md:min-h-[32px]"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="share-open-bundle-btn"
                onClick={handleOpenSharedBundle}
                className="min-h-[44px] rounded-md bg-accent-bg px-4 text-xs font-semibold text-accent-fg hover:bg-accent-bg-hover md:min-h-[32px]"
              >
                Open bundle preview
              </button>
            </div>
          </div>
        ) : (
          <div
            data-testid="share-preview-card"
            className="overflow-hidden rounded-xl border border-border-subtle bg-surface-1 divide-y divide-border-subtle"
          >
            <div className="space-y-3 p-4">
              <div
                role="radiogroup"
                aria-label="Destination"
                className="grid grid-cols-2 gap-1 rounded-lg border border-border-subtle bg-canvas p-1"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={mode === 'new'}
                  data-testid="share-mode-new"
                  onClick={() => setMode('new')}
                  className={`min-h-[44px] rounded-md px-3 text-xs font-medium transition-colors md:min-h-[32px] ${
                    mode === 'new'
                      ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                      : 'text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  Create new song
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={mode === 'attach'}
                  data-testid="share-mode-attach"
                  disabled={activeSongs.length === 0}
                  onClick={() => {
                    setMode('attach');
                    if (!attachSongId && activeSongs[0]) {
                      setAttachSongId(activeSongs[0].id);
                    }
                  }}
                  className={`min-h-[44px] rounded-md px-3 text-xs font-medium transition-colors disabled:opacity-40 md:min-h-[32px] ${
                    mode === 'attach'
                      ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                      : 'text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  Attach to existing song
                </button>
              </div>

              {mode === 'new' ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label
                      htmlFor="share-title"
                      className="mb-1 block text-xs font-medium text-ink-secondary"
                    >
                      Title
                    </label>
                    <input
                      id="share-title"
                      data-testid="share-title-input"
                      type="text"
                      value={titleDraft}
                      onChange={(e) => setTitleDraft(e.target.value)}
                      className="w-full rounded-md border border-border-subtle bg-canvas px-3 py-1.5 text-sm text-ink-primary focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="share-artist"
                      className="mb-1 block text-xs font-medium text-ink-secondary"
                    >
                      Artist
                    </label>
                    <input
                      id="share-artist"
                      type="text"
                      value={artistDraft}
                      onChange={(e) => setArtistDraft(e.target.value)}
                      placeholder="Optional"
                      className="w-full rounded-md border border-border-subtle bg-canvas px-3 py-1.5 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label
                      htmlFor="share-folder"
                      className="mb-1 block text-xs font-medium text-ink-secondary"
                    >
                      Folder
                    </label>
                    <select
                      id="share-folder"
                      value={targetFolderId ?? ''}
                      onChange={(e) => setTargetFolderId(e.target.value || null)}
                      className="min-h-[44px] w-full rounded-md border border-border-subtle bg-canvas px-2.5 py-1.5 text-xs text-ink-primary focus:border-accent focus:outline-none max-md:text-base md:min-h-[32px]"
                    >
                      <option value="">Unfiled</option>
                      {folders.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              ) : (
                <div>
                  <label
                    htmlFor="share-attach-song"
                    className="mb-1 block text-xs font-medium text-ink-secondary"
                  >
                    Song
                  </label>
                  <select
                    id="share-attach-song"
                    value={attachSongId}
                    onChange={(e) => setAttachSongId(e.target.value)}
                    className="min-h-[44px] w-full rounded-md border border-border-subtle bg-canvas px-2.5 py-1.5 text-xs text-ink-primary focus:border-accent focus:outline-none max-md:text-base md:min-h-[32px]"
                  >
                    {activeSongs.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.title}
                        {s.metadata.artist ? ` · ${s.metadata.artist}` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <div className="p-4">
              {filePlan && filePlan.groups.length > 0 ? (
                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-ink-secondary">
                    Shared files ({incoming.files.length})
                  </p>
                  <ul className="divide-y divide-border-subtle rounded-lg border border-border-subtle bg-canvas text-xs">
                    {filePlan.groups.flatMap((g) =>
                      g.files.map((item) => (
                        <li
                          key={item.id}
                          className="flex items-center justify-between gap-2 px-3 py-2"
                        >
                          <span className="truncate font-medium text-ink-primary">
                            {item.file.name}
                          </span>
                          <span className="shrink-0 text-[11px] text-ink-secondary">
                            {formatIntakeKindLabel(item.kind)}
                          </span>
                        </li>
                      )),
                    )}
                  </ul>
                </div>
              ) : sanitizedTextRoute ? (
                <div className="space-y-1.5">
                  <p
                    data-testid="share-preview-heading"
                    className="text-xs font-medium text-ink-secondary"
                  >
                    Preview
                  </p>
                  <pre className="max-h-56 overflow-y-auto whitespace-pre-wrap rounded-lg border border-border-subtle bg-canvas p-3 font-mono text-xs text-ink-primary">
                    {sanitizedTextRoute.kind === 'youtube'
                      ? sanitizedTextRoute.url
                      : sanitizedTextRoute.kind === 'chords'
                        ? incoming.text || incoming.url
                        : sanitizedTextRoute.content}
                  </pre>
                </div>
              ) : (
                <p className="text-xs text-ink-secondary">No supported file or text content found.</p>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 px-4 py-3">
              <button
                type="button"
                data-testid="share-cancel-btn"
                disabled={saving}
                onClick={() => navigate('/', { replace: true })}
                className="min-h-[44px] rounded-md px-3 text-xs font-medium text-ink-secondary hover:bg-surface-2 hover:text-ink-primary md:min-h-[32px]"
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="share-confirm-btn"
                disabled={
                  saving ||
                  (mode === 'new' && !titleDraft.trim()) ||
                  (!filePlan?.groups.length && !sanitizedTextRoute)
                }
                onClick={() => void handleConfirm()}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-accent-bg px-4 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:opacity-50 md:min-h-[32px]"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{mode === 'attach' ? 'Attach to song' : 'Create new song'}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default ShareTargetPage;
