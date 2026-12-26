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
    const clean = (raw: string, maxLen: number) =>
      raw.trim().replace(/[\s|]+/g, ' ').slice(0, maxLen);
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

test.describe('Phase 2.4-6: Engine V4 Full-Mix Hybrid Fusion, T3 Demotion & Isolation', () => {
  test('1. Cold boot zero-Dexie, COOP/COEP route isolation (/audio-to-tab vs /songs/*), and T1/T2/Mobile T3-toggle isolation', async ({
    page,
  }, testInfo) => {
    const isMobileViewport = testInfo.project.name.includes('mobile');
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await instrumentMainThreadIndexedDb(page);
    await page.addInitScript(() => {
      localStorage.setItem('whipleash:audioToTabIntroSeen', '1');
    });

    // /audio-to-tab cold boot: COOP/COEP active, strictly 0 indexedDB.open() calls
    await page.goto('/audio-to-tab');
    expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(true);
    expect(await getMainThreadIdbCalls(page)).toEqual([]);

    // T1 Desktop CPU & T2 Desktop Standard & Mobile MUST NOT expose the T3 High detail toggle
    for (const tier of isMobileViewport ? (['T3'] as const) : (['T1', 'T2'] as const)) {
      await seedMockHwCapability(page, tier);
      await page.reload();
      expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(true);

      const fileInput = page.locator('input[type="file"]').first();
      await fileInput.setInputFiles({
        name: `phase6-${tier.toLowerCase()}.wav`,
        mimeType: 'audio/wav',
        buffer: buildTestWavBuffer(10),
      });
      await expect(page.getByTestId('audio-trimmer-rack')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('trimmer-detail-group')).toHaveCount(0);
      await assertNoHorizontalOverflow(page);
    }

    // /songs/* route remains strictly COOP/COEP-free (preserves YouTube embeds)
    const songsRes = await page.goto('/songs/nonexistent-check');
    expect(songsRes?.headers()['cross-origin-opener-policy']).toBeUndefined();
    expect(songsRes?.headers()['cross-origin-embedder-policy']).toBeUndefined();
    expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(false);

    expect(pageErrors).toEqual([]);
  });

  test('2. Mocked T3 High-detail full-mix fused Guitar+Bass draft -> Stage 3 preview, track switch, export & T3 demotion notice', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await instrumentMainThreadIndexedDb(page);
    await page.addInitScript(() => {
      localStorage.setItem('whipleash:audioToTabIntroSeen', '1');
    });

    await page.goto('/audio-to-tab');
    expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(true);
    expect(await getMainThreadIdbCalls(page)).toEqual([]);

    const sharedBeats = {
      beatsSec: [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5],
      downbeatsSec: [0, 2.0],
      estimatedBpm: 120,
      confidence: 0.94,
    };
    const rawGuitar: RawTranscriptionResult = {
      engineId: 'stem_bs_roformer_6s+guitab_e25+muscriptor_medium+beat_this_final0+chords_lvc',
      backendUsed: 'webgpu',
      durationSec: 4.0,
      elapsedMs: 145,
      beats: sharedBeats,
      chords: [
        { startSec: 0.0, endSec: 2.0, label: 'Em' },
        { startSec: 2.0, endSec: 4.0, label: 'C' },
      ],
      notes: [
        { startSec: 0.0, endSec: 0.5, midiPitch: 40, confidence: 0.92, detectedString: 6, detectedFret: 0 },
        { startSec: 0.0, endSec: 0.5, midiPitch: 64, confidence: 0.94, detectedString: 1, detectedFret: 0 },
        { startSec: 0.5, endSec: 1.0, midiPitch: 59, confidence: 0.62 },
        { startSec: 2.0, endSec: 2.5, midiPitch: 48, confidence: 0.88, detectedString: 5, detectedFret: 3 },
        { startSec: 2.5, endSec: 3.0, midiPitch: 60, confidence: 0.82 },
      ],
    };
    const rawBass: RawTranscriptionResult = {
      engineId: 'stem_bs_roformer_6s+okarina_l+muscriptor_medium+beat_this_final0+chords_lvc',
      backendUsed: 'webgpu',
      durationSec: 4.0,
      elapsedMs: 145,
      detailDemotedToStandard: true,
      beats: sharedBeats,
      chords: rawGuitar.chords,
      notes: [
        { startSec: 0.0, endSec: 0.95, midiPitch: 28, confidence: 0.91 },
        { startSec: 1.0, endSec: 1.95, midiPitch: 31, confidence: 0.86 },
        { startSec: 2.0, endSec: 2.95, midiPitch: 36, confidence: 0.92 },
        { startSec: 3.0, endSec: 3.95, midiPitch: 31, confidence: 0.85 },
      ],
    };

    const gtrSettings = {
      ...DEFAULT_MUSICAL_SETTINGS,
      title: 'Full Mix Fused V4',
      instrument: 'guitar-6' as const,
      bpm: 120,
      timingGrid: '1/8' as const,
      twoVoiceGuitar: true,
      showChords: true,
    };
    const bassSettings = {
      ...DEFAULT_MUSICAL_SETTINGS,
      title: 'Full Mix Fused V4',
      instrument: 'bass-4' as const,
      tuningId: 'bass-standard' as const,
      bpm: 120,
      timingGrid: '1/8' as const,
      showChords: true,
    };
    const builtGtr = buildDraftTabFromRaw(rawGuitar, gtrSettings);
    const builtBass = buildDraftTabFromRaw(rawBass, bassSettings);

    const record = {
      version: 1,
      id: 'phase6-fused-v4',
      title: 'Full Mix Fused V4',
      sourceFileName: 'band-mix.wav',
      sourceDurationSec: 4.0,
      selection: { startSec: 0, endSec: 4.0 },
      guitarTone: 'clean',
      recordingMode: 'full-mix',
      activeTrack: 'guitar-6',
      tracks: [
        {
          instrument: 'guitar-6',
          raw: rawGuitar,
          settings: gtrSettings,
          committedCleanup: null,
          scoreNotation: builtGtr.scoreNotation,
          asciiTab: builtGtr.asciiTab,
          totalNoteCount: builtGtr.draft.totalNoteCount,
          barCount: builtGtr.draft.bars.length,
        },
        {
          instrument: 'bass-4',
          raw: rawBass,
          settings: bassSettings,
          committedCleanup: null,
          scoreNotation: builtBass.scoreNotation,
          asciiTab: builtBass.asciiTab,
          totalNoteCount: builtBass.draft.totalNoteCount,
          barCount: builtBass.draft.bars.length,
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
    await page.getByTestId('recent-draft-open-phase6-fused-v4').click();

    await expect(page.getByTestId('audio-to-tab-workbench')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('stage3-export-btn')).toBeEnabled();
    await expect(page.getByTestId('stage3-add-to-whipleash-btn')).toBeEnabled();

    // Switch preview to Text mode to confirm fused Guitar chords & ASCII Tab render cleanly
    await page.getByTestId('preview-mode-text').click();
    await expect(page.getByTestId('preview-ascii-tab')).toContainText('Em');

    // Switch to Bass track and verify calm T3 demotion notice renders without any plumbing jargon
    await page.getByTestId('preview-track-select').selectOption('bass-4');
    await expect(page.getByTestId('stage3-detail-demoted-note')).toHaveText(
      'Switched to standard detail for this recording.',
    );

    expect(await getMainThreadIdbCalls(page)).toEqual([]);
    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });
});
