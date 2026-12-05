import {
  formatChordSymbol,
  normalizeSemitones,
  parseChordSymbol,
  transposeParsedChord,
  type ChordNotation,
  type ParsedChord,
} from './pitch';

export interface InlineTextSegment {
  text: string;
  bold?: boolean;
  italic?: boolean;
}

export interface ChordProRun {
  /** Raw bracket chord string (already canonical when stored) or undefined for leading text */
  chord?: ParsedChord;
  /** Raw non-chord bracket text fallback (e.g. N.C.) */
  rawChordLabel?: string;
  segments: InlineTextSegment[];
  plainText: string;
}

export type ChordProLine =
  | { kind: 'blank' }
  | { kind: 'heading'; text: string }
  | { kind: 'chords-only'; chords: Array<{ chord?: ParsedChord; rawLabel?: string }> }
  | { kind: 'lyric'; runs: ChordProRun[]; hasChords: boolean };

/**
 * Zero-dependency inline emphasis parser supporting `**bold**` and `*italic*`.
 */
export function parseInlineFormatting(text: string): InlineTextSegment[] {
  if (!text) return [];

  const segments: InlineTextSegment[] = [];
  const regex = /(\*\*([^*]+?)\*\*|\*([^*]+?)\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ text: text.slice(lastIndex, match.index) });
    }
    if (match[2] !== undefined) {
      segments.push({ text: match[2], bold: true });
    } else if (match[3] !== undefined) {
      segments.push({ text: match[3], italic: true });
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex) });
  }

  return segments;
}

export function stripInlineFormatting(text: string): string {
  return text.replace(/\*\*([^*]+?)\*\*/g, '$1').replace(/\*([^*]+?)\*/g, '$1');
}

function isNoChordToken(token: string): boolean {
  return /^(?:N\.?C\.?|NC)$/i.test(token.trim());
}

/**
 * Parses ChordPro lyrics (`[Am]word`, `### Verse 1`, `[Chorus]`, `{c: ...}`, `**bold**`, `*italic*`)
 * into a pure structured render model with zero `react-markdown` or `contentEditable` dependencies.
 */
