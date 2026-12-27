import { expect, test, type Locator, type Page } from '@playwright/test';

const BAND_SONG_URL = '/songs/sample-song-wayfaring-stranger';
const SCORE_SONG_URL = '/songs/sample-song-cello-suite-prelude';
const SCORE_BLOCK_ID = 'sample-block-bach-score';
const AUDIO_BLOCK_ID = 'sample-block-ws-audio';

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

/**
 * Verifies that an open Score Mix popover or bottom sheet paints strictly above
 * alphaTab's active `.at-cursor-bar`, `.at-cursor-beat`, and `.at-cursors` layer.
 * When the active cursor bounding box overlaps the open Score Mix panel, probes
 * `document.elementsFromPoint()` directly inside the overlap rectangle to guarantee
 * the topmost hit element belongs to Score Mix and never to alphaTab's cursor layer.
 */
async function assertScoreMixAbovePlaybackCursors(
  page: Page,
  scoreViewer: Locator,
  mixPanelTestId: 'score-mix-popover' | 'score-mix-sheet',
) {
  const mixPanel = page.getByTestId(mixPanelTestId).first();
  await expect(mixPanel).toBeVisible();

  const result = await scoreViewer.evaluate(
    (viewerEl, panelTestId) => {
      const panel = document.querySelector<HTMLElement>(`[data-testid="${panelTestId}"]`);
      const surface = viewerEl.querySelector<HTMLElement>('.alphatab-surface');
      const cursors = viewerEl.querySelector<HTMLElement>('.at-cursors');
      const barCursor = viewerEl.querySelector<HTMLElement>('.at-cursor-bar');
      const beatCursor = viewerEl.querySelector<HTMLElement>('.at-cursor-beat');

      if (!panel || !surface || !cursors || !barCursor || !beatCursor) {
        return {
          ok: false,
          reason: `missing elements: panel=${Boolean(panel)} surface=${Boolean(surface)} cursors=${Boolean(cursors)} bar=${Boolean(barCursor)} beat=${Boolean(beatCursor)}`,
        };
      }

      const surfaceStyle = getComputedStyle(surface);
      const cursorsStyle = getComputedStyle(cursors);
      const panelRect = panel.getBoundingClientRect();
      const barRect = barCursor.getBoundingClientRect();
      const beatRect = beatCursor.getBoundingClientRect();

      const intersect = (a: DOMRect, b: DOMRect) => {
        const left = Math.max(a.left, b.left);
        const right = Math.min(a.right, b.right);
        const top = Math.max(a.top, b.top);
        const bottom = Math.min(a.bottom, b.bottom);
        if (right <= left || bottom <= top) return null;
        return { x: (left + right) / 2, y: (top + bottom) / 2 };
      };

      const probePoints: Array<{ label: string; x: number; y: number }> = [];
      const barOverlap = intersect(panelRect, barRect);
      if (barOverlap) probePoints.push({ label: 'bar-overlap', ...barOverlap });
      const beatOverlap = intersect(panelRect, beatRect);
      if (beatOverlap) probePoints.push({ label: 'beat-overlap', ...beatOverlap });

      // Always probe the center of the Score Mix panel as well
      probePoints.push({
        label: 'panel-center',
        x: panelRect.left + panelRect.width / 2,
        y: panelRect.top + panelRect.height / 2,
      });

      const probes = probePoints.map((pt) => {
        const stack = document.elementsFromPoint(pt.x, pt.y);
        const topEl = stack[0] as HTMLElement | undefined;
        const topInPanel = Boolean(topEl && (topEl === panel || panel.contains(topEl)));
        const panelIdx = stack.findIndex((el) => el === panel || panel.contains(el));
        const cursorIdx = stack.findIndex(
          (el) => el === cursors || el === barCursor || el === beatCursor || cursors.contains(el),
        );
        return {
          label: pt.label,
          topInPanel,
          panelIdx,
          cursorIdx,
          topTag: topEl?.tagName ?? 'none',
          topClass: topEl?.className?.toString?.() ?? '',
        };
      });

      return {
        ok: true,
        surfaceIsolation: surfaceStyle.isolation,
        surfaceZIndex: surfaceStyle.zIndex,
        cursorsZIndex: cursorsStyle.zIndex,
        hadBarOverlap: Boolean(barOverlap),
        hadBeatOverlap: Boolean(beatOverlap),
        probes,
      };
    },
    mixPanelTestId,
  );

  expect(result.ok, (result as { reason?: string }).reason).toBe(true);
  if (!result.ok) return;

  expect(result.surfaceIsolation).toBe('isolate');
  expect(result.surfaceZIndex).toBe('0');
  expect(Number(result.cursorsZIndex)).toBeLessThan(50);

  for (const probe of result.probes ?? []) {
    expect(
      probe.topInPanel,
      `${probe.label}: expected Score Mix on top, got <${probe.topTag} class="${probe.topClass}">`,
    ).toBe(true);
    if (probe.cursorIdx !== -1) {
      expect(probe.panelIdx).toBeGreaterThanOrEqual(0);
      expect(probe.panelIdx).toBeLessThan(probe.cursorIdx);
    }
  }
}

