import type { DragEvent } from 'react';
import { classifyIntakeFile } from './filenameGrouping';

export function isFileDragEvent(e: DragEvent): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes('Files');
}

export function routeDroppedFilesToIntake(
  files: File[],
  targetFolderId: string | null | undefined,
  handlers: {
    openImportFile: (file: File, defaultFolderId?: string | null) => void;
    openFolderIntake: (files: File[], defaultFolderId?: string | null) => void;
    showGlobalNotice: (kind: 'success' | 'error', text: string) => void;
  },
): void {
  if (files.length === 0) return;

  const bundleFiles: File[] = [];
  const songFiles: File[] = [];

  for (const file of files) {
    const kind = classifyIntakeFile(file);
    if (kind === 'bundle') {
      bundleFiles.push(file);
    } else if (kind !== 'unsupported') {
      songFiles.push(file);
    }
  }

  if (songFiles.length === 0 && bundleFiles.length > 0) {
    handlers.openImportFile(bundleFiles[0], targetFolderId ?? null);
    return;
  }

  if (songFiles.length > 0) {
    handlers.openFolderIntake(
      bundleFiles.length === 0 ? files : songFiles,
      targetFolderId ?? null,
    );
    return;
  }

  const first = files[0];
  handlers.showGlobalNotice(
    'error',
    files.length === 1
      ? `“${first.name}” isn't a supported song, score, audio, PDF, text, or bundle file.`
      : `None of those ${files.length} files are supported song, score, audio, PDF, text, or bundle files.`,
  );
}
