import { expect, test, type Page } from '@playwright/test';

async function assertNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement;
    return doc.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
}

test.describe('Phase 2.4.1-2: Visual Craft, Tablet/Mobile Ergonomics, Cold-Boot Funnel & Legal', () => {
  test('1. Tablet 768x1024 SongPage: sidebar defaults collapsed, opens as Esc Layer 1 overlay, Dual Split gated to >= 1024px', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 768, height: 1024 },
      hasTouch: true,
    });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:guideSeen', '1');
    });

    await page.goto('/songs/sample-song-wayfaring-stranger');
    await expect(page.getByTestId('desktop-song-header')).toBeVisible({ timeout: 20_000 });

    // Sidebar defaults collapsed at 768x1024 (zero docked sidebar crushing title)
    await expect(page.getByTestId('desktop-song-sidebar')).toHaveCount(0);
    await expect(page.getByTestId('tablet-song-sidebar-drawer')).toHaveCount(0);

    const titleInput = page.getByRole('textbox', { name: 'Song title' });
    const titleBox = await titleInput.boundingBox();
    expect(titleBox?.width ?? 0).toBeGreaterThanOrEqual(120);
    expect(titleBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    await assertNoHorizontalOverflow(page);

    // Toggle sidebar opens dismissible overlay drawer; Esc Layer 1 closes it
    await page.getByTestId('desktop-sidebar-toggle-btn').click();
    await expect(page.getByTestId('tablet-song-sidebar-drawer')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('tablet-song-sidebar-drawer')).toHaveCount(0);

    // Pop-Out at 768x1024 hides side-by-side Split 50/50
    await page.getByTestId('block-popout-btn-sample-block-ws-lyrics').click();
    await expect(page.getByTestId('universal-popout-side-desktop')).toBeVisible();
    await expect(page.getByTestId('popout-split-btn')).toHaveCount(0);

    // Resize up to 1440x900 -> Split 50/50 appears, opens Dual Split -> resize down to 768x1024 auto-collapses Pane B
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.getByTestId('popout-split-btn')).toBeVisible();
    await page.getByTestId('popout-split-btn').click();
    await page.getByTestId('split-pick-sample-block-ws-chords').click();
    await expect(page.getByTestId('popout-close-pane-b-btn')).toBeVisible();

    await page.setViewportSize({ width: 768, height: 1024 });
    await expect(page.getByTestId('popout-close-pane-b-btn')).toHaveCount(0);
    await expect(page.getByTestId('universal-popout-side-desktop')).toBeVisible();
    await expect(page.getByTestId('popout-split-btn')).toHaveCount(0);
    await assertNoHorizontalOverflow(page);

    // Verify coarse-pointer primary nav & toolbar touch targets >= 44px at 768x1024
    await page.goto('/library');
    await expect(page.getByTestId('library-sort-select')).toBeVisible({ timeout: 20_000 });
    const navHomeBox = await page
      .locator('nav[aria-label="Main navigation"] a', { hasText: 'Home' })
      .boundingBox();
    const sortBox = await page.getByTestId('library-sort-select').boundingBox();
    const listBtnBox = await page.getByTestId('library-view-list-btn').boundingBox();
    expect(navHomeBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(sortBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(listBtnBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(listBtnBox?.width ?? 0).toBeGreaterThanOrEqual(44);

    // Home at 768x1024: Bin pill does not overlap Unfiled folder row
    await page.goto('/');
    await expect(page.getByTestId('home-folder-row-unfiled')).toBeVisible();
    const binBox = await page.getByTestId('desktop-bin-pill').boundingBox();
    const unfiledBox = await page.getByTestId('home-folder-row-unfiled').boundingBox();
    expect(binBox).not.toBeNull();
    expect(unfiledBox).not.toBeNull();
    const overlaps =
      binBox!.x < unfiledBox!.x + unfiledBox!.width &&
      binBox!.x + binBox!.width > unfiledBox!.x &&
      binBox!.y < unfiledBox!.y + unfiledBox!.height &&
      binBox!.y + binBox!.height > unfiledBox!.y;
    expect(overlaps).toBe(false);

    expect(pageErrors).toEqual([]);
    await context.close();
  });

  test('2. Mobile 375x812 Stage Mode Score fit, Bar X/Y separation, >= 44px HUD & inline titles', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 375, height: 812 },
      hasTouch: true,
    });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:guideSeen', '1');
    });

    await page.goto('/songs/sample-song-cello-suite-prelude');
    const scoreMount = page.getByTestId('score-alphatab-mount');
    await expect(scoreMount.locator('svg').first()).toBeVisible({ timeout: 25_000 });

    // Inline Song Title & Element Title inputs meet >= 44px on mobile
    const songTitleBox = await page.getByRole('textbox', { name: 'Song title' }).boundingBox();
    const elemTitleBox = await page
      .getByRole('textbox', { name: 'Element title' })
      .first()
      .boundingBox();
    expect(songTitleBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    expect(elemTitleBox?.height ?? 0).toBeGreaterThanOrEqual(44);

    // Wait briefly for fit-width auto-scale re-render if triggered, then verify zero right clip
    await page.waitForTimeout(400);
    const normalFit = await page.evaluate(() => {
      const mount = document.querySelector<HTMLElement>('[data-testid="score-alphatab-mount"]');
      if (!mount) return { clipped: true, maxRight: 999, viewport: window.innerWidth };
      let maxRight = 0;
      for (const svg of Array.from(mount.querySelectorAll('svg'))) {
        maxRight = Math.max(maxRight, svg.getBoundingClientRect().right);
      }
      return {
        clipped: maxRight > window.innerWidth + 2,
        maxRight,
        viewport: window.innerWidth,
      };
    });
    expect(normalFit.clipped).toBe(false);
    await assertNoHorizontalOverflow(page);

    // Enter Stage Mode -> verify HUD buttons >= 44px, Bar X/Y does not overlap title/instrument text, and score fits 375px
    await page.getByTestId('mobile-stage-slot').click();
    await expect(page.getByTestId('stage-hud-mobile')).toBeVisible();

    const hudButtons = [
      page.getByTestId('mobile-metronome-slot'),
      page.getByTestId('stage-mobile-title-btn'),
      page.getByTestId('stage-mobile-autoscroll-btn'),
      page.getByTestId('stage-prev-song-btn'),
      page.getByTestId('stage-next-song-btn'),
    ];
    for (const btn of hudButtons) {
      const box = await btn.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
    }

    const barCounter = page.getByTestId('score-bar-counter').first();
    await expect(barCounter).toBeVisible();
    const barBox = await barCounter.boundingBox();
    const stageScoreCard = page.locator('[data-block-type="score"]').first();
    const leftTitleCol = stageScoreCard.locator('> div').first().locator('span').first();
    const leftBox = await leftTitleCol.boundingBox();
    if (barBox && leftBox) {
      expect(leftBox.x + leftBox.width).toBeLessThanOrEqual(barBox.x + 1);
    }

    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
    await context.close();
  });

  test('3. Cold-boot / & /audio-to-tab, precision readout, and /privacy + /terms >= 44px mobile ergonomics', async ({
    browser,
  }) => {
    // 3a. Mobile 375x812 cold-boot Home, Audio-to-Tab, and Legal routes
    const mobileCtx = await browser.newContext({
      viewport: { width: 375, height: 812 },
      hasTouch: true,
    });
    const mPage = await mobileCtx.newPage();
    const pageErrors: string[] = [];
    mPage.on('pageerror', (err) => pageErrors.push(err.message));

    await mPage.addInitScript(() => {
      localStorage.setItem('whipleash:guideSeen', '1');
    });

    // Home cold boot: About Whipleash collapsed, sample songs & Folders visible above fold, zero green Ready badge
    await mPage.goto('/');
    await expect(mPage.getByTestId('home-intro-panel')).toHaveCount(0);
    const recentList = mPage.getByTestId('home-recent-list');
    await expect(recentList).toBeVisible({ timeout: 20_000 });
    const recentBox = await recentList.boundingBox();
    expect(recentBox?.y ?? 999).toBeLessThan(300);
    await expect(recentList.getByText('Ready', { exact: true })).toHaveCount(0);
    await assertNoHorizontalOverflow(mPage);

    // /audio-to-tab cold boot: straight to Stage 1 with amber Choose file CTA and zero blocking modal
    await mPage.goto('/audio-to-tab');
    await expect(mPage.getByTestId('audio-to-tab-dropzone')).toBeVisible({ timeout: 20_000 });
    await expect(mPage.getByTestId('audio-to-tab-intro-modal')).toHaveCount(0);
    const chooseBg = await mPage
      .getByTestId('audio-to-tab-choose-file-btn')
      .evaluate((el) => window.getComputedStyle(el).backgroundColor);
    expect(['rgb(245, 158, 11)', 'rgb(180, 83, 9)']).toContain(chooseBg);

    // Sample riff -> header total duration matches End input precision (0:09.5)
    await mPage.getByTestId('audio-to-tab-sample-riff-btn').click();
    await expect(mPage.getByTestId('audio-trimmer-rack')).toBeVisible({ timeout: 20_000 });
    const headerDur = (await mPage.getByTestId('audio-trimmer-duration').textContent())?.trim();
    const endVal = await mPage.getByTestId('trimmer-end-input').inputValue();
    expect(headerDur).toBe(endVal);
    await assertNoHorizontalOverflow(mPage);

    // /privacy & /terms: zero decorative 40x40 header icon boxes, Last updated visible, links >= 44px
    for (const route of ['/privacy', '/terms']) {
      await mPage.goto(route);
      await expect(mPage.getByText('Last updated: December 2026')).toBeVisible();
      const headerIconBoxCount = await mPage.locator('header span.h-10.w-10').count();
      expect(headerIconBoxCount).toBe(0);

      const backBox = await mPage.getByRole('link', { name: 'Back to Whipleash' }).boundingBox();
      const returnBox = await mPage.getByRole('link', { name: 'Return to App' }).boundingBox();
      expect(backBox?.height ?? 0).toBeGreaterThanOrEqual(44);
      expect(returnBox?.height ?? 0).toBeGreaterThanOrEqual(44);
      await assertNoHorizontalOverflow(mPage);
    }

    await mobileCtx.close();

    // 3b. Desktop 1440x900 Outdoor Light: Mix stems active style + <= 1 solid amber CTA & uncapped duration precision
    const desktopCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      hasTouch: false,
      isMobile: false,
    });
    const dPage = await desktopCtx.newPage();
    dPage.on('pageerror', (err) => pageErrors.push(err.message));

    await dPage.addInitScript(() => {
      localStorage.setItem('whipleash:guideSeen', '1');
      localStorage.setItem('whipleash:theme', 'light');
    });

    await dPage.goto('/songs/sample-song-wayfaring-stranger');
    const mixTrigger = dPage.getByTestId('audio-mix-stems-trigger-sample-block-ws-audio');
    await expect(mixTrigger).toBeVisible({ timeout: 20_000 });
    await mixTrigger.click();
    await expect(dPage.getByTestId('stem-mix-popover-sample-block-ws-audio')).toBeVisible();

    const solidAmberCount = await dPage.evaluate(() => {
      const solidSet = new Set(['rgb(245, 158, 11)', 'rgb(180, 83, 9)']);
      let count = 0;
      for (const el of Array.from(document.querySelectorAll('button, a'))) {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (solidSet.has(window.getComputedStyle(el).backgroundColor)) count += 1;
      }
      return count;
    });
    expect(solidAmberCount).toBeLessThanOrEqual(1);

    // Desktop uncapped /audio-to-tab: header duration matches End input & selection summary precision
    await dPage.goto('/audio-to-tab');
    await dPage.getByTestId('audio-to-tab-sample-riff-btn').click();
    await expect(dPage.getByTestId('audio-trimmer-rack')).toBeVisible({ timeout: 20_000 });
    const dHeaderDur = (await dPage.getByTestId('audio-trimmer-duration').textContent())?.trim();
    const dSummary = (await dPage.getByTestId('trimmer-selection-summary').textContent())?.trim();
    expect(dHeaderDur).toMatch(/^\d+:\d{2}\.\d$/);
    expect(dSummary).toContain(`of ${dHeaderDur}`);

    await desktopCtx.close();
    expect(pageErrors).toEqual([]);
  });
});
