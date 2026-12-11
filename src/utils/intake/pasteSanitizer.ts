import type { ChordItem, ChordSection, SongMetadata } from '../../db/schema';
import {
  formatChordSymbol,
  type ChordNotation,
} from '../../music/pitch';
import {
  convertTwoLinePasteToChordPro,
  isTwoLineChordRow,
} from '../../music/chordPro';
import {
  countContiguousTabStaffLines,
  detectTabTuningAndInstrument,
  parseChordProDirectives,
  parseChordTokenNormalized,
} from '../../music/intakeInference';
import { parseYouTubeUrl } from '../youtube';
import { parseMetadataHeaderLines } from './headerMetadata';

export type SanitizedPasteRoute =
  | {
      kind: 'youtube';
      url: string;
      startSeconds: number;
      peeledMetadata: Partial<SongMetadata>;
    }
  | {
      kind: 'tab';
      content: string;
      peeledMetadata: Partial<SongMetadata>;
    }
  | {
      kind: 'chords';
      sections: ChordSection[];
      peeledMetadata: Partial<SongMetadata>;
    }
  | {
      kind: 'lyrics';
      content: string;
      peeledMetadata: Partial<SongMetadata>;
    }
  | {
      kind: 'notes';
      content: string;
      peeledMetadata: Partial<SongMetadata>;
    };

// Known copy-paste UI boilerplate lines from Ultimate Guitar, Písničky-Akordy, and Songsterr
const SITE_CLUTTER_LINE_PATTERNS: readonly RegExp[] = [
  // Ultimate Guitar
  /^difficulty\s*:\s*(?:absolute\s+)?(?:beginner|intermediate|advanced|novice)\b/i,
  /^author\s*[:\s]+.+\[(?:pro|a|c)\]\s*[\d,.]*\.?$/i,
  /^author\s*:\s*\S+/i,
  /^last\s+edit\s+on\s+/i,
  /^\d[\d,.\s]*views,\s*added\s+to\s+favorites/i,
  /^(?:listen\s+to\s+backing\s+track|tonebridge|download\s+pdf|create\s+and\s+get\s+\+\d+\s+iq)$/i,
  /^there\s+is\s+no\s+strumming\s+pattern\s+for\s+this\s+song\s+yet\.?$/i,
  /^(?:autoscroll|simplify|transpose|font\s+-?\d\s+\+?\d|report\s+bad\s+tab|was\s+this\s+info\s+helpful\??|pro|official|strumming)$/i,
  /^(?:show\s+all\s+chords|hide\s+chords|edit\s+tab|add\s+to\s+playlist|add\s+to\s+favou?rites|favorite)$/i,
  /^ultimate-guitar\.com$/i,
  // Písničky-Akordy / Czech songbooks
  /^(?:https?:\/\/)?(?:www\.)?pisnicky-akordy\.cz\b/i,
  /^p[ií]sni[cč]ky-akordy(?:\.cz)?$/i,
  /^(?:transpozice|transponovat|velikost\s+p[ií]sma|automatick[eé]\s+posouv[aá]n[ií]|rychlost\s+posouv[aá]n[ií]|tisknout|nahl[aá]sit\s+chybu|p[rř]idat\s+do\s+zp[eě]vn[ií]ku|zobrazit\s+akordy|skr[yý]t\s+akordy)\b.*$/i,
  /^(?:hodnocen[ií]|zobrazeno|autor\s+textu|hudba)\s*:/i,
  /^[úu]vod\s*[»>›]/i,
  // Songsterr
  /^(?:songsterr|upgrade\s+to\s+songsterr(?:\s+plus)?|synthesizer|submit\s+new\s+revision|report\s+a\s+problem|get\s+plus|revisions|tempo\s+100%)$/i,
];

const CZECH_DIACRITICS_REGEX = /[ěščřžýáíéůúťďňĚŠČŘŽÝÁÍÉŮÚŤĎŇ]/;

const SECTION_HEADING_REGEX =
  /^(?:\[([^\]]+)\]|#{1,4}\s+(.+)|((?:intro|verse|pre-?chorus|chorus|bridge|solo|outro|interlude|refr[eé]n|sloka|mezihra|dohra|coda)(?:\s*\d+)?(?:\s*[x×]\d+)?)\s*:?)$/i;

const CHORD_LINE_FILLER_REGEX = /^(?:\||\|\||:|%|\(x\d+\)|x\d+|×\d+|\/|-+|N\.?C\.?|NC)$/i;

