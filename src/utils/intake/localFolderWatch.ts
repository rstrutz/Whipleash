import { classifyIntakeFile } from './filenameGrouping';

export const DEVICE_LOCAL_DB_NAME = 'WhipleashDeviceLocal';
const DEVICE_LOCAL_STORE = 'kv';
const LINKED_FOLDER_KEY = 'localFolderWatch';
const MAX_WALK_DEPTH = 4;
const MAX_SCAN_FILES = 500;

export interface LocalFolderWatchRecord {
  handle: FileSystemDirectoryHandle;
  folderName: string;
  seenFingerprints: string[];
  lastScannedAt: number | null;
}

export interface LocalFolderWatchSummary {
  folderName: string;
  seenCount: number;
  lastScannedAt: number | null;
}

export interface LocalFolderScanResult {
  folderName: string;
  unseenFiles: File[];
  unseenFingerprints: string[];
  totalSupportedFiles: number;
}

type DirectoryPickerWindow = Window & {
  showDirectoryPicker?: (options?: {
    id?: string;
    mode?: 'read' | 'readwrite';
  }) => Promise<FileSystemDirectoryHandle>;
};

type PermissionCapableHandle = FileSystemDirectoryHandle & {
  queryPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
  entries?: () => AsyncIterableIterator<[string, FileSystemHandle]>;
};

/**
 * Strictly feature-detects Desktop Chromium's File System Access directory picker.
 * Hidden on Safari, Firefox, and touch/mobile viewports.
 */
export function isLocalFolderWatchSupported(isDesktop = true): boolean {
  if (!isDesktop || typeof window === 'undefined') return false;
  return typeof (window as DirectoryPickerWindow).showDirectoryPicker === 'function';
}

export function buildFileFingerprint(
  relativePath: string,
  size: number,
  lastModified: number,
): string {
  return `${relativePath}:${size}:${lastModified}`;
}

export function diffUnseenFolderFiles(
  entries: Array<{ file: File; relativePath: string }>,
  seenFingerprints: Iterable<string>,
): { unseenFiles: File[]; unseenFingerprints: string[] } {
  const seenSet = new Set(seenFingerprints);
  const unseenFiles: File[] = [];
  const unseenFingerprints: string[] = [];

  for (const entry of entries) {
    const kind = classifyIntakeFile(entry.file);
    if (kind === 'unsupported' || kind === 'bundle') continue;
    const fp = buildFileFingerprint(
      entry.relativePath,
      entry.file.size,
      entry.file.lastModified,
    );
    if (!seenSet.has(fp)) {
      unseenFiles.push(entry.file);
      unseenFingerprints.push(fp);
    }
  }

  return { unseenFiles, unseenFingerprints };
}

function openDeviceLocalDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('Local browser storage is unavailable.'));
      return;
    }
    const req = indexedDB.open(DEVICE_LOCAL_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const idb = req.result;
      if (!idb.objectStoreNames.contains(DEVICE_LOCAL_STORE)) {
        idb.createObjectStore(DEVICE_LOCAL_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Could not open device-local folder store.'));
  });
}

async function readStoredRecord(): Promise<LocalFolderWatchRecord | null> {
  try {
    const idb = await openDeviceLocalDb();
    try {
      return await new Promise<LocalFolderWatchRecord | null>((resolve, reject) => {
        const tx = idb.transaction(DEVICE_LOCAL_STORE, 'readonly');
        const store = tx.objectStore(DEVICE_LOCAL_STORE);
        const req = store.get(LINKED_FOLDER_KEY);
        req.onsuccess = () => {
          const val = req.result as LocalFolderWatchRecord | undefined;
          if (val && val.handle && typeof val.folderName === 'string') {
            resolve({
              handle: val.handle,
              folderName: val.folderName,
              seenFingerprints: Array.isArray(val.seenFingerprints) ? val.seenFingerprints : [],
              lastScannedAt: typeof val.lastScannedAt === 'number' ? val.lastScannedAt : null,
            });
          } else {
            resolve(null);
          }
        };
        req.onerror = () => reject(req.error ?? new Error('Failed to read linked folder.'));
      });
    } finally {
      idb.close();
    }
  } catch {
    return null;
  }
}

async function writeStoredRecord(record: LocalFolderWatchRecord | null): Promise<void> {
  const idb = await openDeviceLocalDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = idb.transaction(DEVICE_LOCAL_STORE, 'readwrite');
      const store = tx.objectStore(DEVICE_LOCAL_STORE);
      if (record === null) {
        store.delete(LINKED_FOLDER_KEY);
      } else {
        store.put(record, LINKED_FOLDER_KEY);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Failed to save linked folder state.'));
    });
  } finally {
    idb.close();
  }
}

export async function getLinkedLocalFolderSummary(): Promise<LocalFolderWatchSummary | null> {
  const record = await readStoredRecord();
  if (!record) return null;
  return {
    folderName: record.folderName,
    seenCount: record.seenFingerprints.length,
    lastScannedAt: record.lastScannedAt,
  };
}

