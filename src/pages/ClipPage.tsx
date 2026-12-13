import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, ClipboardPaste, Loader2 } from 'lucide-react';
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
import { formatKeyForDisplay } from '../music/pitch';
import { formatUserError } from '../utils/errors';
import {
  CLIP_MSG_ACK,
  CLIP_MSG_PAYLOAD,
  CLIP_MSG_READY,
} from '../utils/intake/clipperScript';
import {
  sanitizeClipPayload,
  type SanitizedClipPayload,
} from '../utils/intake/clipSanitizer';
import { normalizeSongMatchKey } from '../utils/intake/filenameGrouping';
import { filterBlankMetadataPatch } from '../utils/intake/headerMetadata';
import { fetchYouTubeMetadata } from '../utils/intake/onlineAutoFill';

const KIND_LABELS: Record<SanitizedClipPayload['kind'], string> = {
  lyrics: 'Lyrics',
  chords: 'Chords',
  tab: 'ASCII Tab',
  youtube: 'YouTube',
  notes: 'Notes',
};

function buildBlockFromClip(payload: SanitizedClipPayload): NewSongBlockInput {
  if (payload.kind === 'youtube') {
    return {
      type: 'youtube',
      title: payload.title,
      url: payload.youtubeUrl ?? payload.content,
      ...(payload.youtubeStartSeconds && payload.youtubeStartSeconds > 0
        ? { startSeconds: payload.youtubeStartSeconds }
        : {}),
    };
  }
  if (payload.kind === 'chords' && payload.sections && payload.sections.length > 0) {
    return {
      type: 'chords',
      title: '',
      sections: payload.sections,
    };
  }
  return {
    type: payload.kind === 'chords' ? 'notes' : payload.kind,
    title: '',
    content: payload.content,
  };
}

