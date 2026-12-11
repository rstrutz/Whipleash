import { Check, FileText, X } from 'lucide-react';
import type { SongMetadata } from '../../db/schema';
import { formatKeyForDisplay, type ChordNotation } from '../../music/pitch';
import { formatStartingNoteForDisplay } from '../../music/startingNote';
import { filterBlankMetadataPatch } from '../../utils/intake/headerMetadata';

export interface PendingMetadataSuggestion {
  id: string;
  sourceLabel?: string;
  patch: Partial<SongMetadata>;
  includeCover?: boolean;
}

export interface PendingScoreLyricsSuggestion {
  id: string;
  sourceLabel: string;
  lyrics: string;
}

interface SongSuggestionStripProps {
  songMetadata: SongMetadata;
  hasCover: boolean;
  notation: ChordNotation;
  metadataSuggestion: PendingMetadataSuggestion | null;
  scoreLyricsSuggestion: PendingScoreLyricsSuggestion | null;
  onApplyMetadata: (suggestion: PendingMetadataSuggestion) => void;
  onDismissMetadata: () => void;
  onExtractScoreLyrics: (suggestion: PendingScoreLyricsSuggestion) => void;
  onDismissScoreLyrics: () => void;
}

function summarizeMetadataPatch(
  patch: Partial<SongMetadata>,
  includeCover: boolean,
  notation: ChordNotation,
): string {
  const bits: string[] = [];
  if (patch.artist) bits.push(patch.artist);
  if (patch.key) bits.push(`Key ${formatKeyForDisplay(patch.key, 0, notation) ?? patch.key}`);
  if (patch.tuning) bits.push(patch.tuning);
  if (patch.capo !== undefined && patch.capo > 0) bits.push(`Capo ${patch.capo}`);
  if (patch.bpm !== undefined) bits.push(`${patch.bpm} BPM`);
  if (patch.timeSignature) bits.push(patch.timeSignature);
  if (patch.duration) bits.push(patch.duration);
  if (patch.instrument) bits.push(patch.instrument);
  if (patch.startingNote) {
    bits.push(
      `Start ${formatStartingNoteForDisplay(patch.startingNote, 0, notation) ?? patch.startingNote}`,
    );
  }
  if (patch.endingNote) {
    bits.push(
      `End ${formatStartingNoteForDisplay(patch.endingNote, 0, notation) ?? patch.endingNote}`,
    );
  }
  if (includeCover) bits.push('Cover art');
  return bits.join(' · ');
}

/**
 * Single quiet hairline Matte Studio Rack suggestion strip on SongPage.
 * Renders NOTHING when no opt-in suggestions are available (zero visual bloat).
 */
export function SongSuggestionStrip({
  songMetadata,
  hasCover,
  notation,
  metadataSuggestion,
  scoreLyricsSuggestion,
  onApplyMetadata,
  onDismissMetadata,
  onExtractScoreLyrics,
  onDismissScoreLyrics,
}: SongSuggestionStripProps) {
  const filteredPatch = metadataSuggestion
    ? filterBlankMetadataPatch(metadataSuggestion.patch, songMetadata)
    : {};
  const includeCover = Boolean(metadataSuggestion?.includeCover && !hasCover);
  const hasMetadataFields = Object.keys(filteredPatch).length > 0 || includeCover;

  if (!hasMetadataFields && !scoreLyricsSuggestion) {
    return null;
  }

  const summary = hasMetadataFields
    ? summarizeMetadataPatch(filteredPatch, includeCover, notation)
    : '';

  return (
    <div
      data-testid="song-suggestion-strip"
      className="no-print border-b border-border-subtle bg-surface-1/60 px-3 py-2 sm:px-5"
    >
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-1.5">
        {hasMetadataFields && metadataSuggestion && (
          <div
            data-testid="song-metadata-suggestion-chip"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-subtle bg-canvas px-3 py-1.5 text-xs"
          >
            <p className="min-w-0 flex-1 truncate text-ink-secondary tabular-nums">
              <span className="font-medium text-ink-primary">
                {metadataSuggestion.sourceLabel ? `${metadataSuggestion.sourceLabel}: ` : 'Detected: '}
              </span>
              <span>{summary}</span>
            </p>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                data-testid="song-apply-metadata-btn"
                onClick={() =>
                  onApplyMetadata({
                    ...metadataSuggestion,
                    patch: filteredPatch,
                    includeCover,
                  })
                }
                className="inline-flex min-h-[44px] select-none items-center gap-1 rounded-md bg-accent-soft px-2.5 text-xs font-semibold text-accent ring-1 ring-accent-border transition-colors hover:opacity-90 md:min-h-[28px] md:px-2 md:text-[11px]"
              >
                <Check className="h-3.5 w-3.5" />
                <span>Apply to song info</span>
              </button>
              <button
                type="button"
                data-testid="song-dismiss-metadata-btn"
                onClick={onDismissMetadata}
                aria-label="Dismiss song info suggestion"
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink-primary md:min-h-[28px] md:min-w-[28px]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {scoreLyricsSuggestion && (
          <div
            data-testid="song-score-lyrics-chip"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-subtle bg-canvas px-3 py-1.5 text-xs"
          >
            <p className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-ink-secondary">
              <FileText className="h-3.5 w-3.5 shrink-0 text-ink-muted" />
              <span className="truncate">
                Lyrics found in <strong className="font-medium text-ink-primary">{scoreLyricsSuggestion.sourceLabel}</strong>
              </span>
            </p>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                data-testid="song-extract-lyrics-btn"
                onClick={() => onExtractScoreLyrics(scoreLyricsSuggestion)}
                className="inline-flex min-h-[44px] select-none items-center rounded-md bg-accent-soft px-2.5 text-xs font-semibold text-accent ring-1 ring-accent-border transition-colors hover:opacity-90 md:min-h-[28px] md:px-2 md:text-[11px]"
              >
                Extract lyrics from score
              </button>
              <button
                type="button"
                data-testid="song-dismiss-lyrics-btn"
                onClick={onDismissScoreLyrics}
                aria-label="Dismiss extract lyrics suggestion"
                className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md text-ink-muted transition-colors hover:bg-surface-2 hover:text-ink-primary md:min-h-[28px] md:min-w-[28px]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
