/**
 * SongPage-scoped continuity state per blockId (survives inline <-> Pop-Out <->
 * Fullscreen <-> Dual Split transitions without resetting user reading position).
 * Extensible for Phase 5 Lyrics `showChords` and Score track state.
 */
export interface BlockReaderState {
  pdfPage?: number;
  pdfZoomIndex?: number;
  scrollTop?: number;
  showChords?: boolean;
  scoreTrackIndex?: number;
}
