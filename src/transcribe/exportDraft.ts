import { loadAlphaTab, type AlphaTabModule } from '../utils/alphaTabLoader';

const AUDIO_EXT_REGEX = /\.(?:mp3|wav|m4a|ogg|flac|aac|webm|opus|mp4|aiff|aif)$/i;

export type ExportInstrumentSuffix =
  | 'guitar'
  | 'guitar-7'
  | 'bass'
  | 'bass-5'
  | 'ukulele'
  | 'piano'
  | 'drums'
  | 'vocals';

export interface BuildDraftExportBaseNameOptions {
  /** Explicit instrument suffix appended on multi-track sessions (e.g. `guitar`, `guitar-7`, `bass`, `bass-5`, `ukulele`). */
  instrumentSuffix?: ExportInstrumentSuffix;
}

/**
 * Strips known audio extension and sanitizes a clip filename into a clean export base name:
 * - Single-track (no `instrumentSuffix`): ends in `-draft` (e.g. `riff-demo.m4a` -> `riff-demo-draft`).
 * - Multi-track (`instrumentSuffix`): ends in `-guitar` or `-bass` (e.g. `band-mix.wav` -> `band-mix-guitar`).
 */
export function buildDraftExportBaseName(
  fileName: string,
  options?: BuildDraftExportBaseNameOptions,
): string {
  const stripped = fileName.trim().replace(AUDIO_EXT_REGEX, '');
  const sanitized = stripped
    .replace(/[<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();

  const stem = sanitized || 'audio-tab';
  if (options?.instrumentSuffix) {
    const suffix = `-${options.instrumentSuffix}`;
    return stem.endsWith(suffix) ? stem : `${stem}${suffix}`;
  }
  return stem.endsWith('-draft') ? stem : `${stem}-draft`;
}

/**
 * Turns a raw audio filename into a clean musician-readable default song title
 * (e.g. `sample-guitar-riff.m4a` -> `Sample Guitar Riff`).
 */
export function cleanSongTitleFromFileName(fileName: string): string {
  const stripped = fileName.trim().replace(AUDIO_EXT_REGEX, '');
  const spaced = stripped.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!spaced) return 'Untitled Tab';

  // If the stem is all-lowercase or all-uppercase, apply clean Title Case; otherwise keep user casing
  const isUniformCase = spaced === spaced.toLowerCase() || spaced === spaced.toUpperCase();
  if (!isUniformCase) return spaced;

  return spaced
    .toLowerCase()
    .split(' ')
    .map((word) => (word.length > 0 ? word[0].toUpperCase() + word.slice(1) : ''))
    .join(' ');
}

export interface ExportedGp7Binary {
  bytes: Uint8Array;
  buffer: ArrayBuffer;
}

/**
 * Generates a real `.gp` binary locally via self-hosted `@coderline/alphatab` (`AlphaTexImporter`
 * + `Gp7Exporter`), returning both `Uint8Array` and an exact-length `ArrayBuffer` suitable for
 * file downloads or Dexie `MediaBlobRecord` persistence.
 */
export async function exportNotationToGp7Binary(
  scoreNotation: string,
  injectedEngine?: AlphaTabModule,
): Promise<ExportedGp7Binary> {
  const engine = injectedEngine ?? (await loadAlphaTab());
  const settings = new engine.Settings();

  const importer = new engine.importer.AlphaTexImporter();
  importer.initFromString(scoreNotation, settings);
  const score = importer.readScore();

  const exporter = new engine.exporter.Gp7Exporter();
  const bytes = exporter.export(score, settings);

  // Copy into a cleanly sized standalone ArrayBuffer (never oversized underlying buffer)
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);

  return { bytes, buffer };
}

export function triggerBrowserDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    window.setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1000);
  }
}

export async function copyPlainTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }

  if (typeof document === 'undefined') return false;
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}
