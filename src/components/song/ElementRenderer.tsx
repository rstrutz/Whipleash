import { FileMusic, Info, Music } from 'lucide-react';
import {
  isUnknownSongBlock,
  type ChordsBlock,
  type ScoreBlock,
  type Song,
  type SongBlock,
  type UnknownSongBlock,
} from '../../db/schema';
import type { BlockReaderState } from '../../types/readerState';
import { ErrorBoundary } from '../ErrorBoundary';
import { AudioBlock } from '../blocks/AudioBlock';
import { FileBlock } from '../blocks/FileBlock';
import { LyricsBlock } from '../blocks/LyricsBlock';
import { NotesBlock } from '../blocks/NotesBlock';
import { PdfBlock } from '../blocks/PdfBlock';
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
          <code className="rounded bg-surface-2 px-1 py-0.5 text-ink-primary">{block.type}</code>).
          Its data is safely preserved and will sync untouched.
        </p>
      </div>
    </div>
  );
}

function ChordsElementPlaceholder({ block }: { block: ChordsBlock }) {
  return (
    <div className="flex items-start gap-3 rounded-lg border border-border-subtle bg-canvas px-4 py-4 text-xs text-ink-secondary">
      <Music className="mt-0.5 h-4 w-4 shrink-0 text-cyan-600 dark:text-cyan-400" />
      <div className="min-w-0">
        <p className="font-medium text-ink-primary">
          Chord Chart ({block.sections.length}{' '}
          {block.sections.length === 1 ? 'section' : 'sections'})
        </p>
        <p className="mt-1 text-[11px] text-ink-secondary">
          Interactive chord builder, ChordPro paste, and transpose controls arrive in Phase 5.
        </p>
      </div>
    </div>
  );
}

function ScoreElementPlaceholder({ block }: { block: ScoreBlock }) {
  return (
    <ErrorBoundary variant="block" blockLabel="Score viewer">
      <div className="flex items-start gap-3 rounded-lg border border-border-subtle bg-canvas px-4 py-4 text-xs text-ink-secondary">
        <FileMusic className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
        <div className="min-w-0">
          <p className="truncate font-medium text-ink-primary">
            {block.fileName || 'Interactive Score'}
          </p>
          <p className="mt-1 text-[11px] text-ink-secondary">
            Interactive Guitar Pro / MusicXML score viewer and audio playback arrive in Phase 5.
          </p>
        </div>
      </div>
    </ErrorBoundary>
  );
}

interface ElementRendererProps {
  song: Song;
  block: SongBlock;
  mode: 'inline' | 'popout';
  defaultEdit?: boolean;
  headerSlotEl?: HTMLElement | null;
  initialReaderState?: BlockReaderState;
  onReaderStateChange?: (patch: Partial<BlockReaderState>) => void;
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
  headerSlotEl = null,
  initialReaderState,
  onReaderStateChange,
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
          headerSlotEl={headerSlotEl}
          initialReaderState={initialReaderState}
          onReaderStateChange={onReaderStateChange}
        />
      );
    case 'chords':
      return <ChordsElementPlaceholder block={block} />;
    case 'tab':
      return (
        <TabBlock
          song={song}
          block={block}
          defaultEdit={defaultEdit}
          headerSlotEl={headerSlotEl}
          initialReaderState={initialReaderState}
          onReaderStateChange={onReaderStateChange}
        />
      );
    case 'score':
      return <ScoreElementPlaceholder block={block} />;
    case 'pdf':
      return (
        <PdfBlock
          block={block}
          mode={mode}
          headerSlotEl={headerSlotEl}
          initialReaderState={initialReaderState}
          onReaderStateChange={onReaderStateChange}
        />
      );
    case 'audio':
      return <AudioBlock block={block} />;
    case 'youtube':
      return (
        <YouTubeBlock
          song={song}
          block={block}
          defaultEdit={defaultEdit}
          headerSlotEl={headerSlotEl}
        />
      );
    case 'file':
      return <FileBlock block={block} headerSlotEl={headerSlotEl} />;
  }
}