export function parseChordPro(content: string): ChordProLine[] {
  const rawLines = content.replace(/\r\n?/g, '\n').split('\n');
  const result: ChordProLine[] = [];

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();

    if (trimmed.length === 0) {
      result.push({ kind: 'blank' });
      continue;
    }

    // Markdown-style headings (`#`, `##`, `### Verse 1`)
    const mdHeading = trimmed.match(/^#{1,4}\s+(.+)$/);
    if (mdHeading) {
      result.push({ kind: 'heading', text: stripInlineFormatting(mdHeading[1].trim()) });
      continue;
    }

    // ChordPro comment / section directives (`{c: Chorus}`, `{comment: Bridge}`, `{soc: Chorus}`)
    const directive = trimmed.match(/^\{(?:c|comment|soc|start_of_chorus|sov|start_of_verse|sob|start_of_bridge)\s*:\s*([^}]+)\}$/i);
    if (directive) {
      result.push({ kind: 'heading', text: directive[1].trim() });
      continue;
    }
    if (/^\{(?:eoc|end_of_chorus|eov|end_of_verse|eob|end_of_bridge)\}$/i.test(trimmed)) {
      continue;
    }

    // Standalone bracket line like `[Verse 1]` or `[Chorus x2]` (non-chord heading)
    const standaloneBracket = trimmed.match(/^\[([^\]]+)\]$/);
    if (standaloneBracket) {
      const inner = standaloneBracket[1].trim();
      const parsedAsChord = parseChordSymbol(inner, 'intl');
      if (!parsedAsChord && !isNoChordToken(inner)) {
        result.push({ kind: 'heading', text: inner });
        continue;
      }
    }

    // Parse inline `[Chord]` runs on this line
    const bracketRegex = /\[([^\]]+)\]/g;
    const runs: ChordProRun[] = [];
    let lastIndex = 0;
    let hasAnyChord = false;
    let currentChord: ParsedChord | undefined;
    let currentRawLabel: string | undefined;
    let match: RegExpExecArray | null;

    while ((match = bracketRegex.exec(rawLine)) !== null) {
      const textBefore = rawLine.slice(lastIndex, match.index);
      if (textBefore.length > 0 || currentChord || currentRawLabel) {
        runs.push({
          chord: currentChord,
          rawChordLabel: currentRawLabel,
          segments: parseInlineFormatting(textBefore),
          plainText: stripInlineFormatting(textBefore),
        });
      }

      const token = match[1].trim();
      const parsed = parseChordSymbol(token, 'intl');
      if (parsed) {
        currentChord = parsed;
        currentRawLabel = undefined;
        hasAnyChord = true;
      } else if (isNoChordToken(token)) {
        currentChord = undefined;
        currentRawLabel = 'N.C.';
        hasAnyChord = true;
      } else {
        // Non-chord bracket inline (keep literal in lyric text)
        currentChord = undefined;
        currentRawLabel = undefined;
        const literal = match[0];
        const prev = runs[runs.length - 1];
        if (prev && !prev.chord && !prev.rawChordLabel) {
          prev.plainText += literal;
          prev.segments = parseInlineFormatting(prev.plainText);
        } else {
          runs.push({
            segments: parseInlineFormatting(literal),
            plainText: literal,
          });
        }
      }

      lastIndex = match.index + match[0].length;
    }

    const trailing = rawLine.slice(lastIndex);
    if (trailing.length > 0 || currentChord || currentRawLabel) {
      runs.push({
        chord: currentChord,
        rawChordLabel: currentRawLabel,
        segments: parseInlineFormatting(trailing),
        plainText: stripInlineFormatting(trailing),
      });
    }

    // Detect pure chord-only line (all runs have chords and only whitespace text)
    if (
      hasAnyChord &&
      runs.every((r) => r.plainText.trim().length === 0) &&
      runs.some((r) => Boolean(r.chord || r.rawChordLabel))
    ) {
      result.push({
        kind: 'chords-only',
        chords: runs
          .filter((r) => Boolean(r.chord || r.rawChordLabel))
          .map((r) => ({ chord: r.chord, rawLabel: r.rawChordLabel })),
      });
      continue;
    }

    result.push({
      kind: 'lyric',
      runs,
      hasChords: hasAnyChord,
    });
  }

  return result;
}

/**
 * Transposes every valid `[Chord]` inside ChordPro text, always returning canonical
 * Anglo-American pitch spelling (`B` / `Bb`). Section headings like `[Verse 1]` and
 * `**bold**` / `*italic*` markers are preserved verbatim.
 */
export function transposeChordPro(
  content: string,
  semitones: number,
  preferFlats?: boolean,
): string {
  const shift = normalizeSemitones(semitones);
  if (shift === 0) return content;

  return content.replace(/\[([^\]]+)\]/g, (fullMatch, inner: string) => {
    const trimmed = inner.trim();
    if (!trimmed || isNoChordToken(trimmed)) return fullMatch;
    const parsed = parseChordSymbol(trimmed, 'intl');
    if (!parsed) return fullMatch;
    const transposed = transposeParsedChord(parsed, shift, preferFlats);
    return `[${formatChordSymbol(transposed.root, transposed.suffix, transposed.bass, 'intl')}]`;
  });
}

const CHORD_LINE_FILLER = /^(?:\||\|\||:|%|\(x\d+\)|x\d+|×\d+|\/|-+|N\.?C\.?|NC)$/i;

/**
 * Detects whether a plain-text line is a chord-only line placed above lyrics
 * (e.g. `Am       F      C        G` or `Dm7  |  Bbmaj7  |  Gm7  |  A7`).
 * Guards strictly against false positives on ordinary English lyrics like `"A"` or `"Am I ready"`.
 */
