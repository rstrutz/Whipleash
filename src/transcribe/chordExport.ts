import type { ChordItem, ChordSection } from '../db/schema';
import { formatChordSymbol, parseChordSymbol, type ParsedChord } from '../music/pitch';
import type { DraftTabDocument } from './draftDocument';

export type BarChordCell =
  | { kind: 'chords'; chords: ParsedChord[] }
  | { kind: 'repeat' };

export const DEFAULT_CHORD_BARS_PER_ROW = 4;

/**
 * Extracts canonical Anglo-American (`'B'`/`'Bb'`) chord cells per bar across a draft,
 * grouped into clean musical phrases (default 4 bars per row).
 * Returns an empty array for Drums or when zero valid chords exist.
 */
export function extractBarChordRows(
  draft: Pick<DraftTabDocument, 'instrument' | 'bars'>,
  barsPerRow: number = DEFAULT_CHORD_BARS_PER_ROW,
): BarChordCell[][] {
  if (draft.instrument === 'drums' || draft.bars.length === 0) {
    return [];
  }

  const parsedPerBar: Array<ParsedChord[]> = draft.bars.map((bar) => {
    if (!bar.chords || bar.chords.length === 0) return [];
    const sorted = [...bar.chords].sort((a, b) => a.step - b.step);
    const parsed: ParsedChord[] = [];
    for (const mark of sorted) {
      const sym = parseChordSymbol(mark.label, 'intl');
      if (!sym) continue;
      // Collapse consecutive identical chords within the exact same bar
      const prev = parsed[parsed.length - 1];
      if (
        prev &&
        prev.root === sym.root &&
        prev.suffix === sym.suffix &&
        prev.bass === sym.bass
      ) {
        continue;
      }
      parsed.push(sym);
    }
    return parsed;
  });

  const firstChordBar = parsedPerBar.findIndex((list) => list.length > 0);
  if (firstChordBar === -1) {
    return [];
  }

  // Stop at the last bar that has either a chord mark or musical notes
  let lastActiveBar = firstChordBar;
  for (let i = firstChordBar; i < draft.bars.length; i += 1) {
    if (parsedPerBar[i].length > 0 || draft.bars[i].events.length > 0) {
      lastActiveBar = i;
    }
  }

  const cells: BarChordCell[] = [];
  for (let i = firstChordBar; i <= lastActiveBar; i += 1) {
    const barChords = parsedPerBar[i];
    if (barChords.length > 0) {
      cells.push({ kind: 'chords', chords: barChords });
    } else {
      cells.push({ kind: 'repeat' });
    }
  }

  const safeRowSize = Math.max(1, Math.min(8, Math.trunc(barsPerRow)));
  const rows: BarChordCell[][] = [];
  for (let i = 0; i < cells.length; i += safeRowSize) {
    rows.push(cells.slice(i, i + safeRowSize));
  }
  return rows;
}

/**
 * Returns `true` strictly for harmonic (non-Drums) tracks with at least one valid detected chord.
 */
export function hasDetectedChords(
  draft: Pick<DraftTabDocument, 'instrument' | 'bars'>,
): boolean {
  return extractBarChordRows(draft).length > 0;
}

/**
 * Formats detected chords into clean bar-grouped plain text for clipboard export:
 * e.g. `| Am7 | F | C/G | Gsus4 |` (4 bars per line, canonical `'B'`/`'Bb'` spelling).
 * Returns `''` on Drums or when no detected chords exist.
 */
export function formatChordsForClipboard(
  draft: Pick<DraftTabDocument, 'instrument' | 'bars'>,
  barsPerRow: number = DEFAULT_CHORD_BARS_PER_ROW,
): string {
  const rows = extractBarChordRows(draft, barsPerRow);
  if (rows.length === 0) return '';

  return rows
    .map((row) => {
      const inner = row
        .map((cell) => {
          if (cell.kind === 'repeat') return '%';
          return cell.chords
            .map((c) => formatChordSymbol(c.root, c.suffix, c.bass, 'intl'))
            .join(' ');
        })
        .join(' | ');
      return `| ${inner} |`;
    })
    .join('\n');
}

export interface BuildChordsBlockSectionsOptions {
  sectionLabel?: string;
  barsPerRow?: number;
  makeId?: () => string;
}

/**
 * Builds native editable `ChordSection[]` for Whipleash's `ChordsBlock` using
 * canonical Anglo-American `'B'`/`'Bb'` pitch storage so `whipleash:chordNotation` (`H/B`)
 * and Song-Level Transpose work automatically.
 */
export function buildChordsBlockSections(
  draft: Pick<DraftTabDocument, 'instrument' | 'bars'>,
  options: BuildChordsBlockSectionsOptions = {},
): ChordSection[] {
  const rows = extractBarChordRows(draft, options.barsPerRow ?? DEFAULT_CHORD_BARS_PER_ROW);
  if (rows.length === 0) return [];

  const nextId = options.makeId ?? (() => crypto.randomUUID());
  const items: ChordItem[] = [];

  for (let rowIdx = 0; rowIdx < rows.length; rowIdx += 1) {
    const row = rows[rowIdx];
    for (let barIdx = 0; barIdx < row.length; barIdx += 1) {
      if (barIdx > 0) {
        items.push({ kind: 'bar', id: nextId() });
      }
      const cell = row[barIdx];
      if (cell.kind === 'repeat') {
        items.push({ kind: 'repeat', id: nextId() });
      } else {
        for (const c of cell.chords) {
          const chordItem: Extract<ChordItem, { kind: 'chord' }> = {
            kind: 'chord',
            id: nextId(),
            root: c.root,
            suffix: c.suffix,
            ...(c.bass ? { bass: c.bass } : {}),
          };
          items.push(chordItem);
        }
      }
    }

    if (rowIdx + 1 < rows.length) {
      items.push({ kind: 'break', id: nextId() });
    }
  }

  return [
    {
      id: nextId(),
      label: options.sectionLabel?.trim() || 'Progression',
      items,
    },
  ];
}