test.describe('Phase 2.4.1-1: Real Studio Demo Audio & Score Mix Layering Fix', () => {
  test('1. Open Score Mix stays strictly above active playback highlight and beat cursor across Inline, Pop-Out Side Reader, Dual Split, and Dark/Light themes', async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    const isMobileViewport = testInfo.project.name.includes('mobile');
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:guideSeen', '1');
      localStorage.setItem('whipleash:theme', 'dark');
      localStorage.setItem('whipleash:followSystemTheme', '0');
    });

    await page.goto(SCORE_SONG_URL);
    await expect(page.getByTestId('score-bar-counter').first()).toContainText('Bar 1/8', {
      timeout: 25_000,
    });

    const inlineViewer = page.getByTestId(`score-viewer-${SCORE_BLOCK_ID}`);
    const mount = inlineViewer.locator('[data-testid="score-alphatab-mount"]');
    await expect(mount.locator('svg').first()).toBeVisible({ timeout: 20_000 });

    // Seek near the right half of the first system (bars 3-4) so the playback highlight & beat cursor
    // directly intersect the right-aligned Desktop Score Mix popover during active playback.
    const firstSvg = mount.locator('svg').first();
    const svgBox = await firstSvg.boundingBox();
    expect(svgBox).not.toBeNull();
    await page.mouse.click(svgBox!.x + svgBox!.width * 0.78, svgBox!.y + svgBox!.height * 0.55);

    const playBtn = inlineViewer.getByTestId(`score-play-btn-${SCORE_BLOCK_ID}`);
    await playBtn.click();

    const barCursor = mount.locator('.at-cursor-bar');
    const beatCursor = mount.locator('.at-cursor-beat');
    await expect(barCursor).toBeVisible({ timeout: 15_000 });
    await expect(beatCursor).toBeVisible({ timeout: 15_000 });

    const mixTestId = isMobileViewport ? 'score-mix-sheet' : 'score-mix-popover';

    // (a) Inline — Dark Studio
    await inlineViewer.getByTestId(`score-mix-trigger-${SCORE_BLOCK_ID}`).click();
    await assertScoreMixAbovePlaybackCursors(page, inlineViewer, mixTestId);

    // Esc Layer 1 closes Score Mix without stopping active playback
    await page.keyboard.press('Escape');
    await expect(page.getByTestId(mixTestId)).toHaveCount(0);
    await expect(inlineViewer).toHaveAttribute('data-playing', 'true');

    // (b) Inline — Outdoor Light
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'light');
    });
    await inlineViewer.getByTestId(`score-mix-trigger-${SCORE_BLOCK_ID}`).click();
    await assertScoreMixAbovePlaybackCursors(page, inlineViewer, mixTestId);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId(mixTestId)).toHaveCount(0);

    // Restore Dark Studio
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'dark');
    });

    // Pause inline before pop-out check (or keep playing on desktop pop-out)
    if (!isMobileViewport) {
      // (c) Desktop Pop-Out Side Reader
      await page.getByTestId(`block-popout-btn-${SCORE_BLOCK_ID}`).click();
      const sideReader = page.getByTestId('universal-popout-side-desktop');
      await expect(sideReader).toBeVisible();

      const popoutViewer = sideReader.getByTestId(`score-viewer-${SCORE_BLOCK_ID}`);
      await expect(popoutViewer.locator('[data-testid="score-alphatab-mount"] svg').first()).toBeVisible({
        timeout: 20_000,
      });

      const popoutPlayBtn = popoutViewer.getByTestId(`score-play-btn-${SCORE_BLOCK_ID}`);
      const alreadyPlaying = (await popoutViewer.getAttribute('data-playing')) === 'true';
      if (!alreadyPlaying) {
        await popoutPlayBtn.click();
      }
      await expect(popoutViewer.locator('.at-cursor-bar')).toBeVisible({ timeout: 15_000 });
      await expect(popoutViewer.locator('.at-cursor-beat')).toBeVisible({ timeout: 15_000 });

      await popoutViewer.getByTestId(`score-mix-trigger-${SCORE_BLOCK_ID}`).click();
      await assertScoreMixAbovePlaybackCursors(page, popoutViewer, 'score-mix-popover');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('score-mix-popover')).toHaveCount(0);

      // (d) Desktop Dual Split (50/50)
      await page.getByTestId('popout-split-btn').click();
      await page.getByTestId('split-pick-sample-block-bach-tab').click();
      const dualContainer = page.getByTestId('popout-dual-container');
      await expect(dualContainer).toBeVisible();

      const dualScoreViewer = dualContainer.getByTestId(`score-viewer-${SCORE_BLOCK_ID}`);
      await dualScoreViewer.getByTestId(`score-mix-trigger-${SCORE_BLOCK_ID}`).click();
      await assertScoreMixAbovePlaybackCursors(page, dualScoreViewer, 'score-mix-popover');
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('score-mix-popover')).toHaveCount(0);

      // Pause cleanly and verify Count-In toggle remains interactive
      const dualPlayBtn = dualScoreViewer.getByTestId(`score-play-btn-${SCORE_BLOCK_ID}`);
      if ((await dualScoreViewer.getAttribute('data-playing')) === 'true') {
        await dualPlayBtn.click();
      }
      const countInBtn = dualScoreViewer.getByTestId(`score-countin-btn-${SCORE_BLOCK_ID}`);
      await countInBtn.click();
      await expect(countInBtn).toHaveAttribute('aria-pressed', 'true');
    } else {
      // Mobile: pause cleanly
      await playBtn.click();
    }

    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });

  test('2. Upgraded Sample Pack (Cadillac studio band excerpt) + Rehearsal Setlist tuning switch + Audio to Tab real-guitar sample riff', async ({
    page,
  }, testInfo) => {
    test.setTimeout(60_000);
    const isMobileViewport = testInfo.project.name.includes('mobile');
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // 1. Fresh-profile Sample Pack via WelcomeModal
    await page.goto('/');
    const welcome = page.getByTestId('welcome-modal');
    await expect(welcome).toBeVisible({ timeout: 15_000 });
    await expect(welcome).toContainText('Cadillac');
    await welcome.getByTestId('welcome-explore-demo-btn').click();
    await expect(page).toHaveURL(new RegExp(`${BAND_SONG_URL}$`));

    // /songs/* stays strictly free of cross-origin isolation
    expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(false);

    // Verify upgraded Song 1 (Cadillac) lyrics, chords, saved loops, lead sheet, and playable duration
    await expect(page.getByText('baby in a Cadillac')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId(`audio-player-${AUDIO_BLOCK_ID}`)).toBeVisible();
    await expect(page.getByTestId('audio-loop-chip-sample-loop-ws-1')).toContainText('Chorus Hook');
    await expect(page.getByTestId('audio-loop-chip-sample-loop-ws-2')).toContainText(
      'Guitar Turnaround',
    );
    await expect(page.getByTestId('pdf-page-counter')).toContainText('1/1', { timeout: 15_000 });

    // Confirm real studio audio decodes with valid duration matching both saved loops (>= 21.2s)
    const audioDuration = await page.evaluate(async () => {
      const res = await fetch('/demo-assets/cadillac-excerpt.m4a');
      if (!res.ok) return -1;
      const buf = await res.arrayBuffer();
      const ctx = new AudioContext();
      try {
        const decoded = await ctx.decodeAudioData(buf);
        return decoded.duration;
      } finally {
        await ctx.close();
      }
    });
    expect(audioDuration).toBeGreaterThanOrEqual(21.0);
    expect(audioDuration).toBeLessThanOrEqual(22.0);

    if (!isMobileViewport) {
      // Desktop Mix stems button is ready on the upgraded band audio
      const mixTrigger = page.getByTestId(`audio-mix-stems-trigger-${AUDIO_BLOCK_ID}`);
      await expect(mixTrigger).toBeVisible();
      await expect(mixTrigger).toContainText('Mix stems');
    }
    await assertNoHorizontalOverflow(page);

    // 2. Rehearsal Setlist retains Cadillac -> Cello Suite No. 1 (Prelude) E Std -> Drop D switch
    await page.goto('/setlists/sample-setlist-rehearsal');
    await expect(page.getByText('Cadillac').locator('visible=true').first()).toBeVisible();
    await expect(
      page.getByText('Cello Suite No. 1 (Prelude)').locator('visible=true').first(),
    ).toBeVisible();
    await expect(page.getByTestId('tuning-switch-callout')).toContainText('E Std → Drop D');
    await assertNoHorizontalOverflow(page);

    // 3. /audio-to-tab retains COOP/COEP + 0 cold-boot Dexie and loads real-guitar sample-guitar-riff.m4a
    await instrumentMainThreadIndexedDb(page);
    await page.addInitScript(() => {
      localStorage.setItem('whipleash:audioToTabIntroSeen', '1');
    });
    await page.goto('/audio-to-tab');
    expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(true);
    expect(await getMainThreadIdbCalls(page)).toEqual([]);

    await page.getByTestId('audio-to-tab-sample-riff-btn').click();
    await expect(page.getByTestId('audio-trimmer-rack')).toBeVisible({ timeout: 20_000 });
    const endInputVal = await page.getByTestId('trimmer-end-input').inputValue();
    expect(endInputVal).toMatch(/^0:09\./);
    expect(await getMainThreadIdbCalls(page)).toEqual([]);
    await assertNoHorizontalOverflow(page);

    expect(pageErrors).toEqual([]);
  });
});
