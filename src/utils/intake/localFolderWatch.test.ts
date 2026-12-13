import { describe, expect, it } from 'vitest';
import {
  DEVICE_LOCAL_DB_NAME,
  buildFileFingerprint,
  diffUnseenFolderFiles,
  isLocalFolderWatchSupported,
} from './localFolderWatch';

describe('localFolderWatch', () => {
  it('uses normalized WhipleashDeviceLocal device-local store name', () => {
    expect(DEVICE_LOCAL_DB_NAME).toBe('WhipleashDeviceLocal');
  });

  it('hides local folder scanning on mobile or when showDirectoryPicker is absent', () => {
    expect(isLocalFolderWatchSupported(false)).toBe(false);
    expect(isLocalFolderWatchSupported(true)).toBe(false);
  });

  it('diffs unseen supported files by relativePath + size + lastModified and ignores unsupported files', () => {
    const f1 = new File(['abc'], 'Song One.gp5', { lastModified: 1000 });
    const f2 = new File(['defg'], 'Song Two.pdf', { lastModified: 2000 });
    const f3 = new File(['ignored'], 'notes.exe', { lastModified: 3000 });

    const seen = [buildFileFingerprint('Song One.gp5', f1.size, f1.lastModified)];

    const diff = diffUnseenFolderFiles(
      [
        { file: f1, relativePath: 'Song One.gp5' },
        { file: f2, relativePath: 'Charts/Song Two.pdf' },
        { file: f3, relativePath: 'notes.exe' },
      ],
      seen,
    );

    expect(diff.unseenFiles).toHaveLength(1);
    expect(diff.unseenFiles[0].name).toBe('Song Two.pdf');
    expect(diff.unseenFingerprints).toEqual([
      buildFileFingerprint('Charts/Song Two.pdf', f2.size, f2.lastModified),
    ]);
  });
});
