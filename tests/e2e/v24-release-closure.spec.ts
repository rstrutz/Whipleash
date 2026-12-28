import { expect, test, type Page } from '@playwright/test';

async function assertNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement;
    return doc.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
}

function srgbToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function relativeLuminance(rgb: [number, number, number]): number {
  return (
    0.2126 * srgbToLinear(rgb[0]) +
    0.7152 * srgbToLinear(rgb[1]) +
    0.0722 * srgbToLinear(rgb[2])
  );
}

function contrastRatio(fg: [number, number, number], bg: [number, number, number]): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function parseCssRgba(css: string): [number, number, number, number] {
  const match = css.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
  if (!match) {
    throw new Error(`Unable to parse CSS color: ${css}`);
  }
  return [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    match[4] !== undefined ? Number(match[4]) : 1,
  ];
}

function compositeOver(
  fg: [number, number, number, number],
  bg: [number, number, number],
): [number, number, number] {
  const a = fg[3];
  return [
    fg[0] * a + bg[0] * (1 - a),
    fg[1] * a + bg[1] * (1 - a),
    fg[2] * a + bg[2] * (1 - a),
  ];
}

async function seedDeviceStorageRows(page: Page) {
  await page.evaluate(async () => {
    // 1. Seed Transcription tools cache (`whipleash-transcribe-v2`)
    const tCache = await caches.open('whipleash-transcribe-v2');
    const tPayload = new Uint8Array(4_000_000);
    await tCache.put(
      'https://models.whipleash.app/models/v3/test-closure.onnx',
      new Response(tPayload, {
        status: 200,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(tPayload.byteLength),
        },
      }),
    );

    // 2. Seed Practice stems fallback cache (`whipleash-song-stems-fallback-v1`)
    const sCache = await caches.open('whipleash-song-stems-fallback-v1');
    const stemIds = ['vocals', 'guitar', 'bass', 'piano', 'drums', 'other'] as const;
    const stemBytes = new Uint8Array(500_000);
    const stemSizes: Record<string, number> = {};
    for (const id of stemIds) {
      stemSizes[id] = stemBytes.byteLength;
      await sCache.put(
        `https://stems.whipleash.local/v1/media-closure-1/${id}.bin`,
        new Response(stemBytes, {
          status: 200,
          headers: {
            'Content-Type': 'audio/wav',
            'Content-Length': String(stemBytes.byteLength),
          },
        }),
      );
    }
    const meta = {
      version: 1,
      mediaId: 'media-closure-1',
      codec: 'wav-pcm16',
      mimeType: 'audio/wav',
      sampleRate: 44100,
      durationSec: 12,
      totalBytes: stemBytes.byteLength * stemIds.length,
      stemSizes,
      createdAt: Date.now(),
      lastAccessedAt: Date.now(),
    };
    await sCache.put(
      'https://stems.whipleash.local/v1/media-closure-1/meta.json',
      new Response(JSON.stringify(meta), {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      }),
    );
  });
}

