import { expect, test, type Page } from '@playwright/test';

async function assertNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement;
    return doc.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
}

test.describe('Whipleash V2.1.0 Feature Flows', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('whipleash:guideSeen', '1');
    });
  });

  test('Library Cover Grid, folder colors, and persisted folder reorder', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/library');
    await expect(
      page.getByText('Wayfaring Stranger').locator('visible=true').first(),
    ).toBeVisible();

    // 1. Create two colored folders via FolderBar + menu
    await page.getByTestId('folderbar-plus-btn').click();
    await page.getByTestId('folderbar-plus-new-folder').click();
    const folderModal = page.getByTestId('folder-modal');
    await expect(folderModal).toBeVisible();
    await folderModal.locator('#folder-name-input').fill('Acoustic Set');
    await folderModal.getByTestId('folder-color-opt-cobalt').click();
    await folderModal.getByRole('button', { name: 'Create Folder' }).click();
    await expect(folderModal).toHaveCount(0);

    await page.getByTestId('folderbar-plus-btn').click();
    await page.getByTestId('folderbar-plus-new-folder').click();
    await expect(folderModal).toBeVisible();
    await folderModal.locator('#folder-name-input').fill('Encore Ideas');
    await folderModal.getByTestId('folder-color-opt-emerald').click();
    await folderModal.getByRole('button', { name: 'Create Folder' }).click();
    await expect(folderModal).toHaveCount(0);

    // 2. Switch to Cover Grid view and verify persistence across reload
    await page.getByTestId('library-view-grid-btn').click();
    await expect(page.getByTestId('library-song-grid')).toBeVisible();
    await expect(page.getByTestId('song-grid-card-sample-song-wayfaring-stranger')).toBeVisible();
    await assertNoHorizontalOverflow(page);

    await page.reload();
    await expect(page.getByTestId('library-song-grid')).toBeVisible();

    // 3. Reorder folders via ReorderFoldersModal and verify persisted tab order
    await page.getByTestId('folderbar-plus-btn').click();
    await page.getByTestId('folderbar-plus-reorder').click();
    await expect(page.getByRole('button', { name: 'Move Encore Ideas up' })).toBeVisible();
    await page.getByRole('button', { name: 'Move Encore Ideas up' }).click();
    await page.getByRole('button', { name: 'Done' }).click();

    await page.reload();
    await expect(page.getByRole('tab', { name: /Encore Ideas/ })).toBeVisible();
    await expect(page.getByRole('tab', { name: /Acoustic Set/ })).toBeVisible();
    const tabLabels = await page
      .locator('[role="tablist"][aria-label="Song folders"] [role="tab"]')
      .allInnerTexts();
    const encoreIdx = tabLabels.findIndex((t) => t.includes('Encore Ideas'));
    const acousticIdx = tabLabels.findIndex((t) => t.includes('Acoustic Set'));
    expect(encoreIdx).toBeGreaterThan(0);
    expect(acousticIdx).toBeGreaterThan(encoreIdx);
    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });

  test('Add multiple / Import files modal (with mobile footer clarity) and /share-target preview', async ({
    page,
  }, testInfo) => {
    const isMobileViewport = testInfo.project.name.includes('mobile');
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/library');
    await expect(
      page.getByText('Wayfaring Stranger').locator('visible=true').first(),
    ).toBeVisible();

    if (isMobileViewport) {
      await page.getByTestId('mobile-plus-btn').click();
    } else {
      await page.getByTestId('global-plus-btn').click();
    }
    await page.getByTestId('global-plus-bulk-import').click();

    const modal = page.getByTestId('bulk-import-modal');
    await expect(modal).toBeVisible();
    await modal
      .getByTestId('bulk-list-textarea')
      .fill('Tool - Schism (Drop D) [108 BPM]\nRadiohead - Creep [Key G] [3:58]');

    await expect(modal.getByTestId('bulk-import-preview-rows')).toBeVisible();
    const footerHint = modal.getByTestId('bulk-import-footer-hint');
    await expect(footerHint).toContainText('2 songs ready');
    await expect(footerHint).toContainText('existing details are never overwritten');

    // Verify mobile footer hint is stacked cleanly with zero clipped truncation
    if (isMobileViewport) {
      const hintMetrics = await footerHint.evaluate((el) => ({
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      }));
      expect(hintMetrics.scrollWidth).toBeLessThanOrEqual(hintMetrics.clientWidth + 1);
    }
    await assertNoHorizontalOverflow(page);

    await modal.getByTestId('bulk-import-confirm-btn').click();
    await expect(modal).toHaveCount(0);

    await expect(page.getByText('Schism').locator('visible=true').first()).toBeVisible();
    await expect(page.getByText('Creep').locator('visible=true').first()).toBeVisible();

    // Verify /share-target preview heading uses sentence case "Preview" (not uppercase PREVIEW)
    await page.goto('/share-target?title=Shared+Progression&text=Am+F+C+G');
    await expect(page.getByTestId('share-preview-card')).toBeVisible();
    const previewHeading = page.getByTestId('share-preview-heading');
    await expect(previewHeading).toHaveText('Preview');
    const previewTransform = await previewHeading.evaluate(
      (el) => getComputedStyle(el).textTransform,
    );
    expect(previewTransform).toBe('none');
    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });

  test('Tools menu, Chromatic Tuner, and Standalone Metronome (Esc never stops click)', async ({
    page,
  }, testInfo) => {
    const isMobileViewport = testInfo.project.name.includes('mobile');
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/library');
    await expect(
      page.getByText('Wayfaring Stranger').locator('visible=true').first(),
    ).toBeVisible();

    // 1. Open Chromatic Tuner (Mobile Tools sheet verifies sentence-case headers & clean Bin copy)
    if (isMobileViewport) {
      await page.getByTestId('mobile-tools-tab-btn').click();
      const toolsSheet = page.getByTestId('mobile-tools-sheet');
      await expect(toolsSheet).toBeVisible();

      const practiceHeading = toolsSheet.getByTestId('mobile-tools-practice-heading');
      const workspaceHeading = toolsSheet.getByTestId('mobile-tools-workspace-heading');
      await expect(practiceHeading).toHaveText('Practice tools');
      await expect(workspaceHeading).toHaveText('Workspace');
      expect(await practiceHeading.evaluate((el) => getComputedStyle(el).textTransform)).toBe(
        'none',
      );
      expect(await workspaceHeading.evaluate((el) => getComputedStyle(el).textTransform)).toBe(
        'none',
      );
      await expect(toolsSheet).not.toContainText('30-item cap');

      await toolsSheet.getByTestId('mobile-tools-tuner-btn').click();
    } else {
      await page.keyboard.press('t');
    }

    const tuner = page.getByTestId('chromatic-tuner-modal');
    await expect(tuner).toBeVisible();
    await expect(tuner.getByTestId('tuner-ref-readout')).toContainText('440 Hz');
    await tuner.getByTestId('tuner-ref-inc-btn').click();
    await expect(tuner.getByTestId('tuner-ref-readout')).toContainText('441 Hz');
    await tuner.getByTestId('tuner-ref-dec-btn').click();
    await expect(tuner.getByTestId('tuner-ref-readout')).toContainText('440 Hz');
    await assertNoHorizontalOverflow(page);

    // Esc Layer 1 closes Chromatic Tuner
    await page.keyboard.press('Escape');
    await expect(tuner).toHaveCount(0);

    // 2. Open Standalone Metronome via Tools menu, nudge BPM, start, close with Esc -> stays playing
    if (isMobileViewport) {
      await page.getByTestId('mobile-tools-tab-btn').click();
      await page.getByTestId('mobile-tools-metronome-btn').click();
    } else {
      await page.getByTestId('desktop-tools-btn').click();
      await page.getByTestId('desktop-tools-metronome-btn').click();
    }

    const metro = page.getByTestId('standalone-metronome-modal');
    await expect(metro).toBeVisible();
    await metro.getByTestId('standalone-metronome-nudge-plus-5').click();
    await expect(metro.getByTestId('standalone-metronome-bpm')).toHaveText('105');

    await metro.getByTestId('standalone-metronome-toggle-btn').click();
    await expect(metro.getByTestId('standalone-metronome-toggle-btn')).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // Esc Layer 1 closes modal without stopping active click
    await page.keyboard.press('Escape');
    await expect(metro).toHaveCount(0);

    if (isMobileViewport) {
      await page.getByTestId('mobile-tools-tab-btn').click();
      await expect(page.getByTestId('mobile-tools-metronome-btn')).toContainText('105 BPM · Playing');
      await page.getByTestId('mobile-tools-metronome-btn').click();
    } else {
      await expect(page.getByTestId('desktop-tools-active-bpm')).toHaveText('105');
      await page.getByTestId('desktop-tools-btn').click();
      await page.getByTestId('desktop-tools-metronome-btn').click();
    }

    // Stop click cleanly before finishing
    await expect(metro.getByTestId('standalone-metronome-toggle-btn')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await metro.getByTestId('standalone-metronome-toggle-btn').click();
    await expect(metro.getByTestId('standalone-metronome-toggle-btn')).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await page.keyboard.press('Escape');
    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });

  test('Setlist wall-clock timelines, Group by tuning (with Undo), and Plain-Text Designer', async ({
    page,
  }, testInfo) => {
    const isMobileViewport = testInfo.project.name.includes('mobile');
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/setlists/sample-setlist-rehearsal');
    await expect(
      page.getByText('Wayfaring Stranger').locator('visible=true').first(),
    ).toBeVisible();

    // 1. Append E Std -> Drop D -> E Std under Encore divider (creates 2 switches inside Encore)
    if (isMobileViewport) {
      await page.getByTestId('setlist-mobile-add-btn').click();
      await page.getByTestId('setlist-mobile-add-songs').click();
    } else {
      await page.getByTestId('setlist-add-songs-btn').click();
    }
    await page.getByRole('button', { name: 'Add Wayfaring Stranger to setlist' }).click();
    await page.getByRole('button', { name: 'Add Cello Suite No. 1 (Prelude) to setlist' }).click();
    await page.getByRole('button', { name: 'Add Wayfaring Stranger to setlist' }).click();
    await page.keyboard.press('Escape');

    // 2. Set gig start time (21:00) and verify wall-clock timeline window renders
    await page.getByTestId('setlist-start-time-btn').click();
    await page.getByTestId('setlist-start-time-input').fill('21:00');
    await page.getByTestId('setlist-start-time-save').click();
    await expect(page.getByTestId('setlist-start-time-btn')).toContainText('21:00');
    await assertNoHorizontalOverflow(page);

    // 3. Group by tuning (saves 1 switch within Encore) + Undo restores previous order
    await page.getByTestId('setlist-more-btn').click();
    await page.getByTestId('setlist-group-by-tuning-btn').click();
    const groupModal = page.getByTestId('group-by-tuning-modal');
    await expect(groupModal).toBeVisible();
    await expect(groupModal.getByTestId('group-by-tuning-summary')).toContainText('Saves 1 switch');
    await groupModal.getByTestId('group-by-tuning-apply-btn').click();
    await expect(groupModal).toHaveCount(0);

    const undoBtn = page.getByTestId('tuning-reorder-undo-btn');
    await expect(undoBtn).toBeVisible();
    const offlineToastDismiss = page.locator(
      '[data-testid="pwa-offline-ready-toast"] button[aria-label="Dismiss offline ready notification"]',
    );
    if (await offlineToastDismiss.isVisible()) {
      await offlineToastDismiss.click();
    }
    await undoBtn.click();

    // 4. Open Plain-Text Setlist Designer -> verify sentence-case headings, balanced 6-pill grid, and wall-clock preview
    await page.getByTestId('setlist-share-btn').click();
    await page.getByTestId('share-open-setlist-designer-btn').click();
    const designer = page.getByTestId('setlist-plain-text-designer-modal');
    await expect(designer).toBeVisible();

    for (const [testId, expectedText] of [
      ['designer-preview-heading', 'Live preview'],
      ['designer-setlist-heading', 'Setlist'],
      ['designer-song-fields-heading', 'Song fields'],
    ] as const) {
      const heading = designer.getByTestId(testId);
      await expect(heading).toHaveText(expectedText);
      expect(await heading.evaluate((el) => getComputedStyle(el).textTransform)).toBe('none');
    }

    // Verify balanced 3x2 (desktop) / 2x3 (mobile) toggle grid with zero 5+1 orphan row
    const rowCounts = await designer
      .getByTestId('designer-setlist-toggles-grid')
      .evaluate((grid) => {
        const tops = Array.from(grid.children).map((el) => Math.round(el.getBoundingClientRect().top));
        const counts = new Map<number, number>();
        for (const t of tops) {
          const existingKey = Array.from(counts.keys()).find((k) => Math.abs(k - t) <= 4);
          const key = existingKey ?? t;
          counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        return Array.from(counts.values());
      });
    if (isMobileViewport) {
      expect(rowCounts).toEqual([2, 2, 2]);
    } else {
      expect(rowCounts).toEqual([3, 3]);
    }

    const wallClockToggle = designer.getByTestId('designer-toggle-wallClockTimes');
    if ((await wallClockToggle.getAttribute('aria-pressed')) !== 'true') {
      await wallClockToggle.click();
    }
    await expect(designer.getByTestId('designer-live-preview')).toContainText('21:00');
    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });

  test('Settings cloud sync, /Inbox/ auto-import, and collapsed Self-hosted / Advanced storage disclosure', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/settings');
    await expect(page.getByTestId('provider-card-dropbox')).toBeVisible();
    await expect(page.getByTestId('provider-card-google-drive')).toBeVisible();
    await expect(page.getByTestId('settings-inbox-auto-ingest-row')).toBeVisible();
    await expect(page.getByTestId('settings-legal-footer')).toContainText('Whipleash v2.2.0');

    const disclosureBtn = page.getByTestId('self-hosted-storage-toggle');
    await expect(disclosureBtn).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByTestId('self-hosted-storage-panel')).toHaveCount(0);

    // Expand disclosure and switch WebDAV -> S3 / R2 -> App Keys cleanly
    await disclosureBtn.click();
    await expect(disclosureBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('self-hosted-webdav-form')).toBeVisible();
    await expect(page.getByTestId('webdav-device-local-note')).toContainText('this device only');

    await page.getByTestId('self-hosted-tab-s3').click();
    await expect(page.getByTestId('self-hosted-s3-form')).toBeVisible();
    await expect(page.getByTestId('s3-device-local-note')).toContainText('this device only');

    await page.getByTestId('self-hosted-tab-keys').click();
    await expect(page.getByTestId('self-hosted-keys-form')).toBeVisible();
    await expect(page.getByTestId('override-onedrive-client-id-input')).toBeVisible();

    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });
});
