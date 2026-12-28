import { expect, test, type Page } from '@playwright/test';
import * as alphaTab from '@coderline/alphatab';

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

/** Real Guitar Pro (.gp) 6-bar guitar score with a collapsed 4-bar rest on Bars 2-5. */
function buildMultiBarRestGpBuffer(): Buffer {
  const settings = new alphaTab.Settings();
  const tex = [
    '\\title "Multi-Bar Rest Study"',
    '\\track "Lead Guitar" { multiBarRest }',
    '\\staff { score tabs }',
    '0.6.4 2.6.4 3.6.4 5.6.4 | r.1 | r.1 | r.1 | r.1 | 7.6.4 5.6.4 3.6.4 0.6.4',
  ].join('\n');
  const score = alphaTab.importer.ScoreLoader.loadAlphaTex(tex, settings);
  const bytes = new alphaTab.exporter.Gp7Exporter().export(score, settings);
  return Buffer.from(bytes);
}

/** Valid 2-track MusicXML 3.1 score (Lead Guitar + Bass) for Dual Split & Live Preview tests. */
function buildTwoTrackMusicXml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="3.1">
  <work><work-title>Dual Track Jam</work-title></work>
  <part-list>
    <score-part id="P1"><part-name>Lead Guitar</part-name></score-part>
    <score-part id="P2"><part-name>Bass</part-name></score-part>
  </part-list>
  <part id="P1">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>G</sign><line>2</line></clef>
      </attributes>
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration><type>half</type></note>
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>2</duration><type>half</type></note>
    </measure>
    <measure number="2">
      <note><pitch><step>A</step><octave>4</octave></pitch><duration>2</duration><type>half</type></note>
      <note><pitch><step>B</step><octave>4</octave></pitch><duration>2</duration><type>half</type></note>
    </measure>
  </part>
  <part id="P2">
    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <key><fifths>0</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef><sign>F</sign><line>4</line></clef>
      </attributes>
      <note><pitch><step>E</step><octave>2</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
    <measure number="2">
      <note><pitch><step>A</step><octave>2</octave></pitch><duration>4</duration><type>whole</type></note>
    </measure>
  </part>
