import { lazy, Suspense, useState } from 'react';
import { Check, Eye, Pencil } from 'lucide-react';
import type { LyricsBlock as LyricsBlockType, Song } from '../../db/schema';
import { useBlockContentAutoSave } from '../../hooks/useBlockContentAutoSave';

const MarkdownRenderer = lazy(() => import('./MarkdownRenderer'));

interface LyricsBlockProps {
  song: Song;
  block: LyricsBlockType;
  defaultEdit?: boolean;
}

export function LyricsBlock({ song, block, defaultEdit = false }: LyricsBlockProps) {
  const initialContent = block.content;
  const [isEditing, setIsEditing] = useState<boolean>(
    defaultEdit || initialContent.trim().length === 0,
  );

  const { draft, handleChange, flush, saveState, saveError } = useBlockContentAutoSave(
    song,
    block.id,
    initialContent,
  );

  const toggleMode = () => {
    if (isEditing) {
      flush();
      setIsEditing(false);
    } else {
      setIsEditing(true);
    }
  };

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[11px] text-zinc-400">
          <span>Lyrics · Markdown</span>
          {saveState === 'pending' && <span className="text-zinc-400">Saving…</span>}
          {saveState === 'saved' && (
            <span className="inline-flex items-center gap-1 text-emerald-400">
              <Check className="h-3 w-3" />
              Saved
            </span>
          )}
          {saveState === 'error' && (
            <span className="text-rose-400">{saveError ?? 'Save failed'}</span>
          )}
        </div>

        <button
          type="button"
          onClick={toggleMode}
          className="inline-flex items-center gap-1.5 rounded-md bg-[#18181b] px-2.5 py-1 text-xs font-medium text-zinc-300 ring-1 ring-zinc-800 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
        >
          {isEditing ? (
            <>
              <Eye className="h-3.5 w-3.5 text-amber-400" />
              <span>Preview</span>
            </>
          ) : (
            <>
              <Pencil className="h-3.5 w-3.5 text-amber-400" />
              <span>Edit</span>
            </>
          )}
        </button>
      </div>

      {isEditing ? (
        <textarea
          value={draft}
          onChange={(e) => handleChange(e.target.value)}
          onBlur={flush}
          rows={7}
          placeholder="Write lyrics, song structure, or Markdown cues…"
          aria-label="Lyrics block editor"
          className="min-h-[160px] w-full resize-y rounded-lg border border-zinc-800 bg-[#09090b] p-3 text-sm leading-relaxed text-zinc-100 placeholder:text-zinc-600 focus:border-amber-500/60 focus:outline-none focus:ring-1 focus:ring-amber-500/25 max-md:text-base"
        />
      ) : draft.trim().length === 0 ? (
        <button
          type="button"
          onClick={() => setIsEditing(true)}
          className="w-full rounded-lg border border-dashed border-zinc-800 bg-[#09090b]/60 px-4 py-6 text-center text-xs text-zinc-400 transition-colors hover:border-zinc-700 hover:text-zinc-200"
        >
          Empty lyrics — click Edit to add lyrics or song structure.
        </button>
      ) : (
        <Suspense
          fallback={
            <div className="whitespace-pre-wrap text-sm leading-relaxed text-zinc-300">
              {draft}
            </div>
          }
        >
          <MarkdownRenderer content={draft} />
        </Suspense>
      )}
    </div>
  );
}
