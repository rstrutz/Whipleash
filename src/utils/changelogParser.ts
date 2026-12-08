import changelogRaw from '../../CHANGELOG.md?raw';

export interface ChangelogRelease {
  version: string;
  date?: string;
  summary?: string;
  bullets: string[];
}

export interface InlineMarkdownSegment {
  kind: 'text' | 'bold' | 'italic' | 'code';
  text: string;
  children?: InlineMarkdownSegment[];
}

const RELEASE_HEADING_RE =
  /^\[?v?([^\]\s(]+)\]?(?:\s*(?:[-\u2013\u2014]\s*|\()\s*(\d{4}-\d{2}-\d{2})\)?)?/i;

const HEADING_ONLY_BULLET_RE = /^(?:\*\*[^*]+:\*\*|[^:]+:)$/;

function parseReleaseHeading(rawHeading: string): { version: string; date?: string } | null {
  const trimmed = rawHeading.trim();
  if (!trimmed) return null;

  const match = trimmed.match(RELEASE_HEADING_RE);
  if (!match) return null;

  const version = match[1].trim();
  if (!version) return null;

  const date = match[2]?.trim() || undefined;
  return { version, date };
}

function appendSentence(base: string, addition: string): string {
  const cleanBase = base.trimEnd();
  const cleanAddition = addition.trim();
  if (!cleanBase) return cleanAddition;
  if (!cleanAddition) return cleanBase;
  if (/[.!?:]$/.test(cleanBase) || cleanBase.endsWith(':**')) {
    return `${cleanBase} ${cleanAddition}`;
  }
  return `${cleanBase}; ${cleanAddition}`;
}

/**
 * Pure-TS, zero-dependency parser for Keep-a-Changelog style markdown.
 * Ignores top `# Changelog` title/preamble and `###` category subheadings,
 * folds indented sub-bullets under their parent bullet, and skips empty releases.
 */
export function parseChangelog(markdown: string): ChangelogRelease[] {
  if (typeof markdown !== 'string' || !markdown.trim()) return [];

  const lines = markdown.split(/\r?\n/);
  const releases: ChangelogRelease[] = [];

  let current: ChangelogRelease | null = null;
  let sawSubheading = false;
  let foldingIntoParent = false;

  const finalizeCurrent = () => {
    if (!current) return;
    if (current.bullets.length > 0 || current.summary) {
      releases.push(current);
    }
    current = null;
    sawSubheading = false;
    foldingIntoParent = false;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    if (/^##\s+/.test(trimmed)) {
      finalizeCurrent();
      const parsed = parseReleaseHeading(trimmed.slice(3));
      if (parsed) {
        current = {
          version: parsed.version,
          ...(parsed.date ? { date: parsed.date } : {}),
          bullets: [],
        };
      }
      continue;
    }

    if (!current) continue;

    if (!trimmed) {
      foldingIntoParent = false;
      continue;
    }

    if (/^#{3,6}\s+/.test(trimmed)) {
      sawSubheading = true;
      foldingIntoParent = false;
      continue;
    }

    const bulletMatch = rawLine.match(/^(\s*)[-*]\s+(.+)$/);
    if (bulletMatch) {
      const indent = bulletMatch[1].length;
      const content = bulletMatch[2].trim();
      if (!content) continue;

      if (indent > 0 && current.bullets.length > 0) {
        const lastIdx = current.bullets.length - 1;
        current.bullets[lastIdx] = appendSentence(current.bullets[lastIdx], content);
        foldingIntoParent = true;
      } else {
        current.bullets.push(content);
        foldingIntoParent = HEADING_ONLY_BULLET_RE.test(content);
      }
      continue;
    }

    if (foldingIntoParent && current.bullets.length > 0) {
      const lastIdx = current.bullets.length - 1;
      current.bullets[lastIdx] = appendSentence(current.bullets[lastIdx], trimmed);
      continue;
    }

    if (current.bullets.length === 0 && !sawSubheading) {
      current.summary = current.summary ? `${current.summary} ${trimmed}` : trimmed;
    }
  }

  finalizeCurrent();
  return releases;
}

/**
 * Parses inline `` `code` `` and `*italic*` tokens (used both standalone and inside `**bold**`).
 */
function parseCodeAndItalic(text: string): InlineMarkdownSegment[] {
  const segments: InlineMarkdownSegment[] = [];
  const tokenRe = /`([^`]+)`|\*([^*\n]+)\*/g;
  let lastIndex = 0;

  for (const match of text.matchAll(tokenRe)) {
    const index = match.index ?? 0;
    if (index > lastIndex) {
      segments.push({ kind: 'text', text: text.slice(lastIndex, index) });
    }
    if (match[1] !== undefined) {
      segments.push({ kind: 'code', text: match[1] });
    } else if (match[2] !== undefined) {
      segments.push({ kind: 'italic', text: match[2] });
    }
    lastIndex = index + match[0].length;
  }

  if (lastIndex < text.length) {
    segments.push({ kind: 'text', text: text.slice(lastIndex) });
  }

  return segments;
}

/**
 * Parses inline markdown (`**bold**`, `*italic*`, and `` `code` ``) into structured
 * React-safe tokens so callers never need `dangerouslySetInnerHTML` or `react-markdown`.
 */
export function parseInlineMarkdown(text: string): InlineMarkdownSegment[] {
  if (!text) return [];

  const segments: InlineMarkdownSegment[] = [];
  const boldRe = /\*\*([^*\n]+(?:\*(?!\*)[^*\n]*)*)\*\*/g;
  let lastIndex = 0;

  for (const match of text.matchAll(boldRe)) {
    const index = match.index ?? 0;
    if (index > lastIndex) {
      segments.push(...parseCodeAndItalic(text.slice(lastIndex, index)));
    }
    const inner = match[1];
    const children = parseCodeAndItalic(inner);
    const hasNested = children.some((child) => child.kind !== 'text');
    segments.push(
      hasNested
        ? { kind: 'bold', text: inner, children }
        : { kind: 'bold', text: inner },
    );
    lastIndex = index + match[0].length;
  }

  if (lastIndex < text.length) {
    segments.push(...parseCodeAndItalic(text.slice(lastIndex)));
  }

  return segments;
}

let cachedReleases: ChangelogRelease[] | null = null;

export function getAppChangelogReleases(): ChangelogRelease[] {
  if (!cachedReleases) {
    cachedReleases = parseChangelog(changelogRaw);
  }
  return cachedReleases;
}
