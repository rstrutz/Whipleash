import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { useAllTags, useFolders, useSongs } from '../../db/hooks';
import { createSong } from '../../db/mutations';
import { useLibraryFilter } from '../../context/LibraryFilterContext';
import { formatUserError } from '../../utils/errors';
import { Modal } from '../ui/Modal';
import { TagInput } from './TagInput';

function NewSongModalContent() {
  const navigate = useNavigate();
  const folders = useFolders();
  const songs = useSongs();
  const allTags = useAllTags(songs);
  const { closeNewSongModal, activeFolderId } = useLibraryFilter();

  const titleInputRef = useRef<HTMLInputElement>(null);
  const pendingTagRef = useRef('');

  const [title, setTitle] = useState('');
  const [artist, setArtist] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [folderId, setFolderId] = useState<string | null>(() =>
    activeFolderId === 'all' ? null : activeFolderId,
  );
  const [creating, setCreating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setFolderId(activeFolderId === 'all' ? null : activeFolderId);
  }, [activeFolderId]);

  const suggestionLabels = allTags.map((t) => t.label);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmedTitle = title.trim();
    if (!trimmedTitle || creating) return;

    setCreating(true);
    setErrorMsg(null);
    try {
      const pendingParts = pendingTagRef.current
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      const finalTags = [...tags, ...pendingParts];

      const song = await createSong({
        title: trimmedTitle,
        folderId,
        artist: artist.trim() || undefined,
        tags: finalTags,
      });

      closeNewSongModal();
      navigate(`/songs/${song.id}`);
    } catch (err) {
      setErrorMsg(formatUserError(err, 'Failed to create song.'));
    } finally {
      setCreating(false);
    }
  };

  return (
    <Modal
      open
      onClose={closeNewSongModal}
      title="New Song"
      size="md"
      mobileSheet
      modalId="new-song-modal"
      initialFocusRef={titleInputRef}
      footer={
        <div className="flex items-center justify-between gap-2">
          <span className="hidden text-[11px] text-zinc-400 sm:inline">
            Press Enter to create &amp; open
          </span>
          <div className="flex w-full items-center justify-end gap-2 sm:w-auto">
            <button
              type="button"
              onClick={closeNewSongModal}
              className="min-h-[44px] rounded-md px-3 py-1.5 text-xs font-medium text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-200 md:min-h-[34px]"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="new-song-form"
              disabled={!title.trim() || creating}
              className="inline-flex min-h-[44px] items-center gap-1.5 rounded-md bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-400 disabled:cursor-not-allowed disabled:opacity-50 md:min-h-[34px]"
            >
              <Plus className="h-3.5 w-3.5 stroke-[2.5]" />
              <span>{creating ? 'Creating…' : 'Create Song'}</span>
            </button>
          </div>
        </div>
      }
    >
      <form id="new-song-form" onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
        <div>
          <label
            htmlFor="new-song-title"
            className="mb-1 block text-xs font-medium text-zinc-300"
          >
            Title <span className="text-amber-400">*</span>
          </label>
          <input
            ref={titleInputRef}
            id="new-song-title"
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Song title…"
            className="w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-amber-500/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30 max-md:text-base"
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label
              htmlFor="new-song-artist"
              className="mb-1 block text-xs font-medium text-zinc-400"
            >
              Artist <span className="text-zinc-500">(optional)</span>
            </label>
            <input
              id="new-song-artist"
              type="text"
              value={artist}
              onChange={(e) => setArtist(e.target.value)}
              placeholder="Band or artist…"
              className="w-full rounded-md border border-zinc-800 bg-[#09090b] px-3 py-1.5 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-amber-500/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30 max-md:text-base"
            />
          </div>

          <div>
            <label
              htmlFor="new-song-folder"
              className="mb-1 block text-xs font-medium text-zinc-400"
            >
              Folder
            </label>
            <select
              id="new-song-folder"
              value={folderId ?? ''}
              onChange={(e) => setFolderId(e.target.value || null)}
              className="w-full rounded-md border border-zinc-800 bg-[#09090b] px-2.5 py-1.5 text-sm text-zinc-100 focus:border-amber-500/70 focus:outline-none focus:ring-1 focus:ring-amber-500/30 max-md:text-base"
            >
              <option value="">Unfiled</option>
              {folders.map((folder) => (
                <option key={folder.id} value={folder.id}>
                  {folder.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label
            htmlFor="new-song-tags"
            className="mb-1 block text-xs font-medium text-zinc-400"
          >
            Tags <span className="text-zinc-500">(comma or Enter)</span>
          </label>
          <TagInput
            id="new-song-tags"
            value={tags}
            onChange={setTags}
            suggestions={suggestionLabels}
            onDraftChange={(d) => {
              pendingTagRef.current = d;
            }}
          />
        </div>

        {errorMsg && (
          <p role="alert" className="text-xs text-red-400">
            {errorMsg}
          </p>
        )}
      </form>
    </Modal>
  );
}

export function NewSongModal() {
  const { isNewSongOpen } = useLibraryFilter();
  if (!isNewSongOpen) return null;
  return <NewSongModalContent />;
}
