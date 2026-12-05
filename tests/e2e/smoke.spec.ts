import { expect, test, type Page } from '@playwright/test';

async function assertNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement;
    return doc.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
}

test.describe('Whipleash V2.0 Pre-Release Smoke Suite', () => {
  test('standalone /privacy and /terms routes render zero WelcomeModal and zero WhipleashDB', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/privacy');
    await expect(page.getByRole('heading', { name: 'Privacy Policy' })).toBeVisible();
    await expect(page.getByTestId('welcome-modal')).toHaveCount(0);

    const dbNamesOnPrivacy = await page.evaluate(async () => {
      if (typeof indexedDB.databases === 'function') {
        const dbs = await indexedDB.databases();
        return dbs.map((d) => d.name).filter(Boolean);
      }
      return [];
    });
    expect(dbNamesOnPrivacy).not.toContain('WhipleashDB');

    await page.goto('/terms');
    await expect(page.getByRole('heading', { name: 'Terms of Use' })).toBeVisible();
    await expect(page.getByTestId('welcome-modal')).toHaveCount(0);
    await assertNoHorizontalOverflow(page);
    expect(errors).toEqual([]);
  });

  test('fresh-profile WelcomeModal, Demo Pack exploration, 3-tab Guide, and Clear/Restore Demo Content', async ({
    page,
  }, testInfo) => {
    const isMobileViewport = testInfo.project.name.includes('mobile');
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // 1. Fresh profile opens WelcomeModal with LED-free mark and CTAs
    await page.goto('/');
    const welcome = page.getByTestId('welcome-modal');
    await expect(welcome).toBeVisible();
    await expect(welcome.getByTestId('welcome-brand-mark')).toBeVisible();
    await expect(welcome.getByTestId('welcome-storage-disclosure')).toContainText('IndexedDB');
    await expect(welcome.getByTestId('welcome-connect-sync-btn')).toBeVisible();
    await expect(welcome.getByTestId('welcome-explore-demo-btn')).toBeVisible();

    // 2. Click [Explore Demo Song] -> sets whipleash:guideSeen='1' and opens Midnight Static (Demo)
    await welcome.getByTestId('welcome-explore-demo-btn').click();
    await expect(welcome).toHaveCount(0);
    await expect(page).toHaveURL(/\/songs\/sample-song-midnight-static$/);

    const guideSeen = await page.evaluate(() => localStorage.getItem('whipleash:guideSeen'));
    expect(guideSeen).toBe('1');

    // Verify Midnight Static (Demo) rich elements: Lyrics, Chords, Audio + 2 Saved Loops, PDF, Notes
    await expect(page.getByText('Streetlights humming on the')).toBeVisible();
    await expect(page.getByTestId('audio-player-sample-block-ms-audio')).toBeVisible();
    await expect(page.getByTestId('audio-loop-chip-sample-loop-ms-1')).toContainText('Verse Groove');
    await expect(page.getByTestId('audio-loop-chip-sample-loop-ms-2')).toContainText('Chorus Lift');
    await expect(page.getByTestId('pdf-page-counter')).toContainText('1/2', { timeout: 15_000 });
    await assertNoHorizontalOverflow(page);

    // 3. Reloading never re-shows WelcomeModal
    await page.reload();
    await expect(page.getByTestId('welcome-modal')).toHaveCount(0);
    await expect(page.getByText('Streetlights humming on the')).toBeVisible();

    // 4. Open Amber Horizon (Demo) -> verify alphaTab 8-bar Drop D SVG score + ASCII Tab
    await page.goto('/songs/sample-song-amber-horizon');
    await expect(page.getByTestId('score-bar-counter')).toContainText('Bar 1/8', {
      timeout: 20_000,
    });
    await expect(page.locator('[data-testid="score-alphatab-mount"] svg').first()).toBeVisible({
      timeout: 20_000,
    });
    await assertNoHorizontalOverflow(page);

    // 5. Open Friday Gig (Demo) Setlist -> verify both demo songs present
    await page.goto('/setlists/sample-setlist-friday-gig');
    await expect(
      page.getByText('Friday Gig (Demo)').locator('visible=true').first(),
    ).toBeVisible();
    await expect(
      page.getByText('Midnight Static (Demo)').locator('visible=true').first(),
    ).toBeVisible();
    await expect(
      page.getByText('Amber Horizon (Demo)').locator('visible=true').first(),
    ).toBeVisible();
    await assertNoHorizontalOverflow(page);

    // 6. Open 3-Tab Guide via ? (Desktop) or Mobile Tools sheet
    await page.goto('/');
    if (isMobileViewport) {
      await page.getByTestId('mobile-tools-tab-btn').click();
      await page.getByTestId('mobile-shortcuts-btn').click();
    } else {
      await page.getByTestId('desktop-shortcuts-btn').click();
    }

    const guide = page.getByTestId('shortcuts-modal');
    await expect(guide).toBeVisible();
    await expect(guide.getByTestId('guide-panel-quick-start')).toBeVisible();
    await expect(guide.getByTestId('guide-clear-demo-btn')).toBeVisible();

    await guide.getByTestId('guide-tab-shortcuts').click();
    await expect(guide.getByTestId('guide-panel-shortcuts')).toContainText('Bluetooth Foot Pedals');

    await guide.getByTestId('guide-tab-storage').click();
    await expect(guide.getByTestId('guide-ios-eviction-tip')).toContainText('7 days');

    // Esc Layer 1 dismisses Guide cleanly
    await page.keyboard.press('Escape');
    await expect(guide).toHaveCount(0);

    // 7. SettingsPage: verify iOS 7-day tip, quiet 1-line legal footer, Clear Demo Content (Bin = 0), and Restore
    await page.goto('/settings');
    await expect(page.getByTestId('settings-ios-storage-tip')).toContainText('7 days');
    await expect(page.getByText('5 files')).toBeVisible();

    const footer = page.getByTestId('settings-legal-footer');
    await expect(footer).toContainText('Whipleash v2.0.0');
    await expect(footer).toContainText('AGPL-3.0');
    await expect(footer).toContainText('Source');
    await expect(footer).toContainText('Third-Party Notices');
    await expect(footer).toContainText('Privacy');
    await expect(footer).toContainText('Terms');
    await assertNoHorizontalOverflow(page);

    const clearDemoBtn = page.getByTestId('settings-clear-demo-btn');
    await expect(clearDemoBtn).toBeVisible();
    await clearDemoBtn.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    if (isMobileViewport) {
      await clearDemoBtn.tap();
    } else {
      await clearDemoBtn.click();
    }
    await expect(page.getByTestId('settings-demo-notice')).toContainText('Cleared demo songs');
    await expect(page.getByTestId('settings-restore-demo-btn')).toBeVisible();

    // Verify Bin count stayed 0 (pure-local clear skips Bin)
    await expect(page.getByTestId('settings-bin-btn')).not.toContainText('1');
    await expect(page.getByTestId('settings-bin-btn')).not.toContainText('2');

    // Restore Demo Songs brings them back
    const restoreDemoBtn = page.getByTestId('settings-restore-demo-btn');
    await restoreDemoBtn.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    if (isMobileViewport) {
      await restoreDemoBtn.tap();
    } else {
      await restoreDemoBtn.click();
    }
    await expect(page.getByTestId('settings-demo-notice')).toContainText('Restored Demo Repertoire');
    await expect(page.getByTestId('settings-clear-demo-btn')).toBeVisible();

    // Library horizontal overflow check at 375px / 1440px
    await page.goto('/library');
    await expect(
      page.getByText('Midnight Static (Demo)').locator('visible=true').first(),
    ).toBeVisible();
    await assertNoHorizontalOverflow(page);

    expect(pageErrors).toEqual([]);
  });

  test('unfetched demo media viewed offline renders calm fallback card with zero crash', async ({
    page,
    context,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // Block /demo-assets/** on initial fresh visit so demo blobs remain unfetched
    await page.route('**/demo-assets/**', (route) => route.abort('internetdisconnected'));

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:guideSeen', '1');
    });

    await page.goto('/songs/sample-song-midnight-static');
    await expect(page.getByText('Streetlights humming on the')).toBeVisible();

    // Wait for both AudioBlock and lazy-loaded PdfViewerCore to render their demo fallback cards
    const offlineCards = page.getByTestId('demo-media-offline-card');
    await expect(offlineCards).toHaveCount(2, { timeout: 15_000 });

    // Switch browser context offline and verify calm copy remains rendered with zero errors
    await context.setOffline(true);
    await expect(offlineCards.nth(0)).toContainText('Demo media downloads on next online visit');
    await expect(offlineCards.nth(1)).toContainText('Demo media downloads on next online visit');
    expect(pageErrors).toEqual([]);
  });
});