export function ClipPage() {
  const navigate = useNavigate();
  const folders = useFolders();
  const songs = useSongs();
  const isOnline = useOnlineStatus();
  const { chordNotation } = useMusicPrefs();
  const { isConnected, syncNow } = useSync();
  const { showGlobalNotice } = useOverlay();

  const [payload, setPayload] = useState<SanitizedClipPayload | null>(null);
  const [titleDraft, setTitleDraft] = useState('');
  const [artistDraft, setArtistDraft] = useState('');
  const [mode, setMode] = useState<'new' | 'attach'>('new');
  const [targetFolderId, setTargetFolderId] = useState<string | null>(null);
  const [attachSongId, setAttachSongId] = useState<string>('');
  const [manualText, setManualText] = useState('');
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const ytAbortRef = useRef<AbortController | null>(null);
  const activeSongs = useMemo(() => songs ?? [], [songs]);

  const applyRawClip = useCallback(
    (raw: unknown) => {
      setErrorMsg(null);
      const res = sanitizeClipPayload(raw, chordNotation);
      if (!res.ok) {
        setErrorMsg(res.error);
        return;
      }
      setPayload(res.payload);
      setTitleDraft(res.payload.title);
      setArtistDraft(res.payload.artist);

      // Enrich generic YouTube clip titles online if available
      if (
        res.payload.kind === 'youtube' &&
        res.payload.youtubeUrl &&
        isOnline &&
        (!res.payload.title || res.payload.title === 'YouTube Reference')
      ) {
        ytAbortRef.current?.abort();
        const controller = new AbortController();
        ytAbortRef.current = controller;
        void fetchYouTubeMetadata(res.payload.youtubeUrl, { signal: controller.signal })
          .then((meta) => {
            if (!meta || controller.signal.aborted) return;
            setTitleDraft((prev) =>
              !prev || prev === 'YouTube Reference' ? meta.title : prev,
            );
          })
          .catch(() => {});
      }
    },
    [chordNotation, isOnline],
  );

  // Listen for postMessage from Browser Clipper + notify opener ready
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; payload?: unknown } | null;
      if (!data || typeof data !== 'object' || data.type !== CLIP_MSG_PAYLOAD) return;
      applyRawClip(data.payload);
      try {
        if (event.source && 'postMessage' in event.source) {
          (event.source as Window).postMessage({ type: CLIP_MSG_ACK }, event.origin || '*');
        }
      } catch {
        // Ignore cross-origin ack errors
      }
    };

    window.addEventListener('message', onMessage);
    try {
      if (window.opener && !window.opener.closed) {
        window.opener.postMessage({ type: CLIP_MSG_READY }, '*');
      }
    } catch {
      // Ignore opener notification errors
    }

    return () => {
      window.removeEventListener('message', onMessage);
      ytAbortRef.current?.abort();
    };
  }, [applyRawClip]);

  // Pre-select Smart Attach match when clipped title matches an existing song
  const matchedSongs = useMemo(() => {
    if (!payload) return [];
    const key = normalizeSongMatchKey(titleDraft || payload.title);
    if (!key) return [];
    return activeSongs.filter((s) => normalizeSongMatchKey(s.title) === key);
  }, [payload, titleDraft, activeSongs]);

  useEffect(() => {
    if (!attachSongId && matchedSongs.length > 0) {
      setAttachSongId(matchedSongs[0].id);
    }
  }, [attachSongId, matchedSongs]);

  const handlePasteClipboard = async () => {
    setErrorMsg(null);
    try {
      if (!navigator.clipboard?.readText) {
        setErrorMsg('Paste directly into the box below.');
        return;
      }
      const clipText = await navigator.clipboard.readText();
      if (!clipText.trim()) {
        setErrorMsg('Clipboard is empty.');
        return;
      }
      applyRawClip(clipText);
    } catch {
      setErrorMsg('Could not read clipboard automatically. Paste into the box below instead.');
    }
  };

  const handleSave = async () => {
    if (!payload || saving) return;
    setSaving(true);
    setErrorMsg(null);

    try {
      const blockInput = buildBlockFromClip({
        ...payload,
        title: titleDraft.trim() || payload.title,
      });
      const incomingMeta = {
        ...payload.metadata,
        ...(artistDraft.trim() ? { artist: artistDraft.trim() } : {}),
      };

      if (mode === 'attach') {
        const targetSong = activeSongs.find((s) => s.id === attachSongId);
        if (!targetSong) {
          setErrorMsg('Choose an existing song to attach to.');
          setSaving(false);
          return;
        }
        await addSongBlock(targetSong.id, blockInput);
        const blankOnly = filterBlankMetadataPatch(incomingMeta, targetSong.metadata);
        if (Object.keys(blankOnly).length > 0) {
          await patchSongMetadata(targetSong.id, blankOnly);
        }
        if (isConnected && isOnline) {
          void syncNow('post-edit');
        }
        showGlobalNotice('success', `Attached to “${targetSong.title}”.`);
        navigate(`/songs/${targetSong.id}`, { replace: true });
        return;
      }

      const finalTitle = titleDraft.trim() || 'Clipped Song';
      const created = await createSong({
        title: finalTitle,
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
      setErrorMsg(formatUserError(err, 'Could not save clipped chart.'));
    } finally {
      setSaving(false);
    }
  };

  const handleCancel = () => {
    navigate('/', { replace: true });
  };

  const metaBits = useMemo(() => {
    if (!payload) return [];
    const bits: string[] = [KIND_LABELS[payload.kind]];
    if (payload.sourceHost) bits.push(payload.sourceHost);
    if (payload.metadata.key) {
      bits.push(
        `Key ${formatKeyForDisplay(payload.metadata.key, 0, chordNotation) ?? payload.metadata.key}`,
      );
    }
    if (payload.metadata.tuning) bits.push(payload.metadata.tuning);
    if (payload.metadata.capo) bits.push(`Capo ${payload.metadata.capo}`);
    if (payload.metadata.bpm) bits.push(`${payload.metadata.bpm} BPM`);
    return bits;
  }, [payload, chordNotation]);

  return (
    <div
      data-testid="clip-page"
      className="flex h-full w-full flex-col overflow-y-auto bg-canvas px-4 py-6 md:px-6"
    >
      <div className="mx-auto w-full max-w-2xl space-y-5">
        <header className="flex items-center justify-between gap-3 border-b border-border-subtle pb-4">
          <div>
            <h1 className="text-base font-semibold text-ink-primary">Clip to Whipleash</h1>
            <p className="mt-0.5 text-xs text-ink-secondary">
              Review and confirm before saving anything to your songbook.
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
            data-testid="clip-error"
            className="rounded-lg border border-danger-border bg-danger-soft px-3.5 py-2.5 text-xs text-danger"
          >
            {errorMsg}
          </div>
        )}

        {!payload ? (
          <div
            data-testid="clip-empty-state"
            className="space-y-4 rounded-xl border border-border-subtle bg-surface-1 p-5"
          >
            <div className="space-y-1">
              <p className="text-sm font-medium text-ink-primary">Ready for a clipped chart</p>
              <p className="text-xs text-ink-secondary">
                Click your bookmarks bar clipper on a chart or video page, or paste clipped content
                below.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="clip-paste-clipboard-btn"
                onClick={() => void handlePasteClipboard()}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-accent-bg px-3.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover md:min-h-[32px]"
              >
                <ClipboardPaste className="h-3.5 w-3.5" />
                <span>Paste clipped chart</span>
              </button>
            </div>

            <div className="space-y-2 border-t border-border-subtle pt-4">
              <label
                htmlFor="clip-manual-textarea"
                className="block text-xs font-medium text-ink-secondary"
              >
                Or paste chart text directly
              </label>
              <textarea
                id="clip-manual-textarea"
                data-testid="clip-manual-textarea"
                rows={6}
                value={manualText}
                onChange={(e) => setManualText(e.target.value)}
                placeholder="Paste chords, lyrics, tab, or a YouTube link…"
                className="w-full rounded-lg border border-border-subtle bg-canvas px-3 py-2 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base"
              />
              <div className="flex justify-end">
                <button
                  type="button"
                  data-testid="clip-preview-manual-btn"
                  disabled={!manualText.trim()}
                  onClick={() => applyRawClip(manualText)}
                  className="inline-flex min-h-[44px] items-center rounded-md border border-border-subtle bg-surface-2 px-3.5 text-xs font-medium text-ink-primary hover:bg-surface-hover disabled:opacity-45 md:min-h-[32px]"
                >
                  Preview
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div
            data-testid="clip-preview-card"
            className="overflow-hidden rounded-xl border border-border-subtle bg-surface-1 divide-y divide-border-subtle"
          >
            <div className="space-y-3 p-4">
              <p
                data-testid="clip-meta-summary"
                className="text-xs font-medium text-ink-secondary tabular-nums"
              >
                {metaBits.join(' · ')}
              </p>

              {/* Save vs Attach toggle */}
              <div
                role="radiogroup"
                aria-label="Destination"
                className="grid grid-cols-2 gap-1 rounded-lg border border-border-subtle bg-canvas p-1"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={mode === 'new'}
                  data-testid="clip-mode-new"
                  onClick={() => setMode('new')}
                  className={`min-h-[44px] rounded-md px-3 text-xs font-medium transition-colors md:min-h-[32px] ${
                    mode === 'new'
                      ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                      : 'text-ink-secondary hover:text-ink-primary'
                  }`}
                >
                  Save as new song
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={mode === 'attach'}
                  data-testid="clip-mode-attach"
                  disabled={activeSongs.length === 0}
                  onClick={() => {
                    setMode('attach');
                    if (!attachSongId && activeSongs[0]) {
                      setAttachSongId(matchedSongs[0]?.id ?? activeSongs[0].id);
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
                      htmlFor="clip-title"
                      className="mb-1 block text-xs font-medium text-ink-secondary"
                    >
                      Title
                    </label>
                    <input
                      id="clip-title"
                      data-testid="clip-title-input"
                      type="text"
                      value={titleDraft}
                      onChange={(e) => setTitleDraft(e.target.value)}
                      className="w-full rounded-md border border-border-subtle bg-canvas px-3 py-1.5 text-sm text-ink-primary focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="clip-artist"
                      className="mb-1 block text-xs font-medium text-ink-secondary"
                    >
                      Artist
                    </label>
                    <input
                      id="clip-artist"
                      data-testid="clip-artist-input"
                      type="text"
                      value={artistDraft}
                      onChange={(e) => setArtistDraft(e.target.value)}
                      placeholder="Optional"
                      className="w-full rounded-md border border-border-subtle bg-canvas px-3 py-1.5 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent max-md:text-base"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label
                      htmlFor="clip-folder"
                      className="mb-1 block text-xs font-medium text-ink-secondary"
                    >
                      Folder
                    </label>
                    <select
                      id="clip-folder"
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
                    htmlFor="clip-attach-song"
                    className="mb-1 block text-xs font-medium text-ink-secondary"
                  >
                    Song
                  </label>
                  <select
                    id="clip-attach-song"
                    data-testid="clip-attach-song-select"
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

            {/* Sanitized Content Preview */}
            <div className="p-4">
              <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                Preview
              </p>
              <pre
                data-testid="clip-content-preview"
                className="max-h-64 overflow-y-auto whitespace-pre-wrap rounded-lg border border-border-subtle bg-canvas p-3 font-mono text-xs leading-relaxed text-ink-primary"
              >
                {payload.content}
              </pre>
            </div>

            {/* Explicit Save / Attach / Cancel Footer */}
            <div className="flex items-center justify-between gap-2 bg-surface-1 px-4 py-3">
              <button
                type="button"
                onClick={() => {
                  setPayload(null);
                  setErrorMsg(null);
                }}
                className="min-h-[44px] rounded-md px-2.5 text-xs font-medium text-ink-secondary hover:bg-surface-2 hover:text-ink-primary md:min-h-[32px]"
              >
                Start over
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="clip-cancel-btn"
                  disabled={saving}
                  onClick={handleCancel}
                  className="min-h-[44px] rounded-md px-3 text-xs font-medium text-ink-secondary hover:bg-surface-2 hover:text-ink-primary md:min-h-[32px]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  data-testid="clip-save-btn"
                  disabled={saving || (mode === 'new' && !titleDraft.trim())}
                  onClick={() => void handleSave()}
                  className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-accent-bg px-4 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:opacity-50 md:min-h-[32px]"
                >
                  {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>{mode === 'attach' ? 'Attach to song' : 'Save song'}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default ClipPage;