</score-partwise>`;
}

/** Deterministic 4-track RecentTranscribeDraftRecord for zero-worker track-switch & offline tests. */
function buildFourTrackRecentDraftRecord() {
  const now = Date.now();
  const baseBeats = {
    beatsSec: [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5],
    downbeatsSec: [0, 2.0],
    estimatedBpm: 120,
    confidence: 0.95,
  };

  const makeTrack = (
    instrument: 'guitar-6' | 'piano' | 'drums' | 'vocals',
    scoreNotation: string,
    asciiTab: string,
    notes: Array<Record<string, unknown>>,
    settings: Record<string, unknown>,
  ) => ({
    instrument,
    raw: {
      engineId: 'e2e-v23',
      backendUsed: 'wasm',
      durationSec: 4.0,
      notes,
      beats: baseBeats,
      chords: [
        { startSec: 0, endSec: 2.0, label: 'Em' },
        { startSec: 2.0, endSec: 4.0, label: 'G' },
      ],
      elapsedMs: 120,
    },
    settings,
    committedCleanup: null,
    scoreNotation,
    asciiTab,
    totalNoteCount: notes.length,
    barCount: 2,
  });

  const baseSettings = {
    sensitivity: 0.5,
    timingGrid: '1/16',
    bpm: 120,
    tempoMultiplier: 1,
    meter: '4/4',
    followTempoDrift: false,
    letNotesRing: false,
    bar1OffsetSteps: 0,
    tuningId: 'guitar-standard',
    capo: 0,
    handPosition: 'open',
    title: 'Four Track E2E Draft',
  };

  return {
    version: 1,
    id: 'e2e-v23-multitrack-draft',
    title: 'Four Track E2E Draft',
    sourceFileName: 'four-track-e2e.wav',
    sourceDurationSec: 4.0,
    selection: { startSec: 0, endSec: 4.0 },
    guitarTone: 'clean',
    recordingMode: 'full-mix',
    activeTrack: 'guitar-6',
    tracks: [
      makeTrack(
        'guitar-6',
        `\\title "Four Track E2E Draft"\n\\tempo 120\n.\n\\track "Guitar (6)"\n\\staff { score tabs }\n\\tuning E4 B3 G3 D3 A2 E2\n\\ts 4 4\n0.6.4 2.6.4 3.6.4 5.6.4 | 7.6.4 5.6.4 3.6.4 0.6.4`,
        `e|-----------------|-----------------|\nB|-----------------|-----------------|\nG|-----------------|-----------------|\nD|-----------------|-----------------|\nA|-----------------|-----------------|\nE|-0---2---3---5---|-7---5---3---0---|`,
        [
          { startSec: 0.0, endSec: 0.45, midiPitch: 40, confidence: 0.92, velocity: 90 },
          { startSec: 0.5, endSec: 0.95, midiPitch: 42, confidence: 0.92, velocity: 90 },
          { startSec: 1.0, endSec: 1.45, midiPitch: 43, confidence: 0.92, velocity: 90 },
          { startSec: 1.5, endSec: 1.95, midiPitch: 45, confidence: 0.92, velocity: 90 },
        ],
        {
          ...baseSettings,
          instrument: 'guitar-6',
          showChords: true,
          twoVoiceGuitar: true,
        },
      ),
      makeTrack(
        'piano',
        `\\title "Four Track E2E Draft"\n\\tempo 120\n.\n\\track "Piano"\n\\staff { score }\n\\clef G2\n\\ts 4 4\nC4.4 E4.4 G4.4 C5.4 | G4.4 E4.4 D4.4 C4.4\n\\staff { score }\n\\clef F4\n\\ts 4 4\nC3.2 G2.2 | C3.1`,
        '',
        [
          { startSec: 0.0, endSec: 0.45, midiPitch: 60, confidence: 0.92, velocity: 90, hand: 'right' },
          { startSec: 0.0, endSec: 0.95, midiPitch: 48, confidence: 0.92, velocity: 90, hand: 'left' },
          { startSec: 0.5, endSec: 0.95, midiPitch: 64, confidence: 0.92, velocity: 90, hand: 'right' },
          { startSec: 1.0, endSec: 1.45, midiPitch: 67, confidence: 0.92, velocity: 90, hand: 'right' },
        ],
        {
          ...baseSettings,
          instrument: 'piano',
          showChords: true,
          twoVoiceGuitar: false,
        },
      ),
      makeTrack(
        'drums',
        `\\title "Four Track E2E Draft"\n\\tempo 120\n.\n\\track "Drums"\n\\staff { score }\n\\instrument percussion\n\\ts 4 4\n"Kick".4 "Snare".4 "Kick".4 "Snare".4 | "Kick".4 "Snare".4 "Kick".4 "Snare".4`,
        `CC |----------------|\nHH |x-x-x-x-x-x-x-x-|\nSD |----o-------o---|\nBD |o-------o-------|`,
        [
          { startSec: 0.0, endSec: 0.2, midiPitch: 36, confidence: 0.9, velocity: 96, drumPiece: 'kick' },
          { startSec: 0.5, endSec: 0.7, midiPitch: 38, confidence: 0.9, velocity: 96, drumPiece: 'snare' },
          { startSec: 1.0, endSec: 1.2, midiPitch: 36, confidence: 0.9, velocity: 96, drumPiece: 'kick' },
          { startSec: 1.5, endSec: 1.7, midiPitch: 38, confidence: 0.9, velocity: 96, drumPiece: 'snare' },
        ],
        {
          ...baseSettings,
          instrument: 'drums',
          showChords: false,
          twoVoiceGuitar: false,
        },
      ),
      makeTrack(
        'vocals',
        `\\title "Four Track E2E Draft"\n\\tempo 120\n.\n\\track "Vocals"\n\\staff { score }\n\\clef G2\n\\ts 4 4\nE4.4 G4.4 A4.4 B4.4 | A4.4 G4.4 E4.2`,
        '',
        [
          { startSec: 0.0, endSec: 0.45, midiPitch: 64, confidence: 0.9, velocity: 90 },
          { startSec: 0.5, endSec: 0.95, midiPitch: 67, confidence: 0.9, velocity: 90 },
          { startSec: 1.0, endSec: 1.45, midiPitch: 69, confidence: 0.9, velocity: 90 },
          { startSec: 1.5, endSec: 1.95, midiPitch: 71, confidence: 0.9, velocity: 90 },
        ],
        {
          ...baseSettings,
          instrument: 'vocals',
          showChords: true,
          twoVoiceGuitar: false,
        },
      ),
    ],
    createdAt: now - 5_000,
    updatedAt: now,
  };
}

async function uploadScoreViaAddElement(
  page: Page,
  isMobileViewport: boolean,
  fileName: string,
  content: string | Buffer,
  mimeType = 'application/xml',
) {
  const buffer = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
  if (isMobileViewport) {
    await page.getByTestId('mobile-add-element-btn').click();
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByTestId('mobile-add-score').click(),
    ]);
    await chooser.setFiles({
      name: fileName,
      mimeType,
      buffer,
    });
  } else {
    await page.getByTestId('desktop-add-element-btn').click();
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByTestId('add-element-score').click(),
    ]);
    await chooser.setFiles({
      name: fileName,
      mimeType,
      buffer,
    });
  }
}

test.describe('Whipleash v2.3.0 Cross-Browser Flows', () => {
  test('1. Multi-measure rest bar-click seek & paused Set B closing-bar resolution', async ({
    page,
  }, testInfo) => {
    const isMobileViewport = testInfo.project.name.includes('mobile');
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:guideSeen', '1');
    });

    await page.goto('/songs/sample-song-wayfaring-stranger');
    await expect(page.getByText('baby in a Cadillac')).toBeVisible({ timeout: 20_000 });

    // Upload the 6-bar Guitar Pro (.gp) score with collapsed 4-bar rest (Bars 2-5)
    await uploadScoreViaAddElement(
      page,
      isMobileViewport,
      'multi-bar-rest-study.gp',
      buildMultiBarRestGpBuffer(),
      'application/octet-stream',
    );

    const scoreViewer = page.locator('[data-testid^="score-viewer-"]').first();
    await expect(scoreViewer).toBeVisible({ timeout: 20_000 });
    const scoreBlockId = (await scoreViewer.getAttribute('data-testid'))!.replace('score-viewer-', '');

    await expect(page.getByTestId('score-bar-counter').first()).toContainText('Bar 1/6', {
      timeout: 20_000,
    });
    const svg = scoreViewer.locator('[data-testid="score-alphatab-mount"] svg').first();
    await expect(svg).toBeVisible({ timeout: 20_000 });

    // Click across rendered score SVGs to land on the collapsed 4-bar rest (Bar 2/6)
    const allSvgs = scoreViewer.locator('[data-testid="score-alphatab-mount"] svg');
    const svgCount = await allSvgs.count();
    let landedOnRestBar = false;
    outer: for (let sIdx = 0; sIdx < svgCount; sIdx += 1) {
      const targetSvg = allSvgs.nth(sIdx);
      await targetSvg.scrollIntoViewIfNeeded();
      const svgBox = await targetSvg.boundingBox();
      if (!svgBox || svgBox.height < 20) continue;
      for (const yRatio of [0.55, 0.45, 0.65, 0.35]) {
        for (const xRatio of [0.5, 0.42, 0.58, 0.35, 0.65, 0.76, 0.84, 0.9]) {
          await page.mouse.click(
            svgBox.x + svgBox.width * xRatio,
            svgBox.y + svgBox.height * yRatio,
          );
          const text = await page.getByTestId('score-bar-counter').first().innerText();
          if (text.includes('Bar 2/6')) {
            landedOnRestBar = true;
            break outer;
          }
        }
      }
    }
    expect(landedOnRestBar).toBe(true);

    // While paused on collapsed rest Bar 2, clicking Set B resolves to closing Bar 5 (B5)
    if (isMobileViewport) {
      await page.getByTestId(`score-practice-trigger-${scoreBlockId}`).click();
      await expect(page.getByTestId('score-practice-popover')).toBeVisible();
    }

    const setBBtn = page.getByTestId(`score-loop-b-btn-${scoreBlockId}`);
    await setBBtn.click();
    await expect(setBBtn).toContainText('Set B (B5)');
    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });

  test('2. Per-element instrument tagging, auto-hidden filter strip, Hide untagged & carryover', async ({
    page,
  }, testInfo) => {
    const isMobileViewport = testInfo.project.name.includes('mobile');
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:guideSeen', '1');
    });

    await page.goto('/songs/sample-song-wayfaring-stranger');
    await expect(page.getByText('baby in a Cadillac')).toBeVisible({ timeout: 20_000 });

    // Filter strip is strictly auto-hidden when 0 elements are tagged
    await expect(page.getByTestId('song-instrument-filter-bar')).toHaveCount(0);

    const tagElement = async (blockId: string, role: string) => {
      if (isMobileViewport) {
        await page.getByTestId(`block-more-btn-${blockId}`).click();
        await page.getByRole('menuitem', { name: /Assign instruments/i }).click();
        const sheet = page.getByTestId(`block-instrument-sheet-${blockId}`);
        await expect(sheet).toBeVisible();
        await sheet.getByTestId(`block-instrument-opt-${blockId}-${role}`).click();
        await sheet.getByTestId(`block-instrument-done-${blockId}`).click();
        await expect(sheet).toHaveCount(0);
      } else {
        await page.getByTestId(`block-instrument-trigger-${blockId}`).click();
        const popover = page.getByTestId(`block-instrument-popover-${blockId}`);
        await expect(popover).toBeVisible();
        await popover.getByTestId(`block-instrument-opt-${blockId}-${role}`).click();
        await page.keyboard.press('Escape');
        await expect(popover).toHaveCount(0);
      }
    };

    await tagElement('sample-block-ws-lyrics', 'vocals');
    await tagElement('sample-block-ws-chords', 'rhythm-guitar');

    // Mobile role label meets >= 44x44px touch target
    if (isMobileViewport) {
      const roleBox = await page.getByTestId('block-instruments-label-sample-block-ws-lyrics').boundingBox();
      expect(roleBox?.width ?? 0).toBeGreaterThanOrEqual(44);
      expect(roleBox?.height ?? 0).toBeGreaterThanOrEqual(44);
    }

    // Filter strip auto-appears with strictly present roles
    const filterBar = page.getByTestId('song-instrument-filter-bar');
    await expect(filterBar).toBeVisible();
    await expect(filterBar.getByTestId('song-instrument-filter-vocals')).toBeVisible();
    await expect(filterBar.getByTestId('song-instrument-filter-rhythm-guitar')).toBeVisible();
    await expect(filterBar.getByTestId('song-instrument-filter-drums')).toHaveCount(0);

    // Filter to Vocals + Hide untagged
    await filterBar.getByTestId('song-instrument-filter-vocals').click();
    await expect(page.getByText('baby in a Cadillac')).toBeVisible();
    await expect(page.getByTestId('audio-player-sample-block-ws-audio')).toBeVisible();

    await filterBar.getByTestId('song-instrument-filter-hide-untagged').click();
    await expect(page.getByText('baby in a Cadillac')).toBeVisible();
    await expect(page.getByTestId('audio-player-sample-block-ws-audio')).toHaveCount(0);

    // Carryover persisted in localStorage -> applies automatically on another song
    const storedFilter = await page.evaluate(() =>
      localStorage.getItem('whipleash:songInstrumentFilter'),
    );
    expect(storedFilter).toContain('vocals');

    await page.goto('/songs/sample-song-cello-suite-prelude');
    await expect(page.getByTestId('score-bar-counter').first()).toContainText('Bar 1/8', {
      timeout: 20_000,
    });
    // Tag one element as Vocals on the second song -> carried-over filter bar activates immediately
    await tagElement('sample-block-bach-chords', 'vocals');
    await expect(page.getByTestId('song-instrument-filter-vocals')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByTestId('song-instrument-filter-hide-untagged')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });

  test('3. Desktop (>= 1024px) live left multi-track preview, 50/50 same-tab Dual Split, Esc L4/L5 & < 1024px auto-collapse', async ({
    page,
  }, testInfo) => {
    if (testInfo.project.name.includes('mobile')) {
      test.skip();
      return;
    }

    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:guideSeen', '1');
    });

    await page.goto('/songs/sample-song-wayfaring-stranger');
    await expect(page.getByText('baby in a Cadillac')).toBeVisible({ timeout: 20_000 });

    // Upload 2-track score (Lead Guitar + Bass) via Add Element -> Score
    await uploadScoreViaAddElement(
      page,
      false,
      'dual-track-jam.musicxml',
      buildTwoTrackMusicXml(),
    );

    const scoreViewer = page.locator('[data-testid^="score-viewer-"]').first();
    await expect(scoreViewer).toBeVisible({ timeout: 20_000 });
    const scoreBlockId = (await scoreViewer.getAttribute('data-testid'))!.replace('score-viewer-', '');
    await expect(
      scoreViewer.locator('[data-testid="score-alphatab-mount"] svg').first(),
    ).toBeVisible({ timeout: 20_000 });

    // Pop out to Side Reader -> live left-side preview stays visible with plain muted "Popped out" (0 amber dots)
    await page.getByTestId(`block-popout-btn-${scoreBlockId}`).click();
    const liveStatus = page.getByTestId(`live-preview-status-${scoreBlockId}`);
    await expect(liveStatus).toHaveText('Popped out');
    await expect(liveStatus.locator('span')).toHaveCount(0);

    // Split same score into 50/50 Dual Split showing Bass in Pane B
    await page.getByTestId('popout-split-btn').click();
    const splitMenu = page.getByTestId('popout-split-menu');
    await expect(splitMenu).toBeVisible();
    await splitMenu.getByRole('menuitem', { name: /Bass/i }).click();

    await expect(page.getByTestId('popout-close-pane-b-btn')).toBeVisible();
    await expect(page.locator('[data-score-role="lockstep-master"]')).toHaveCount(1);
    await expect(page.locator('[data-score-role="lockstep-follower"]')).toHaveCount(1);

    // Turn Count-In + Loop ON in Dual Split and verify amber budget (<= 1 solid amber CTA, <= 3 amber tints)
    const masterPane = page.locator('[data-score-role="lockstep-master"]');
    await masterPane.getByTestId(`score-countin-btn-${scoreBlockId}`).click();
    await masterPane.getByTestId(`score-loop-a-btn-${scoreBlockId}`).click();
    await masterPane.getByTestId(`score-loop-b-btn-${scoreBlockId}`).click();
    await expect(masterPane.getByTestId(`score-loop-toggle-btn-${scoreBlockId}`)).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    const amberCounts = await page.evaluate(() => {
      const solidSet = new Set(['rgb(245, 158, 11)', 'rgb(180, 83, 9)']);
      let solid = 0;
      let soft = 0;
      for (const el of Array.from(document.querySelectorAll('button, a'))) {
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0 || rect.bottom <= 0 || rect.top >= window.innerHeight) {
          continue;
        }
        const bg = window.getComputedStyle(el).backgroundColor;
        if (solidSet.has(bg)) solid += 1;
        else if (bg.includes('rgba(245, 158, 11,') || bg.includes('rgba(180, 83, 9,')) soft += 1;
      }
      return { solid, soft };
    });
    expect(amberCounts.solid).toBeLessThanOrEqual(1);
    expect(amberCounts.soft).toBeLessThanOrEqual(3);

    // Esc Layer 4 closes Pane B; Esc Layer 5 docks Side Reader
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('popout-close-pane-b-btn')).toHaveCount(0);
    await expect(page.getByTestId('popout-dock-btn')).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(page.getByTestId('popout-dock-btn')).toHaveCount(0);

    // Re-open Dual Split then resize < 1024px -> auto-collapses same-tab Dual Split cleanly
    await page.getByTestId(`block-popout-btn-${scoreBlockId}`).click();
    await page.getByTestId('popout-split-btn').click();
    await page.getByTestId('popout-split-menu').getByRole('menuitem', { name: /Bass/i }).click();
    await expect(page.getByTestId('popout-close-pane-b-btn')).toBeVisible();

    await page.setViewportSize({ width: 960, height: 800 });
    await expect(page.getByTestId('popout-close-pane-b-btn')).toHaveCount(0);
    await expect(page.getByTestId(`live-preview-status-${scoreBlockId}`)).toHaveCount(0);
    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });

  test('4. Inline Audio to Tab BETA button hygiene & per-route COOP/COEP return check', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:guideSeen', '1');
      localStorage.setItem('whipleash:audioToTabIntroSeen', '1');
    });

    await page.goto('/songs/sample-song-wayfaring-stranger');
    const handoffBtn = page.getByTestId('audio-to-tab-btn-sample-block-ws-audio');
    await expect(handoffBtn).toBeVisible({ timeout: 20_000 });
    expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(false);

    // BETA badge must be borderless rounded-md (6px radius, zero nested ring border)
    const betaStyles = await handoffBtn.locator('span', { hasText: 'BETA' }).evaluate((el) => {
      const s = window.getComputedStyle(el);
      return {
        borderTopWidth: s.borderTopWidth,
        boxShadow: s.boxShadow,
        borderRadius: s.borderRadius,
      };
    });
    expect(betaStyles.borderTopWidth).toBe('0px');
    expect(betaStyles.boxShadow).toBe('none');
    expect(betaStyles.borderRadius).toBe('6px');

    await handoffBtn.click();
    await expect(page).toHaveURL(/\/audio-to-tab\?fromSong=sample-song-wayfaring-stranger/);
    expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(true);

    await page.getByTestId('audio-to-tab-back-to-song').click();
    await expect(page).toHaveURL(/\/songs\/sample-song-wayfaring-stranger$/);
    expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(false);
    expect(pageErrors).toEqual([]);
  });

  test('5. Cold /audio-to-tab zero-Dexie, 8-instrument selector, Record riff, Recent drafts, score<->fretted track switch, @media print & offline reload', async ({
    page,
    context,
  }, testInfo) => {
    const isMobileViewport = testInfo.project.name.includes('mobile');
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });

    await instrumentMainThreadIndexedDb(page);
    await page.goto('/audio-to-tab');

    // Wait for SW controller for offline test later
    await page.evaluate(async () => {
      if ('serviceWorker' in navigator) {
        await navigator.serviceWorker.ready;
      }
    });

    // Cold boot lands directly on Stage 1 with zero blocking modal; ? modal displays plain-language copy
    const introModal = page.getByTestId('audio-to-tab-intro-modal');
    await expect(introModal).toHaveCount(0);
    await expect(page.getByTestId('audio-to-tab-dropzone')).toBeVisible();
    expect(await getMainThreadIdbCalls(page)).toEqual([]);

    await page.getByTestId('audio-to-tab-help-btn').click();
    await expect(introModal).toBeVisible();
    await expect(introModal).toContainText(
      'Works with 6- or 7-string guitar, 4- or 5-string bass, ukulele, piano, drums, and vocals.',
    );
    await expect(introModal).toContainText(
      'Your audio stays on your device and is never uploaded.',
    );
    expect(await getMainThreadIdbCalls(page)).toEqual([]);

    await page.keyboard.press('Escape');
    await expect(introModal).toHaveCount(0);

    // Stage 1 Dropzone heading & Record riff hides "Or try a sample riff"
    await expect(page.getByTestId('audio-to-tab-dropzone')).toContainText('Start with audio');
    await expect(page.getByTestId('audio-to-tab-sample-riff-btn')).toBeVisible();

    await page.getByTestId('audio-to-tab-record-riff-btn').click();
    await expect(page.getByTestId('audio-to-tab-sample-riff-btn')).toHaveCount(0);
    await page.getByTestId('riff-recorder-cancel-btn').click();
    await expect(page.getByTestId('audio-to-tab-dropzone')).toBeVisible();
    await expect(page.getByTestId('audio-to-tab-sample-riff-btn')).toBeVisible();
    expect(await getMainThreadIdbCalls(page)).toEqual([]);

    // Stage 2 8-instrument selector includes all 8 enabled instruments
    await page.getByTestId('audio-to-tab-sample-riff-btn').click();
    await expect(page.getByTestId('audio-trimmer-rack')).toBeVisible({ timeout: 20_000 });
    const instOptions = await page
      .getByTestId('trimmer-instrument-select')
      .locator('option')
      .evaluateAll((els) =>
        els.map((el) => ({
          value: (el as HTMLOptionElement).value,
          disabled: (el as HTMLOptionElement).disabled,
        })),
      );
    expect(instOptions.map((o) => o.value)).toEqual([
      'guitar-6',
      'guitar-7',
      'bass-4',
      'bass-5',
      'ukulele',
      'piano',
      'drums',
      'vocals',
    ]);
    expect(instOptions.every((o) => !o.disabled)).toBe(true);

    // Seed a deterministic 4-track draft in whipleash-transcribe-drafts-v1 Cache Storage
    const draftPayload = buildFourTrackRecentDraftRecord();
    await page.evaluate(async (record) => {
      const cache = await caches.open('whipleash-transcribe-drafts-v1');
      const key = `${location.origin}/_whipleash-recent-drafts/${encodeURIComponent(record.id)}.json`;
      await cache.put(
        key,
        new Response(JSON.stringify(record), {
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    }, draftPayload);

    // Reload -> Recent badge appears with zero Dexie opens -> restore 4-track draft
    await page.reload();
    await expect(page.getByTestId('audio-to-tab-recent-btn')).toBeVisible({ timeout: 15_000 });
    expect(await getMainThreadIdbCalls(page)).toEqual([]);

    await page.getByTestId('audio-to-tab-recent-btn').click();
    await expect(page.getByTestId('recent-drafts-drawer')).toBeVisible();
    await page.getByTestId(`recent-draft-open-${draftPayload.id}`).click();
    await expect(page.getByTestId('audio-to-tab-workbench')).toBeVisible({ timeout: 20_000 });
    await expect(
      page.locator('[data-testid="preview-engraver-container"] svg').first(),
    ).toBeVisible({ timeout: 25_000 });

    // Rapid score-only <-> fretted track switching: 0 worker errors, 0 stuck renderError, accurate mobile drawer label
    const trackSelect = page.getByTestId('preview-track-select');
    const sequence: Array<{ id: string; mobileLabel: string }> = [
      { id: 'piano', mobileLabel: 'Adjust score' },
      { id: 'guitar-6', mobileLabel: 'Adjust tab' },
      { id: 'drums', mobileLabel: 'Adjust score' },
      { id: 'vocals', mobileLabel: 'Adjust score' },
      { id: 'guitar-6', mobileLabel: 'Adjust tab' },
    ];
    for (const step of sequence) {
      await trackSelect.selectOption(step.id);
      await expect(page.getByTestId('live-tab-preview-card')).toHaveAttribute(
        'data-active-track',
        step.id,
      );
      await expect(page.getByTestId('preview-render-error')).toHaveCount(0);
      await expect(
        page.locator('[data-testid="preview-engraver-container"] svg').first(),
      ).toBeVisible({ timeout: 20_000 });
      if (isMobileViewport) {
        await expect(page.getByTestId('mobile-adjust-tab-toggle')).toContainText(step.mobileLabel);
      }
    }

    // Verify @media print monochrome rules
    await page.emulateMedia({ media: 'print' });
    const printCheck = await page.evaluate(() => {
      const nav = document.querySelector('[data-testid="audio-to-tab-nav"]');
      const header = document.querySelector('[data-testid="preview-print-header"]');
      const card = document.querySelector('[data-testid="live-tab-preview-card"]');
      return {
        navDisplay: nav ? window.getComputedStyle(nav).display : 'missing',
        headerDisplay: header ? window.getComputedStyle(header).display : 'missing',
        cardBg: card ? window.getComputedStyle(card).backgroundColor : '',
        cardColor: card ? window.getComputedStyle(card).color : '',
      };
    });
    expect(printCheck.navDisplay).toBe('none');
    expect(printCheck.headerDisplay).toBe('block');
    expect(printCheck.cardBg).toBe('rgb(255, 255, 255)');
    expect(printCheck.cardColor).toBe('rgb(0, 0, 0)');
    await page.emulateMedia({ media: 'screen' });

    // Real offline reload from Cache Storage -> restore & delete Recent draft with zero network errors
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByTestId('audio-to-tab-recent-btn')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('audio-to-tab-recent-btn').click();
    await page.getByTestId(`recent-draft-open-${draftPayload.id}`).click();
    await expect(page.getByTestId('audio-to-tab-workbench')).toBeVisible({ timeout: 20_000 });

    // Delete Recent draft inside drawer -> drawer closes and Recent button hides when 0 drafts remain
    await page.getByTestId('audio-to-tab-recent-btn').click();
    await page.getByTestId(`recent-draft-delete-${draftPayload.id}`).click();
    await expect(page.getByTestId('recent-drafts-drawer')).toHaveCount(0);
    await expect(page.getByTestId('audio-to-tab-recent-btn')).toHaveCount(0);
    await context.setOffline(false);

    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });

  test('6. Real 768x1024 coarse-pointer tablet targets (>= 44x44px) & 375x812 2-line toast wrapping', async ({
    page,
  }, testInfo) => {
    // Runs on chromium-mobile where hasTouch: true & isMobile: true activate (pointer: coarse)
    if (testInfo.project.name !== 'chromium-mobile') {
      test.skip();
      return;
    }

    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:guideSeen', '1');
      localStorage.setItem('whipleash:audioToTabIntroSeen', '1');
    });

    // 1. 768x1024 real coarse-pointer tablet audit on SongPage + ScoreViewerCore + AudioBlock + SongMetronomeSlot
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.goto('/songs/sample-song-wayfaring-stranger');
    await expect(page.getByTestId('audio-player-sample-block-ws-audio')).toBeVisible({
      timeout: 20_000,
    });

    const isCoarsePointer = await page.evaluate(
      () => !window.matchMedia('(min-width: 768px) and (hover: hover) and (pointer: fine)').matches,
    );
    expect(isCoarsePointer).toBe(true);

    const tabletTargets = await page.evaluate(() => {
      const selectors = [
        '[data-testid="desktop-sidebar-toggle-btn"]',
        '[data-testid="desktop-add-element-btn"]',
        '[data-testid="song-metronome-slot"]',
        '[data-testid="metronome-options-trigger"]',
        '[data-testid="song-share-btn"]',
        '[data-testid="song-stage-slot"]',
        '[data-testid="desktop-song-more-btn"]',
        '[data-testid="desktop-edit-info-btn"]',
        '[data-testid="strip-tap-tempo-btn"]',
        '[data-testid="audio-skip-back-sample-block-ws-audio"]',
        '[data-testid="audio-play-toggle-sample-block-ws-audio"]',
        '[data-testid="audio-skip-fwd-sample-block-ws-audio"]',
        '[data-testid="audio-speed-trigger-sample-block-ws-audio"]',
        '[data-testid="audio-ab-toggle-sample-block-ws-audio"]',
        '[data-testid="audio-to-tab-btn-sample-block-ws-audio"]',
      ];
      return selectors.map((sel) => {
        const el = document.querySelector(sel);
        const r = el?.getBoundingClientRect();
        return { sel, w: Math.round(r?.width ?? 0), h: Math.round(r?.height ?? 0) };
      });
    });

    for (const t of tabletTargets) {
      expect(t.w, `${t.sel} width >= 44px at 768x1024 coarse pointer`).toBeGreaterThanOrEqual(44);
      expect(t.h, `${t.sel} height >= 44px at 768x1024 coarse pointer`).toBeGreaterThanOrEqual(44);
    }

    // Check Cello Suite ScoreViewerCore & PopOut controls at 768x1024 coarse pointer
    await page.goto('/songs/sample-song-cello-suite-prelude');
    await expect(page.getByTestId('score-bar-counter').first()).toContainText('Bar 1/8', {
      timeout: 20_000,
    });
    const scoreTargets = await page.evaluate(() => {
      const selectors = [
        '[data-testid="score-zoom-out"]',
        '[data-testid="score-zoom-reset"]',
        '[data-testid="score-zoom-in"]',
        '[data-testid="score-view-tab"]',
        '[data-testid="score-view-tab-and-standard"]',
        '[data-testid="score-view-standard"]',
        '[data-testid="score-speed-100"]',
        '[data-testid^="score-play-btn-"]',
        '[data-testid^="score-mix-trigger-"]',
        '[data-testid^="score-countin-btn-"]',
        '[data-testid^="score-loop-a-btn-"]',
        '[data-testid^="score-loop-b-btn-"]',
        '[data-testid^="score-loop-toggle-btn-"]',
      ];
      return selectors.map((sel) => {
        const el = document.querySelector(sel);
        const r = el?.getBoundingClientRect();
        return { sel, w: Math.round(r?.width ?? 0), h: Math.round(r?.height ?? 0) };
      });
    });
    for (const t of scoreTargets) {
      expect(t.w, `${t.sel} width >= 44px at 768x1024 coarse pointer`).toBeGreaterThanOrEqual(44);
      expect(t.h, `${t.sel} height >= 44px at 768x1024 coarse pointer`).toBeGreaterThanOrEqual(44);
    }

    // Check CleanUpNotesSheet desktop dock buttons at 768x1024 coarse pointer
    const draftPayload = buildFourTrackRecentDraftRecord();
    await page.goto('/audio-to-tab');
    await page.evaluate(async (record) => {
      const cache = await caches.open('whipleash-transcribe-drafts-v1');
      const key = `${location.origin}/_whipleash-recent-drafts/${encodeURIComponent(record.id)}.json`;
      await cache.put(
        key,
        new Response(JSON.stringify(record), {
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    }, draftPayload);
    await page.reload();
    await page.getByTestId('audio-to-tab-recent-btn').click();
    await page.getByTestId(`recent-draft-open-${draftPayload.id}`).click();
    await expect(page.getByTestId('audio-to-tab-workbench')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('audition-cleanup-btn').locator('visible=true').click();
    await expect(page.getByTestId('cleanup-notes-sheet')).toBeVisible();

    const cleanupDockTargets = await page.evaluate(() => {
      const ids = [
        'cleanup-action-string-up',
        'cleanup-action-string-down',
        'cleanup-action-pitch-down1',
        'cleanup-action-pitch-up1',
        'cleanup-action-pitch-down8va',
        'cleanup-action-pitch-up8va',
        'cleanup-action-beat-left',
        'cleanup-action-beat-right',
        'cleanup-action-length-shorter',
        'cleanup-action-length-longer',
        'cleanup-action-delete',
      ];
      return ids.map((id) => {
        const el = document.querySelector(`[data-testid="${id}"]`);
        const r = el?.getBoundingClientRect();
        return { id, w: Math.round(r?.width ?? 0), h: Math.round(r?.height ?? 0) };
      });
    });
    for (const t of cleanupDockTargets) {
      expect(t.w, `${t.id} width >= 44px at 768x1024 coarse pointer`).toBeGreaterThanOrEqual(44);
      expect(t.h, `${t.id} height >= 44px at 768x1024 coarse pointer`).toBeGreaterThanOrEqual(44);
    }

    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });
});
