import type { SongMetadata } from '../../db/schema';
import type { ChordNotation } from '../../music/pitch';
import { parseMetadataHeaderLines } from './headerMetadata';

interface PdfTextItemLike {
  str?: string;
  transform?: number[];
  hasEOL?: boolean;
}

/**
 * Groups pdf.js page-1 text items into visual lines (top-to-bottom, left-to-right)
 * and extracts Key, Capo, BPM/Tempo, Tuning, and Time Signature from the header region.
 */
export function extractPdfHeaderMetadataFromItems(
  items: PdfTextItemLike[],
  notation: ChordNotation = 'intl',
): Partial<SongMetadata> {
  const positioned: Array<{ text: string; x: number; y: number }> = [];
  for (const item of items) {
    const str = typeof item.str === 'string' ? item.str.trim() : '';
    if (!str) continue;
    const x = Array.isArray(item.transform) && typeof item.transform[4] === 'number' ? item.transform[4] : 0;
    const y = Array.isArray(item.transform) && typeof item.transform[5] === 'number' ? item.transform[5] : 0;
    positioned.push({ text: str, x, y });
  }

  if (positioned.length === 0) return {};

  // Sort top-to-bottom (higher Y first in PDF coordinates), then left-to-right
  positioned.sort((a, b) => {
    if (Math.abs(b.y - a.y) > 4) return b.y - a.y;
    return a.x - b.x;
  });

  const lines: string[] = [];
  let currentY = positioned[0].y;
  let currentParts: string[] = [];

  for (const p of positioned) {
    if (Math.abs(p.y - currentY) > 4) {
      lines.push(currentParts.join(' | '));
      currentParts = [p.text];
      currentY = p.y;
    } else {
      currentParts.push(p.text);
    }
  }
  if (currentParts.length > 0) {
    lines.push(currentParts.join(' | '));
  }

  const { metadata } = parseMetadataHeaderLines(lines.slice(0, 24), notation, {
    maxScanLines: 24,
    stopOnNonHeader: false,
  });
  return metadata;
}

/**
 * Strictly lazy page-1 text-only PDF header scan with ZERO canvas render.
 * Reuses the non-precached pdf.js worker configured in `src/utils/pdfWorker.ts`.
 */
export async function scanPdfPageOneHeader(
  bytes: Uint8Array,
  notation: ChordNotation = 'intl',
): Promise<Partial<SongMetadata>> {
  try {
    const { pdfjs } = await import('../pdfWorker');
    const loadingTask = pdfjs.getDocument({
      data: bytes.slice(),
      useSystemFonts: false,
    });
    const doc = await loadingTask.promise;
    try {
      if (doc.numPages < 1) return {};
      const page = await doc.getPage(1);
      const content = await page.getTextContent();
      return extractPdfHeaderMetadataFromItems(content.items as PdfTextItemLike[], notation);
    } finally {
      await loadingTask.destroy();
    }
  } catch {
    return {};
  }
}
