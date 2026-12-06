import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db';
import { getMediaObjectUrl, type MediaObjectUrlHandle } from '../db/media';
import type { MediaMeta } from '../db/schema';
import { formatUserError } from '../utils/errors';

export interface UseMediaObjectUrlResult {
  url: string | null;
  meta: MediaMeta | null;
  mediaMeta: MediaMeta | undefined;
  blobExists: boolean | undefined;
  loading: boolean;
  error: string | null;
}

/**
 * Shared local media loader keyed STRICTLY on `mediaId` + local blob existence
 * (checked via primaryKeys() without loading binary buffers into RAM).
 *
 * NEVER depends on `mediaMeta?.syncStatus`, so background sync transitions
 * ('local-only' -> 'synced') never revoke Object URLs, stop audio playback,
 * or reset A-B loop state.
 */
export function useMediaObjectUrl(mediaId: string | undefined): UseMediaObjectUrlResult {
  // Primary-key existence check (zero binary ArrayBuffer read in live query)
  const blobExists = useLiveQuery(async () => {
    if (!mediaId) return false;
    const keys = await db.mediaBlobs.where('mediaId').equals(mediaId).primaryKeys();
    return keys.length > 0;
  }, [mediaId]);

  // Separate metadata query for display info / remote-only cards (NEVER in URL effect deps)
  const mediaMeta = useLiveQuery(
    () => (mediaId ? db.mediaMeta.get(mediaId) : undefined),
    [mediaId],
  );

  const [handle, setHandle] = useState<MediaObjectUrlHandle | null>(null);
  const [loading, setLoading] = useState<boolean>(Boolean(mediaId));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let currentHandle: MediaObjectUrlHandle | null = null;

    if (!mediaId) {
      setHandle(null);
      setLoading(false);
      setError(null);
      return;
    }

    if (blobExists === undefined) {
      setLoading(true);
      setError(null);
      return;
    }

    if (!blobExists) {
      setHandle(null);
      setLoading(false);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);

    void getMediaObjectUrl(mediaId)
      .then((nextHandle) => {
        if (!active) {
          nextHandle?.revoke();
          return;
        }
        if (!nextHandle) {
          setHandle(null);
          setError('Local media data not found in IndexedDB.');
          setLoading(false);
          return;
        }
        currentHandle = nextHandle;
        setHandle(nextHandle);
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setHandle(null);
        setError(formatUserError(err, 'Failed to read local media from IndexedDB.'));
        setLoading(false);
      });

    return () => {
      active = false;
      currentHandle?.revoke();
    };
  }, [mediaId, blobExists]);

  return {
    url: handle?.url ?? null,
    meta: handle?.meta ?? mediaMeta ?? null,
    mediaMeta,
    blobExists,
    loading,
    error,
  };
}