export function isTwoLineChordRow(line: string, notation: ChordNotation = 'intl'): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('#') || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    return false;
  }
  // If line already contains ChordPro inline brackets, do not treat as 2-line chord row
  if (/\[[^\]]+\]/.test(trimmed)) return false;

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return false;

  let chordCount = 0;
  let nonFillerCount = 0;
  let hasExplicitMusicalMarker = false;

  for (const token of tokens) {
    if (CHORD_LINE_FILLER.test(token)) continue;
    nonFillerCount += 1;
    const parsed = parseChordSymbol(token, notation);
    if (parsed) {
      chordCount += 1;
      if (
        parsed.suffix.length > 0 ||
        parsed.bass !== undefined ||
        token.includes('#') ||
        token.includes('b') ||
        token.includes('♯') ||
        token.includes('♭')
      ) {
        hasExplicitMusicalMarker = true;
      }
    }
  }

  if (chordCount === 0 || nonFillerCount === 0) return false;

  // Every non-filler token must be a valid chord when <= 3 tokens, or >= 80% for longer rows
  const ratio = chordCount / nonFillerCount;
  if (nonFillerCount <= 3 && ratio < 1) return false;
  if (ratio < 0.8) return false;

  // Single-token line guard: `"A"` alone could be an article, `"B"` or `"Am"` alone with no
  // leading indentation could be ambiguous — require either >= 2 chords, an explicit musical
  // suffix/accidental/slash (other than bare `"A"`/`"Am"`), or leading/multi-space alignment.
  if (chordCount === 1 && nonFillerCount === 1) {
    const single = tokens[0];
    const hasLeadingSpaces = /^\s+/.test(line);
    if ((single === 'A' || single === 'Am') && !hasLeadingSpaces) {
      return false;
    }
    return hasExplicitMusicalMarker || hasLeadingSpaces || /^[C-GH]$/.test(single);
  }

  return true;
}

interface PositionedChord {
  col: number;
  canonicalSymbol: string;
}

function extractPositionedChords(
  chordLine: string,
  notation: ChordNotation,
): PositionedChord[] {
  const results: PositionedChord[] = [];
  const tokenRegex = /\S+/g;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(chordLine)) !== null) {
    const rawToken = match[0];
    if (isNoChordToken(rawToken)) {
      results.push({ col: match.index, canonicalSymbol: 'N.C.' });
      continue;
    }
    const parsed = parseChordSymbol(rawToken, notation);
    if (parsed) {
      results.push({
        col: match.index,
        canonicalSymbol: formatChordSymbol(parsed.root, parsed.suffix, parsed.bass, 'intl'),
      });
    }
  }

  return results;
}

function mergeChordRowIntoLyricRow(
  chordLine: string,
  lyricLine: string,
  notation: ChordNotation,
): string {
  const chords = extractPositionedChords(chordLine, notation);
  if (chords.length === 0) return lyricLine;

  let out = lyricLine;
  // Insert from right to left so earlier column offsets remain exact
  for (let i = chords.length - 1; i >= 0; i -= 1) {
    const { col, canonicalSymbol } = chords[i];
    const bracket = `[${canonicalSymbol}]`;
    if (col >= out.length) {
      const pad = col > out.length ? ' '.repeat(col - out.length) : out.length > 0 && !out.endsWith(' ') ? ' ' : '';
      out = `${out}${pad}${bracket}`;
    } else {
      out = `${out.slice(0, col)}${bracket}${out.slice(col)}`;
    }
  }
  return out;
}

/**
 * Smart 2-line paste converter: detects chords-above-lyrics plain text and merges
 * chord rows into inline `[Am]word` ChordPro in canonical Anglo-American spelling (`B`/`Bb`).
 */
