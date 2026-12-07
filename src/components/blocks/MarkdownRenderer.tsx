import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

interface MarkdownRendererProps {
  content: string;
}

export function MarkdownRenderer({ content }: MarkdownRendererProps) {
  return (
    <div className="min-w-0 space-y-3 text-sm leading-relaxed text-ink-primary">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children }) => (
            <h1 className="border-b border-border-subtle pb-1 text-xl font-semibold text-ink-primary">
              {children}
            </h1>
          ),
          h2: ({ children }) => (
            <h2 className="pt-1 text-base font-semibold text-ink-primary">{children}</h2>
          ),
          h3: ({ children }) => (
            <h3 className="text-sm font-semibold text-accent">{children}</h3>
          ),
          h4: ({ children }) => (
            <h4 className="text-xs font-semibold uppercase tracking-wider text-ink-secondary">
              {children}
            </h4>
          ),
          p: ({ children }) => <p className="leading-relaxed text-ink-primary">{children}</p>,
          strong: ({ children }) => (
            <strong className="font-semibold text-ink-primary">{children}</strong>
          ),
          em: ({ children }) => <em className="italic text-ink-secondary">{children}</em>,
          ul: ({ children }) => (
            <ul className="list-disc space-y-1 pl-5 text-ink-primary">{children}</ul>
          ),
          ol: ({ children }) => (
            <ol className="list-decimal space-y-1 pl-5 text-ink-primary">{children}</ol>
          ),
          li: ({ children }) => <li className="leading-relaxed">{children}</li>,
          blockquote: ({ children }) => (
            <blockquote className="border-l-2 border-accent bg-accent-soft py-1 pl-3 italic text-ink-secondary">
              {children}
            </blockquote>
          ),
          code: ({ className, children }) => {
            const isBlock = Boolean(className);
            return isBlock ? (
              <code className="block font-mono text-xs text-ink-primary">{children}</code>
            ) : (
              <code className="rounded-md bg-surface-2 px-1.5 py-0.5 font-mono text-xs text-accent">
                {children}
              </code>
            );
          },
          pre: ({ children }) => (
            <pre className="overflow-x-auto rounded-lg border border-border-subtle bg-canvas p-3 font-mono text-xs leading-relaxed text-ink-primary">
              {children}
            </pre>
          ),
          table: ({ children }) => (
            <div className="overflow-x-auto rounded-lg border border-border-subtle">
              <table className="w-full border-collapse text-left text-xs">{children}</table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="bg-surface-2 text-ink-primary">{children}</thead>
          ),
          th: ({ children }) => (
            <th className="border-b border-border-subtle px-3 py-2 font-semibold">{children}</th>
          ),
          td: ({ children }) => (
            <td className="border-b border-border-subtle px-3 py-1.5 text-ink-secondary">
              {children}
            </td>
          ),
          hr: () => <hr className="border-border-subtle" />,
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-accent underline underline-offset-2 hover:opacity-80"
            >
              {children}
            </a>
          ),
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

export default MarkdownRenderer;