function isSiteClutterLine(trimmed: string): boolean {
  if (!trimmed) return false;
  return SITE_CLUTTER_LINE_PATTERNS.some((re) => re.test(trimmed));
}

function stripUltimateGuitarBbCode(raw: string): string {
  return raw
    .replace(/\[\/?tab\]/gi, '')
    .replace(/\[ch\]([^[]+?)\[\/ch\]/gi, '$1');
}

function stripSiteClutter(raw: string): { text: string; sawCzechSource: boolean } {
  const normalized = stripUltimateGuitarBbCode(
    raw
      .replace(/\r\n?/g, '\n')
      .replace(/\u00a0/g, ' ')
      .replace(/[\u200b-\u200d\ufeff]/g, ''),
  );

  const sawCzechSource =
    /p[ií]sni[cč]ky-akordy|transpozice|kapodastr|lad[eě]n[ií]|refr[eé]n|sloka/i.test(normalized) ||
    CZECH_DIACRITICS_REGEX.test(normalized);

  const rawLines = normalized.split('\n');
  const filtered: string[] = [];

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    const trimmed = line.trim();

    if (isSiteClutterLine(trimmed)) continue;

    // Strip Ultimate Guitar "Chords" header followed by raw diagram fingerings like "x02210"
    if (/^chords$/i.test(trimmed)) {
      const nextLine = rawLines[i + 1]?.trim() ?? '';
      if (/^(?:[A-GH][#b]?\w*\s+){1,6}[xX0-9]{6}$/.test(nextLine) || /^[xX0-9]{6}$/.test(nextLine)) {
        continue;
      }
    }
    if (/^[xX0-9]{6}$/.test(trimmed) && !trimmed.includes('-')) {
      continue;
    }

    filtered.push(line);
  }

  // Collapse >= 3 consecutive blank lines down to 1 blank line without altering indentation
  const collapsed: string[] = [];
  let blankRun = 0;
  for (const line of filtered) {
    if (line.trim() === '') {
      blankRun += 1;
      if (blankRun <= 1) collapsed.push('');
    } else {
      blankRun = 0;
      collapsed.push(line);
    }
  }

  while (collapsed.length > 0 && collapsed[0].trim() === '') collapsed.shift();
  while (collapsed.length > 0 && collapsed[collapsed.length - 1].trim() === '') collapsed.pop();

  return { text: collapsed.join('\n'), sawCzechSource };
}

function detectEffectiveNotation(
  text: string,
  userNotation: ChordNotation,
  sawCzechSource: boolean,
): ChordNotation {
  if (userNotation === 'euro') return 'euro';
  if (sawCzechSource) return 'euro';
  // Explicit European H chords (e.g. [Hm], [H7], Hmi, or chord line containing H / Hm / H7)
  if (/\[H(?:m|mi|maj7|dim|sus[24]?|7|9|add9)?(?:\/[A-GH][#b]?)?\]/.test(text)) {
    return 'euro';
  }
  const lines = text.split('\n');
  for (const line of lines) {
    if (/\b(?:Hmi|Hm7|Hm|H7|Hdim|Hsus4|Hmaj7)\b/.test(line) && isTwoLineChordRow(line, 'euro')) {
      return 'euro';
    }
  }
  return 'intl';
}

/**
 * Normalizes Czech `mi` minor suffix and European `H`/`B` chords inside ChordPro brackets
 * and chord-only lines into canonical Anglo-American spelling (`B`/`Bb`).
 */
function normalizeInlineBracketChords(text: string, notation: ChordNotation): string {
  return text.replace(/\[([^\]]+)\]/g, (full, inner: string) => {
    const trimmed = inner.trim();
    if (!trimmed) return full;
    const parsed = parseChordTokenNormalized(trimmed, notation);
    if (!parsed) return full;
    return `[${formatChordSymbol(parsed.root, parsed.suffix, parsed.bass, 'intl')}]`;
  });
}

function normalizeCzechMinorOnChordLines(text: string, notation: ChordNotation): string {
  const lines = text.split('\n');
  return lines
    .map((line) => {
      const candidate = line.replace(/\b([A-GH][#b♯♭]?)mi(?=$|\d|\/|\s)/g, '$1m');
      if (candidate !== line && isTwoLineChordRow(candidate, notation)) {
        return candidate;
      }
      return line;
    })
    .join('\n');
}

function parsePureChordChartSections(
  text: string,
  notation: ChordNotation,
): ChordSection[] | null {
  const lines = text.split('\n');
  const sections: ChordSection[] = [];
  let currentSection: ChordSection | null = null;
  let totalChords = 0;

  const ensureSection = (label = 'Progression'): ChordSection => {
    if (!currentSection) {
      currentSection = { id: crypto.randomUUID(), label, items: [] };
      sections.push(currentSection);
    }
    return currentSection;
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    // If line has inline `[Chord]` mixed with lyrics, not a pure chord sheet
    if (/\[[^\]]+\].+\S/.test(trimmed) && !/^\[[^\]]+\]$/.test(trimmed)) {
      return null;
    }

    const headingMatch = trimmed.match(SECTION_HEADING_REGEX);
    if (headingMatch) {
      const label = (headingMatch[1] ?? headingMatch[2] ?? headingMatch[3] ?? '').trim();
      if (label && !parseChordTokenNormalized(label, notation)) {
        currentSection = { id: crypto.randomUUID(), label, items: [] };
        sections.push(currentSection);
        continue;
      }
    }

    // Inline section prefix such as "Intro: Am | F | C | G" or "Chorus: G D Em C"
    let chordBody = trimmed;
    const inlineSectionMatch = trimmed.match(/^([A-Za-zÀ-ž0-9 -]{2,24}):\s+(.+)$/);
    if (inlineSectionMatch) {
      const candidateLabel = inlineSectionMatch[1].trim();
      if (!parseChordTokenNormalized(candidateLabel, notation)) {
        currentSection = { id: crypto.randomUUID(), label: candidateLabel, items: [] };
        sections.push(currentSection);
        chordBody = inlineSectionMatch[2].trim();
      }
    }

    // Parse every token on this line as chord or chord-chart punctuation
    const tokens = chordBody
      .replace(/\[([^\]]+)\]/g, '$1')
      .split(/\s+/)
      .filter(Boolean);
    if (tokens.length === 0) continue;

    const lineItems: ChordItem[] = [];
    let lineChords = 0;

    for (const tok of tokens) {
      if (tok === '|' || tok === '||') {
        lineItems.push({ kind: 'bar', id: crypto.randomUUID() });
        continue;
      }
      if (tok === '%') {
        lineItems.push({ kind: 'repeat', id: crypto.randomUUID() });
        continue;
      }
      if (/^(?:N\.?C\.?|NC)$/i.test(tok)) {
        lineItems.push({ kind: 'nc', id: crypto.randomUUID() });
        continue;
      }
      if (CHORD_LINE_FILLER_REGEX.test(tok)) {
        continue;
      }

      const parsed = parseChordTokenNormalized(tok, notation);
      if (!parsed) {
        return null; // Non-chord lyric/prose word present
      }
      lineChords += 1;
      lineItems.push({
        kind: 'chord',
        id: crypto.randomUUID(),
        root: parsed.root,
        suffix: parsed.suffix,
        ...(parsed.bass ? { bass: parsed.bass } : {}),
      });
    }

    if (lineChords === 0) return null;
    totalChords += lineChords;
    const sec = ensureSection();
    if (sec.items.length > 0) {
      sec.items.push({ kind: 'break', id: crypto.randomUUID() });
    }
    sec.items.push(...lineItems);
  }

  const nonEmpty = sections.filter((s) => s.items.length > 0);
  if (totalChords < 2 || nonEmpty.length === 0) return null;
  return nonEmpty;
}

function looksLikeLyricStanzas(text: string): boolean {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return false;

  // Explicit section headings like [Verse 1], [Chorus], [Refrén]
  if (lines.some((l) => /^\[(?:verse|chorus|pre-?chorus|bridge|intro|outro|refr[eé]n|sloka)/i.test(l))) {
    return true;
  }

  // Markdown lists/headings/URLs lean toward Notes
  if (lines.some((l) => /^(?:[-*+]\s+|\d+\.\s+|>\s+|#{1,4}\s+|https?:\/\/)/i.test(l))) {
    return false;
  }

  // Multi-line stanza heuristic: >= 4 short-to-medium lyric lines
  if (lines.length >= 4) {
    const avgLen = lines.reduce((sum, l) => sum + l.length, 0) / lines.length;
    if (avgLen <= 72) return true;
  }

  return false;
}

/**
 * Pure Site-Aware Paste Sanitizer for SongPage workspace paste:
 * - Strips Ultimate Guitar, Písničky-Akordy, and Songsterr boilerplate.
 * - Normalizes Czech `H`/`B` + `mi` chords into canonical Anglo-American `B`/`Bb`.
 * - Peels leading `Tuning`/`Capo`/`Key`/`BPM`/`Time` header lines + ChordPro directives.
 * - Routes deterministically to YouTube, ASCII Tab (`>= 4` staff lines), Chords, Lyrics
 *   (converting 2-line chords-above-lyrics to canonical ChordPro), or Notes.
 */
export function sanitizeAndClassifyWorkspacePaste(
  rawText: string,
  userNotation: ChordNotation = 'intl',
): SanitizedPasteRoute | null {
  const trimmedInitial = rawText.trim();
  if (!trimmedInitial) return null;

  // 1. Direct single-line YouTube URL fast path
  if (!trimmedInitial.includes('\n')) {
    const yt = parseYouTubeUrl(trimmedInitial);
    if (yt) {
      return {
        kind: 'youtube',
        url: trimmedInitial,
        startSeconds: yt.startSeconds,
        peeledMetadata: {},
      };
    }
  }

  // 2. Strip site boilerplate clutter
  const { text: uncluttered, sawCzechSource } = stripSiteClutter(rawText);
  if (!uncluttered.trim()) return null;

  const effectiveNotation = detectEffectiveNotation(uncluttered, userNotation, sawCzechSource);

  // 3. Parse ChordPro directives (`{key:}`, `{tempo:}`, `{capo:}`, etc.)
  const directiveRes = parseChordProDirectives(uncluttered, effectiveNotation);
  const peeledMetadata: Partial<SongMetadata> = { ...directiveRes.metadata };

  // 4. Peel leading plain-text metadata header lines (`Tuning:`, `Capo:`, `Key:`, `BPM:`, `Time:`)
  const bodyLines = directiveRes.cleanedBody.split('\n');
  const headerRes = parseMetadataHeaderLines(bodyLines, effectiveNotation, {
    maxScanLines: 10,
    stopOnNonHeader: true,
  });

  for (const [k, v] of Object.entries(headerRes.metadata) as Array<
    [keyof SongMetadata, SongMetadata[keyof SongMetadata]]
  >) {
    if (v !== undefined && peeledMetadata[k] === undefined) {
      (peeledMetadata as Record<string, unknown>)[k] = v;
    }
  }

  const remainingLines = bodyLines.filter((_, idx) => !headerRes.peeledLineIndices.has(idx));
  while (remainingLines.length > 0 && remainingLines[0].trim() === '') {
    remainingLines.shift();
  }
  const body = remainingLines.join('\n').trimEnd();
  if (!body.trim()) return null;

  // 5. Route 2: ASCII Tab (`>= 4` contiguous staff lines)
  if (countContiguousTabStaffLines(body) >= 4) {
    const tabMeta = detectTabTuningAndInstrument(body);
    if (tabMeta) {
      if (!peeledMetadata.tuning) peeledMetadata.tuning = tabMeta.tuning;
      if (!peeledMetadata.instrument) peeledMetadata.instrument = tabMeta.instrument;
    }
    return {
      kind: 'tab',
      content: body,
      peeledMetadata,
    };
  }

  const normalizedCzechBody = normalizeCzechMinorOnChordLines(body, effectiveNotation);

  // 6. Route 3: Pure Chord Chart (structured ChordsBlock)
  const chordSections = parsePureChordChartSections(normalizedCzechBody, effectiveNotation);
  if (chordSections) {
    return {
      kind: 'chords',
      sections: chordSections,
      peeledMetadata,
    };
  }

  // 7. Route 4: Lyrics / ChordPro (2-line chords-above-lyrics -> canonical inline ChordPro)
  const twoLineRes = convertTwoLinePasteToChordPro(normalizedCzechBody, effectiveNotation);
  if (twoLineRes.didConvert) {
    return {
      kind: 'lyrics',
      content: twoLineRes.converted,
      peeledMetadata,
    };
  }

  const bracketNormalized = normalizeInlineBracketChords(normalizedCzechBody, effectiveNotation);
  const hasInlineChordPro = /\[[A-G][#b]?[^\]]*\]/.test(bracketNormalized);
  if (hasInlineChordPro || directiveRes.foundAny || looksLikeLyricStanzas(bracketNormalized)) {
    return {
      kind: 'lyrics',
      content: bracketNormalized,
      peeledMetadata,
    };
  }

  // 8. Route 5: General Notes
  return {
    kind: 'notes',
    content: body.trim(),
    peeledMetadata,
  };
}