export function convertTwoLinePasteToChordPro(
  pastedText: string,
  notation: ChordNotation = 'intl',
): { converted: string; didConvert: boolean } {
  const normalized = pastedText.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length < 2) {
    return { converted: normalized, didConvert: false };
  }

  const out: string[] = [];
  let didConvert = false;

  for (let i = 0; i < lines.length; i += 1) {
    const current = lines[i];
    const next = i + 1 < lines.length ? lines[i + 1] : undefined;

    if (
      next !== undefined &&
      isTwoLineChordRow(current, notation) &&
      next.trim().length > 0 &&
      !isTwoLineChordRow(next, notation) &&
      !next.trim().startsWith('#') &&
      !(next.trim().startsWith('[') && next.trim().endsWith(']'))
    ) {
      out.push(mergeChordRowIntoLyricRow(current, next, notation));
      didConvert = true;
      i += 1; // consume paired lyric line
      continue;
    }

    // If a standalone chord-only line appeared inside a 2-line chart (e.g. Intro chords),
    // convert its chords into `[Chord]` tokens once we know this paste has 2-line chords,
    // or if it's clearly a multi-chord row.
    if (isTwoLineChordRow(current, notation)) {
      const chords = extractPositionedChords(current, notation);
      if (chords.length >= 2) {
        out.push(chords.map((c) => `[${c.canonicalSymbol}]`).join('  '));
        didConvert = true;
        continue;
      }
    }

    out.push(current);
  }

  return {
    converted: didConvert ? out.join('\n') : normalized,
    didConvert,
  };
}

export interface RenderChordProPlainTextOptions {
  semitones?: number;
  notation?: ChordNotation;
  preferFlats?: boolean;
  showChords?: boolean;
}

/**
 * Renders ChordPro text into crisp 2-line chords-above-lyrics plain text for sharing/copying,
 * honoring active Transpose/Capo shift and International (`B/Bb`) vs European (`H/B`) notation.
 */
export function renderChordProToTwoLinePlainText(
  content: string,
  options: RenderChordProPlainTextOptions = {},
): string {
  const semitones = options.semitones ?? 0;
  const notation = options.notation ?? 'intl';
  const preferFlats = options.preferFlats;
  const showChords = options.showChords ?? true;

  const parsedLines = parseChordPro(content);
  const outLines: string[] = [];

  const formatRunChord = (chord?: ParsedChord, rawLabel?: string): string => {
    if (chord) {
      const shifted = transposeParsedChord(chord, semitones, preferFlats);
      return formatChordSymbol(shifted.root, shifted.suffix, shifted.bass, notation);
    }
    return rawLabel ?? '';
  };

  for (const line of parsedLines) {
    if (line.kind === 'blank') {
      outLines.push('');
      continue;
    }

    if (line.kind === 'heading') {
      outLines.push(`[${line.text}]`);
      continue;
    }

    if (line.kind === 'chords-only') {
      if (!showChords) continue;
      const tokens = line.chords
        .map((c) => formatRunChord(c.chord, c.rawLabel))
        .filter(Boolean);
      if (tokens.length > 0) {
        outLines.push(tokens.join('  '));
      }
      continue;
    }

    // Lyric line
    if (!showChords || !line.hasChords) {
      const plain = line.runs.map((r) => r.plainText).join('');
      outLines.push(plain);
      continue;
    }

    let chordRow = '';
    let lyricRow = '';

    for (const run of line.runs) {
      const label = formatRunChord(run.chord, run.rawChordLabel);
      if (label) {
        // Ensure at least 1 space between adjacent chord labels
        const targetCol = Math.max(
          lyricRow.length,
          chordRow.length > 0 ? chordRow.length + 1 : 0,
        );
        if (targetCol > chordRow.length) {
          chordRow += ' '.repeat(targetCol - chordRow.length);
        }
        if (targetCol > lyricRow.length) {
          lyricRow += ' '.repeat(targetCol - lyricRow.length);
        }
        chordRow += label;
      }
      lyricRow += run.plainText;
    }

    outLines.push(chordRow.trimEnd());
    outLines.push(lyricRow.trimEnd());
  }

  return outLines.join('\n').trim();
}
