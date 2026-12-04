import { Folder as FolderIcon, FolderPlus, Pencil, Trash2 } from 'lucide-react';
import type { Folder, Song } from '../../db/schema';

interface FolderBarProps {
  folders: Folder[];
  songs: Song[];
  activeFolderId: 'all' | string;
  onSelectFolder: (folderId: 'all' | string) => void;
  onCreateFolder: () => void;
  onEditFolder: (folder: Folder) => void;
  onDeleteFolder: (folder: Folder) => void;
}

export function FolderBar({
  folders,
  songs,
  activeFolderId,
  onSelectFolder,
  onCreateFolder,
  onEditFolder,
  onDeleteFolder,
}: FolderBarProps) {
  const countByFolder = new Map<string, number>();
  for (const song of songs) {
    if (song.folderId) {
      countByFolder.set(song.folderId, (countByFolder.get(song.folderId) ?? 0) + 1);
    }
  }

  return (
    <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
      {/* All Songs */}
      <button
        type="button"
        onClick={() => onSelectFolder('all')}
        className={`inline-flex shrink-0 items-center gap-2 rounded-md px-2.5 py-1.5 text-[13px] font-medium transition-colors ${
          activeFolderId === 'all'
            ? 'bg-[#18181b] text-zinc-100 ring-1 ring-amber-500/60'
            : 'bg-[#111113] text-zinc-400 ring-1 ring-zinc-800/80 hover:bg-[#18181b] hover:text-zinc-200'
        }`}
      >
        <span>All Songs</span>
        <span className="tabular-nums text-[11px] text-zinc-400">{songs.length}</span>
      </button>

      {/* Flat User Folders */}
      {folders.map((folder) => {
        const isActive = activeFolderId === folder.id;
        const count = countByFolder.get(folder.id) ?? 0;

        return (
          <div
            key={folder.id}
            className={`group inline-flex shrink-0 items-center rounded-md transition-colors ${
              isActive
                ? 'bg-[#18181b] text-zinc-100 ring-1 ring-amber-500/60'
                : 'bg-[#111113] text-zinc-400 ring-1 ring-zinc-800/80 hover:bg-[#18181b] hover:text-zinc-200'
            }`}
          >
            <button
              type="button"
              onClick={() => onSelectFolder(folder.id)}
              className="inline-flex items-center gap-2 py-1.5 pl-2.5 pr-2 text-[13px] font-medium"
            >
              <FolderIcon
                className={`h-3.5 w-3.5 shrink-0 ${isActive ? 'text-amber-400' : 'text-zinc-400'}`}
                aria-hidden="true"
              />
              <span className="max-w-[140px] truncate">{folder.name}</span>
              <span className="tabular-nums text-[11px] text-zinc-400">{count}</span>
            </button>

            <div
              className={`flex items-center gap-0.5 pr-1.5 transition-opacity ${
                isActive ? 'opacity-100' : 'opacity-60 group-hover:opacity-100'
              }`}
            >
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onEditFolder(folder);
                }}
                aria-label={`Edit folder ${folder.name}`}
                title="Edit folder"
                className="rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200"
              >
                <Pencil className="h-3 w-3" />
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteFolder(folder);
                }}
                aria-label={`Delete folder ${folder.name}`}
                title="Delete folder"
                className="rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-rose-400"
              >
                <Trash2 className="h-3 w-3" />
              </button>
            </div>
          </div>
        );
      })}

      {/* Create Folder */}
      <button
        type="button"
        onClick={onCreateFolder}
        className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-dashed border-zinc-800 px-2.5 py-1.5 text-xs font-medium text-zinc-400 transition-colors hover:border-zinc-700 hover:bg-[#18181b] hover:text-zinc-200"
      >
        <FolderPlus className="h-3.5 w-3.5" />
        <span>New Folder</span>
      </button>
    </div>
  );
}
