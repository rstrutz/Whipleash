import { Info } from 'lucide-react';
import {
  isUnknownSongBlock,
  type Song,
  type SongBlock,
  type UnknownSongBlock,
} from '../../db/schema';
import type { BlockReaderState } from '../../types/readerState';
import { AudioBlock } from '../blocks/AudioBlock';
import { ChordsBlock } from '../blocks/ChordsBlock';
import { FileBlock } from '../blocks/FileBlock';
import { LyricsBlock } from '../blocks/LyricsBlock';
import { NotesBlock } from '../blocks/NotesBlock';
import { PdfBlock } from '../blocks/PdfBlock';
import { ScoreBlock } from '../blocks/ScoreBlock';
import type { ScoreTrackSummary, ScoreViewerRole } from '../blocks/ScoreViewerCore';
import type { ScoreLockstepBridge } from '../../utils/scoreLockstep';
import { TabBlock } from '../blocks/TabBlock';
import { YouTubeBlock } from '../blocks/YouTubeBlock';

function UnknownElementCard({ block }: { block: UnknownSongBlock }) {
  return (
    <div
      data-testid="unknown-block-card"
      className="flex items-start gap-3 rounded-lg border border-border-subtle bg-canvas px-4 py-4 text-xs text-ink-secondary"
    >
      <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
      <div className="min-w-0">
        <p className="font-medium text-ink-primary">Update Whipleash to view this element</p>
        <p className="mt-1 text-[11px] text-ink-secondary">
          This song contains a newer element type (
          <code className="rounded-md bg-surface-2 px-1 py-0.5 text-ink-primary">{block.type}</code>).
          Its data is safely preserved and will sync untouched.
        </p>
      </div>
    </div>
  );
}

interface ElementRendererProps {
  song: Song;
  block: SongBlock;
  mode: 'inline' | 'popout';
  defaultEdit?: boolean;
  readOnly?: boolean;
  customHeightActive?: boolean;
  headerSlotEl?: HTMLElement | null;
  initialReaderState?: BlockReaderState;
  onReaderStateChange?: (patch: Partial<BlockReaderState>) => void;
  audioRegistrationId?: string;
  isolatedPane?: boolean;
  scoreRole?: ScoreViewerRole;
  lockstepBridge?: ScoreLockstepBridge | null;
  onScoreTracksLoaded?: (tracks: ScoreTrackSummary[]) => void;
}

/**
 * Shared element body renderer used by BOTH inline BlockStack cards and
 * UniversalPopOut panes (Side Reader / Fullscreen / Dual Split).
 */
export function ElementRenderer({
  song,
  block,
  mode,
  defaultEdit = false,
  readOnly = false,
  customHeightActive = false,
  headerSlotEl = null,
  initialReaderState,
  onReaderStateChange,
  audioRegistrationId,
  isolatedPane = false,
  scoreRole = 'standalone',
  lockstepBridge = null,
  onScoreTracksLoaded,
}: ElementRendererProps) {
  if (isUnknownSongBlock(block)) {
    return <UnknownElementCard block={block} />;
  }

  switch (block.type) {
    case 'lyrics':
      return (
        <LyricsBlock
          song={song}
          block={block}
          defaultEdit={defaultEdit}
          readOnly={readOnly}
          headerSlotEl={headerSlotEl}
          initialReaderState={initialReaderState}
          onReaderStateChange={onReaderStateChange}
        />
      );
    case 'notes':
      return (
        <NotesBlock
          song={song}
          block={block}
          defaultEdit={defaultEdit}
          readOnly={readOnly}
          headerSlotEl={headerSlotEl}
          initialReaderState={initialReaderState}
          onReaderStateChange={onReaderStateChange}
        />
      );
    case 'chords':
      return (
        <ChordsBlock
          song={song}
          block={block}
          defaultEdit={defaultEdit}
          readOnly={readOnly}
          headerSlotEl={headerSlotEl}
          initialReaderState={initialReaderState}
          onReaderStateChange={onReaderStateChange}
        />
      );
    case 'tab':
      return (
        <TabBlock
          song={song}
          block={block}
          defaultEdit={defaultEdit}
          readOnly={readOnly}
          headerSlotEl={headerSlotEl}
          initialReaderState={initialReaderState}
          onReaderStateChange={onReaderStateChange}
        />
      );
    case 'score':
      return (
        <ScoreBlock
          song={song}
          block={block}
          mode={mode}
          readOnly={readOnly}
          customHeightActive={customHeightActive}
          headerSlotEl={headerSlotEl}
          initialReaderState={initialReaderState}
          onReaderStateChange={onReaderStateChange}
          audioRegistrationId={audioRegistrationId}
          isolatedPane={isolatedPane}
          scoreRole={scoreRole}
          lockstepBridge={lockstepBridge}
          onScoreTracksLoaded={onScoreTracksLoaded}
        />
      );
    case 'pdf':
      return (
        <PdfBlock
          block={block}
          mode={mode}
          readOnly={readOnly}
          customHeightActive={customHeightActive}
          headerSlotEl={headerSlotEl}
          initialReaderState={initialReaderState}
          onReaderStateChange={onReaderStateChange}
        />
      );
    case 'audio':
      return (
        <AudioBlock
          song={song}
          block={block}
          readOnly={readOnly}
          initialReaderState={initialReaderState}
          onReaderStateChange={onReaderStateChange}
        />
      );
    case 'youtube':
      return (
        <YouTubeBlock
          song={song}
          block={block}
          defaultEdit={defaultEdit}
          readOnly={readOnly}
          headerSlotEl={headerSlotEl}
        />
      );
    case 'file':
      return (
        <FileBlock
          block={block}
          customHeightActive={customHeightActive}
          headerSlotEl={headerSlotEl}
        />
      );
  }
}
