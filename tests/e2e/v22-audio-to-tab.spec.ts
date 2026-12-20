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

async function loadSampleRiffAndTranscribe(page: Page) {
  await page.getByTestId('audio-to-tab-sample-riff-btn').click();
  await expect(page.getByTestId('audio-trimmer-rack')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('trimmer-transcribe-cta').click();
  await expect(page.getByTestId('audio-to-tab-workbench')).toBeVisible({ timeout: 120_000 });
  await expect(page.locator('[data-testid="preview-engraver-container"] svg').first()).toBeVisible({
    timeout: 25_000,
  });
}

test.describe('Whipleash v2.2.0 Audio to Tab Flows', () => {
  test('1. Cold /audio-to-tab visit: zero Dexie open, zero WelcomeModal, Intro Modal Esc & ? reopen', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    const modelRequests: string[] = [];
    const soundfontRequests: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('request', (req) => {
      if (
        req.url().includes('/transcribe-models/') ||
        req.url().includes('models.whipleash.app')
      ) {
        modelRequests.push(req.url());
      }
      if (req.url().includes('sonivox.sf2')) soundfontRequests.push(req.url());
    });

    await instrumentMainThreadIndexedDb(page);
    await page.goto('/audio-to-tab');

    // First visit opens Intro Modal with zero WelcomeModal and zero main-thread indexedDB.open
    const introModal = page.getByTestId('audio-to-tab-intro-modal');
    await expect(introModal).toBeVisible();
    await expect(page.getByTestId('welcome-modal')).toHaveCount(0);
    expect(await getMainThreadIdbCalls(page)).toEqual([]);
    expect(modelRequests).toEqual([]);
    expect(soundfontRequests).toEqual([]);
    await assertNoHorizontalOverflow(page);

    // Esc Layer 1 dismisses Intro Modal and persists whipleash:audioToTabIntroSeen
    await page.keyboard.press('Escape');
    await expect(introModal).toHaveCount(0);
    const introSeen = await page.evaluate(() =>
      localStorage.getItem('whipleash:audioToTabIntroSeen'),
    );
    expect(introSeen).toBe('1');
    await expect(page.getByTestId('audio-to-tab-dropzone')).toBeVisible();
    await assertNoHorizontalOverflow(page);

    // Reload never re-opens Intro Modal and still never opens Dexie
    await page.reload();
    await expect(page.getByTestId('audio-to-tab-dropzone')).toBeVisible();
    await expect(introModal).toHaveCount(0);
    expect(await getMainThreadIdbCalls(page)).toEqual([]);

    // ? header button reopens Intro Modal; Got it closes it cleanly
    await page.getByTestId('audio-to-tab-help-btn').click();
    await expect(introModal).toBeVisible();
    await page.getByTestId('audio-to-tab-intro-got-it').click();
    await expect(introModal).toHaveCount(0);

    expect(pageErrors).toEqual([]);
  });

  test('2. Sample riff -> Trimmer -> Transcribe -> Stage 3 live preview, instant re-tuning, Show chords, zero premature soundfont', async ({
    page,
  }, testInfo) => {
    test.setTimeout(180_000);
    const isMobileViewport = testInfo.project.name.includes('mobile');
    const pageErrors: string[] = [];
    const soundfontRequests: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('request', (req) => {
      if (req.url().includes('sonivox.sf2')) soundfontRequests.push(req.url());
    });

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:audioToTabIntroSeen', '1');
    });

    await page.goto('/audio-to-tab');
    await page.getByTestId('audio-to-tab-sample-riff-btn').click();
    await expect(page.getByTestId('audio-trimmer-rack')).toBeVisible({ timeout: 20_000 });
    await assertNoHorizontalOverflow(page);

    // Exercise Start / End inputs, Set start / Set end, and Reset
    const startInput = page.getByTestId('trimmer-start-input');
    const endInput = page.getByTestId('trimmer-end-input');
    const initialEnd = await endInput.inputValue();
    await startInput.fill('0:01.0');
    await startInput.press('Enter');
    await expect(startInput).toHaveValue('0:01.0');

    await endInput.fill('0:05.0');
    await endInput.press('Enter');
    await expect(endInput).toHaveValue('0:05.0');

    await page.getByTestId('trimmer-set-start-btn').click();
    await page.getByTestId('trimmer-set-end-btn').click();
    await page.getByTestId('trimmer-reset-btn').click();
    await expect(startInput).toHaveValue('0:00.0');
    await expect(endInput).toHaveValue(initialEnd);

    // Verify Stage 2 source controls (Guitar | Bass + conditional Clean / Acoustic | Distorted)
    await expect(page.getByTestId('trimmer-source-controls')).toBeVisible();
    await expect(page.getByTestId('trimmer-tone-group')).toBeVisible();
    await page.getByTestId('trimmer-instrument-bass-4').click();
    await expect(page.getByTestId('trimmer-tone-group')).toHaveCount(0);
    await page.getByTestId('trimmer-instrument-guitar-6').click();
    await expect(page.getByTestId('trimmer-tone-group')).toBeVisible();
    await expect(page.getByTestId('trimmer-tone-clean')).toHaveAttribute('aria-checked', 'true');

    // Transcribe selection -> Stage 3 live preview
    await page.getByTestId('trimmer-transcribe-cta').click();
    await expect(page.getByTestId('audio-to-tab-workbench')).toBeVisible({ timeout: 120_000 });
    await expect(page.locator('[data-testid="preview-engraver-container"] svg').first()).toBeVisible(
      { timeout: 25_000 },
    );

    const previewCard = page.getByTestId('live-tab-preview-card');
    await expect(previewCard).toHaveAttribute('data-display-mode', 'tab');
    // Single-track Preview Header shows quiet passive label (zero Track dropdown) & Stage 3 has zero Instrument switcher
    await expect(page.getByTestId('preview-track-label')).toHaveText('Guitar (6)');
    await expect(page.getByTestId('preview-track-select')).toHaveCount(0);
    await expect(page.getByTestId('control-instrument-guitar-6')).toHaveCount(0);
    await expect(page.getByTestId('control-instrument-bass-4')).toHaveCount(0);

    // Switch Tab -> Tab + Staff -> Text -> Tab
    await page.getByTestId('preview-mode-tab-staff').click();
    await expect(previewCard).toHaveAttribute('data-display-mode', 'tab-staff');

    await page.getByTestId('preview-mode-text').click();
    await expect(previewCard).toHaveAttribute('data-display-mode', 'text');
    await expect(page.getByTestId('preview-ascii-tab')).toContainText('|');

    await page.getByTestId('preview-mode-tab').click();
    await expect(previewCard).toHaveAttribute('data-display-mode', 'tab');
    await expect(page.locator('[data-testid="preview-engraver-container"] svg').first()).toBeVisible();

    // Instant zero-worker re-tuning: Tuning, Timing grid, and Fine-tune timing
    if (isMobileViewport) {
      await page.getByTestId('mobile-adjust-tab-toggle').click();
      await expect(page.getByTestId('mobile-adjust-tab-body')).toBeVisible();
      await expect(page.getByTestId('control-instrument-guitar-6')).toHaveCount(0);
      await expect(page.getByTestId('control-instrument-bass-4')).toHaveCount(0);
    }

    await page.getByTestId('control-tuning-select').selectOption('guitar-drop-d');
    await expect(page.getByTestId('control-tuning-select')).toHaveValue('guitar-drop-d');

    await page.getByTestId('control-grid-1/8').click();
    await expect(page.getByTestId('control-grid-1/8')).toHaveAttribute('aria-checked', 'true');

    // Toggle Show chords (0 worker re-runs)
    const chordsToggle = page.getByTestId('control-show-chords-toggle');
    await expect(chordsToggle).toHaveAttribute('aria-checked', 'true');
    await chordsToggle.click();
    await expect(chordsToggle).toHaveAttribute('aria-checked', 'false');
    await chordsToggle.click();
    await expect(chordsToggle).toHaveAttribute('aria-checked', 'true');

    await page.getByTestId('fine-tune-timing-toggle').click();
    await expect(page.getByTestId('fine-tune-timing-body')).toBeVisible();
    const bpmBefore = Number(await page.getByTestId('control-bpm-input').inputValue());
    await page.getByTestId('control-bpm-up').click();
    await expect(page.getByTestId('control-bpm-input')).toHaveValue(String(bpmBefore + 1));
    await expect(page.getByTestId('preview-meta-summary')).toContainText(`${bpmBefore + 1} BPM`);

    // Zero worker re-run & zero premature sonivox.sf2 fetches
    await expect(page.getByTestId('transcribe-progress-rack')).toHaveCount(0);
    expect(soundfontRequests).toEqual([]);
    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });

  test('3. Clean up notes fullscreen sheet (focus trap, Delete, String, Pitch, Undo, Done) & destructive reset confirm', async ({
    page,
  }, testInfo) => {
    test.setTimeout(180_000);
    const isMobileViewport = testInfo.project.name.includes('mobile');
    const pageErrors: string[] = [];
    const soundfontRequests: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('request', (req) => {
      if (req.url().includes('sonivox.sf2')) soundfontRequests.push(req.url());
    });

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:audioToTabIntroSeen', '1');
    });

    await page.goto('/audio-to-tab');
    await loadSampleRiffAndTranscribe(page);

    // Open Clean up notes fullscreen sheet
    const cleanUpBtn = page.getByTestId('audition-cleanup-btn').locator('visible=true');
    await cleanUpBtn.click();
    const sheet = page.getByTestId('cleanup-notes-sheet');
    await expect(sheet).toBeVisible();
    await assertNoHorizontalOverflow(page);

    // Verify Tab / Shift+Tab focus trap stays strictly inside CleanUpNotesSheet
    await sheet.focus();
    await page.keyboard.press('Tab');
    const firstInside = await page.evaluate(() => {
      const dlg = document.querySelector('[data-testid="cleanup-notes-sheet"]');
      return Boolean(dlg && document.activeElement && dlg.contains(document.activeElement));
    });
    expect(firstInside).toBe(true);

    await page.keyboard.press('Shift+Tab');
    const wrappedInside = await page.evaluate(() => {
      const dlg = document.querySelector('[data-testid="cleanup-notes-sheet"]');
      return Boolean(dlg && document.activeElement && dlg.contains(document.activeElement));
    });
    expect(wrappedInside).toBe(true);

    // Ensure active bar has at least one note
    const noteLocator = sheet.locator('[data-testid^="cleanup-note-"]');
    for (let step = 0; step < 8; step += 1) {
      if ((await noteLocator.count()) > 0) break;
      const nextBtn = sheet.getByTestId('cleanup-next-bar-btn');
      if (await nextBtn.isDisabled()) break;
      await nextBtn.click();
    }
    const initialBarNotes = await noteLocator.count();
    expect(initialBarNotes).toBeGreaterThan(0);

    // Select first note and verify readout
    await noteLocator.first().click();
    await expect(sheet.getByTestId('cleanup-selection-hint')).toContainText('String');

    // Pitch shift (+1 or -1)
    const pitchUpBtn = sheet.getByTestId(
      isMobileViewport ? 'cleanup-mobile-pitch-up1' : 'cleanup-action-pitch-up1',
    );
    const pitchDownBtn = sheet.getByTestId(
      isMobileViewport ? 'cleanup-mobile-pitch-down1' : 'cleanup-action-pitch-down1',
    );
    if (await pitchUpBtn.isEnabled()) {
      await pitchUpBtn.click();
    } else {
      await pitchDownBtn.click();
    }
    await expect(sheet.getByTestId('cleanup-undo-btn')).toBeEnabled();

    // String move (up or down if playable on current note)
    const strUpBtn = sheet.getByTestId(
      isMobileViewport ? 'cleanup-mobile-string-up' : 'cleanup-action-string-up',
    );
    const strDownBtn = sheet.getByTestId(
      isMobileViewport ? 'cleanup-mobile-string-down' : 'cleanup-action-string-down',
    );
    if (await strUpBtn.isEnabled()) {
      await strUpBtn.click();
    } else if (await strDownBtn.isEnabled()) {
      await strDownBtn.click();
    }

    // Delete selected note, then Undo to confirm non-destructive history
    const deleteBtn = sheet.getByTestId(
      isMobileViewport ? 'cleanup-mobile-delete' : 'cleanup-action-delete',
    );
    await expect(deleteBtn).toBeEnabled();
    await deleteBtn.click();
    await expect(noteLocator).toHaveCount(initialBarNotes - 1);

    await sheet.getByTestId('cleanup-undo-btn').click();
    await expect(noteLocator).toHaveCount(initialBarNotes);

    // Commit edits via Done -> Clean up notes · N edit(s)
    await sheet.getByTestId('cleanup-done-btn').click();
    await expect(sheet).toHaveCount(0);
    await expect(cleanUpBtn).toContainText(/Clean up notes · \d+ edit/);
    await assertNoHorizontalOverflow(page);

    // Destructive global setting change opens confirmation modal; non-destructive Split bass voice preserves edits
    if (isMobileViewport) {
      const toggle = page.getByTestId('mobile-adjust-tab-toggle');
      if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
        await toggle.click();
      }
    }

    // Verify Split bass voice toggle inside Fine-tune timing is non-destructive and >= 44x44px on mobile
    await page.getByTestId('fine-tune-timing-toggle').click();
    const twoVoiceToggle = page.getByTestId('control-two-voice-guitar-toggle');
    await expect(twoVoiceToggle).toBeVisible();
    await expect(twoVoiceToggle).toHaveAttribute('aria-checked', 'true');
    if (isMobileViewport) {
      const box = await twoVoiceToggle.boundingBox();
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
    await twoVoiceToggle.click();
    await expect(twoVoiceToggle).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByTestId('stage3-reset-edits-modal')).toHaveCount(0);
    await expect(cleanUpBtn).toContainText(/Clean up notes · \d+ edit/);
    await twoVoiceToggle.click();
    await expect(twoVoiceToggle).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('fine-tune-timing-toggle').click();

    await page.getByTestId('control-grid-1/8').click();
    const confirmModal = page.getByTestId('stage3-reset-edits-modal');
    await expect(confirmModal).toBeVisible();
    await confirmModal.getByTestId('stage3-reset-edits-cancel').click();
    await expect(confirmModal).toHaveCount(0);
    await expect(cleanUpBtn).toContainText(/Clean up notes · \d+ edit/);

    await page.getByTestId('control-grid-1/8').click();
    await expect(confirmModal).toBeVisible();
    await confirmModal.getByTestId('stage3-reset-edits-continue').click();
    await expect(confirmModal).toHaveCount(0);
    await expect(cleanUpBtn).toHaveText('Clean up notes');

    expect(soundfontRequests).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('4. Export (Copy, .gp, .txt) with zero Dexie open + lazy-Dexie Add to Whipleash -> /songs/<id>', async ({
    page,
    context,
  }, testInfo) => {
    test.setTimeout(180_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    if (testInfo.project.name.startsWith('chromium')) {
      await context.grantPermissions(['clipboard-write']).catch(() => {});
    }

    await instrumentMainThreadIndexedDb(page);
    await page.addInitScript(() => {
      localStorage.setItem('whipleash:audioToTabIntroSeen', '1');
      localStorage.setItem('whipleash:guideSeen', '1');
    });

    await page.goto('/audio-to-tab');
    await loadSampleRiffAndTranscribe(page);

    // Copy text tab -> Copied (zero exclamation mark)
    await page.getByTestId('stage3-export-btn').click();
    await page.getByTestId('export-copy-text-btn').click();
    await expect(page.getByTestId('export-copied-status')).toHaveText('Copied');

    // Download .txt
    await page.getByTestId('stage3-export-btn').click();
    const [txtDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('export-download-txt-btn').click(),
    ]);
    expect(txtDownload.suggestedFilename()).toMatch(/-draft\.txt$/);

    // Download .gp
    await page.getByTestId('stage3-export-btn').click();
    const [gpDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('export-download-gp-btn').click(),
    ]);
    expect(gpDownload.suggestedFilename()).toMatch(/-draft\.gp$/);

    // Still ZERO main-thread indexedDB.open calls before clicking Add to Whipleash
    expect(await getMainThreadIdbCalls(page)).toEqual([]);

    // Open Add to Whipleash (lazily opens Dexie on empty cold DB -> Create new song default)
    await page.getByTestId('stage3-add-to-whipleash-btn').click();
    const saveModal = page.getByTestId('add-to-whipleash-modal');
    await expect(saveModal).toBeVisible();
    await expect(saveModal.getByTestId('save-panel-new')).toBeVisible();
    await expect(page.getByTestId('welcome-modal')).toHaveCount(0);

    await saveModal.getByTestId('save-new-title-input').fill('Sample Riff Draft');
    await expect(saveModal.getByTestId('save-format-gp-checkbox')).toBeChecked();
    await saveModal.getByTestId('save-format-text-checkbox').check();
    await expect(saveModal.getByTestId('save-format-text-checkbox')).toBeChecked();
    await saveModal.getByTestId('save-modal-submit-btn').click();
    await expect(saveModal).toHaveCount(0);

    // Stay-on-draft toast links to canonical /songs/<id>
    const toast = page.getByTestId('saved-to-whipleash-toast');
    await expect(toast).toBeVisible();
    await expect(toast.getByTestId('saved-toast-message')).toContainText('Saved to Sample Riff Draft');
    const openLink = toast.getByTestId('saved-toast-open-song-link');
    const href = await openLink.getAttribute('href');
    expect(href).toMatch(/^\/songs\/.+/);

    await openLink.click();
    await expect(page).toHaveURL(/\/songs\/.+/);

    // Both playable ScoreBlock (.gp) and Editable TabBlock render on SongPage
    await expect(page.locator('[data-testid="score-alphatab-mount"] svg').first()).toBeVisible({
      timeout: 25_000,
    });
    await expect(page.locator('input[aria-label="Element title"][value="Draft Tab"]')).toBeVisible();
    await expect(page.getByText(/e\|---/).first()).toBeVisible();
    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });

  test('5. Song AudioBlock ... -> Draft tab from audio handoff with active A-B loop & pre-selected Add to song', async ({
    page,
  }, testInfo) => {
    test.setTimeout(180_000);
    const isMobileViewport = testInfo.project.name.includes('mobile');
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:guideSeen', '1');
      localStorage.setItem('whipleash:audioToTabIntroSeen', '1');
    });

    await page.goto('/songs/sample-song-wayfaring-stranger');
    await expect(page.getByTestId('audio-player-sample-block-ws-audio')).toBeVisible({
      timeout: 20_000,
    });

    // Activate saved A-B loop ("Verse Groove")
    const loopChip = page.getByTestId('audio-loop-chip-sample-loop-ws-1');
    await expect(loopChip).toBeVisible();
    await loopChip.click();
    await expect(page.getByTestId('audio-ab-toggle-sample-block-ws-audio')).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    // Trigger AudioBlock ... -> Draft tab from audio
    await page.getByTestId('block-more-btn-sample-block-ws-audio').click();
    await page.getByTestId('block-draft-tab-sample-block-ws-audio').click();

    await expect(page).toHaveURL(
      /\/audio-to-tab\?fromSong=sample-song-wayfaring-stranger&block=sample-block-ws-audio&start=[\d.]+&end=[\d.]+/,
    );
    await expect(page.getByTestId('audio-trimmer-rack')).toBeVisible({ timeout: 20_000 });

    // Header back link reflects desktop full title vs mobile compact label
    const backLink = page.getByTestId('audio-to-tab-back-to-song');
    await expect(backLink).toBeVisible();
    if (isMobileViewport) {
      await expect(backLink).toHaveText('Back to song');
    } else {
      await expect(backLink).toContainText('Back to Wayfaring Stranger');
    }

    // Active A-B loop pre-filled the trimmer Start/End inputs
    const startVal = await page.getByTestId('trimmer-start-input').inputValue();
    const endVal = await page.getByTestId('trimmer-end-input').inputValue();
    expect(startVal).not.toBe(endVal);
    await assertNoHorizontalOverflow(page);

    // Transcribe handed-off slice -> CTA reads "Add to song" and modal pre-selects Wayfaring Stranger
    await page.getByTestId('trimmer-transcribe-cta').click();
    await expect(page.getByTestId('audio-to-tab-workbench')).toBeVisible({ timeout: 120_000 });
    await expect(page.locator('[data-testid="preview-engraver-container"] svg').first()).toBeVisible({
      timeout: 25_000,
    });

    const saveCta = page.getByTestId('stage3-add-to-whipleash-btn');
    await expect(saveCta).toHaveText('Add to song');
    await saveCta.click();

    const saveModal = page.getByTestId('add-to-whipleash-modal');
    await expect(saveModal).toBeVisible();
    await expect(saveModal.getByTestId('save-tab-existing')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(
      saveModal.getByTestId('save-song-option-sample-song-wayfaring-stranger'),
    ).toHaveAttribute('aria-selected', 'true');
    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });

  test('6. Per-route crossOriginIsolated (true ONLY on /audio-to-tab & ?fromSong=, false on / & /songs/*), Back to Stage 1, and Let notes ring toggle', async ({
    page,
  }, testInfo) => {
    test.setTimeout(180_000);
    const isMobileViewport = testInfo.project.name.includes('mobile');
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:guideSeen', '1');
      localStorage.setItem('whipleash:audioToTabIntroSeen', '1');
    });

    // 1. Core Whipleash routes stay un-isolated (preserves YouTube embeds & OAuth popups)
    await page.goto('/');
    expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(false);

    await page.goto('/songs/sample-song-wayfaring-stranger');
    expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(false);

    // 2. Full-document navigation via AudioBlock ... -> Draft tab from audio enters crossOriginIsolated === true
    await expect(page.getByTestId('audio-player-sample-block-ws-audio')).toBeVisible({
      timeout: 20_000,
    });
    await page.getByTestId('block-more-btn-sample-block-ws-audio').click();
    await page.getByTestId('block-draft-tab-sample-block-ws-audio').click();
    await expect(page).toHaveURL(/\/audio-to-tab\?fromSong=sample-song-wayfaring-stranger/);
    expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(true);

    // Reloading with query handoff (under active SW) preserves crossOriginIsolated === true
    await page.reload();
    await expect(page.getByTestId('audio-trimmer-rack')).toBeVisible({ timeout: 20_000 });
    expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(true);

    // Leaving via Back to song exits cross-origin isolation cleanly
    await page.getByTestId('audio-to-tab-back-to-song').click();
    await expect(page).toHaveURL(/\/songs\/sample-song-wayfaring-stranger$/);
    expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(false);

    // 3. Direct /audio-to-tab visit: Stage 1 shows Library, Stage 2/3 shows <- Back returning to Stage 1
    await page.goto('/audio-to-tab');
    expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(true);
    await expect(page.getByTestId('audio-to-tab-library-link')).toBeVisible();

    await page.getByTestId('audio-to-tab-sample-riff-btn').click();
    await expect(page.getByTestId('audio-trimmer-rack')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('audio-to-tab-back-btn')).toBeVisible();
    await page.getByTestId('audio-to-tab-back-btn').click();
    await expect(page.getByTestId('audio-to-tab-dropzone')).toBeVisible();
    await expect(page.getByTestId('audio-to-tab-library-link')).toBeVisible();

    // 4. Transcribe & toggle Let notes ring inside Fine-tune timing (0 worker re-runs)
    await loadSampleRiffAndTranscribe(page);
    if (isMobileViewport) {
      await page.getByTestId('mobile-adjust-tab-toggle').click();
      await expect(page.getByTestId('mobile-adjust-tab-body')).toBeVisible();
    }
    await page.getByTestId('fine-tune-timing-toggle').click();
    const ringToggle = page.getByTestId('control-let-notes-ring-toggle');
    await expect(ringToggle).toHaveAttribute('aria-checked', 'false');
    await ringToggle.click();
    await expect(ringToggle).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('transcribe-progress-rack')).toHaveCount(0);
    await ringToggle.click();
    await expect(ringToggle).toHaveAttribute('aria-checked', 'false');

    // Stage 3 <- Back returns directly to Stage 1 upload when no unsaved Clean Up edits exist
    await page.getByTestId('audio-to-tab-back-btn').click();
    await expect(page.getByTestId('audio-to-tab-dropzone')).toBeVisible();
    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });

  test('7. Engine V2 R2 offline reload after caching, Clear downloaded models in ? modal, and Distorted/Bass pass', async ({
    page,
    context,
  }) => {
    test.setTimeout(240_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:audioToTabIntroSeen', '1');
    });

    await page.goto('/audio-to-tab');

    // Wait for SW controller so offline navigation reload works cleanly
    await page.evaluate(async () => {
      if ('serviceWorker' in navigator) {
        await navigator.serviceWorker.ready;
      }
    });
    await page.reload();

    // 1. Online first pass caches Clean Standard Guitar + Beat This + Chord Model in whipleash-transcribe-v2
    await loadSampleRiffAndTranscribe(page);

    // 2. Verify ? modal shows cached MB and Clear downloaded models control
    await page.getByTestId('audio-to-tab-help-btn').click();
    const introModal = page.getByTestId('audio-to-tab-intro-modal');
    await expect(introModal).toBeVisible();
    await expect(introModal.getByTestId('audio-to-tab-cached-models-row')).toBeVisible();
    await expect(introModal.getByTestId('audio-to-tab-cached-models-size')).toContainText('MB');
    await introModal.getByTestId('audio-to-tab-intro-got-it').click();
    await expect(introModal).toHaveCount(0);

    // 3. Go 100% offline, reload /audio-to-tab, upload sample audio locally, and transcribe offline with 0 network
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByTestId('audio-to-tab-dropzone')).toBeVisible({ timeout: 20_000 });
    await page
      .getByTestId('audio-to-tab-file-input')
      .setInputFiles('public/demo-assets/sample-guitar-riff.m4a');
    await expect(page.getByTestId('audio-trimmer-rack')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('trimmer-transcribe-cta').click();
    await expect(page.getByTestId('audio-to-tab-workbench')).toBeVisible({ timeout: 120_000 });
    await expect(page.locator('[data-testid="preview-engraver-container"] svg').first()).toBeVisible({
      timeout: 25_000,
    });

    // 4. Back online: test Distorted guitar route (Okarina other head) and verify Clear downloaded models
    await context.setOffline(false);
    await page.getByTestId('stage3-edit-trim-btn').click();
    await expect(page.getByTestId('audio-trimmer-rack')).toBeVisible();
    await page.getByTestId('trimmer-tone-distorted').click();
    await expect(page.getByTestId('trimmer-tone-distorted')).toHaveAttribute('aria-checked', 'true');
    await page.getByTestId('trimmer-transcribe-cta').click();
    await expect(page.getByTestId('audio-to-tab-workbench')).toBeVisible({ timeout: 120_000 });
    await expect(page.locator('[data-testid="preview-engraver-container"] svg').first()).toBeVisible({
      timeout: 25_000,
    });

    // Clear downloaded models inside ? modal removes cached row cleanly
    await page.getByTestId('audio-to-tab-help-btn').click();
    await expect(introModal.getByTestId('audio-to-tab-cached-models-row')).toBeVisible();
    await introModal.getByTestId('audio-to-tab-clear-models-btn').click();
    await expect(introModal.getByTestId('audio-to-tab-cached-models-row')).toHaveCount(0);
    await introModal.getByTestId('audio-to-tab-intro-got-it').click();

    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });

  test('8. Phase 2.2-11: Desktop Multi-Instrument Full-Mix (Guitar + Bass) -> Track Dropdown -> Separated Export & Add to Whipleash, plus Mobile Solo passive header & gate', async ({
    page,
  }, testInfo) => {
    test.setTimeout(300_000);
    const isMobileViewport = testInfo.project.name.includes('mobile');
    const pageErrors: string[] = [];
    const soundfontRequests: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('request', (req) => {
      if (req.url().includes('sonivox.sf2')) soundfontRequests.push(req.url());
    });

    await instrumentMainThreadIndexedDb(page);
    await page.addInitScript(() => {
      localStorage.setItem('whipleash:audioToTabIntroSeen', '1');
      localStorage.setItem('whipleash:guideSeen', '1');
    });

    await page.goto('/audio-to-tab');

    // Synthesize a realistic 4.5s stereo 44.1 kHz multi-instrument WAV in-memory (guitar + bass + kick)
    const sampleRate = 44100;
    const durationSec = 4.5;
    const frames = Math.floor(sampleRate * durationSec);
    const wavBuf = Buffer.alloc(44 + frames * 4);
    wavBuf.write('RIFF', 0);
    wavBuf.writeUInt32LE(36 + frames * 4, 4);
    wavBuf.write('WAVE', 8);
    wavBuf.write('fmt ', 12);
    wavBuf.writeUInt32LE(16, 16);
    wavBuf.writeUInt16LE(1, 20);
    wavBuf.writeUInt16LE(2, 22);
    wavBuf.writeUInt32LE(sampleRate, 24);
    wavBuf.writeUInt32LE(sampleRate * 4, 28);
    wavBuf.writeUInt16LE(4, 32);
    wavBuf.writeUInt16LE(16, 34);
    wavBuf.write('data', 36);
    wavBuf.writeUInt32LE(frames * 4, 40);

    const guitarNotes = [196.0, 246.94, 293.66, 329.63, 293.66, 246.94, 196.0, 220.0, 196.0];
    const bassNotes = [98.0, 98.0, 73.42, 82.41, 73.42, 98.0, 98.0, 110.0, 98.0];
    for (let i = 0; i < frames; i += 1) {
      const t = i / sampleRate;
      const beatIdx = Math.min(guitarNotes.length - 1, Math.floor(t / 0.5));
      const beatLocal = t - beatIdx * 0.5;
      const gEnv = Math.exp(-beatLocal * 5.0);
      const bEnv = Math.exp(-beatLocal * 3.0);
      const gf = guitarNotes[beatIdx];
      const bf = bassNotes[beatIdx];
      const gtr =
        gEnv *
        (0.26 * Math.sin(2 * Math.PI * gf * t) +
          0.14 * Math.sin(2 * Math.PI * gf * 2 * t) +
          0.08 * Math.sin(2 * Math.PI * gf * 3 * t));
      const bass =
        bEnv *
        (0.28 * Math.sin(2 * Math.PI * bf * t) + 0.1 * Math.sin(2 * Math.PI * bf * 2 * t));
      const kick =
        Math.exp(-beatLocal * 28) *
        0.22 *
        Math.sin(2 * Math.PI * (55 + 60 * Math.exp(-beatLocal * 30)) * beatLocal);
      const l = Math.max(-1, Math.min(1, gtr * 0.9 + bass * 0.7 + kick));
      const r = Math.max(-1, Math.min(1, gtr * 0.5 + bass * 0.7 + kick));
      wavBuf.writeInt16LE(Math.round(l * 32767), 44 + i * 4);
      wavBuf.writeInt16LE(Math.round(r * 32767), 44 + i * 4 + 2);
    }

    await page
      .getByTestId('audio-to-tab-file-input')
      .setInputFiles('public/demo-assets/sample-guitar-riff.m4a');
    await expect(page.getByTestId('audio-trimmer-rack')).toBeVisible({ timeout: 20_000 });
    await assertNoHorizontalOverflow(page);

    const soloBtn = page.getByTestId('trimmer-recording-solo');
    const fullMixBtn = page.getByTestId('trimmer-recording-full-mix');
    await expect(soloBtn).toHaveAttribute('aria-checked', 'true');

    if (isMobileViewport) {
      // Mobile: Full mix must be strictly disabled with calm desktop-only note & >= 44x44px touch targets
      await expect(fullMixBtn).toBeDisabled();
      await expect(page.getByTestId('trimmer-full-mix-note')).toHaveText(
        'Full-mix separation works on desktop browsers. Use a solo recording here or open on desktop.',
      );
      const touchMetrics = await page.evaluate(() => {
        const ids = [
          'trimmer-instrument-guitar-6',
          'trimmer-instrument-bass-4',
          'trimmer-recording-solo',
          'trimmer-recording-full-mix',
          'trimmer-tone-clean',
          'trimmer-tone-distorted',
        ];
        return ids.map((id) => {
          const el = document.querySelector(`[data-testid="${id}"]`);
          const rect = el?.getBoundingClientRect();
          return { id, w: rect?.width ?? 0, h: rect?.height ?? 0 };
        });
      });
      for (const m of touchMetrics) {
        expect(m.w, `${m.id} width >= 44px`).toBeGreaterThanOrEqual(44);
        expect(m.h, `${m.id} height >= 44px`).toBeGreaterThanOrEqual(44);
      }

      // Mobile Solo -> Stage 3 single-track passive header & zero Stage 3 Instrument switcher
      await page.getByTestId('trimmer-transcribe-cta').click();
      await expect(page.getByTestId('audio-to-tab-workbench')).toBeVisible({ timeout: 120_000 });
      await expect(page.getByTestId('preview-track-label')).toHaveText('Guitar (6)');
      await expect(page.getByTestId('preview-track-select')).toHaveCount(0);
      await page.getByTestId('mobile-adjust-tab-toggle').click();
      await expect(page.getByTestId('control-instrument-guitar-6')).toHaveCount(0);
      await expect(page.getByTestId('control-instrument-bass-4')).toHaveCount(0);

      await assertNoHorizontalOverflow(page);
      expect(soundfontRequests).toEqual([]);
      expect(pageErrors).toEqual([]);
      return;
    }

    // Desktop: load synthetic stereo band mix and verify Full mix multi-select Instruments + min-1 guard
    await page.getByTestId('audio-to-tab-file-input').setInputFiles({
      name: 'band-rehearsal-mix.wav',
      mimeType: 'audio/wav',
      buffer: wavBuf,
    });
    await expect(page.getByTestId('audio-trimmer-rack')).toBeVisible({ timeout: 20_000 });
    await expect(fullMixBtn).toBeEnabled();
    await expect(page.getByTestId('trimmer-full-mix-note')).toHaveCount(0);
    await fullMixBtn.click();
    await expect(fullMixBtn).toHaveAttribute('aria-checked', 'true');

    const gtrToggle = page.getByTestId('trimmer-instrument-guitar-6');
    const bassToggle = page.getByTestId('trimmer-instrument-bass-4');

    // Default Guitar active alone -> clicking Guitar again is blocked by min-1 guard
    await expect(gtrToggle).toHaveAttribute('aria-pressed', 'true');
    await expect(bassToggle).toHaveAttribute('aria-pressed', 'false');
    await gtrToggle.click();
    await expect(gtrToggle).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('trimmer-tone-group')).toBeVisible();

    // Activate Bass alongside Guitar -> both active, Guitar tone stays visible
    await bassToggle.click();
    await expect(gtrToggle).toHaveAttribute('aria-pressed', 'true');
    await expect(bassToggle).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('trimmer-tone-group')).toBeVisible();

    // Toggle Guitar off -> Bass-only hides Guitar tone & blocks deselecting last active Bass
    await gtrToggle.click();
    await expect(gtrToggle).toHaveAttribute('aria-pressed', 'false');
    await expect(bassToggle).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('trimmer-tone-group')).toHaveCount(0);
    await bassToggle.click();
    await expect(bassToggle).toHaveAttribute('aria-pressed', 'true');

    // Re-enable Guitar so BOTH Guitar + Bass run in ONE single-pass 6-stem separation
    await gtrToggle.click();
    await expect(gtrToggle).toHaveAttribute('aria-pressed', 'true');
    await expect(bassToggle).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('trimmer-tone-group')).toBeVisible();

    await page.getByTestId('trimmer-transcribe-cta').click();
    await expect(page.getByTestId('transcribe-progress-rack')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('audio-to-tab-workbench')).toBeVisible({ timeout: 240_000 });
    await expect(page.locator('[data-testid="preview-engraver-container"] svg').first()).toBeVisible({
      timeout: 25_000,
    });

    // Stage 3 Left Rail has ZERO Instrument toggle; Preview Header has neutral Track dropdown
    await expect(page.getByTestId('control-instrument-guitar-6')).toHaveCount(0);
    await expect(page.getByTestId('control-instrument-bass-4')).toHaveCount(0);
    await expect(page.getByTestId('preview-track-label')).toHaveCount(0);
    const trackSelect = page.getByTestId('preview-track-select');
    await expect(trackSelect).toBeVisible();
    await expect(trackSelect).toHaveValue('guitar-6');

    // Independent Guitar Left Rail controls + Isolated stem audio
    await expect(page.getByTestId('control-capo-section')).toBeVisible();
    await expect(page.getByTestId('audition-source-strip')).toBeVisible();
    await expect(page.getByTestId('audition-source-isolated-stem')).toHaveAttribute('aria-checked', 'true');
    const guitarStemSrc = await page.getByTestId('isolated-stem-audio-el').getAttribute('src');
    expect(guitarStemSrc).toBeTruthy();

    await page.getByTestId('control-tuning-select').selectOption('guitar-drop-d');
    await page.getByTestId('control-show-chords-toggle').click();
    await expect(page.getByTestId('control-show-chords-toggle')).toHaveAttribute('aria-checked', 'false');

    // Export Guitar -> band-rehearsal-mix-guitar.gp & -guitar.txt (0 Dexie opens)
    await page.getByTestId('stage3-export-btn').click();
    await expect(page.getByTestId('export-menu-track-header')).toHaveText('Exporting Guitar (6)');
    const [gtrGpDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('export-download-gp-btn').click(),
    ]);
    expect(gtrGpDownload.suggestedFilename()).toBe('band-rehearsal-mix-guitar.gp');

    // Switch Track dropdown to Bass (4): independent Left Rail controls + swapped Isolated stem WAV + 0 soundfont
    await trackSelect.selectOption('bass-4');
    await expect(trackSelect).toHaveValue('bass-4');
    await expect(page.getByTestId('control-capo-section')).toHaveCount(0);
    await expect(page.getByTestId('control-tuning-select')).toHaveValue('bass-standard');
    await expect(page.getByTestId('control-show-chords-toggle')).toHaveAttribute('aria-checked', 'true');
    const bassStemSrc = await page.getByTestId('isolated-stem-audio-el').getAttribute('src');
    expect(bassStemSrc).toBeTruthy();
    expect(bassStemSrc).not.toBe(guitarStemSrc);

    // Export Bass -> band-rehearsal-mix-bass.txt
    await page.getByTestId('stage3-export-btn').click();
    await expect(page.getByTestId('export-menu-track-header')).toHaveText('Exporting Bass (4)');
    const [bassTxtDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('export-download-txt-btn').click(),
    ]);
    expect(bassTxtDownload.suggestedFilename()).toBe('band-rehearsal-mix-bass.txt');

    // Switch back to Guitar (6): confirms Guitar settings were preserved independently
    await trackSelect.selectOption('guitar-6');
    await expect(page.getByTestId('control-tuning-select')).toHaveValue('guitar-drop-d');
    await expect(page.getByTestId('control-show-chords-toggle')).toHaveAttribute('aria-checked', 'false');

    // Zero main-thread Dexie opens before clicking Add to Whipleash, zero premature soundfont
    expect(await getMainThreadIdbCalls(page)).toEqual([]);
    expect(soundfontRequests).toEqual([]);

    // Open Add to Whipleash: verify Tracks checkboxes (Guitar + Bass), min-1 Save disable, and separated SongPage blocks
    await page.getByTestId('stage3-add-to-whipleash-btn').click();
    const saveModal = page.getByTestId('add-to-whipleash-modal');
    await expect(saveModal).toBeVisible();
    await expect(saveModal.getByTestId('save-tracks-section')).toBeVisible();
    const gtrCheck = saveModal.getByTestId('save-track-guitar-6-checkbox');
    const bassCheck = saveModal.getByTestId('save-track-bass-4-checkbox');
    await expect(gtrCheck).toBeChecked();
    await expect(bassCheck).toBeChecked();

    await gtrCheck.uncheck();
    await bassCheck.uncheck();
    await expect(saveModal.getByTestId('save-modal-submit-btn')).toBeDisabled();

    await gtrCheck.check();
    await bassCheck.check();
    await saveModal.getByTestId('save-format-text-checkbox').check();
    await saveModal.getByTestId('save-new-title-input').fill('Dual Band Mix');
    await saveModal.getByTestId('save-modal-submit-btn').click();
    await expect(saveModal).toHaveCount(0);

    const toast = page.getByTestId('saved-to-whipleash-toast');
    await expect(toast).toBeVisible();
    await toast.getByTestId('saved-toast-open-song-link').click();
    await expect(page).toHaveURL(/\/songs\/.+/);

    // Strictly separate Guitar & Bass ScoreBlocks and TabBlocks (never merged)
    await expect(page.locator('input[aria-label="Element title"][value="Guitar"]')).toBeVisible({
      timeout: 25_000,
    });
    await expect(page.locator('input[aria-label="Element title"][value="Bass"]')).toBeVisible();
    await expect(page.locator('input[aria-label="Element title"][value="Guitar (Tab)"]')).toBeVisible();
    await expect(page.locator('input[aria-label="Element title"][value="Bass (Tab)"]')).toBeVisible();
    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });

  test('9. Desktop Full-Mix Bass-only (SCNet Base), Cancel recovery & Offline reload', async ({
    page,
    context,
  }, testInfo) => {
    test.setTimeout(300_000);
    if (testInfo.project.name.includes('mobile')) {
      test.skip();
      return;
    }

    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:audioToTabIntroSeen', '1');
    });

    await page.goto('/audio-to-tab');
    await page.evaluate(async () => {
      if ('serviceWorker' in navigator) {
        await navigator.serviceWorker.ready;
      }
    });
    await page.reload();

    // Synthesize 3.5s stereo WAV with bass + kick
    const sampleRate = 44100;
    const frames = Math.floor(sampleRate * 3.5);
    const wavBuf = Buffer.alloc(44 + frames * 4);
    wavBuf.write('RIFF', 0);
    wavBuf.writeUInt32LE(36 + frames * 4, 4);
    wavBuf.write('WAVE', 8);
    wavBuf.write('fmt ', 12);
    wavBuf.writeUInt32LE(16, 16);
    wavBuf.writeUInt16LE(1, 20);
    wavBuf.writeUInt16LE(2, 22);
    wavBuf.writeUInt32LE(sampleRate, 24);
    wavBuf.writeUInt32LE(sampleRate * 4, 28);
    wavBuf.writeUInt16LE(4, 32);
    wavBuf.writeUInt16LE(16, 34);
    wavBuf.write('data', 36);
    wavBuf.writeUInt32LE(frames * 4, 40);
    const bassNotes = [98.0, 98.0, 73.42, 82.41, 73.42, 98.0, 110.0];
    for (let i = 0; i < frames; i += 1) {
      const t = i / sampleRate;
      const beatIdx = Math.min(bassNotes.length - 1, Math.floor(t / 0.5));
      const beatLocal = t - beatIdx * 0.5;
      const bf = bassNotes[beatIdx];
      const bass =
        Math.exp(-beatLocal * 3.0) *
        (0.32 * Math.sin(2 * Math.PI * bf * t) + 0.12 * Math.sin(2 * Math.PI * bf * 2 * t));
      const kick =
        Math.exp(-beatLocal * 28) *
        0.22 *
        Math.sin(2 * Math.PI * (55 + 60 * Math.exp(-beatLocal * 30)) * beatLocal);
      const v = Math.max(-1, Math.min(1, bass + kick));
      wavBuf.writeInt16LE(Math.round(v * 32767), 44 + i * 4);
      wavBuf.writeInt16LE(Math.round(v * 32767), 44 + i * 4 + 2);
    }

    await page.getByTestId('audio-to-tab-file-input').setInputFiles({
      name: 'bass-groove-mix.wav',
      mimeType: 'audio/wav',
      buffer: wavBuf,
    });
    await expect(page.getByTestId('audio-trimmer-rack')).toBeVisible({ timeout: 20_000 });

    // Select Full mix + Bass only (SCNet Base fast path)
    await page.getByTestId('trimmer-recording-full-mix').click();
    await page.getByTestId('trimmer-instrument-bass-4').click();
    await page.getByTestId('trimmer-instrument-guitar-6').click();
    await expect(page.getByTestId('trimmer-instrument-guitar-6')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('trimmer-instrument-bass-4')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('trimmer-tone-group')).toHaveCount(0);

    await page.getByTestId('trimmer-transcribe-cta').click();
    await expect(page.getByTestId('audio-to-tab-workbench')).toBeVisible({ timeout: 240_000 });
    await expect(page.getByTestId('preview-track-label')).toHaveText('Bass (4)');
    await expect(page.getByTestId('preview-track-select')).toHaveCount(0);
    await expect(page.getByTestId('audition-source-strip')).toBeVisible();
    await expect(page.getByTestId('audition-source-isolated-stem')).toHaveAttribute('aria-checked', 'true');

    // Cancel recovery
    await page.getByTestId('stage3-edit-trim-btn').click();
    await page.getByTestId('trimmer-transcribe-cta').click();
    await expect(page.getByTestId('transcribe-cancel-btn')).toBeVisible({ timeout: 10_000 });
    await page.getByTestId('transcribe-cancel-btn').click();
    await expect(page.getByTestId('transcribe-progress-rack')).toHaveCount(0);
    await expect(page.getByTestId('trimmer-transcribe-cta')).toBeEnabled();

    // Offline Full-mix Bass reload after caching (0 network calls)
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByTestId('audio-to-tab-dropzone')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('audio-to-tab-file-input').setInputFiles({
      name: 'bass-groove-mix.wav',
      mimeType: 'audio/wav',
      buffer: wavBuf,
    });
    await expect(page.getByTestId('audio-trimmer-rack')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('trimmer-recording-full-mix')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('trimmer-instrument-bass-4')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('trimmer-instrument-guitar-6')).toHaveAttribute('aria-pressed', 'false');
    await page.getByTestId('trimmer-transcribe-cta').click();
    await expect(page.getByTestId('audio-to-tab-workbench')).toBeVisible({ timeout: 240_000 });
    await expect(page.getByTestId('audition-source-strip')).toBeVisible();
    await context.setOffline(false);

    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });
});
