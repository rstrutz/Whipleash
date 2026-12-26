import { expect, test, type Page } from '@playwright/test';
import { DEFAULT_MUSICAL_SETTINGS } from '../../src/transcribe/draftDocument';
import type { RawTranscriptionResult } from '../../src/transcribe/engine/types';
import { buildDraftTabFromRaw } from '../../src/transcribe/pipeline';

async function assertNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement;
    return doc.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
}

async function instrumentMainThreadIndexedDb(page: Page) {
  await page.addInitScript(() => {
    const calls: string[] = [];
    (window as Window & { __idbOpenCalls?: string[] }).__idbOpenCalls = calls;
    if (typeof indexedDB !== 'undefined' && typeof indexedDB.open === 'function') {
      const origOpen = indexedDB.open.bind(indexedDB);
      indexedDB.open = function (name: string, version?: number) {
        calls.push(String(name));
        return version === undefined ? origOpen(name) : origOpen(name, version);
      };
    }
  });
}

async function getMainThreadIdbCalls(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    return (window as Window & { __idbOpenCalls?: string[] }).__idbOpenCalls ?? [];
  });
}

function buildTestWavBuffer(durationSec: number): Buffer {
  const sampleRate = 8000;
  const numSamples = Math.round(sampleRate * durationSec);
  const dataSize = numSamples;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate, 28);
  buf.writeUInt16LE(1, 32);
  buf.writeUInt16LE(8, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  buf.fill(128, 44);
  for (let i = 0; i < Math.min(numSamples, 8000); i += 1) {
    buf[44 + i] = Math.round(128 + 25 * Math.sin((2 * Math.PI * 220 * i) / sampleRate));
  }
  return buf;
}

async function seedMockHwCapability(page: Page, tier: 'T1' | 'T2' | 'T3') {
  await page.evaluate((targetTier: 'T1' | 'T2' | 'T3') => {
    const clean = (raw: string, maxLen: number) => raw.trim().replace(/[\s|]+/g, ' ').slice(0, maxLen);
    const envFp = `v1|ua:${clean(navigator.userAgent || '', 110)}|coi:${window.crossOriginIsolated ? '1' : '0'}`;
    const profile = {
      version: 1,
      fingerprint: `${envFp}|gpu:mock:${targetTier}`,
      envFingerprint: envFp,
      tier: targetTier,
      backendTier: targetTier === 'T1' ? 'wasm' : 'webgpu',
      modelSizeTier: 'desktop',
      separatorTier: targetTier === 'T1' ? 'standard' : 'high-gpu',
      hasWebGpu: targetTier !== 'T1',
      hasShaderF16: targetTier !== 'T1',
      isFallbackAdapter: false,
      maxBufferSize: targetTier === 'T3' ? 4 * 1024 * 1024 * 1024 : 512 * 1024 * 1024,
      maxStorageBufferBindingSize: targetTier === 'T3' ? 2 * 1024 * 1024 * 1024 : 256 * 1024 * 1024,
      maxStorageBuffersPerShaderStage: 8,
      crossOriginIsolated: Boolean(window.crossOriginIsolated),
      hardwareConcurrency: 8,
      deviceMemoryGb: targetTier === 'T3' ? 16 : 8,
      storageQuotaBytes: 10_000_000_000,
      storageFreeBytes: 8_000_000_000,
      fp16ProbePassed: targetTier !== 'T1',
      sanityProbePassed: targetTier !== 'T1',
      probedAt: Date.now(),
      demotions: {},
    };
    localStorage.setItem('whipleash:hwCapabilityCache', JSON.stringify(profile));
  }, tier);
}

