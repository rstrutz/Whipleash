import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  RIFF_RECORDER_MAX_BYTES,
  RIFF_RECORDER_MOBILE_MAX_SEC,
  RIFF_RECORDER_SOFT_STOP_BYTES,
  buildRecordedRiffFileName,
  getRiffRecorderLimits,
  shouldAutoStopRiffRecording,
} from './riffRecorder';

describe('riffRecorder limits & zero-Dexie cold-boot invariance (2C1)', () => {
  it('applies 3:00 duration cap on mobile/Safari and 25 MB byte cap on desktop', () => {
    const iosLimits = getRiffRecorderLimits({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15',
      maxTouchPoints: 5,
      viewportWidth: 390,
      coarsePointer: true,
    });
    expect(iosLimits.maxDurationSec).toBe(RIFF_RECORDER_MOBILE_MAX_SEC);
    expect(iosLimits.maxBytes).toBe(RIFF_RECORDER_MAX_BYTES);

    expect(shouldAutoStopRiffRecording(179, 1_000_000, iosLimits)).toBeNull();
    expect(shouldAutoStopRiffRecording(180, 1_000_000, iosLimits)).toBe('duration');
    expect(shouldAutoStopRiffRecording(30, RIFF_RECORDER_SOFT_STOP_BYTES, iosLimits)).toBe('size');

    const desktopLimits = getRiffRecorderLimits({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0',
      maxTouchPoints: 0,
      viewportWidth: 1440,
      coarsePointer: false,
    });
    expect(desktopLimits.maxDurationSec).toBeNull();
    expect(shouldAutoStopRiffRecording(400, 10_000_000, desktopLimits)).toBeNull();
    expect(shouldAutoStopRiffRecording(400, RIFF_RECORDER_SOFT_STOP_BYTES, desktopLimits)).toBe(
      'size',
    );
  });

  it('generates clean timestamped filenames for both m4a and webm captures', () => {
    const fixed = new Date(2026, 11, 21, 9, 5);
    expect(buildRecordedRiffFileName('m4a', fixed)).toBe('Recorded Riff 2026-12-21 09-05.m4a');
    expect(buildRecordedRiffFileName('webm', fixed)).toBe('Recorded Riff 2026-12-21 09-05.webm');
  });

  it('preserves zero static Dexie imports across cold /audio-to-tab entry, Record riff, and Recent drafts modules', () => {
    const filesToCheck = [
      'src/pages/AudioToTabPage.tsx',
      'src/components/transcribe/Stage1RiffRecorder.tsx',
      'src/components/transcribe/RecentDraftsDrawer.tsx',
      'src/transcribe/riffRecorder.ts',
      'src/transcribe/recentDraftsCache.ts',
      'src/transcribe/chordExport.ts',
    ];

    for (const rel of filesToCheck) {
      const source = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      // Only type-only imports from ../db/schema are permitted; zero runtime imports from ../db or dexie
      expect(source, `${rel} must never import dexie`).not.toMatch(/\bfrom\s+['"]dexie['"]/);
      expect(source, `${rel} must never runtime-import ../db`).not.toMatch(
        /^\s*import\s+(?!type\b)[^;]*\bfrom\s+['"][^'"]*\/db(?:\/index)?['"]/m,
      );
    }
  });
});
