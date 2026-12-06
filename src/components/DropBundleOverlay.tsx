import { useRef, useState, type DragEvent, type ReactNode } from 'react';
import { Upload } from 'lucide-react';
import { useOverlay } from '../context/OverlayContext';

interface DropBundleOverlayProps {
  children: ReactNode;
  defaultFolderId?: string | null;
  className?: string;
}

function isLikelyBundleDrag(e: DragEvent): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes('Files');
}

function isBundleFile(file: File): boolean {
  const lower = file.name.toLowerCase();
  return (
    lower.endsWith('.whipleash') ||
    lower.endsWith('.whipleash.zip') ||
    lower.endsWith('.zip') ||
    file.type === 'application/zip' ||
    file.type === 'application/x-zip-compressed'
  );
}

/**
 * Desktop drag-and-drop overlay for .whipleash / .whipleash.zip bundles on Home & Library,
 * routing directly into inspectShareBundle -> ImportPreviewModal (with automatic full-backup handoff).
 */
export function DropBundleOverlay({
  children,
  defaultFolderId,
  className = 'relative flex h-full w-full flex-col overflow-hidden',
}: DropBundleOverlayProps) {
  const { openImportFile, showGlobalNotice } = useOverlay();
  const dragDepthRef = useRef(0);
  const [isDragging, setIsDragging] = useState(false);

  const handleDragEnter = (e: DragEvent) => {
    if (!isLikelyBundleDrag(e)) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDragging(true);
  };

  const handleDragOver = (e: DragEvent) => {
    if (!isLikelyBundleDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (e: DragEvent) => {
    if (!isLikelyBundleDrag(e)) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDrop = (e: DragEvent) => {
    if (!isLikelyBundleDrag(e)) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDragging(false);

    const file = Array.from(e.dataTransfer.files).find(isBundleFile) ?? e.dataTransfer.files[0];
    if (!file) return;

    if (!isBundleFile(file)) {
      showGlobalNotice(
        'error',
        `“${file.name}” isn't a .whipleash or .zip bundle. Open a song to attach PDFs, audio, or images.`,
      );
      return;
    }

    openImportFile(file, defaultFolderId);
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
          className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center bg-canvas/90 p-6 backdrop-blur-xs"
        >
          <div className="flex max-w-sm flex-col items-center rounded-2xl border-2 border-dashed border-accent bg-surface-1 px-8 py-8 text-center shadow-2xl">
            <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-accent-soft text-accent">
              <Upload className="h-6 w-6" />
            </span>
            <p className="text-sm font-semibold text-ink-primary">
              Drop .whipleash bundle to import
            </p>
            <p className="mt-1 text-xs text-ink-secondary">
              Songs, folders, setlists, and full backups are auto-detected before anything changes.
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
