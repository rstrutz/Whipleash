import { useState } from 'react';
import { Check, Eye, Pencil } from 'lucide-react';
import type { Song, SongBlock } from '../../db/schema';
import { useBlockContentAutoSave } from '../../hooks/useBlockContentAutoSave';
import { useTabFontSize } from '../../hooks/useTabFontSize';

interface TabBlockProps {
  song: Song;
  block: SongBlock;
  defaultEdit?: boolean;
}

const MONOSPACE_STACK =
  'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

export function TabBlock({ song, block, defaultEdit = false }: TabBlockProps) {
  const initialContent = block.content ?? '';
  const [isEditing, setIsEditing] = useState<boolean>(
    defaultEdit || initialContent.trim().length === 0,
  );

  const { draft, handleChange, flush, saveState } = useBlockContentAutoSave(
    song,
    block.id,
    initialContent,
  );

  const { fontSize, decrease, increase, canDecrease, canIncrease } = useTabFontSize(
    song.id,
  );

  const toggleMode = () => {
    if (isEditing) {
      flush('standard');
      setIsEditing(false);
    } else {
      setIsEditing(true);
    }
  };

  return (
    <div className="min-w-0 space-y-2.5">
      {/* Compact Toolbar: Save Status + Per-Song A-/A+ Font Size + Edit/View */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[11px] text-zinc-500">
          <span>Monospace · No Wrap</span>
          {saveState === 'pending' && <span className="text-zinc-400">Saving…</span>}
          {saveState === 'saved' && (
            <span className="inline-flex items-center gap-1 text-emerald-400">
              <Check className="h-3 w-3" />
              Saved
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          {/* A- / A+ font size toggle (11px–18px, persisted per song in localStorage) */}
          <div
            role="group"
            aria-label="Tab font size"
            className="inline-flex items-center rounded-md border border-zinc-800 bg-[#18181b]"
          >
            <button
              type="button"
              onClick={decrease}
              disabled={!canDecrease}
              aria-label="Decrease tab font size"
              className="px-2 py-1 text-xs font-medium text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-40"
            >
              A-
            </button>
            <span className="border-x border-zinc-800 px-2 py-1 text-[11px] text-zinc-400 tabular-nums">
              {fontSize}px
            </span>
            <button
              type="button"
              onClick={increase}
              disabled={!canIncrease}
              aria-label="Increase tab font size"
              className="px-2 py-1 text-xs font-medium text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-40"
            >
              A+
            </button>
          </div>

          <button
            type="button"
            onClick={toggleMode}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#18181b] px-2.5 py-1 text-xs font-medium text-zinc-300 ring-1 ring-zinc-800 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
          >
            {isEditing ? (
              <>
                <Eye className="h-3.5 w-3.5 text-amber-400" />
                <span>View</span>
              </>
            ) : (
              <>
                <Pencil className="h-3.5 w-3.5 text-amber-400" />
                <span>Edit</span>
              </>
            )}
          </button>
        </div>
      </div>

      {isEditing ? (
        <textarea
          value={draft}
          onChange={(e) => handleChange(e.target.value)}
          onBlur={() => flush('standard')}
          wrap="off"
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          rows={10}
          placeholder={`e|-----------------------------------|\nB|-----------------------------------|\nG|-----------------------------------|\nD|--2--2--5--2-----------------------|\nA|--2--2--5--2-----------------------|\nE|--0--0--3--0-----------------------|`}
          aria-label="ASCII tab editor"
          style={{
            fontFamily: MONOSPACE_STACK,
            whiteSpace: 'pre',
            overflowX: 'auto',
            overflowWrap: 'normal',
            wordBreak: 'normal',
          }}
          className="min-h-[200px] w-full resize-y rounded-lg border border-zinc-800 bg-[#09090b] p-3 text-[13px] leading-snug text-zinc-100 placeholder:text-zinc-700 focus:border-amber-500/60 focus:outline-none focus:ring-1 focus:ring-amber-500/25 max-md:text-base"
        />
      ) : draft.trim().length === 0 ? (
        <button
          type="button"
          onClick={() => setIsEditing(true)}
          className="w-full rounded-lg border border-dashed border-zinc-800 bg-[#09090b]/60 px-4 py-6 text-center text-xs text-zinc-500 transition-colors hover:border-zinc-700 hover:text-zinc-300"
        >
          Empty tab — click Edit to paste or write ASCII guitar/bass tablature.
        </button>
      ) : (
        <div className="min-w-0 max-w-full overflow-x-auto rounded-lg border border-zinc-800/90 bg-[#09090b] p-3">
          <pre
            data-testid="tab-pre"
            style={{
              fontFamily: MONOSPACE_STACK,
              fontSize: `${fontSize}px`,
              lineHeight: 1.45,
              whiteSpace: 'pre',
              overflowX: 'auto',
              overflowWrap: 'normal',
              wordBreak: 'normal',
              margin: 0,
            }}
            className="text-zinc-100"
          >
            {draft}
          </pre>
        </div>
      )}
    </div>
  );
}
