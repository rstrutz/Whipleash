import { expect, test, type Page } from '@playwright/test';

// Valid minimal 1x1 PNG (68 bytes) for deterministic cover downscaling in E2E
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function assertNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement;
    return doc.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
}

async function mockTemplateLookupRoutes(page: Page) {
  let coverFetchCount = 0;

  await page.route('https://itunes.apple.com/search*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify({
        resultCount: 2,
        results: [
          {
            trackId: 1440783617,
            trackName: 'Smells Like Teen Spirit',
            artistName: 'Nirvana',
            collectionName: 'Nevermind',
            trackTimeMillis: 301000,
            artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/mock/100x100bb.png',
            previewUrl: 'https://audio-ssl.itunes.apple.com/mock-preview.m4a',
          },
          {
            trackId: 1440783618,
            trackName: 'Come As You Are',
            artistName: 'Nirvana',
            collectionName: 'Nevermind',
            trackTimeMillis: 219000,
            artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/mock2/100x100bb.png',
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
      body: JSON.stringify([
        {
          id: 9001,
          trackName: 'Smells Like Teen Spirit',
          artistName: 'Nirvana',
          duration: 301,
          plainLyrics: 'Load up on guns, bring your friends\nIt is fun to lose and to pretend',
        },
      ]),
    });
  });

  await page.route('https://is1-ssl.mzstatic.com/**', async (route) => {
    coverFetchCount += 1;
    await route.fulfill({
      status: 200,
      contentType: 'image/png',
      headers: { 'access-control-allow-origin': '*' },
      body: Buffer.from(TINY_PNG_BASE64, 'base64'),
    });
  });

  // Deterministic silent preview failure (ensures zero external network hit & non-blocking create)
  await page.route('https://audio-ssl.itunes.apple.com/**', async (route) => {
    await route.fulfill({ status: 404, body: '' });
  });

  return {
    getCoverFetchCount: () => coverFetchCount,
  };
}

