import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, Link2, Pencil, WifiOff } from 'lucide-react';
import type { Song, YoutubeBlock as YoutubeBlockType } from '../../db/schema';
import { updateSongBlock } from '../../db/mutations';
import { audioCoordinator } from '../../utils/audioCoordinator';
import { formatSecondsClock, parseYouTubeUrl } from '../../utils/youtube';
import { formatUserError } from '../../utils/errors';
import { fetchYouTubeMetadata } from '../../utils/intake/onlineAutoFill';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';

interface YouTubeBlockProps {
  song: Song;
  block: YoutubeBlockType;
  defaultEdit?: boolean;
  readOnly?: boolean;
  headerSlotEl?: HTMLElement | null;
}

export function YouTubeBlock({
  song,
  block,
  defaultEdit = false,
  readOnly = false,
  headerSlotEl,
}: YouTubeBlockProps) {
  const savedUrl = block.url.trim();
  const parsed = parseYouTubeUrl(savedUrl);
  const isOnline = useOnlineStatus();

  const inputRef = useRef<HTMLInputElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const pausedMediaOnceRef = useRef(false);
  const metaAbortRef = useRef<AbortController | null>(null);
  const [isEditing, setIsEditing] = useState<boolean>(!readOnly && (defaultEdit || !parsed));
  const [urlDraft, setUrlDraft] = useState(savedUrl);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // Reset one-shot media pause guard whenever another 'media' source starts playing
  useEffect(() => {
    return audioCoordinator.subscribe((evt) => {
      if (evt.channel === 'media' && evt.type === 'play') {
        pausedMediaOnceRef.current = false;
      }
    });
  }, []);

  const pauseMediaOnce = useCallback(() => {
    if (pausedMediaOnceRef.current) return;
    pausedMediaOnceRef.current = true;
    audioCoordinator.pauseChannel('media');
  }, []);

  // Also pause 'media' once when focus moves directly into the cross-origin YouTube iframe
  useEffect(() => {
    if (isEditing || !parsed || !isOnline) return;
    const onWindowBlur = () => {
      if (iframeRef.current && document.activeElement === iframeRef.current) {
        pauseMediaOnce();
      }
    };
    window.addEventListener('blur', onWindowBlur);
    return () => window.removeEventListener('blur', onWindowBlur);
  }, [isEditing, parsed, isOnline, pauseMediaOnce]);

  useEffect(() => {
    return () => {
      metaAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    setUrlDraft(block.url.trim());
  }, [block.url]);

  useEffect(() => {
    if (readOnly) {
      setIsEditing(false);
    }
  }, [readOnly]);

  useEffect(() => {
    if (defaultEdit && isEditing) {
      const raf = window.requestAnimationFrame(() => inputRef.current?.focus());
      return () => window.cancelAnimationFrame(raf);
    }
  }, [defaultEdit, isEditing]);

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const trimmed = urlDraft.trim();
    const candidate = parseYouTubeUrl(trimmed);
    if (!candidate) {
      setErrorMsg(
        'Enter a valid YouTube link (watch?v=, youtu.be/, shorts/, or embed/).',
      );
      return;
    }
    setErrorMsg(null);
    setSaving(true);
    try {
      await updateSongBlock(song.id, block.id, {
        url: trimmed,
        startSeconds: candidate.startSeconds > 0 ? candidate.startSeconds : undefined,
      });
      setIsEditing(false);

      // Best-effort online video title lookup when block title is blank
      if (isOnline && !block.title.trim()) {
        metaAbortRef.current?.abort();
        const controller = new AbortController();
        metaAbortRef.current = controller;
        void fetchYouTubeMetadata(trimmed, { signal: controller.signal })
          .then((meta) => {
            if (!meta || controller.signal.aborted) return;
            const titleLabel = meta.authorName
              ? `${meta.title} (${meta.authorName})`
              : meta.title;
            return updateSongBlock(song.id, block.id, { title: titleLabel });
          })
          .catch(() => {});
      }
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Failed to save YouTube URL.'));
    } finally {
      setSaving(false);
    }
  };

  const effectiveStart = parsed ? block.startSeconds ?? parsed.startSeconds : 0;

  const headerControls =
    !isEditing && parsed ? (
      <div className="flex items-center gap-1">
        {effectiveStart > 0 && (
          <span className="hidden rounded-md bg-accent-soft px-1.5 py-0.5 text-[11px] font-medium text-accent tabular-nums ring-1 ring-accent-border sm:inline">
            @{formatSecondsClock(effectiveStart)}
          </span>
        )}
        <a
          href={savedUrl}
          target="_blank"
          rel="noopener noreferrer"
          title="Open on YouTube"
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-md bg-surface-2 px-2.5 text-xs text-ink-secondary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover hover:text-ink-primary md:min-h-[28px] md:min-w-0 md:px-2"
        >
          <ExternalLink className="h-3 w-3 sm:hidden" />
          <span className="hidden sm:inline">Open</span>
        </a>
        {!readOnly && (
          <button
            type="button"
            onClick={() => setIsEditing(true)}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-md bg-surface-2 px-2.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover md:min-h-[28px] md:min-w-0 md:px-2"
          >
            <Pencil className="h-3 w-3 text-ink-secondary sm:hidden" />
            <span className="hidden sm:inline">URL</span>
          </button>
        )}
      </div>
    ) : null;

  if (isEditing) {
    return (
      <form onSubmit={(e) => void handleSave(e)} className="space-y-2.5">
        <label
          htmlFor={`yt-url-${block.id}`}
          className="block text-xs font-medium text-ink-secondary"
        >
          YouTube URL (supports <code className="text-ink-primary">?t=1m30s</code> timestamps)
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="relative flex-1">
            <Link2 className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
            <input
              ref={inputRef}
              id={`yt-url-${block.id}`}
              type="url"
              value={urlDraft}
              onChange={(e) => {
                setUrlDraft(e.target.value);
                if (errorMsg) setErrorMsg(null);
              }}
              placeholder="https://youtu.be/dQw4w9WgXcQ?t=1m15s"
              className="w-full rounded-md border border-border-subtle bg-canvas py-1.5 pl-9 pr-3 text-sm text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent/30 max-md:text-base"
            />
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="submit"
              disabled={saving}
              className="min-h-[44px] rounded-md bg-accent-bg px-3 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:opacity-50 md:min-h-[32px]"
            >
              {saving ? 'Saving…' : 'Save Video'}
            </button>
            {parsed && (
              <button
                type="button"
                onClick={() => {
                  setUrlDraft(savedUrl);
                  setErrorMsg(null);
                  setIsEditing(false);
                }}
                className="min-h-[44px] rounded-md px-2.5 py-1.5 text-xs font-medium text-ink-secondary hover:bg-surface-2 hover:text-ink-primary md:min-h-[32px]"
              >
                Cancel
              </button>
            )}
          </div>
        </div>
        {errorMsg && <p className="text-xs text-danger">{errorMsg}</p>}
      </form>
    );
  }

  if (!parsed) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-lg border border-dashed border-border-strong bg-canvas p-4">
        <span className="text-xs text-ink-secondary">No valid YouTube URL saved.</span>
        {!readOnly && (
          <button
            type="button"
            onClick={() => setIsEditing(true)}
            className="rounded-md bg-surface-2 px-2.5 py-1 text-xs font-medium text-ink-primary ring-1 ring-border-subtle hover:bg-surface-hover"
          >
            Edit URL
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="min-w-0">
      {headerSlotEl && headerControls ? createPortal(headerControls, headerSlotEl) : null}

      <p className="hidden text-xs text-black print:block">
        Reference Video: {savedUrl}
        {effectiveStart > 0 ? ` (@${formatSecondsClock(effectiveStart)})` : ''}
      </p>

      <div className="print:hidden">
      {!isOnline ? (
        <div
          data-testid="youtube-offline-card"
          className="flex flex-col items-center justify-center rounded-lg border border-border-subtle bg-canvas px-5 py-8 text-center"
        >
          <span className="mb-2.5 flex h-10 w-10 items-center justify-center rounded-full border border-border-subtle bg-surface-2 text-accent">
            <WifiOff className="h-5 w-5" />
          </span>
          <p className="text-sm font-medium text-ink-primary">
            {block.title.trim() || 'YouTube Reference Video'}
          </p>
          <p className="mt-1 text-xs text-ink-secondary">
            Offline. YouTube playback requires an internet connection.
          </p>
          <p className="mt-2 max-w-full break-all rounded-md border border-border-subtle bg-surface-1 px-2.5 py-1 font-mono text-[11px] text-ink-secondary">
            {savedUrl}
          </p>
        </div>
      ) : (
        <div
          data-testid={`youtube-card-${block.id}`}
          onPointerDownCapture={pauseMediaOnce}
          onClick={pauseMediaOnce}
          className="relative aspect-video w-full overflow-hidden rounded-lg border border-border-subtle bg-black"
        >
          <iframe
            ref={iframeRef}
            src={parsed.embedUrl}
            title={block.title.trim() || 'YouTube video'}
            loading="lazy"
            referrerPolicy="strict-origin-when-cross-origin"
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
            className="h-full w-full border-0"
          />
        </div>
      )}
      </div>
    </div>
  );
}
