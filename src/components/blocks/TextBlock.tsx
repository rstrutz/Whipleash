import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Eye, Pencil } from 'lucide-react';
import type { Song, SongBlock } from '../../db/schema';
import { useBlockContentAutoSave } from '../../hooks/useBlockContentAutoSave';

interface TextBlockProps {
  song: Song;
  block: SongBlock;
  defaultEdit?: boolean;
}

export function TextBlock({ song, block, defaultEdit = false }: TextBlockProps) {
  const initialContent = block.content ?? '';
  const [isEditing, setIsEditing] = useState<boolean>(
    defaultEdit || initialContent.trim().length === 0,
  );

  const { draft, handleChange, flush, saveState } = useBlockContentAutoSave(
    song,
    block.id,
    initialContent,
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
    <div className="space-y-2.5">
      {/* Compact Toolbar */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[11px] text-zinc-500">
          <span>Markdown</span>
          {saveState === 'pending' && <span className="text-zinc-400">Saving…</span>}
          {saveState === 'saved' && (
            <span className="inline-flex items-center gap-1 text-emerald-400">
              <Check className="h-3 w-3" />
              Saved
            </span>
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
          onBlur={() => flush('standard')}
          rows={7}
          placeholder="Write lyrics, song structure, chord progressions, or Markdown notes…"
          aria-label="Markdown block editor"
          className="min-h-[160px] w-full resize-y rounded-lg border border-zinc-800 bg-[#09090b] p-3 text-sm leading-relaxed text-zinc-100 placeholder:text-zinc-600 focus:border-amber-500/60 focus:outline-none focus:ring-1 focus:ring-amber-500/25 max-md:text-base"
        />
      ) : draft.trim().length === 0 ? (
        <button
          type="button"
          onClick={() => setIsEditing(true)}
          className="w-full rounded-lg border border-dashed border-zinc-800 bg-[#09090b]/60 px-4 py-6 text-center text-xs text-zinc-500 transition-colors hover:border-zinc-700 hover:text-zinc-300"
        >
          Empty note — click Edit to add Markdown lyrics or notes.
        </button>
      ) : (
        <div className="min-w-0 space-y-3 text-sm leading-relaxed text-zinc-200">
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{
              h1: ({ children }) => (
                <h1 className="border-b border-zinc-800 pb-1 text-lg font-semibold text-zinc-50">
                  {children}
                </h1>
              ),
              h2: ({ children }) => (
                <h2 className="pt-1 text-base font-semibold text-zinc-100">{children}</h2>
              ),
              h3: ({ children }) => (
                <h3 className="text-sm font-semibold text-amber-300/90">{children}</h3>
              ),
              h4: ({ children }) => (
                <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  {children}
                </h4>
              ),
              p: ({ children }) => <p className="leading-relaxed text-zinc-200">{children}</p>,
              strong: ({ children }) => (
                <strong className="font-semibold text-zinc-50">{children}</strong>
              ),
              em: ({ children }) => <em className="italic text-zinc-300">{children}</em>,
              ul: ({ children }) => (
                <ul className="list-disc space-y-1 pl-5 text-zinc-200">{children}</ul>
              ),
              ol: ({ children }) => (
                <ol className="list-decimal space-y-1 pl-5 text-zinc-200">{children}</ol>
              ),
              li: ({ children }) => <li className="leading-relaxed">{children}</li>,
              blockquote: ({ children }) => (
                <blockquote className="border-l-2 border-amber-500/70 bg-amber-500/5 py-1 pl-3 text-zinc-300 italic">
                  {children}
                </blockquote>
              ),
              code: ({ className, children }) => {
                const isBlock = Boolean(className);
                return isBlock ? (
                  <code className="block font-mono text-xs text-zinc-200">{children}</code>
                ) : (
                  <code className="rounded bg-zinc-800/90 px-1.5 py-0.5 font-mono text-xs text-amber-300">
                    {children}
                  </code>
                );
              },
              pre: ({ children }) => (
                <pre className="overflow-x-auto rounded-lg border border-zinc-800 bg-[#09090b] p-3 font-mono text-xs leading-relaxed text-zinc-200">
                  {children}
                </pre>
              ),
              table: ({ children }) => (
                <div className="overflow-x-auto rounded-lg border border-zinc-800">
                  <table className="w-full border-collapse text-left text-xs">{children}</table>
                </div>
              ),
              thead: ({ children }) => (
                <thead className="bg-[#18181b] text-zinc-300">{children}</thead>
              ),
              th: ({ children }) => (
                <th className="border-b border-zinc-800 px-3 py-2 font-semibold">{children}</th>
              ),
              td: ({ children }) => (
                <td className="border-b border-zinc-800/60 px-3 py-1.5 text-zinc-300">
                  {children}
                </td>
              ),
              hr: () => <hr className="border-zinc-800" />,
              a: ({ href, children }) => (
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-amber-400 underline decoration-amber-500/40 underline-offset-2 hover:text-amber-300"
                >
                  {children}
                </a>
              ),
            }}
          >
            {draft}
          </ReactMarkdown>
        </div>
      )}
    </div>
  );
}
