import { useEffect, useState, type FormEvent } from 'react';
import { ExternalLink, Link2, Pencil, WifiOff } from 'lucide-react';
import type { Song, YoutubeBlock as YoutubeBlockType } from '../../db/schema';
import { updateSongBlock } from '../../db/mutations';
import { formatSecondsClock, parseYouTubeUrl } from '../../utils/youtube';
import { formatUserError } from '../../utils/errors';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';

interface YouTubeBlockProps {
  song: Song;
  block: YoutubeBlockType;
  defaultEdit?: boolean;
}

export function YouTubeBlock({
  song,
  block,
  defaultEdit = false,
}: YouTubeBlockProps) {
  const savedUrl = block.url.trim();
  const parsed = parseYouTubeUrl(savedUrl);
  const isOnline = useOnlineStatus();

  const [isEditing, setIsEditing] = useState<boolean>(defaultEdit || !parsed);
  const [urlDraft, setUrlDraft] = useState(savedUrl);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setUrlDraft(block.url.trim());
  }, [block.url]);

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
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Failed to save YouTube URL.'));
    } finally {
      setSaving(false);
    }
  };

  if (isEditing) {
    return (
      <form onSubmit={(e) => void handleSave(e)} className="space-y-2.5">
        <label
          htmlFor={`yt-url-${block.id}`}
          className="block text-xs font-medium text-zinc-400"
        >
          YouTube URL (supports <code className="text-zinc-300">?t=1m30s</code> timestamps)
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="relative flex-1">
            <Link2 className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
            <input
              id={`yt-url-${block.id}`}
              type="url"
              value={urlDraft}
              onChange={(e) => {
                setUrlDraft(e.target.value);
                if (errorMsg) setErrorMsg(null);
              }}
              placeholder="https://youtu.be/dQw4w9WgXcQ?t=1m15s"
              className="w-full rounded-md border border-zinc-800 bg-[#09090b] py-1.5 pl-8.5 pr-3 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-amber-500/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30 max-md:text-base"
            />
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="submit"
              disabled={saving}
              className="rounded-md bg-amber-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-400 disabled:opacity-50"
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
                className="rounded-md px-2.5 py-1.5 text-xs font-medium text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
              >
                Cancel
              </button>
            )}
          </div>
        </div>
        {errorMsg && <p className="text-xs text-rose-400">{errorMsg}</p>}
      </form>
    );
  }

  if (!parsed) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-lg border border-dashed border-zinc-800 bg-[#09090b] p-4">
        <span className="text-xs text-zinc-400">No valid YouTube URL saved.</span>
        <button
          type="button"
          onClick={() => setIsEditing(true)}
          className="rounded-md bg-[#18181b] px-2.5 py-1 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800 hover:bg-zinc-800"
        >
          Edit URL
        </button>
      </div>
    );
  }

  const effectiveStart = block.startSeconds ?? parsed.startSeconds;

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 text-[11px] text-zinc-400">
          {effectiveStart > 0 && (
            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-medium text-amber-300 tabular-nums ring-1 ring-amber-500/30">
              Starts at {formatSecondsClock(effectiveStart)}
            </span>
          )}
          <span className="truncate font-mono text-[11px] text-zinc-400">{savedUrl}</span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <a
            href={savedUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-md bg-[#18181b] px-2 py-1 text-xs text-zinc-400 ring-1 ring-zinc-800 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
          >
            <ExternalLink className="h-3 w-3" />
            <span>Open</span>
          </a>
          <button
            type="button"
            onClick={() => setIsEditing(true)}
            className="inline-flex items-center gap-1 rounded-md bg-[#18181b] px-2.5 py-1 text-xs font-medium text-zinc-300 ring-1 ring-zinc-800 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
          >
            <Pencil className="h-3 w-3 text-amber-400" />
            <span>Edit URL</span>
          </button>
        </div>
      </div>

      {!isOnline ? (
        <div
          data-testid="youtube-offline-card"
          className="flex flex-col items-center justify-center rounded-lg border border-zinc-800 bg-[#09090b] px-5 py-8 text-center"
        >
          <span className="mb-2.5 flex h-10 w-10 items-center justify-center rounded-full border border-zinc-800 bg-[#18181b] text-amber-400">
            <WifiOff className="h-5 w-5" />
          </span>
          <p className="text-sm font-medium text-zinc-200">
            {block.title.trim() || 'YouTube Reference Video'}
          </p>
          <p className="mt-1 text-xs text-zinc-400">
            Offline — YouTube playback requires an internet connection.
          </p>
          <p className="mt-2 max-w-full break-all rounded border border-zinc-800/80 bg-[#111113] px-2.5 py-1 font-mono text-[11px] text-zinc-400">
            {savedUrl}
          </p>
        </div>
      ) : (
        <div className="relative aspect-video w-full overflow-hidden rounded-lg border border-zinc-800 bg-black">
          <iframe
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
  );
}
