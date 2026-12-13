import type { Setlist, Song } from '../../db/schema';
import { useMusicPrefs } from '../../context/MusicPrefsContext';
import { formatKeyForDisplay } from '../../music/pitch';
import { formatStartingNoteForDisplay } from '../../music/startingNote';
import {
  formatBreakDurationEnglish,
  formatMissingDurationEnglish,
  formatSetDurationEnglish,
  formatSongCountEnglish,
  type SetlistAnalysis,
} from '../../utils/setlistIntelligence';

export type SetlistPrintLayout = 'stage-floor' | 'compact-band';

interface SetlistPrintSheetProps {
  setlist: Setlist;
  analysis: SetlistAnalysis;
  layout: SetlistPrintLayout;
}

/**
 * Pure block-flow @media print gig sheet for SetlistDetailPage:
 * - Zero flex/height-locked ancestors so Firefox/Safari/Chrome never clip Page 2+
 * - Pure high-contrast B&W with zero Sync LED
 * - `break-inside: avoid` on every song row & tuning-switch callout strip
 * - Supports 2 layouts: 'stage-floor' (default large floor-readable) & 'compact-band' (FOH/Band)
 */
export function SetlistPrintSheet({
  setlist,
  analysis,
  layout,
}: SetlistPrintSheetProps) {
  const { chordNotation } = useMusicPrefs();

  const summaryBits: string[] = [formatSongCountEnglish(analysis.totalPlayableCount)];
  if (analysis.totalKnownDurationSeconds > 0) {
    summaryBits.push(formatSetDurationEnglish(analysis.totalKnownDurationSeconds));
  }
  if (analysis.startTime && analysis.endTimeLabel) {
    summaryBits.push(`${analysis.startTime}–${analysis.endTimeLabel}`);
  } else if (analysis.startTime) {
    summaryBits.push(analysis.startTime);
  }
  if (analysis.totalBreakMinutes > 0) {
    summaryBits.push(formatBreakDurationEnglish(analysis.totalBreakMinutes));
  }
  if (analysis.totalMissingDurationCount > 0) {
    summaryBits.push(formatMissingDurationEnglish(analysis.totalMissingDurationCount));
  }

  if (layout === 'compact-band') {
    return (
      <div
        data-testid="setlist-print-sheet"
        data-print-layout="compact-band"
        className="print-flow-root hidden bg-white text-black print:block"
      >
        <header className="mb-4 border-b-2 border-black pb-2">
          <div className="flex items-baseline justify-between gap-4">
            <h1 className="text-xl font-bold tracking-tight text-black">{setlist.name}</h1>
            <span className="text-xs font-semibold uppercase tracking-wider text-black">
              Band / FOH Sheet
            </span>
          </div>
          <p className="mt-1 text-xs font-medium text-black">{summaryBits.join(' · ')}</p>
        </header>

        <div className="space-y-1">
          {analysis.items.map((entry) => {
            const { item } = entry;

            if (item.type === 'divider') {
              const sec = analysis.sectionByDividerId.get(item.id);
              const secBits: string[] = [];
              if (sec) {
                if (sec.hasPrecedingPlayableSongs && sec.breakMinutes && sec.breakMinutes > 0) {
                  secBits.push(formatBreakDurationEnglish(sec.breakMinutes));
                }
                if (analysis.startTime && sec.startTimeLabel && sec.endTimeLabel) {
                  secBits.push(`${sec.startTimeLabel}–${sec.endTimeLabel}`);
                }
                secBits.push(formatSongCountEnglish(sec.playableCount));
                if (sec.knownDurationSeconds > 0) {
                  secBits.push(formatSetDurationEnglish(sec.knownDurationSeconds));
                }
                if (sec.missingDurationCount > 0) {
                  secBits.push(formatMissingDurationEnglish(sec.missingDurationCount));
                }
              }
              return (
                <div
                  key={item.id}
                  data-testid={`print-divider-${item.id}`}
                  className="print-avoid-break mt-3 border-y-2 border-black bg-zinc-100 px-2 py-1 text-xs font-bold uppercase tracking-wider text-black"
                >
                  <span>{item.label}</span>
                  {secBits.length > 0 && (
                    <span className="ml-2 font-mono font-normal normal-case tabular-nums">
                      ({secBits.join(' · ')})
                    </span>
                  )}
                </div>
              );
            }

            if (entry.status !== 'playable' || !entry.song) {
              return null;
            }

            const song: Song = entry.song;
            const keyDisplay = song.metadata.key
              ? (formatKeyForDisplay(song.metadata.key, 0, chordNotation) ?? song.metadata.key)
              : null;
            const startDisplay = song.metadata.startingNote
              ? (formatStartingNoteForDisplay(song.metadata.startingNote, 0, chordNotation) ??
                song.metadata.startingNote)
              : null;
            const endDisplay = song.metadata.endingNote
              ? (formatStartingNoteForDisplay(song.metadata.endingNote, 0, chordNotation) ??
                song.metadata.endingNote)
              : null;

            const metaBits: string[] = [];
            if (keyDisplay) metaBits.push(`Key ${keyDisplay}`);
            if (song.metadata.tuning) metaBits.push(song.metadata.tuning);
            if (song.metadata.capo && song.metadata.capo > 0) {
              metaBits.push(`Capo ${song.metadata.capo}`);
            }
            if (song.metadata.bpm !== undefined) metaBits.push(`${song.metadata.bpm} BPM`);
            if (song.metadata.timeSignature) metaBits.push(song.metadata.timeSignature);
            if (song.metadata.duration) metaBits.push(song.metadata.duration);
            if (startDisplay) metaBits.push(`Start: ${startDisplay}`);
            if (endDisplay) metaBits.push(`End: ${endDisplay}`);

            return (
              <div key={item.id} className="print-avoid-break">
                {entry.tuningSwitchBefore && (
                  <div
                    data-testid="print-tuning-switch"
                    className="print-avoid-break my-1 border border-black bg-zinc-100 px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-black"
                  >
                    Tuning switch: {entry.tuningSwitchBefore.fromTuning} →{' '}
                    {entry.tuningSwitchBefore.toTuning}
                  </div>
                )}
                <div className="border-b border-black/30 py-1.5 text-xs text-black">
                  <div className="flex items-baseline justify-between gap-3">
                    <div>
                      {entry.startTimeLabel && (
                        <span
                          data-testid={`print-song-time-${item.id}`}
                          className="mr-2 font-mono text-[11px] font-semibold tabular-nums"
                        >
                          {entry.startTimeLabel}
                        </span>
                      )}
                      <span className="mr-2 font-mono font-bold tabular-nums">
                        {entry.songNumber}.
                      </span>
                      <span className="font-bold">{song.title}</span>
                      {song.metadata.artist && (
                        <span className="ml-1.5 text-[11px]">— {song.metadata.artist}</span>
                      )}
                    </div>
                    {metaBits.length > 0 && (
                      <span className="shrink-0 font-mono text-[11px] tabular-nums">
                        {metaBits.join(' · ')}
                      </span>
                    )}
                  </div>
                  {item.note && (
                    <p className="mt-0.5 pl-6 text-[11px] font-semibold italic text-black">
                      Cue: {item.note}
                    </p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // Default Layout: STAGE FLOOR (Huge, arm's-length bold typography)
  return (
    <div
      data-testid="setlist-print-sheet"
      data-print-layout="stage-floor"
      className="print-flow-root hidden bg-white text-black print:block"
    >
      <header className="mb-5 border-b-4 border-black pb-2">
        <h1 className="text-3xl font-black uppercase tracking-tight text-black">
          {setlist.name}
        </h1>
        <p className="mt-1 text-sm font-bold text-black">{summaryBits.join(' · ')}</p>
      </header>

      <div className="space-y-2">
        {analysis.items.map((entry) => {
          const { item } = entry;

          if (item.type === 'divider') {
            const sec = analysis.sectionByDividerId.get(item.id);
            const floorSecBits: string[] = [];
            if (sec) {
              if (sec.hasPrecedingPlayableSongs && sec.breakMinutes && sec.breakMinutes > 0) {
                floorSecBits.push(formatBreakDurationEnglish(sec.breakMinutes));
              }
              if (analysis.startTime && sec.startTimeLabel && sec.endTimeLabel) {
                floorSecBits.push(`${sec.startTimeLabel}–${sec.endTimeLabel}`);
              }
              floorSecBits.push(formatSongCountEnglish(sec.playableCount));
              if (sec.knownDurationSeconds > 0) {
                floorSecBits.push(formatSetDurationEnglish(sec.knownDurationSeconds));
              }
            }
            return (
              <div
                key={item.id}
                data-testid={`print-divider-${item.id}`}
                className="print-avoid-break mt-5 border-y-2 border-black bg-zinc-100 px-3 py-1.5 text-base font-black uppercase tracking-wider text-black"
              >
                <span>{item.label}</span>
                {floorSecBits.length > 0 && (
                  <span className="ml-3 font-mono text-xs font-bold normal-case tabular-nums">
                    ({floorSecBits.join(' · ')})
                  </span>
                )}
              </div>
            );
          }

          if (entry.status !== 'playable' || !entry.song) {
            return null;
          }

          const song: Song = entry.song;
          const keyDisplay = song.metadata.key
            ? (formatKeyForDisplay(song.metadata.key, 0, chordNotation) ?? song.metadata.key)
            : null;
          const floorBadges: string[] = [];
          if (song.metadata.tuning) floorBadges.push(song.metadata.tuning);
          if (keyDisplay) floorBadges.push(`Key ${keyDisplay}`);
          if (song.metadata.capo && song.metadata.capo > 0) {
            floorBadges.push(`Capo ${song.metadata.capo}`);
          }
          if (song.metadata.bpm !== undefined) floorBadges.push(`${song.metadata.bpm} BPM`);

          return (
            <div key={item.id} className="print-avoid-break">
              {entry.tuningSwitchBefore && (
                <div
                  data-testid="print-tuning-switch"
                  className="print-avoid-break my-2 border-2 border-black bg-zinc-100 px-3 py-1 text-sm font-black uppercase tracking-wide text-black"
                >
                  ⇄ TUNING SWITCH: {entry.tuningSwitchBefore.fromTuning} →{' '}
                  {entry.tuningSwitchBefore.toTuning}
                </div>
              )}
              <div className="border-b border-black/40 py-2">
                <div className="flex items-baseline gap-3">
                  <span className="font-mono text-2xl font-black tabular-nums text-black">
                    {entry.songNumber}.
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-3">
                      <p className="text-2xl font-black leading-tight tracking-tight text-black">
                        {song.title}
                      </p>
                      {entry.startTimeLabel && (
                        <span
                          data-testid={`print-song-time-${item.id}`}
                          className="shrink-0 font-mono text-sm font-bold tabular-nums text-black"
                        >
                          {entry.startTimeLabel}
                        </span>
                      )}
                    </div>
                    {(floorBadges.length > 0 || item.note) && (
                      <p className="mt-0.5 text-sm font-bold text-black">
                        {floorBadges.join(' · ')}
                        {floorBadges.length > 0 && item.note ? '  —  ' : ''}
                        {item.note && <span className="italic">{item.note}</span>}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