test.describe('Phase 2.4-2: Song Info Template Search & Bottom Tab Lookup Bar', () => {
  test('full template creation flow, mobile 375px ergonomics, persistent manual dismiss, and zero bar on Blank song', async ({
    page,
  }, testInfo) => {
    const isMobile = testInfo.project.name.includes('mobile');
    await page.addInitScript(() => {
      window.localStorage.setItem('whipleash:guideSeen', '1');
    });
    const mocks = await mockTemplateLookupRoutes(page);

    await page.goto('/library');
    await expect(page.getByTestId(isMobile ? 'mobile-plus-btn' : 'global-plus-btn')).toBeVisible();

    // 1. Open top-bar + dropdown -> verify Search song info template sits directly below New Song
    await page.getByTestId(isMobile ? 'mobile-plus-btn' : 'global-plus-btn').click();
    const templateItem = page.getByTestId('global-plus-search-template');
    await expect(templateItem).toBeVisible();
    await expect(templateItem).toHaveText('Search song info template');
    await templateItem.click();

    // 2. NewSongModal opens directly on Search template
    const modal = page.getByTestId('new-song-modal');
    await expect(modal).toBeVisible();
    await expect(modal.getByTestId('new-song-mode-template')).toHaveAttribute(
      'aria-selected',
      'true',
    );

    const searchInput = modal.getByTestId('template-search-input');
    await expect(searchInput).toBeVisible();
    await searchInput.fill('nirvana');

    // 3. Full-row clickable results appear with >= 44x44px mobile hit targets & 0px overflow
    const firstRow = modal.getByTestId('template-search-row').first();
    await expect(firstRow).toBeVisible();
    await expect(firstRow).toContainText('Smells Like Teen Spirit');
    await expect(firstRow).toContainText('Nirvana');
    await expect(firstRow).toContainText('5:01');

    if (isMobile) {
      await assertNoHorizontalOverflow(page);
      const rowBox = await firstRow.boundingBox();
      expect(rowBox).not.toBeNull();
      expect(rowBox!.height).toBeGreaterThanOrEqual(44);
      expect(rowBox!.width).toBeGreaterThanOrEqual(44);
    }

    // 4. Select result -> inline swap to Confirm step (zero nested modals)
    await firstRow.click();
    await expect(modal.getByTestId('template-confirm-form')).toBeVisible();
    await expect(modal.getByTestId('template-back-btn')).toHaveText('‹ Back to results');
    await expect(modal.locator('#template-song-title')).toHaveValue('Smells Like Teen Spirit');
    await expect(modal.locator('#template-song-artist')).toHaveValue('Nirvana');
    await expect(modal.locator('#template-song-duration')).toHaveValue('5:01');

    // Include lyrics checkbox appears and is default checked
    const includeLyrics = modal.getByTestId('template-include-lyrics-checkbox');
    await expect(includeLyrics).toBeVisible();
    await expect(includeLyrics).toBeChecked();

    // 5. Commit Create song -> lands on SongPage with pre-filled info, Lyrics block, cover, and bottom lookup bar
    await modal.getByTestId('new-song-submit-btn').click();
    await expect(page).toHaveURL(/\/songs\/[^/]+$/);
    await expect(modal).toBeHidden();
    expect(mocks.getCoverFetchCount()).toBeGreaterThanOrEqual(1);

    // Verify Lyrics starter block content exists on SongPage
    await expect(page.getByText('Load up on guns, bring your friends')).toBeVisible();

    // Verify 5-site template bottom horizontal tab lookup bar is visible
    const lookupBar = page.getByTestId('template-tab-lookup-bar');
    await expect(lookupBar).toBeVisible();
    await expect(lookupBar.getByTestId('template-lookup-link-ultimate-guitar')).toHaveText(
      'Ultimate Guitar',
    );
    await expect(lookupBar.getByTestId('template-lookup-link-songsterr')).toHaveText('Songsterr');
    await expect(lookupBar.getByTestId('template-lookup-link-musescore')).toHaveText('MuseScore');
    await expect(lookupBar.getByTestId('template-lookup-link-pisnicky-akordy')).toHaveText(
      'Písničky-Akordy',
    );
    await expect(lookupBar.getByTestId('template-lookup-link-youtube')).toHaveText('YouTube');

    // Check href encoding includes Artist + Title
    const ugHref = await lookupBar
      .getByTestId('template-lookup-link-ultimate-guitar')
      .getAttribute('href');
    expect(ugHref).toContain(encodeURIComponent('Nirvana Smells Like Teen Spirit'));

    const dismissBtn = lookupBar.getByTestId('template-lookup-dismiss-btn');
    await expect(dismissBtn).toHaveAttribute('aria-label', 'Dismiss tab links');

    if (isMobile) {
      await assertNoHorizontalOverflow(page);
      const dismissBox = await dismissBtn.boundingBox();
      expect(dismissBox).not.toBeNull();
      expect(dismissBox!.width).toBeGreaterThanOrEqual(44);
      expect(dismissBox!.height).toBeGreaterThanOrEqual(44);
      // Find tabs desktop label hidden on mobile
      await expect(lookupBar.getByText('Find tabs')).toBeHidden();
    } else {
      await expect(lookupBar.getByText('Find tabs')).toBeVisible();
    }

    // 6. Manual X dismiss hides bar and persists across reload
    await dismissBtn.click();
    await expect(lookupBar).toBeHidden();

    await page.reload();
    await expect(page.getByText('Load up on guns, bring your friends')).toBeVisible();
    await expect(page.getByTestId('template-tab-lookup-bar')).toHaveCount(0);

    // 7. Create a Blank song -> verify bottom tab lookup bar is ABSENT
    await page.goto('/library');
    await page.getByTestId(isMobile ? 'mobile-plus-btn' : 'global-plus-btn').click();
    await page.getByTestId('global-plus-new-song').click();

    const blankModal = page.getByTestId('new-song-modal');
    await expect(blankModal).toBeVisible();
    await expect(blankModal.getByTestId('new-song-mode-blank')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await blankModal.locator('#new-song-title').fill('Original Acoustic Sketch');
    await blankModal.getByTestId('new-song-submit-btn').click();

    await expect(page).toHaveURL(/\/songs\/[^/]+$/);
    await expect(page.getByTestId('empty-elements-state')).toBeVisible();
    await expect(page.getByTestId('template-tab-lookup-bar')).toHaveCount(0);
  });
});
