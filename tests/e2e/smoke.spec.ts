import { expect, test, type Page } from '@playwright/test';

async function assertNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement;
    return doc.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
}

test.describe('Whipleash V2.1.0 Smoke Suite', () => {
  test('standalone /privacy and /terms routes render zero WelcomeModal and zero WhipleashDB', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto('/privacy');
    await expect(page.getByRole('heading', { name: 'Privacy Policy' })).toBeVisible();
    await expect(page.getByTestId('welcome-modal')).toHaveCount(0);
    await expect(page.getByTestId('privacy-autofill-disclosure')).toBeVisible();
    await expect(page.getByTestId('privacy-audio-to-tab-disclosure')).toBeVisible();
    await expect(page.getByRole('heading', { name: /Microsoft OneDrive/i })).toBeVisible();
    await expect(page.getByRole('heading', { name: /Self-Hosted WebDAV/i })).toBeVisible();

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

  test('fresh-profile WelcomeModal, Public-Domain Sample Pack, 3-tab Guide, and Clear/Restore Sample Songs', async ({
    page,
  }, testInfo) => {
    const isMobileViewport = testInfo.project.name.includes('mobile');
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // 1. Fresh profile opens WelcomeModal with 3-row rack & local storage disclosure
    await page.goto('/');
    const welcome = page.getByTestId('welcome-modal');
    await expect(welcome).toBeVisible();
    await expect(welcome.getByTestId('welcome-storage-disclosure')).toContainText('Stored on This Device');
    await expect(welcome.getByTestId('welcome-storage-disclosure')).toContainText('No account required');
    await expect(welcome.getByTestId('welcome-connect-sync-btn')).toBeVisible();
    await expect(welcome.getByTestId('welcome-explore-demo-btn')).toBeVisible();

    // 2. Click [Open Sample Song] -> sets whipleash:guideSeen='1' and opens Cadillac
    await welcome.getByTestId('welcome-explore-demo-btn').click();
    await expect(welcome).toHaveCount(0);
    await expect(page).toHaveURL(/\/songs\/sample-song-wayfaring-stranger$/);

    const guideSeen = await page.evaluate(() => localStorage.getItem('whipleash:guideSeen'));
    expect(guideSeen).toBe('1');

    // Verify Cadillac elements: Lyrics, Chords, Audio + 2 Saved Loops, 1-page PDF, Notes
    await expect(page.getByText('baby in a Cadillac')).toBeVisible();
    await expect(page.getByTestId('audio-player-sample-block-ws-audio')).toBeVisible();
    await expect(page.getByTestId('audio-loop-chip-sample-loop-ws-1')).toContainText('Chorus Hook');
    await expect(page.getByTestId('audio-loop-chip-sample-loop-ws-2')).toContainText('Guitar Turnaround');
    await expect(page.getByTestId('pdf-page-counter')).toContainText('1/1', { timeout: 15_000 });
    await assertNoHorizontalOverflow(page);

    // 3. Reloading never re-shows WelcomeModal
    await page.reload();
    await expect(page.getByTestId('welcome-modal')).toHaveCount(0);
    await expect(page.getByText('baby in a Cadillac')).toBeVisible();

    // 4. Open Cello Suite No. 1 (Prelude) -> verify alphaTab 8-bar Drop D SVG score + ASCII Tab + Chords
    await page.goto('/songs/sample-song-cello-suite-prelude');
    await expect(page.getByTestId('score-bar-counter')).toContainText('Bar 1/8', {
      timeout: 20_000,
    });
    await expect(page.locator('[data-testid="score-alphatab-mount"] svg').first()).toBeVisible({
      timeout: 20_000,
    });
    await assertNoHorizontalOverflow(page);

    // 5. Open Rehearsal Setlist -> verify both sample songs & tuning switch callout
    await page.goto('/setlists/sample-setlist-rehearsal');
    await expect(
      page.getByText('Rehearsal Setlist').locator('visible=true').first(),
    ).toBeVisible();
    await expect(
      page.getByText('Cadillac').locator('visible=true').first(),
    ).toBeVisible();
    await expect(
      page.getByText('Cello Suite No. 1 (Prelude)').locator('visible=true').first(),
    ).toBeVisible();
    await expect(page.getByTestId('tuning-switch-callout')).toContainText('E Std → Drop D');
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

    // Esc Layer 1 dismisses Guide
    await page.keyboard.press('Escape');
    await expect(guide).toHaveCount(0);

    // 7. SettingsPage: verify iOS 7-day note, 1-line legal footer, Clear Sample Songs (Bin = 0), and Restore
    await page.goto('/settings');
    await expect(page.getByTestId('settings-ios-storage-tip')).toContainText('7 days');
    await expect(page.getByText('5 files')).toBeVisible();

    const footer = page.getByTestId('settings-legal-footer');
    await expect(footer).toContainText('Whipleash v2.4.1');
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
    await expect(page.getByTestId('settings-demo-notice')).toContainText('Cleared sample songs');
    await expect(page.getByTestId('settings-restore-demo-btn')).toBeVisible();

    // Verify Bin count stayed 0 (pure-local clear skips Bin)
    await expect(page.getByTestId('settings-bin-btn')).not.toContainText('1');
    await expect(page.getByTestId('settings-bin-btn')).not.toContainText('2');

    // Restore Sample Songs brings them back
    const restoreDemoBtn = page.getByTestId('settings-restore-demo-btn');
    await restoreDemoBtn.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    if (isMobileViewport) {
      await restoreDemoBtn.tap();
    } else {
      await restoreDemoBtn.click();
    }
    await expect(page.getByTestId('settings-demo-notice')).toContainText('Restored Sample Songs');
    await expect(page.getByTestId('settings-clear-demo-btn')).toBeVisible();

    // Library horizontal overflow check at 375px / 1440px
    await page.goto('/library');
    await expect(
      page.getByText('Cadillac').locator('visible=true').first(),
    ).toBeVisible();
    await assertNoHorizontalOverflow(page);

    expect(pageErrors).toEqual([]);
  });

  test('unfetched sample media viewed offline renders fallback card with zero crash', async ({
    page,
    context,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // Block /demo-assets/** on initial fresh visit so sample blobs remain unfetched
    await page.route('**/demo-assets/**', (route) => route.abort('internetdisconnected'));

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:guideSeen', '1');
    });

    await page.goto('/songs/sample-song-wayfaring-stranger');
    await expect(page.getByText('baby in a Cadillac')).toBeVisible();

    // Wait for both AudioBlock and lazy-loaded PdfViewerCore to render their offline fallback cards
    const offlineCards = page.getByTestId('demo-media-offline-card');
    await expect(offlineCards).toHaveCount(2, { timeout: 15_000 });

    // Switch browser context offline and verify fallback copy remains rendered with zero errors
    await context.setOffline(true);
    await expect(offlineCards.nth(0)).toContainText('Demo media downloads on next online visit');
    await expect(offlineCards.nth(1)).toContainText('Demo media downloads on next online visit');
    expect(pageErrors).toEqual([]);
  });

  test('HomePage dismissible intro, collapsed update log, and endingNote transpose/bake parity', async ({
    page,
  }, testInfo) => {
    const isMobileViewport = testInfo.project.name.includes('mobile');
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:guideSeen', '1');
    });

    await page.goto('/');

    // 1. Intro box is collapsed by default on cold boot so Recent Songs / Folders render immediately above the fold
    const introPanel = page.getByTestId('home-intro-panel');
    await expect(introPanel).toHaveCount(0);
    await expect(page.getByTestId('home-recent-list')).toBeVisible();
    await expect(page.getByTestId('home-reopen-intro-btn')).toBeVisible();

    // Update log is collapsed by default at the bottom
    const updateToggle = page.getByTestId('home-update-log-toggle');
    await expect(updateToggle).toBeVisible();
    await expect(updateToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('home-update-log-body')).toHaveCount(0);
    await assertNoHorizontalOverflow(page);

    // Open intro via About Whipleash button -> verify content & persistence -> Hide persists across reload
    await page.getByTestId('home-reopen-intro-btn').click();
    await expect(introPanel).toBeVisible();
    await expect(introPanel).toContainText('About Whipleash');
    await expect(introPanel).toContainText('your own cloud storage');
    await expect(introPanel.locator('a[href="mailto:support@whipleash.app"]')).toBeVisible();
    await expect(
      introPanel.locator('a[href="https://github.com/rstrutz/Whipleash"]'),
    ).toBeVisible();
    const reopenedFlag = await page.evaluate(() =>
      localStorage.getItem('whipleash:homeIntroDismissed'),
    );
    expect(reopenedFlag).toBe('0');

    await page.getByTestId('home-intro-hide-btn').click();
    await expect(introPanel).toHaveCount(0);
    const dismissedFlag = await page.evaluate(() =>
      localStorage.getItem('whipleash:homeIntroDismissed'),
    );
    expect(dismissedFlag).toBe('1');
    await expect(page.getByTestId('home-reopen-intro-btn')).toBeVisible();

    await page.reload();
    await expect(page.getByTestId('home-intro-panel')).toHaveCount(0);
    await expect(page.getByTestId('home-reopen-intro-btn')).toBeVisible();

    // Expand update log -> parsed CHANGELOG.md releases render without dev jargon
    await expect(updateToggle).toContainText('v2.4.1');
    await updateToggle.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await updateToggle.click();
    await expect(updateToggle).toHaveAttribute('aria-expanded', 'true');
    const updateBody = page.getByTestId('home-update-log-body');
    await expect(updateBody).toBeVisible();
    await expect(updateBody).toContainText('v2.4.1');
    await expect(updateBody).toContainText('Studio-Recorded Sample Pack');
    await expect(updateBody).toContainText('v2.4.0');
    await expect(updateBody).toContainText('Song Info Template Search');
    await expect(updateBody).toContainText('v2.3.0');
    await expect(updateBody).toContainText('8-Instrument Audio to Tab');
    await expect(updateBody.getByRole('link', { name: 'View full changelog on GitHub' })).toBeVisible();
    const updateBodyText = await updateBody.innerText();
    expect(updateBodyText).not.toMatch(
      /schemaVersion|Dexie|IndexedDB|sonivox\.sf2|CHANGELOG\.md|AudioCoordinator|PKCE|ID3|oEmbed|bookmarklet|SigV4|CORS|MediaRecorder|OfflineAudioContext|showDirectoryPicker|showSaveFilePicker|injectManifest|share_target|PROPFIND|Zip64|ONNX|WASM|WebGPU|Viterbi|spectrogram|Basic Pitch|Beat This|alphaTex|Gp7Exporter|inference|logits|CQT|PCM|SharedArrayBuffer|MuScriptor|SCNet-XL|LarsNet|OPFS|iTunes|LRCLIB/i,
    );
    await assertNoHorizontalOverflow(page);

    // 2. Create song with Ending Note in NewSongModal -> verify live Transpose + atomic Bake persistence
    if (isMobileViewport) {
      await page.getByTestId('mobile-plus-btn').click();
    } else {
      await page.getByTestId('global-plus-btn').click();
    }
    await page.getByTestId('global-plus-new-song').click();

    const modal = page.getByTestId('new-song-modal');
    await expect(modal).toBeVisible();
    await modal.locator('#new-song-title').fill('Ending Note Check');
    await modal.getByTestId('new-song-more-details-toggle').click();
    await modal.locator('#new-song-key').fill('Em');
    await modal.locator('#new-song-starting-note').fill('B4 (vocal)');
    await modal.locator('#new-song-ending-note').fill('Em (hold)');
    await modal.getByTestId('new-song-submit-btn').click();

    await expect(page).toHaveURL(/\/songs\//);
    await assertNoHorizontalOverflow(page);

    if (!isMobileViewport) {
      await expect(page.getByTestId('metadata-ending-note-pill')).toContainText('End: Em (hold)');
    } else {
      await page.getByTestId('mobile-song-info-btn').click();
      await expect(page.locator('#meta-ending-note')).toHaveValue('Em (hold)');
      await page.keyboard.press('Escape');
    }

    // Open Transpose popover -> step +2 -> verify Ending Note shifts Em (hold) -> F#m (hold) -> Bake
    await page.getByTestId('transpose-popover-trigger').click();
    await page.getByTestId('transpose-up-btn').click();
    await page.getByTestId('transpose-up-btn').click();
    await expect(page.getByTestId('transpose-ending-note-preview')).toContainText('F#m (hold)');
    if (!isMobileViewport) {
      await expect(page.getByTestId('metadata-ending-note-pill')).toContainText('End: F#m (hold)');
    }

    await page.getByTestId('bake-transpose-btn').click();
    await expect(page.getByTestId('undo-bake-transpose-toast')).toBeVisible();

    // Reload and verify baked endingNote persisted to Dexie
    await page.reload();
    if (!isMobileViewport) {
      await expect(page.getByTestId('metadata-ending-note-pill')).toContainText('End: F#m (hold)');
    } else {
      await page.getByTestId('mobile-song-info-btn').click();
      await expect(page.locator('#meta-ending-note')).toHaveValue('F#m (hold)');
    }

    expect(pageErrors).toEqual([]);
  });

  test('Score Mix, lazy SoundFont, and Smart Auto-Scroll in Stage Mode & Pop-Out', async ({
    page,
  }, testInfo) => {
    const isMobileViewport = testInfo.project.name.includes('mobile');
    const pageErrors: string[] = [];
    const soundfontRequests: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('request', (req) => {
      if (req.url().includes('sonivox.sf2')) {
        soundfontRequests.push(req.url());
      }
    });

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:guideSeen', '1');
    });

    // 1. Open Wayfaring Stranger -> Enter Stage Mode -> Auto-Scroll advance, multiplier, manual yield
    await page.goto('/songs/sample-song-wayfaring-stranger');
    await expect(page.getByText('baby in a Cadillac')).toBeVisible();

    if (isMobileViewport) {
      await page.getByTestId('mobile-stage-slot').click();
      await expect(page.getByTestId('stage-hud-mobile')).toBeVisible();
      await page.getByTestId('stage-mobile-autoscroll-btn').click();
      await expect(page.getByTestId('stage-mobile-autoscroll-rail')).toBeVisible();
      // Step speed faster up to 3.0x (10 steps above 1.0x in V2.1 0.25x–4.0x ladder) for snappy deterministic advance
      for (let i = 0; i < 10; i += 1) {
        await page.getByTestId('stage-mobile-autoscroll-faster').click();
      }
      await expect(page.getByTestId('stage-mobile-autoscroll-speed')).toContainText('3.0x');
      await expect(page.getByTestId('stage-mobile-autoscroll-rail')).toHaveAttribute(
        'data-autoscroll-running',
        'true',
      );
    } else {
      await page.getByTestId('song-stage-slot').click();
      await expect(page.getByTestId('stage-hud-desktop')).toBeVisible();
      // Idle Desktop HUD shows compact Scroll trigger, Page pedal label, and readable Wake-Lock label
      await expect(page.getByTestId('stage-pedal-mode-btn')).toContainText('Page');
      await expect(page.getByTestId('stage-wakelock-status')).toContainText(/Awake|Sleep/);
      await expect(page.getByTestId('stage-autoscroll-controls')).toHaveAttribute(
        'data-autoscroll-running',
        'false',
      );
      await expect(page.getByTestId('stage-autoscroll-faster')).toHaveCount(0);
      await page.getByTestId('stage-autoscroll-toggle').click();
      await expect(page.getByTestId('stage-autoscroll-controls')).toHaveAttribute(
        'data-autoscroll-running',
        'true',
      );
      for (let i = 0; i < 10; i += 1) {
        await page.getByTestId('stage-autoscroll-faster').click();
      }
      await expect(page.getByTestId('stage-autoscroll-speed')).toContainText('3.0x');
    }

    await assertNoHorizontalOverflow(page);

    // Wait for smooth fractional-accumulator scrollTop advance
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const el = document.querySelector<HTMLElement>('[data-stage-scroll-surface="true"]');
            return el ? el.scrollTop : 0;
          }),
        { timeout: 5_000 },
      )
      .toBeGreaterThan(0);

    // Manual wheel input must immediately yield/pause auto-scroll
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('[data-stage-scroll-surface="true"]');
      el?.dispatchEvent(new WheelEvent('wheel', { deltaY: 60, bubbles: true }));
    });
    const runningHost = isMobileViewport
      ? page.getByTestId('stage-mobile-autoscroll-rail')
      : page.getByTestId('stage-autoscroll-controls');
    await expect(runningHost).toHaveAttribute('data-autoscroll-running', 'false');

    // Exit Stage Mode via Esc Layer 7
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-stage-mode="false"]')).toBeVisible();

    // 2. Pop-Out Auto-Scroll rail: inherits persisted per-song 3.0x -> double-click resets to 1.0x -> step to 1.2x & verify continuity across Dock -> Re-Pop-Out
    if (isMobileViewport) {
      await page.getByTestId('block-more-btn-sample-block-ws-lyrics').click();
    }
    await page.getByTestId('block-popout-btn-sample-block-ws-lyrics').click();
    await expect(page.getByTestId('popout-single-autoscroll-rail')).toBeVisible();
    await expect(page.getByTestId('popout-single-autoscroll-pace')).toContainText('Fit 4:06');
    await expect(page.getByTestId('popout-single-autoscroll-speed')).toContainText('3.0x');
    await page.getByTestId('popout-single-autoscroll-speed').dblclick();
    await expect(page.getByTestId('popout-single-autoscroll-speed')).toContainText('1.0x');
    await page.getByTestId('popout-single-autoscroll-faster').click();
    await page.getByTestId('popout-single-autoscroll-faster').click();
    await expect(page.getByTestId('popout-single-autoscroll-speed')).toContainText('1.2x');
    await assertNoHorizontalOverflow(page);

    // Dock and re-open -> multiplier 1.2x preserved in song-scoped BlockReaderState
    await page.getByTestId('popout-dock-btn').click();
    if (isMobileViewport) {
      await page.getByTestId('block-more-btn-sample-block-ws-lyrics').click();
    }
    await page.getByTestId('block-popout-btn-sample-block-ws-lyrics').click();
    await expect(page.getByTestId('popout-single-autoscroll-speed')).toContainText('1.2x');

    // Desktop Dual Split with short Band Roadmap pane -> non-scrollable pane disables scroll & displays Fits view
    if (!isMobileViewport) {
      await page.getByTestId('popout-split-btn').click();
      await page.getByTestId('split-pick-sample-block-ws-chords').click();
      await expect(page.getByTestId('popout-paneA-autoscroll-rail')).toHaveAttribute(
        'data-autoscroll-scrollable',
        'true',
      );
      await expect(page.getByTestId('popout-paneB-autoscroll-rail')).toHaveAttribute(
        'data-autoscroll-scrollable',
        'false',
      );
      await expect(page.getByTestId('popout-paneB-autoscroll-toggle')).toBeDisabled();
      await expect(page.getByTestId('popout-paneB-autoscroll-faster')).toBeDisabled();
      await expect(page.getByTestId('popout-paneB-autoscroll-pace')).toContainText('Fits view');
    }

    await page.getByTestId('popout-dock-btn').click();

    // 3. Cello Suite No. 1 (Prelude): zero premature sonivox.sf2 + Score Mix unity-gain & Reset mix scope
    await page.goto('/songs/sample-song-cello-suite-prelude');
    await expect(page.locator('[data-testid="score-alphatab-mount"] svg').first()).toBeVisible({
      timeout: 20_000,
    });
    expect(soundfontRequests).toEqual([]);

    await page.getByTestId('score-mix-trigger-sample-block-bach-score').click();
    await expect(page.getByTestId('score-mix-body')).toBeVisible();
    await expect(page.getByTestId('score-mix-track-unity-mark-0')).toBeVisible();

    // Adjust Master to 75% and Track 0 to 150% -> Reset mix resets Track 0 only, leaving Master at 75%
    await page.getByTestId('score-mix-master-slider').fill('75');
    await expect(page.getByTestId('score-mix-master-value')).toContainText('75%');
    await page.getByTestId('score-mix-track-slider-0').fill('150');
    await expect(page.getByTestId('score-mix-track-value-0')).toContainText('150%');
    await expect(page.getByTestId('score-mix-reset-btn')).toBeVisible();

    await page.getByTestId('score-mix-reset-btn').click();
    await expect(page.getByTestId('score-mix-track-value-0')).toContainText('100%');
    await expect(page.getByTestId('score-mix-master-value')).toContainText('75%');

    // Single-track snap-to-100% via readout button & Master snap-to-100%
    await page.getByTestId('score-mix-track-slider-0').fill('140');
    await expect(page.getByTestId('score-mix-track-value-0')).toContainText('140%');
    await page.getByTestId('score-mix-track-value-0').click();
    await expect(page.getByTestId('score-mix-track-value-0')).toContainText('100%');

    await page.getByTestId('score-mix-master-value').click();
    await expect(page.getByTestId('score-mix-master-value')).toContainText('100%');
    await assertNoHorizontalOverflow(page);

    // Close Score Mix via Esc Layer 1 -> verify still zero premature sonivox.sf2 requests
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('score-mix-body')).toHaveCount(0);
    expect(soundfontRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