test.describe('Phase 2.4-5: T3 Detail Toggle, Demotion Notice & Odd Meters (5/4, 7/8, 12/8)', () => {
  test('1. Stage 2 Detail toggle is strictly T3 Desktop-only, preserves trim bounds, and hides on T2/Mobile', async ({
    page,
  }, testInfo) => {
    const isMobileViewport = testInfo.project.name.includes('mobile');
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await instrumentMainThreadIndexedDb(page);
    await page.addInitScript(() => {
      localStorage.setItem('whipleash:audioToTabIntroSeen', '1');
    });

    await page.goto('/audio-to-tab');
    expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(true);
    expect(await getMainThreadIdbCalls(page)).toEqual([]);

    // First verify T2 Desktop hides the Detail toggle completely
    if (!isMobileViewport) {
      await seedMockHwCapability(page, 'T2');
      await page.reload();
      expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(true);

      const fileInput = page.locator('input[type="file"]').first();
      await fileInput.setInputFiles({
        name: 't2-clip.wav',
        mimeType: 'audio/wav',
        buffer: buildTestWavBuffer(12),
      });
      await expect(page.getByTestId('audio-trimmer-rack')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('trimmer-detail-group')).toHaveCount(0);
    }

    // Now test verified T3 hardware profile
    await seedMockHwCapability(page, 'T3');
    await page.evaluate(() => localStorage.removeItem('whipleash:audioToTabPrefs'));
    await page.reload();
    expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(true);
    expect(await getMainThreadIdbCalls(page)).toEqual([]);

    const fileInput = page.locator('input[type="file"]').first();
    await fileInput.setInputFiles({
      name: 't3-drums.wav',
      mimeType: 'audio/wav',
      buffer: buildTestWavBuffer(16),
    });
    await expect(page.getByTestId('audio-trimmer-rack')).toBeVisible({ timeout: 15_000 });

    if (isMobileViewport) {
      // Mobile (< 768px): Detail toggle MUST be completely absent even if cache says T3
      await expect(page.getByTestId('trimmer-detail-group')).toHaveCount(0);
      await assertNoHorizontalOverflow(page);
      expect(pageErrors).toEqual([]);
      return;
    }

    // Desktop T3: Detail toggle visible, defaults to Standard with no uncached download note
    await expect(page.getByTestId('trimmer-detail-group')).toBeVisible();
    await expect(page.getByTestId('trimmer-detail-standard')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('trimmer-high-detail-note')).toHaveCount(0);

    // Set custom [trimStart, trimEnd] to [0:02.0, 0:09.0]
    const startInput = page.getByTestId('trimmer-start-input');
    const endInput = page.getByTestId('trimmer-end-input');
    await startInput.fill('0:02.0');
    await startInput.blur();
    await endInput.fill('0:09.0');
    await endInput.blur();
    await expect(startInput).toHaveValue('0:02.0');
    await expect(endInput).toHaveValue('0:09.0');

    // Toggle High detail -> trim bounds preserved, uncached size context appears, persisted in prefs
    await page.getByTestId('trimmer-detail-high-detail').click();
    await expect(page.getByTestId('trimmer-detail-high-detail')).toHaveAttribute('aria-checked', 'true');
    await expect(startInput).toHaveValue('0:02.0');
    await expect(endInput).toHaveValue('0:09.0');
    await expect(page.getByTestId('trimmer-high-detail-note')).toHaveText(
      'Downloads higher-detail tools once on this computer (~600 MB) for denser mixes and fuller drum detail.',
    );

    const savedDetail = await page.evaluate(() => {
      const raw = localStorage.getItem('whipleash:audioToTabPrefs');
      return raw ? (JSON.parse(raw) as { detailLevel?: string }).detailLevel : null;
    });
    expect(savedDetail).toBe('high-detail');

    // Toggle back to Standard -> trim bounds stay intact and uncached note hides
    await page.getByTestId('trimmer-detail-standard').click();
    await expect(startInput).toHaveValue('0:02.0');
    await expect(endInput).toHaveValue('0:09.0');
    await expect(page.getByTestId('trimmer-high-detail-note')).toHaveCount(0);

    expect(await getMainThreadIdbCalls(page)).toEqual([]);
    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });

  test('2. Stage 3 displays calm T3 demotion note and switches cleanly through odd meters (5/4, 7/8, 12/8)', async ({
    page,
  }, testInfo) => {
    const isMobileViewport = testInfo.project.name.includes('mobile');
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await instrumentMainThreadIndexedDb(page);
    await page.addInitScript(() => {
      localStorage.setItem('whipleash:audioToTabIntroSeen', '1');
    });

    await page.goto('/audio-to-tab');
    expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(true);

    // Build a realistic drum draft with T3 demotion flag & expanded drum pieces
    const rawDrums: RawTranscriptionResult = {
      engineId: 'adtof_drums+beat_this_final0',
      backendUsed: 'webgpu',
      durationSec: 5.0,
      elapsedMs: 32,
      detailDemotedToStandard: true,
      beats: {
        beatsSec: [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5],
        downbeatsSec: [0, 2.0, 4.0],
        estimatedBpm: 120,
        confidence: 0.92,
      },
      notes: [
        { startSec: 0.0, endSec: 0.1, midiPitch: 36, confidence: 0.95, drumPiece: 'kick', velocity: 112, drumDynamics: 'accent' },
        { startSec: 0.0, endSec: 0.1, midiPitch: 49, confidence: 0.9, drumPiece: 'crash', velocity: 108 },
        { startSec: 0.5, endSec: 0.6, midiPitch: 38, confidence: 0.8, drumPiece: 'snare', velocity: 38, drumDynamics: 'ghost' },
        { startSec: 1.0, endSec: 1.1, midiPitch: 38, confidence: 0.95, drumPiece: 'snare', velocity: 114, drumDynamics: 'accent' },
        { startSec: 1.5, endSec: 1.6, midiPitch: 51, confidence: 0.88, drumPiece: 'ride', velocity: 92 },
        { startSec: 2.0, endSec: 2.1, midiPitch: 48, confidence: 0.85, drumPiece: 'tom-high', velocity: 95 },
        { startSec: 2.5, endSec: 2.6, midiPitch: 47, confidence: 0.85, drumPiece: 'tom-mid', velocity: 94 },
        { startSec: 3.0, endSec: 3.1, midiPitch: 41, confidence: 0.85, drumPiece: 'tom-floor', velocity: 98 },
      ],
    };
    const settings = {
      ...DEFAULT_MUSICAL_SETTINGS,
      title: 'Odd Drums V4',
      instrument: 'drums' as const,
      meter: '4/4' as const,
      bpm: 120,
      timingGrid: '1/8' as const,
      showChords: false,
    };
    const built = buildDraftTabFromRaw(rawDrums, settings);

    const record = {
      version: 1,
      id: 'odd-drums-v4',
      title: 'Odd Drums V4',
      sourceFileName: 'odd-drums.wav',
      sourceDurationSec: 5.0,
      selection: { startSec: 0, endSec: 5.0 },
      guitarTone: 'clean',
      recordingMode: 'solo',
      activeTrack: 'drums',
      tracks: [
        {
          instrument: 'drums',
          raw: rawDrums,
          settings,
          committedCleanup: null,
          scoreNotation: built.scoreNotation,
          asciiTab: built.asciiTab,
          totalNoteCount: built.draft.totalNoteCount,
          barCount: built.draft.bars.length,
        },
      ],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };

    await page.evaluate(async (rec) => {
      const cache = await caches.open('whipleash-transcribe-drafts-v1');
      await cache.put(
        `${location.origin}/_whipleash-recent-drafts/${rec.id}.json`,
        new Response(JSON.stringify(rec), {
          status: 200,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        }),
      );
    }, record);

    await page.reload();
    await page.getByTestId('audio-to-tab-recent-btn').click();
    await page.getByTestId('recent-draft-open-odd-drums-v4').click();

    await expect(page.getByTestId('audio-to-tab-workbench')).toBeVisible({ timeout: 15_000 });

    // Calm inline T3 demotion note visible
    await expect(page.getByTestId('stage3-detail-demoted-note')).toHaveText(
      'Switched to standard detail for this recording.',
    );

    // Open Adjust controls on mobile, then Fine-tune timing
    if (isMobileViewport) {
      await page.getByTestId('mobile-adjust-tab-toggle').click();
    }
    await page.getByTestId('fine-tune-timing-toggle').click();
    await expect(page.getByTestId('fine-tune-timing-body')).toBeVisible();

    // Switch through 5/4, 7/8, 12/8 cleanly
    for (const [meterLabel, testId] of [
      ['5/4', 'control-meter-5-4'],
      ['7/8', 'control-meter-7-8'],
      ['12/8', 'control-meter-12-8'],
    ] as const) {
      const btn = page.getByTestId(testId);
      await expect(btn).toBeVisible();
      if (isMobileViewport) {
        const box = await btn.boundingBox();
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
      }
      await btn.click();
      await expect(btn).toHaveAttribute('aria-checked', 'true');
      await expect(page.getByTestId('fine-tune-timing-summary')).toContainText(meterLabel);
    }

    expect(await getMainThreadIdbCalls(page)).toEqual([]);
    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });
});