test.describe('Phase 2.4-7 Release Closure Regressions (F-02, F-03, F-04, F-08)', () => {
  test('F-02 & F-03: 768x1024 coarse-pointer tablet & 375x812 mobile hit targets (>= 44px)', async ({
    page,
  }, testInfo) => {
    const isMobileProject = testInfo.project.name.includes('mobile');
    test.skip(!isMobileProject, 'Mobile & coarse-pointer tablet ergonomics suite');

    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:guideSeen', '1');
    });

    await page.route('https://itunes.apple.com/search*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify({
          resultCount: 1,
          results: [
            {
              trackId: 99001,
              trackName: 'Everlong',
              artistName: 'Foo Fighters',
              collectionName: 'The Colour and the Shape',
              trackTimeMillis: 250000,
            },
          ],
        }),
      });
    });
    await page.route('https://lrclib.net/api/search*', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify([]),
      });
    });

    const viewportsToCheck: Array<{ width: number; height: number; label: string; checkFineMdCoarse: boolean }> =
      testInfo.project.name === 'chromium-mobile'
        ? [
            { width: 375, height: 812, label: '375x812 mobile', checkFineMdCoarse: false },
            { width: 768, height: 1024, label: '768x1024 coarse tablet', checkFineMdCoarse: true },
          ]
        : [{ width: 375, height: 812, label: '375x812 mobile', checkFineMdCoarse: false }];

    await page.goto('/settings');
    await expect(page.getByRole('heading', { name: 'Device Storage' })).toBeVisible({
      timeout: 20_000,
    });
    await seedDeviceStorageRows(page);

    for (const vp of viewportsToCheck) {
      await page.setViewportSize({ width: vp.width, height: vp.height });

      // F-02: Settings Device Storage clear buttons >= 44x44px
      await page.goto('/settings');
      await expect(page.getByTestId('settings-transcription-tools-clear-btn')).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByTestId('settings-practice-stems-clear-btn')).toBeVisible({
        timeout: 15_000,
      });

      if (vp.checkFineMdCoarse) {
        const isCoarse = await page.evaluate(
          () => !window.matchMedia('(min-width: 768px) and (hover: hover) and (pointer: fine)').matches,
        );
        expect(isCoarse, '768x1024 chromium-mobile context must be coarse pointer').toBe(true);
      }

      for (const testId of [
        'settings-transcription-tools-clear-btn',
        'settings-practice-stems-clear-btn',
      ]) {
        const box = await page.getByTestId(testId).boundingBox();
        expect(box, `${testId} visible at ${vp.label}`).not.toBeNull();
        expect(box!.height, `${testId} height >= 44px at ${vp.label}`).toBeGreaterThanOrEqual(44);
        expect(box!.width, `${testId} width >= 44px at ${vp.label}`).toBeGreaterThanOrEqual(44);
      }
      await assertNoHorizontalOverflow(page);

      // F-03: NewSongModal Template Confirm step inputs & Folder <select> >= 44px tall
      await page.goto('/library');
      const plusBtn =
        vp.width < 768
          ? page.getByTestId('mobile-plus-btn')
          : page.getByTestId('global-plus-btn');
      await plusBtn.click();
      await page.getByTestId('global-plus-search-template').click();

      const modal = page.getByTestId('new-song-modal');
      await expect(modal).toBeVisible();
      await modal.getByTestId('template-search-input').fill('everlong');
      const firstRow = modal.getByTestId('template-search-row').first();
      await expect(firstRow).toBeVisible();
      await firstRow.click();

      await expect(modal.getByTestId('template-confirm-form')).toBeVisible();
      for (const selector of [
        '#template-song-title',
        '#template-song-artist',
        '#template-song-duration',
        '#template-song-bpm',
        '#template-song-key',
        '#template-song-folder',
      ]) {
        const box = await modal.locator(selector).boundingBox();
        expect(box, `${selector} visible at ${vp.label}`).not.toBeNull();
        expect(box!.height, `${selector} height >= 44px at ${vp.label}`).toBeGreaterThanOrEqual(44);
      }
      await assertNoHorizontalOverflow(page);
      await page.keyboard.press('Escape');
      await expect(modal).toHaveCount(0);
    }

    expect(pageErrors).toEqual([]);
  });

  test('F-04: Outdoor Light omits healthy Ready badge on / while --success-text keeps #065F46 >= 6.0:1 WCAG contrast on Ready filter chip', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:guideSeen', '1');
      localStorage.setItem('whipleash:theme', 'light');
      localStorage.setItem('whipleash:followSystemTheme', '0');
    });

    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.getByTestId('home-recent-list')).toBeVisible({ timeout: 20_000 });
    // Exception-only status badges (Law #17): healthy Ready rows on Home stay unadorned
    await expect(page.getByTestId('home-recent-list').getByText('Ready', { exact: true })).toHaveCount(0);

    // Verify Outdoor Light success token contrast (>= 6.0:1) on active Ready filter chip in Library
    await page.goto('/library');
    await page.getByTestId('library-filter-drawer-btn').click();
    await page.getByTestId('status-filter-ready').click();
    await page.getByTestId('library-filter-drawer-btn').click();

    const readyChip = page.getByTestId('library-active-filter-chips').getByText('Status: Ready');
    await expect(readyChip).toBeVisible({ timeout: 20_000 });

    const badgeColors = await readyChip.evaluate((el) => {
      const btn = el.closest('button') ?? el;
      const style = window.getComputedStyle(btn);
      const surfaceBg = window.getComputedStyle(document.documentElement).getPropertyValue('--bg-surface-1').trim();
      return {
        color: style.color,
        backgroundColor: style.backgroundColor,
        surfaceBg,
      };
    });

    expect(badgeColors.color).toBe('rgb(6, 95, 70)');
    const fgRgba = parseCssRgba(badgeColors.color);
    const bgRgba = parseCssRgba(badgeColors.backgroundColor);

    const onSurface1 = compositeOver(bgRgba, [244, 244, 245]); // #F4F4F5
    const onWhite = compositeOver(bgRgba, [255, 255, 255]); // #FFFFFF

    const ratioSurface1 = contrastRatio([fgRgba[0], fgRgba[1], fgRgba[2]], onSurface1);
    const ratioWhite = contrastRatio([fgRgba[0], fgRgba[1], fgRgba[2]], onWhite);

    expect(ratioSurface1).toBeGreaterThanOrEqual(6.0);
    expect(ratioWhite).toBeGreaterThanOrEqual(6.0);

    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });

  test('F-08: Desktop StemMixPopover displays ~70 MB on T1 CPU and ~350 MB on T2 WebGPU', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name.includes('mobile'), 'Desktop-only Mix stems prompt check');

    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const songUrl = '/songs/sample-song-wayfaring-stranger';
    const blockId = 'sample-block-ws-audio';

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:guideSeen', '1');
    });

    await page.goto(songUrl);
    await expect(page.getByTestId(`audio-player-${blockId}`)).toBeVisible({ timeout: 20_000 });

    // 1. Seed T1 CPU tier -> expects ~70 MB copy + slow-CPU note
    await page.evaluate(() => {
      localStorage.setItem(
        'whipleash:hwCapabilityCache',
        JSON.stringify({
          version: 1,
          tier: 'T1',
          probedAt: Date.now(),
          demotions: {},
        }),
      );
    });
    await page.reload();
    await expect(page.getByTestId(`audio-mix-stems-trigger-${blockId}`)).toBeVisible({
      timeout: 20_000,
    });
    await page.getByTestId(`audio-mix-stems-trigger-${blockId}`).click();
    await expect(page.getByTestId(`stem-mix-prompt-${blockId}`)).toHaveText(
      'Downloads separation tools once on this computer (~70 MB) and splits this track into 6 practice stems.',
    );
    await expect(page.getByTestId(`stem-mix-slow-note-${blockId}`)).toBeVisible();
    await page.keyboard.press('Escape');

    // 2. Seed T2 WebGPU tier (with high-RAM default) -> expects ~350 MB copy + no slow-CPU note
    await page.evaluate(() => {
      localStorage.setItem(
        'whipleash:hwCapabilityCache',
        JSON.stringify({
          version: 1,
          tier: 'T2',
          probedAt: Date.now(),
          demotions: {},
        }),
      );
    });
    await page.reload();
    await expect(page.getByTestId(`audio-mix-stems-trigger-${blockId}`)).toBeVisible({
      timeout: 20_000,
    });
    await page.getByTestId(`audio-mix-stems-trigger-${blockId}`).click();
    await expect(page.getByTestId(`stem-mix-prompt-${blockId}`)).toHaveText(
      'Downloads separation tools once on this computer (~350 MB) and splits this track into 6 practice stems.',
    );
    await expect(page.getByTestId(`stem-mix-slow-note-${blockId}`)).toHaveCount(0);

    expect(pageErrors).toEqual([]);
  });
});
