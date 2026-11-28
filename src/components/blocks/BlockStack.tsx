import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  DndContext,
  PointerSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import {
  FileAudio,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Layers,
  Paperclip,
  Video,
} from 'lucide-react';
import type { Song, SongBlock } from '../../db/schema';
import { saveMediaFile } from '../../db/media';
import {
  addSongBlock,
  deleteSongBlock,
  reorderSongBlocks,
} from '../../db/mutations';
import { useCollapsedBlocks } from '../../hooks/useCollapsedBlocks';
import { SortableBlockCard } from './SortableBlockCard';
import { TextBlock } from './TextBlock';
import { TabBlock } from './TabBlock';
import { YouTubeBlock } from './YouTubeBlock';
import { PdfBlock } from './PdfBlock';
import { AudioBlock } from './AudioBlock';
import { FileBlock } from './FileBlock';

interface BlockStackProps {
  song: Song;
  poppedOutPdfBlockId: string | null;
  onPopOutPdf: (blockId: string) => void;
  onDockInlinePdf: () => void;
}

export function BlockStack({
  song,
  poppedOutPdfBlockId,
  onPopOutPdf,
  onDockInlinePdf,
}: BlockStackProps) {
  const { isCollapsed, setCollapsed, toggleCollapsed } = useCollapsedBlocks();

  const pdfInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [newlyAddedBlockId, setNewlyAddedBlockId] = useState<string | null>(null);
  const [uploadingLabel, setUploadingLabel] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [optimisticOrder, setOptimisticOrder] = useState<string[] | null>(null);

  // Clear optimistic reorder once live query reflects the committed order
  useEffect(() => {
    setOptimisticOrder(null);
  }, [song.id, song.blocks]);

  const orderedBlocks = useMemo<SongBlock[]>(() => {
    if (!optimisticOrder) return song.blocks;
    const byId = new Map(song.blocks.map((b) => [b.id, b]));
    const next: SongBlock[] = [];
    const seen = new Set<string>();
    for (const id of optimisticOrder) {
      const block = byId.get(id);
      if (block && !seen.has(id)) {
        next.push(block);
        seen.add(id);
      }
    }
    for (const block of song.blocks) {
      if (!seen.has(block.id)) next.push(block);
    }
    return next;
  }, [song.blocks, optimisticOrder]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { distance: 4 } }),
  );

  const handleAddInlineBlock = async (type: 'text' | 'tab' | 'youtube') => {
    setUploadError(null);
    const created = await addSongBlock(song.id, {
      type,
      content: '',
    });
    setCollapsed(created.id, false);
    setNewlyAddedBlockId(created.id);
  };

  const handleFileUpload = async (
    type: 'pdf' | 'audio' | 'file',
    e: ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0];
    // Reset input immediately so re-selecting the same file works cleanly
    e.target.value = '';
    if (!file) return;

    setUploadError(null);
    setUploadingLabel(`Saving ${file.name}…`);
    try {
      const meta = await saveMediaFile(file);
      const created = await addSongBlock(song.id, {
        type,
        title: meta.fileName,
        mediaId: meta.mediaId,
        fileName: meta.fileName,
        mimeType: meta.mimeType,
        fileSize: meta.size,
      });
      setCollapsed(created.id, false);
      setNewlyAddedBlockId(created.id);
    } catch (err) {
      setUploadError(
        err instanceof Error ? err.message : 'Failed to save file to IndexedDB.',
      );
    } finally {
      setUploadingLabel(null);
    }
  };

  const handleDeleteBlock = async (blockId: string) => {
    if (poppedOutPdfBlockId === blockId) {
      onDockInlinePdf();
    }
    await deleteSongBlock(song.id, blockId);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const ids = orderedBlocks.map((b) => b.id);
    const oldIndex = ids.indexOf(String(active.id));
    const newIndex = ids.indexOf(String(over.id));
    if (oldIndex === -1 || newIndex === -1) return;

    const nextIds = arrayMove(ids, oldIndex, newIndex);
    setOptimisticOrder(nextIds);
    void reorderSongBlocks(song.id, nextIds);
  };

  return (
    <section
      aria-label="Song modular block stack"
      className="mx-auto w-full max-w-4xl min-w-0 px-3 py-4 sm:px-5 sm:py-5"
    >
      {/* Hidden File Pickers (Strictly Uploaded Files Only) */}
      <input
        ref={pdfInputRef}
        type="file"
        accept=".pdf,application/pdf"
        onChange={(e) => void handleFileUpload('pdf', e)}
        className="hidden max-md:text-base"
        aria-hidden="true"
        tabIndex={-1}
      />
      <input
        ref={audioInputRef}
        type="file"
        accept=".m4a,.mp3,.wav,.ogg,.flac,audio/*"
        onChange={(e) => void handleFileUpload('audio', e)}
        className="hidden max-md:text-base"
        aria-hidden="true"
        tabIndex={-1}
      />
      <input
        ref={fileInputRef}
        type="file"
        onChange={(e) => void handleFileUpload('file', e)}
        className="hidden max-md:text-base"
        aria-hidden="true"
        tabIndex={-1}
      />

      {/* "+ Add Block" Toolbar — Strictly the 6 Locked Block Types */}
      <div className="mb-4 flex flex-wrap items-center gap-1.5 rounded-xl border border-zinc-800/80 bg-[#111113]/90 p-2">
        <span className="px-1.5 text-[11px] font-medium uppercase tracking-wider text-zinc-500">
          Add Block
        </span>

        <button
          type="button"
          onClick={() => void handleAddInlineBlock('text')}
          className="inline-flex items-center gap-1.5 rounded-md bg-[#18181b] px-2.5 py-1.5 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800 transition-colors hover:bg-zinc-800 hover:text-white"
        >
          <FileText className="h-3.5 w-3.5 text-zinc-400" />
          <span>+ Text</span>
        </button>

        <button
          type="button"
          onClick={() => void handleAddInlineBlock('tab')}
          className="inline-flex items-center gap-1.5 rounded-md bg-[#18181b] px-2.5 py-1.5 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800 transition-colors hover:bg-zinc-800 hover:text-white"
        >
          <FileCode2 className="h-3.5 w-3.5 text-amber-400" />
          <span>+ Tab</span>
        </button>

        <button
          type="button"
          onClick={() => void handleAddInlineBlock('youtube')}
          className="inline-flex items-center gap-1.5 rounded-md bg-[#18181b] px-2.5 py-1.5 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800 transition-colors hover:bg-zinc-800 hover:text-white"
        >
          <Video className="h-3.5 w-3.5 text-rose-400" />
          <span>+ YouTube</span>
        </button>

        <button
          type="button"
          onClick={() => pdfInputRef.current?.click()}
          disabled={uploadingLabel !== null}
          className="inline-flex items-center gap-1.5 rounded-md bg-[#18181b] px-2.5 py-1.5 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800 transition-colors hover:bg-zinc-800 hover:text-white disabled:opacity-50"
        >
          <FileSpreadsheet className="h-3.5 w-3.5 text-sky-400" />
          <span>+ PDF</span>
        </button>

        <button
          type="button"
          onClick={() => audioInputRef.current?.click()}
          disabled={uploadingLabel !== null}
          className="inline-flex items-center gap-1.5 rounded-md bg-[#18181b] px-2.5 py-1.5 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800 transition-colors hover:bg-zinc-800 hover:text-white disabled:opacity-50"
        >
          <FileAudio className="h-3.5 w-3.5 text-emerald-400" />
          <span>+ Audio</span>
        </button>

        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={uploadingLabel !== null}
          className="inline-flex items-center gap-1.5 rounded-md bg-[#18181b] px-2.5 py-1.5 text-xs font-medium text-zinc-200 ring-1 ring-zinc-800 transition-colors hover:bg-zinc-800 hover:text-white disabled:opacity-50"
        >
          <Paperclip className="h-3.5 w-3.5 text-violet-400" />
          <span>+ File</span>
        </button>
      </div>

      {uploadingLabel && (
        <div className="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          {uploadingLabel}
        </div>
      )}

      {uploadError && (
        <div className="mb-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {uploadError}
        </div>
      )}

      {/* Block List */}
      {orderedBlocks.length === 0 ? (
        <div className="rounded-xl border border-dashed border-zinc-800 bg-[#111113]/40 px-6 py-12 text-center">
          <span className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-xl border border-zinc-800 bg-[#18181b] text-amber-400">
            <Layers className="h-5 w-5" />
          </span>
          <p className="text-sm font-medium text-zinc-200">No blocks yet</p>
          <p className="mx-auto mt-1 max-w-sm text-xs text-zinc-500">
            Build your song workspace with Markdown lyrics, monospace ASCII tabs,
            YouTube links, offline PDF sheet music, practice audio loops, or file
            attachments.
          </p>
        </div>
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
        >
          <SortableContext
            items={orderedBlocks.map((b) => b.id)}
            strategy={verticalListSortingStrategy}
          >
            <div className="flex min-w-0 flex-col gap-3">
              {orderedBlocks.map((block) => {
                const isNew = newlyAddedBlockId === block.id;
                return (
                  <SortableBlockCard
                    key={block.id}
                    songId={song.id}
                    block={block}
                    collapsed={isCollapsed(block.id)}
                    onToggleCollapse={toggleCollapsed}
                    onDelete={(id) => void handleDeleteBlock(id)}
                  >
                    {block.type === 'text' && (
                      <TextBlock song={song} block={block} defaultEdit={isNew} />
                    )}
                    {block.type === 'tab' && (
                      <TabBlock song={song} block={block} defaultEdit={isNew} />
                    )}
                    {block.type === 'youtube' && (
                      <YouTubeBlock song={song} block={block} defaultEdit={isNew} />
                    )}
                    {block.type === 'pdf' && (
                      <PdfBlock
                        block={block}
                        isPoppedOut={poppedOutPdfBlockId === block.id}
                        onPopOut={onPopOutPdf}
                        onDockInline={onDockInlinePdf}
                      />
                    )}
                    {block.type === 'audio' && <AudioBlock block={block} />}
                    {block.type === 'file' && <FileBlock block={block} />}
                  </SortableBlockCard>
                );
              })}
            </div>
          </SortableContext>
        </DndContext>
      )}
    </section>
  );
}
