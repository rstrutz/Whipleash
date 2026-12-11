import { useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { Upload } from 'lucide-react';
import { useOverlay } from '../context/OverlayContext';
import { isFileDragEvent, routeDroppedFilesToIntake } from '../utils/intake/dropRouting';

interface DropBundleOverlayProps {
  children: ReactNode;
  defaultFolderId?: string | null;
  targetFolderName?: string | null;
  className?: string;
}

/**
 * Desktop drag-and-drop overlay for Home & Library:
 * - Routes .whipleash / .zip bundles into ImportPreviewModal (with automatic full-backup handoff).
 * - Routes scores (.gp*, .ptb, .mxl), audio, PDFs, chord/lyric text files, and images into
 *   Fast Intake (single-file immediate create + Undo, or editable Smart Attach review modal).
 */
export function DropBundleOverlay({
  children,
  defaultFolderId,
  targetFolderName,
  className = 'relative flex h-full w-full flex-col overflow-hidden',
}: DropBundleOverlayProps) {
  const { openImportFile, openFolderIntake, showGlobalNotice } = useOverlay();
  const dragDepthRef = useRef(0);
  const [isDragging, setIsDragging] = useState(false);

  useEffect(() => {
    if (!isDragging) return;
    const reset = () => {
      dragDepthRef.current = 0;
      setIsDragging(false);
    };
    window.addEventListener('dragend', reset);
    window.addEventListener('drop', reset);
    return () => {
      window.removeEventListener('dragend', reset);
      window.removeEventListener('drop', reset);
    };
  }, [isDragging]);

  const handleDragEnter = (e: DragEvent) => {
    if (!isFileDragEvent(e)) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (e: DragEvent) => {
    if (!isFileDragEvent(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: DragEvent) => {
    if (!isFileDragEvent(e)) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = (e: DragEvent) => {
    if (!isFileDragEvent(e)) return;
    dragDepthRef.current = 0;
    setIsDragging(false);
    // If a child folder pill or folder row already handled the drop, do not double-trigger
    if (e.isDefaultPrevented()) return;
    e.preventDefault();

    const droppedFiles = Array.from(e.dataTransfer.files);
    routeDroppedFilesToIntake(droppedFiles, defaultFolderId, {
      openImportFile,
      openFolderIntake,
      showGlobalNotice,
    });
  };

  return (
    <div
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={className}
    >
      {children}

      {isDragging && (
        <div
          data-testid="bundle-drop-overlay"
          className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center bg-canvas/85 p-6"
        >
          <div className="flex max-w-sm flex-col items-center rounded-xl border-2 border-dashed border-accent bg-surface-1 px-8 py-8 text-center shadow-2xl">
            <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-accent-soft text-accent">
              <Upload className="h-6 w-6" />
            </span>
            <p className="text-sm font-semibold text-ink-primary">
              {targetFolderName
                ? `Drop files into “${targetFolderName}”`
                : 'Drop songs or bundles to import'}
            </p>
            <p className="mt-1 text-xs text-ink-secondary">
              Scores, audio, PDFs, lyrics, images, and .whipleash bundles are grouped by song name.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
