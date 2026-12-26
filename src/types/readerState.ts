import type { ScoreViewMode } from '../utils/musicPreferences';
import type { StemMixState } from '../utils/stemMixPrefs';

/**
 * SongPage-scoped continuity state per blockId (survives inline <-> Pop-Out <->
 * Fullscreen <-> Dual Split transitions without resetting user reading position).
 */
export interface BlockReaderState {
  pdfPage?: number;
  pdfZoomIndex?: number;
  scrollTop?: number;
  showChords?: boolean;
  scoreTrackIndex?: number;
  scoreViewMode?: ScoreViewMode;
  scoreScale?: number;
  scoreSpeed?: number;
  scoreCurrentBar?: number;
  scoreLoopStartBar?: number | null;
  scoreLoopEndBar?: number | null;
  scoreLoopEnabled?: boolean;
  scoreCountIn?: boolean;
  trackVolumes?: Record<number, number>;
  trackMutes?: Record<number, boolean>;
  trackSolos?: Record<number, boolean>;
  stemMix?: StemMixState;
  autoScrollMultiplier?: number;
}
