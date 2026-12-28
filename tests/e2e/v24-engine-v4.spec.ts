import { expect, test, type Page } from '@playwright/test';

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

async function seedCombinedTranscribeWeightsAndDraft(page: Page) {
  await page.evaluate(async () => {
    // 1. Seed 6 MB in Cache Storage (`whipleash-transcribe-v2`)
    const cache = await caches.open('whipleash-transcribe-v2');
    const cachePayload = new Uint8Array(6_000_000);
    await cache.put(
      'https://models.whipleash.app/models/v3/test-weight.onnx',
      new Response(cachePayload, {
        status: 200,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(cachePayload.byteLength),
        },
      }),
    );

    // 2. Seed 8 MB in OPFS (`whipleash-transcribe-opfs-v4`) when available
    let seededOpfs = false;
    if (navigator.storage && typeof navigator.storage.getDirectory === 'function') {
      try {
        const root = await navigator.storage.getDirectory();
        const dir = await root.getDirectoryHandle('whipleash-transcribe-opfs-v4', { create: true });
        const fh = await dir.getFileHandle('models__v4__shard.part00', { create: true });
        const writable = await fh.createWritable();
        await writable.write(new Uint8Array(8_000_000));
        await writable.close();
        seededOpfs = true;
      } catch {
        seededOpfs = false;
      }
    }

    // 3. Seed a recent draft in `whipleash-transcribe-drafts-v1` (must remain intact on clear)
    const draftsCache = await caches.open('whipleash-transcribe-drafts-v1');
    const draftPayload = JSON.stringify({
      version: 1,
      id: 'draft-keep-v4',
      title: 'Keep Me Riff',
      sourceFileName: 'keep.wav',
      sourceDurationSec: 4,
      selection: { startSec: 0, endSec: 4 },
      guitarTone: 'clean',
      recordingMode: 'solo',
      activeTrack: 'guitar-6',
      tracks: [
        {
          instrument: 'guitar-6',
          raw: {
            engineId: 'guitab_e25',
            backendUsed: 'wasm',
            durationSec: 4,
            notes: [],
            beats: { beatsSec: [], downbeatsSec: [], estimatedBpm: 120, confidence: 0.9 },
            elapsedMs: 10,
          },
          settings: {
            instrument: 'guitar-6',
            tuningId: 'guitar-standard',
            capo: 0,
            bpm: 120,
            meter: '4/4',
            timingGrid: '1/16',
            sensitivity: 50,
            letNotesRing: false,
            showChords: true,
            twoVoiceGuitar: true,
            vocalClef: 'treble',
            followTempoDrift: false,
            useDetectedFingerings: false,
            title: 'Keep Me Riff',
          },
          committedCleanup: null,
          scoreNotation: '',
          asciiTab: '',
          totalNoteCount: 0,
          barCount: 1,
        },
      ],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    await draftsCache.put(
      `${location.origin}/_whipleash-recent-drafts/draft-keep-v4.json`,
      new Response(draftPayload, {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      }),
    );

    (window as Window & { __seededOpfs?: boolean }).__seededOpfs = seededOpfs;
  });
}

test.describe('Phase 2.4-3 Engine V4 Foundation: Cold Boot Isolation & Unified Storage Cleanup', () => {
  test('1. /audio-to-tab cold boot: 0 indexedDB.open(), crossOriginIsolated === true, auto-hidden at 0 MB, combined Cache+OPFS display & clear leaving drafts intact', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await instrumentMainThreadIndexedDb(page);
    await page.goto('/audio-to-tab');

    // Cold boot: crossOriginIsolated === true, 0 indexedDB.open(), lands straight on Stage 1 (no blocking modal)
    expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(true);
    expect(await getMainThreadIdbCalls(page)).toEqual([]);

    const introModal = page.getByTestId('audio-to-tab-intro-modal');
    await expect(introModal).toHaveCount(0);
    await expect(page.getByTestId('audio-to-tab-dropzone')).toBeVisible();

    // Open ? modal -> cached models row is auto-hidden at 0 MB
    await page.getByTestId('audio-to-tab-help-btn').click();
    await expect(introModal).toBeVisible();
    await expect(introModal.getByTestId('audio-to-tab-cached-models-row')).toHaveCount(0);
    await introModal.getByTestId('audio-to-tab-intro-got-it').click();
    await expect(introModal).toHaveCount(0);

    // Seed combined Cache Storage (6 MB) + OPFS (8 MB) weights + recent draft
    await seedCombinedTranscribeWeightsAndDraft(page);
    const seededOpfs = await page.evaluate(
      () => (window as Window & { __seededOpfs?: boolean }).__seededOpfs === true,
    );

    // Reopen ? modal -> displays combined total under exact copy "Downloaded transcription tools · X MB · Clear"
    await page.getByTestId('audio-to-tab-help-btn').click();
    await expect(introModal).toBeVisible();
    const row = introModal.getByTestId('audio-to-tab-cached-models-row');
    await expect(row).toBeVisible();
    await expect(row).toContainText('Downloaded transcription tools');
    await expect(introModal.getByTestId('audio-to-tab-cached-models-size')).toHaveText(
      seededOpfs ? '14 MB' : '6 MB',
    );
    const clearBtn = introModal.getByTestId('audio-to-tab-clear-models-btn');
    await expect(clearBtn).toHaveText('Clear');

    // Inline clear removes Cache Storage + OPFS weights cleanly while leaving whipleash-transcribe-drafts-v1 intact
    await clearBtn.click();
    await expect(row).toHaveCount(0);

    const postClear = await page.evaluate(async () => {
      const cacheNames = await caches.keys();
      let opfsHasBucket = false;
      if (navigator.storage && typeof navigator.storage.getDirectory === 'function') {
        try {
          const root = await navigator.storage.getDirectory();
          await root.getDirectoryHandle('whipleash-transcribe-opfs-v4', { create: false });
          opfsHasBucket = true;
        } catch {
          opfsHasBucket = false;
        }
      }
      return {
        hasV2: cacheNames.includes('whipleash-transcribe-v2'),
        hasDrafts: cacheNames.includes('whipleash-transcribe-drafts-v1'),
        opfsHasBucket,
      };
    });
    expect(postClear.hasV2).toBe(false);
    expect(postClear.opfsHasBucket).toBe(false);
    expect(postClear.hasDrafts).toBe(true);

    // Still strictly 0 indexedDB.open() calls on /audio-to-tab
    expect(await getMainThreadIdbCalls(page)).toEqual([]);
    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });

  test('2. SettingsPage: auto-hides Transcription tools at 0 MB, displays combined Cache+OPFS total when populated, clears inline (>= 44px mobile tap target, 0px overflow)', async ({
    page,
  }, testInfo) => {
    const isMobileViewport = testInfo.project.name.includes('mobile');
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:guideSeen', '1');
    });

    await page.goto('/settings');
    await expect(page.getByRole('heading', { name: 'Device Storage' })).toBeVisible({
      timeout: 20_000,
    });

    // At 0 MB -> strictly auto-hidden
    await expect(page.getByTestId('settings-transcription-tools-row')).toHaveCount(0);
    await assertNoHorizontalOverflow(page);

    // Seed combined Cache Storage (6 MB) + OPFS (8 MB) weights + recent draft, then reload Settings
    await seedCombinedTranscribeWeightsAndDraft(page);
    const seededOpfs = await page.evaluate(
      () => (window as Window & { __seededOpfs?: boolean }).__seededOpfs === true,
    );

    await page.reload();
    await expect(page.getByRole('heading', { name: 'Device Storage' })).toBeVisible({
      timeout: 20_000,
    });

    const row = page.getByTestId('settings-transcription-tools-row');
    await expect(row).toBeVisible();
    await expect(row).toContainText('Transcription tools');
    await expect(page.getByTestId('settings-transcription-tools-size')).toHaveText(
      seededOpfs ? '13.4 MB' : '5.72 MB',
    );

    const clearBtn = page.getByTestId('settings-transcription-tools-clear-btn');
    await expect(clearBtn).toHaveText('Clear');
    if (isMobileViewport) {
      const box = await clearBtn.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
    }

    // Inline clear removes weights immediately with zero nested modal and preserves recent drafts
    await clearBtn.click();
    await expect(row).toHaveCount(0);
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);

    const draftsPreserved = await page.evaluate(async () => {
      const names = await caches.keys();
      return (
        names.includes('whipleash-transcribe-drafts-v1') &&
        !names.includes('whipleash-transcribe-v2')
      );
    });
    expect(draftsPreserved).toBe(true);

    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });
});