export async function unlinkLocalFolder(): Promise<void> {
  await writeStoredRecord(null);
}

async function ensureReadPermission(handle: FileSystemDirectoryHandle): Promise<boolean> {
  const permHandle = handle as PermissionCapableHandle;
  if (typeof permHandle.queryPermission === 'function') {
    const current = await permHandle.queryPermission({ mode: 'read' });
    if (current === 'granted') return true;
  }
  if (typeof permHandle.requestPermission === 'function') {
    const requested = await permHandle.requestPermission({ mode: 'read' });
    return requested === 'granted';
  }
  return true;
}

async function collectDirectoryFiles(
  dirHandle: FileSystemDirectoryHandle,
  prefix = '',
  depth = 0,
  out: Array<{ file: File; relativePath: string }> = [],
): Promise<Array<{ file: File; relativePath: string }>> {
  if (depth > MAX_WALK_DEPTH || out.length >= MAX_SCAN_FILES) return out;
  const iterable = dirHandle as PermissionCapableHandle;
  if (typeof iterable.entries !== 'function') return out;

  for await (const [name, handle] of iterable.entries()) {
    if (out.length >= MAX_SCAN_FILES) break;
    if (!name || name.startsWith('.')) continue;

    const relPath = prefix ? `${prefix}/${name}` : name;
    if (handle.kind === 'file') {
      try {
        const file = await (handle as FileSystemFileHandle).getFile();
        out.push({ file, relativePath: relPath });
      } catch {
        // Skip unreadable individual files
      }
    } else if (handle.kind === 'directory' && depth < MAX_WALK_DEPTH) {
      await collectDirectoryFiles(handle as FileSystemDirectoryHandle, relPath, depth + 1, out);
    }
  }

  return out;
}

/**
 * Prompts the user to pick a Desktop Chromium folder once, stores the handle
 * strictly in device-local browser storage, and scans for unseen supported files.
 */
export async function pickAndScanLocalFolder(): Promise<LocalFolderScanResult | null> {
  const win = window as DirectoryPickerWindow;
  if (typeof win.showDirectoryPicker !== 'function') {
    throw new Error('Local folder scanning is not supported in this browser.');
  }

  let handle: FileSystemDirectoryHandle;
  try {
    handle = await win.showDirectoryPicker({ id: 'whipleash-local-intake', mode: 'read' });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return null;
    }
    throw err;
  }

  const existing = await readStoredRecord();
  const isSameName = existing && existing.folderName === handle.name;
  const seen = isSameName ? existing.seenFingerprints : [];

  const allEntries = await collectDirectoryFiles(handle);
  const supportedCount = allEntries.filter((e) => {
    const kind = classifyIntakeFile(e.file);
    return kind !== 'unsupported' && kind !== 'bundle';
  }).length;

  const { unseenFiles, unseenFingerprints } = diffUnseenFolderFiles(allEntries, seen);

  await writeStoredRecord({
    handle,
    folderName: handle.name || 'Linked folder',
    seenFingerprints: seen,
    lastScannedAt: Date.now(),
  });

  return {
    folderName: handle.name || 'Linked folder',
    unseenFiles,
    unseenFingerprints,
    totalSupportedFiles: supportedCount,
  };
}

/**
 * Re-scans the previously linked Desktop Chromium folder and returns ONLY unseen files.
 */
export async function rescanLinkedLocalFolder(): Promise<LocalFolderScanResult> {
  const record = await readStoredRecord();
  if (!record) {
    throw new Error('No local folder is linked yet.');
  }

  const granted = await ensureReadPermission(record.handle);
  if (!granted) {
    throw new Error('Folder read permission was not granted.');
  }

  const allEntries = await collectDirectoryFiles(record.handle);
  const supportedCount = allEntries.filter((e) => {
    const kind = classifyIntakeFile(e.file);
    return kind !== 'unsupported' && kind !== 'bundle';
  }).length;

  const { unseenFiles, unseenFingerprints } = diffUnseenFolderFiles(
    allEntries,
    record.seenFingerprints,
  );

  await writeStoredRecord({
    ...record,
    lastScannedAt: Date.now(),
  });

  return {
    folderName: record.folderName,
    unseenFiles,
    unseenFingerprints,
    totalSupportedFiles: supportedCount,
  };
}

/**
 * Marks scanned file fingerprints as seen ONLY after the user confirms import.
 */
export async function markLocalFolderFingerprintsSeen(fingerprints: string[]): Promise<void> {
  if (fingerprints.length === 0) return;
  const record = await readStoredRecord();
  if (!record) return;

  const merged = Array.from(new Set([...record.seenFingerprints, ...fingerprints]));
  await writeStoredRecord({
    ...record,
    seenFingerprints: merged,
    lastScannedAt: Date.now(),
  });
}
