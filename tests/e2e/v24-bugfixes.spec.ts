import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import * as alphaTab from '@coderline/alphatab';
import { DEFAULT_MUSICAL_SETTINGS } from '../../src/transcribe/draftDocument';
import type { RawTranscriptionResult } from '../../src/transcribe/engine/types';
import { buildDraftTabFromRaw } from '../../src/transcribe/pipeline';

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

/** Generates a lightweight valid mono 8 kHz 8-bit PCM WAV buffer of exact duration. */
function buildSilentWavBuffer(durationSec: number): Buffer {
  const sampleRate = 8000;
  const numSamples = Math.round(sampleRate * durationSec);
  const dataSize = numSamples;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate, 28); // byte rate
  buf.writeUInt16LE(1, 32); // block align
  buf.writeUInt16LE(8, 34); // 8-bit unsigned PCM
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  buf.fill(128, 44); // silence center for 8-bit unsigned PCM
  // Add a subtle low-amplitude tone pulse so waveform peaks are non-zero
  for (let i = 0; i < Math.min(numSamples, 8000); i += 1) {
    buf[44 + i] = Math.round(128 + 20 * Math.sin((2 * Math.PI * 220 * i) / sampleRate));
  }
  return buf;
}

async function uploadScoreViaAddElement(
  page: Page,
  isMobileViewport: boolean,
  fileName: string,
  buffer: Buffer,
) {
  if (isMobileViewport) {
    await page.getByTestId('mobile-add-element-btn').click();
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.getByTestId('mobile-add-score').click(),
    ]);
    await chooser.setFiles({
      name: fileName,
      mimeType: 'application/octet-stream',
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
      mimeType: 'application/octet-stream',
      buffer,
    });
  }
}

/**
 * Counts DOM/SVG bounding-box collisions between SMuFL rest glyphs (U+E4E0..U+E4EF)
 * and rendered fret-number / tie glyphs inside a container's rendered alphaTab SVGs.
 */
async function measureSvgRestOnFretCollisions(page: Page, containerSelector: string) {
  return page.evaluate((sel) => {
    const root = document.querySelector(sel);
    if (!root) return { restCount: 0, fretCount: 0, collisions: -1 };
    const textEls = Array.from(root.querySelectorAll('svg text'));
    const restBoxes: Array<{ left: number; right: number; top: number; bottom: number }> = [];
    const fretBoxes: Array<{ left: number; right: number; top: number; bottom: number }> = [];

    for (const el of textEls) {
      const txt = (el.textContent ?? '').trim();
      if (!txt) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;

      const cp = txt.codePointAt(0) ?? 0;
      if (cp >= 0xe4e0 && cp <= 0xe4ef) {
        // SMuFL music fonts (Bravura) have an oversized CSS em-box (~4x glyph height),
        // so project the SVG glyph origin through getScreenCTM() to obtain its actual visual ink box.
        const svgEl = el as unknown as SVGGraphicsElement;
        const ctm = typeof svgEl.getScreenCTM === 'function' ? svgEl.getScreenCTM() : null;
        if (ctm) {
          const localX = Number.parseFloat(el.getAttribute('x') ?? '0') || 0;
          const localY = Number.parseFloat(el.getAttribute('y') ?? '0') || 0;
          const screenX = ctm.a * localX + ctm.c * localY + ctm.e;
          const screenY = ctm.b * localX + ctm.d * localY + ctm.f;
          const halfW = Math.max(4, Math.min(10, rect.width / 2));
          const halfH = 12;
          restBoxes.push({
            left: screenX - halfW,
            right: screenX + halfW,
            top: screenY - halfH,
            bottom: screenY + halfH,
          });
        } else {
          restBoxes.push({
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
          });
        }
      } else if (/^\d+$/.test(txt)) {
        // Exclude bar numbers (which use dominant-baseline: hanging) and keep TAB fret numbers
        const styleAttr = el.getAttribute('style') ?? '';
        const baseline =
          el.style.dominantBaseline || window.getComputedStyle(el).dominantBaseline || '';
        const isBarNumber =
          styleAttr.includes('hanging') || baseline.includes('hanging');
        if (!isBarNumber) {
          fretBoxes.push({
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
          });
        }
      }
    }

    let collisions = 0;
    for (const r of restBoxes) {
      for (const f of fretBoxes) {
        const horiz = r.left < f.right && r.right > f.left;
        const vert = r.top < f.bottom && r.bottom > f.top;
        if (horiz && vert) {
          collisions += 1;
        }
      }
    }

    return { restCount: restBoxes.length, fretCount: fretBoxes.length, collisions };
  }, containerSelector);
}

test.describe('Whipleash v2.4-1 Priority Bug Fix Regressions', () => {
  test('1. Bug 1: Tab Player multi-measure rest cursor visibly occupies and traverses the rendered rest measure', async ({
    page,
  }, testInfo) => {
    test.setTimeout(60_000);
    const isMobileViewport = testInfo.project.name.includes('mobile');
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:guideSeen', '1');
    });

    await page.goto('/songs/sample-song-wayfaring-stranger');
    await expect(page.getByText('poor wayfaring stranger')).toBeVisible({ timeout: 20_000 });

    const fixturePath = path.resolve(process.cwd(), 'tests/fixtures/multi-bar-rest-repro.gp');
    const gpBuffer = fs.readFileSync(fixturePath);
    await uploadScoreViaAddElement(page, isMobileViewport, 'multi-bar-rest-repro.gp', gpBuffer);

    const scoreViewer = page.locator('[data-testid^="score-viewer-"]').first();
    await expect(scoreViewer).toBeVisible({ timeout: 20_000 });
    const scoreBlockId = (await scoreViewer.getAttribute('data-testid'))!.replace('score-viewer-', '');

    await expect(page.getByTestId('score-bar-counter').first()).toContainText('Bar 1/14', {
      timeout: 20_000,
    });
    const mount = scoreViewer.locator('[data-testid="score-alphatab-mount"]');
    await expect(mount.locator('svg').first()).toBeVisible({ timeout: 20_000 });

    // Click across rendered score SVGs to locate and seek onto the collapsed 4-bar rest (Bars 3-6 -> Bar 3/14)
    const allSvgs = mount.locator('svg');
    const svgCount = await allSvgs.count();
    let restClickPos: { x: number; y: number } | null = null;
    outer: for (let sIdx = 0; sIdx < svgCount; sIdx += 1) {
      const targetSvg = allSvgs.nth(sIdx);
      await targetSvg.scrollIntoViewIfNeeded();
      const box = await targetSvg.boundingBox();
      if (!box || box.height < 25) continue;
      for (const yRatio of [0.55, 0.45, 0.65, 0.35]) {
        for (const xRatio of [0.15, 0.28, 0.42, 0.56, 0.7, 0.84]) {
          const cx = box.x + box.width * xRatio;
          const cy = box.y + box.height * yRatio;
          await page.mouse.click(cx, cy);
          const counter = await page.getByTestId('score-bar-counter').first().innerText();
          if (counter.includes('Bar 3/14')) {
            restClickPos = { x: cx, y: cy };
            break outer;
          }
        }
      }
    }
    expect(restClickPos).not.toBeNull();

    // Paused Set B on collapsed Bar 3/14 resolves to closing Bar 6 (B6)
    if (isMobileViewport) {
      await page.getByTestId(`score-practice-trigger-${scoreBlockId}`).click();
      await expect(page.getByTestId('score-practice-popover')).toBeVisible();
    }
    const setBBtn = page.getByTestId(`score-loop-b-btn-${scoreBlockId}`);
    await setBBtn.click();
    await expect(setBBtn).toContainText('Set B (B6)');
    // Clear loop so live playback traverses freely
    await page.getByTestId(`score-loop-clear-btn-${scoreBlockId}`).click();
    if (isMobileViewport) {
      await page.keyboard.press('Escape');
    }

    // Start playback from the collapsed 4-bar rest (Bar 3/14) and prove bar + beat cursors
    // visibly occupy and traverse the rendered rest measure itself
    const playBtn = page.getByTestId(`score-play-btn-${scoreBlockId}`);
    await playBtn.click();

    const barCursor = mount.locator('.at-cursor-bar');
    const beatCursor = mount.locator('.at-cursor-beat');
    await expect(barCursor).toBeVisible({ timeout: 15_000 });
    await expect(beatCursor).toBeVisible({ timeout: 15_000 });

    // Wait briefly for playback to establish inside the rest measure and sample cursor boxes
    await expect
      .poll(
        async () => {
          const barBox = await barCursor.boundingBox();
          const beatBox = await beatCursor.boundingBox();
          if (!barBox || !beatBox || barBox.width <= 0 || barBox.height <= 0) return false;
          // Bar cursor must contain the clicked rest bar (both X and Y, distinguishing stacked mobile systems),
          // and beat cursor must lie inside bar cursor
          const barCoversRest =
            restClickPos!.x >= barBox.x - 10 &&
            restClickPos!.x <= barBox.x + barBox.width + 10 &&
            restClickPos!.y >= barBox.y - 10 &&
            restClickPos!.y <= barBox.y + barBox.height + 10;
          const beatInsideBar =
            beatBox.x >= barBox.x - 2 && beatBox.x <= barBox.x + barBox.width + 2;
          return barCoversRest && beatInsideBar;
        },
        { timeout: 10_000 },
      )
      .toBe(true);

    const firstSample = await beatCursor.boundingBox();
    const restBarBox = await barCursor.boundingBox();
    expect(firstSample).not.toBeNull();
    expect(restBarBox).not.toBeNull();

    // Wait ~700ms during rest playback and verify beat cursor visibly advances inside the rest bar
    await page.waitForTimeout(700);
    const secondSample = await beatCursor.boundingBox();
    expect(secondSample).not.toBeNull();
    expect(secondSample!.x).toBeGreaterThan(firstSample!.x + 1);
    expect(secondSample!.x).toBeLessThanOrEqual(restBarBox!.x + restBarBox!.width + 2);

    // Pause cleanly
    await playBtn.click();
    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });

  test('2. Bug 2: Audio to Tab trimmer defaults to whole song (3:00 Mobile cap), preserves bounds across Stage 2 toggles, and 0 cold-boot IDB', async ({
    page,
  }, testInfo) => {
    const isMobileViewport = testInfo.project.name.includes('mobile');
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:audioToTabIntroSeen', '1');
    });
    await instrumentMainThreadIndexedDb(page);

    await page.goto('/audio-to-tab');
    await expect(page.getByTestId('audio-to-tab-dropzone')).toBeVisible();
    expect(await getMainThreadIdbCalls(page)).toEqual([]);

    // Upload a 190s (3:10) audio file (> 60s and > 3:00)
    const longWav = buildSilentWavBuffer(190);
    await page.getByTestId('audio-to-tab-file-input').setInputFiles({
      name: 'long-practice-track.wav',
      mimeType: 'audio/wav',
      buffer: longWav,
    });

    await expect(page.getByTestId('audio-trimmer-rack')).toBeVisible({ timeout: 20_000 });
    const startInput = page.getByTestId('trimmer-start-input');
    const endInput = page.getByTestId('trimmer-end-input');

    // Whole-song default on Desktop (3:10.0); 3:00.0 cap on Mobile
    await expect(startInput).toHaveValue('0:00.0');
    await expect(endInput).toHaveValue(isMobileViewport ? '3:00.0' : '3:10.0');
    await expect(page.getByTestId('trimmer-auto-frame-note')).toHaveCount(0);

    // Manually edit [trimStart, trimEnd] to [0:12.0, 1:05.0]
    await startInput.fill('0:12.0');
    await startInput.press('Enter');
    await expect(startInput).toHaveValue('0:12.0');
    await endInput.fill('1:05.0');
    await endInput.press('Enter');
    await expect(endInput).toHaveValue('1:05.0');

    // Toggle Guitar tone (Clean -> Distorted -> Clean)
    await page.getByTestId('trimmer-tone-distorted').click();
    await expect(startInput).toHaveValue('0:12.0');
    await expect(endInput).toHaveValue('1:05.0');
    await page.getByTestId('trimmer-tone-clean').click();
    await expect(startInput).toHaveValue('0:12.0');
    await expect(endInput).toHaveValue('1:05.0');

    // Toggle Instrument dropdown across instruments
    const instSelect = page.getByTestId('trimmer-instrument-select');
    for (const inst of ['bass-4', 'piano', 'drums', 'vocals', 'guitar-6']) {
      await instSelect.selectOption(inst);
      await expect(startInput).toHaveValue('0:12.0');
      await expect(endInput).toHaveValue('1:05.0');
    }

    // On Desktop (when Full mix is supported), toggle Recording Solo <-> Full mix and multi-stem toggles
    const fullMixBtn = page.getByTestId('trimmer-recording-full-mix');
    if (await fullMixBtn.isEnabled()) {
      await fullMixBtn.click();
      await expect(startInput).toHaveValue('0:12.0');
      await expect(endInput).toHaveValue('1:05.0');

      await page.getByTestId('trimmer-stem-bass').click();
      await expect(startInput).toHaveValue('0:12.0');
      await expect(endInput).toHaveValue('1:05.0');

      await page.getByTestId('trimmer-stem-piano').click();
      await expect(startInput).toHaveValue('0:12.0');
      await expect(endInput).toHaveValue('1:05.0');

      await page.getByTestId('trimmer-recording-solo').click();
      await expect(startInput).toHaveValue('0:12.0');
      await expect(endInput).toHaveValue('1:05.0');
    }

    // Loading a genuinely new audio file (75s = 1:15.0) cleanly resets bounds to whole song
    const secondWav = buildSilentWavBuffer(75);
    await page.getByTestId('audio-to-tab-file-input').setInputFiles({
      name: 'second-riff-75s.wav',
      mimeType: 'audio/wav',
      buffer: secondWav,
    });
    await expect(page.getByTestId('audio-trimmer-filename')).toHaveText('second-riff-75s.wav');
    await expect(startInput).toHaveValue('0:00.0');
    await expect(endInput).toHaveValue('1:15.0');

    // Strictly zero Dexie indexedDB.open() calls on /audio-to-tab
    expect(await getMainThreadIdbCalls(page)).toEqual([]);
    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });

  test('3. Bug 3: Zero SVG rest-on-fret bounding-box collisions in Audio to Tab preview (Tab & Tab + Staff) and exported GP in Song View', async ({
    page,
  }, testInfo) => {
    const isMobileViewport = testInfo.project.name.includes('mobile');
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // Build real 2-voice overlapping + solo + tied guitar draft using production pipeline & emitAlphaTex
    const raw: RawTranscriptionResult = {
      engineId: 'guitab_e25+beat_this_final0',
      backendUsed: 'wasm',
      durationSec: 6.0,
      elapsedMs: 12,
      beats: {
        beatsSec: [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0, 4.5, 5.0, 5.5],
        downbeatsSec: [0, 2.0, 4.0],
        estimatedBpm: 120,
        confidence: 0.94,
      },
      notes: [
        // Bar 1: solo bass + block chord + tied bass into Bar 2
        { startSec: 0.0, endSec: 0.5, midiPitch: 40, confidence: 0.94, detectedString: 6, detectedFret: 0 },
        { startSec: 0.5, endSec: 1.0, midiPitch: 45, confidence: 0.94, detectedString: 5, detectedFret: 0 },
        { startSec: 0.5, endSec: 1.0, midiPitch: 64, confidence: 0.94, detectedString: 1, detectedFret: 0 },
        { startSec: 1.5, endSec: 2.9, midiPitch: 40, confidence: 0.95, detectedString: 6, detectedFret: 0 },
        // Bar 2: genuine simultaneous 2-voice overlap + trailing solo bass
        { startSec: 2.25, endSec: 2.5, midiPitch: 55, confidence: 0.92, detectedString: 3, detectedFret: 0 },
        { startSec: 2.5, endSec: 2.75, midiPitch: 59, confidence: 0.92, detectedString: 2, detectedFret: 0 },
        { startSec: 3.0, endSec: 3.5, midiPitch: 43, confidence: 0.94, detectedString: 6, detectedFret: 3 },
        // Bar 3: bass-only bar
        { startSec: 4.0, endSec: 4.5, midiPitch: 45, confidence: 0.94, detectedString: 5, detectedFret: 0 },
        { startSec: 4.5, endSec: 5.0, midiPitch: 47, confidence: 0.94, detectedString: 5, detectedFret: 2 },
      ],
    };

    const built = buildDraftTabFromRaw(raw, {
      ...DEFAULT_MUSICAL_SETTINGS,
      title: 'Two Voice Collision Guard',
      instrument: 'guitar-6',
      bpm: 120,
      timingGrid: '1/8',
      meter: '4/4',
      twoVoiceGuitar: true,
      letNotesRing: true,
      useDetectedFingerings: true,
    });

    const now = Date.now();
    const recentRecord = {
      version: 1,
      id: 'e2e-v24-bug3-2voice',
      title: 'Two Voice Collision Guard',
      sourceFileName: 'two-voice-collision-guard.wav',
      sourceDurationSec: 6.0,
      selection: { startSec: 0, endSec: 6.0 },
      guitarTone: 'clean',
      recordingMode: 'solo',
      activeTrack: 'guitar-6',
      tracks: [
        {
          instrument: 'guitar-6',
          raw,
          settings: built.draft ? {
            ...DEFAULT_MUSICAL_SETTINGS,
            title: 'Two Voice Collision Guard',
            instrument: 'guitar-6',
            bpm: 120,
            timingGrid: '1/8',
            meter: '4/4',
            twoVoiceGuitar: true,
            letNotesRing: true,
            useDetectedFingerings: true,
          } : DEFAULT_MUSICAL_SETTINGS,
          committedCleanup: null,
          scoreNotation: built.scoreNotation,
          asciiTab: built.asciiTab,
          totalNoteCount: built.draft.totalNoteCount,
          barCount: built.draft.bars.length,
        },
      ],
      createdAt: now - 2000,
      updatedAt: now,
    };

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:audioToTabIntroSeen', '1');
      localStorage.setItem('whipleash:guideSeen', '1');
    });

    await page.goto('/audio-to-tab');
    await page.evaluate(async (record) => {
      const cache = await caches.open('whipleash-transcribe-drafts-v1');
      const indexPayload = { version: 1, ids: [record.id] };
      await cache.put(
        new Request('https://whipleash.local/transcribe-drafts/index.json'),
        new Response(JSON.stringify(indexPayload), {
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      await cache.put(
        new Request(`https://whipleash.local/transcribe-drafts/${record.id}.json`),
        new Response(JSON.stringify(record), {
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    }, recentRecord);

    await page.reload();
    await page.getByTestId('audio-to-tab-recent-btn').click();
    await page.getByTestId(`recent-draft-open-${recentRecord.id}`).click();

    await expect(page.getByTestId('live-tab-preview-card')).toBeVisible({ timeout: 20_000 });
    await expect(
      page.locator('[data-testid="preview-engraver-container"] svg').first(),
    ).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(400);

    // 1. Tab mode: strictly 0 rest-on-fret collisions and 0 TAB-staff rest glyphs
    await expect
      .poll(
        async () => {
          const m = await measureSvgRestOnFretCollisions(
            page,
            '[data-testid="preview-engraver-container"]',
          );
          return m.fretCount > 0 && m.restCount === 0 && m.collisions === 0;
        },
        { timeout: 15_000 },
      )
      .toBe(true);

    // 2. Tab + Staff mode: Standard-notation rests present, strictly 0 intersections with TAB fret numbers
    await page.getByTestId('preview-mode-tab-staff').click();
    await expect(page.getByTestId('live-tab-preview-card')).toHaveAttribute(
      'data-display-mode',
      'tab-staff',
    );
    await expect
      .poll(
        async () => {
          const m = await measureSvgRestOnFretCollisions(
            page,
            '[data-testid="preview-engraver-container"]',
          );
          return m.restCount > 0 && m.fretCount > 0 && m.collisions === 0;
        },
        { timeout: 15_000 },
      )
      .toBe(true);

    // 3. Export to real .gp via Gp7Exporter and open in Song View Tab mode -> strictly 0 collisions
    const importer = new alphaTab.importer.AlphaTexImporter();
    importer.initFromString(built.scoreNotation, new alphaTab.Settings());
    const score = importer.readScore();
    const gpBytes = new alphaTab.exporter.Gp7Exporter().export(score, new alphaTab.Settings());

    await page.goto('/songs/sample-song-wayfaring-stranger');
    await expect(page.getByText('poor wayfaring stranger')).toBeVisible({ timeout: 20_000 });
    await uploadScoreViaAddElement(
      page,
      isMobileViewport,
      'two-voice-exported.gp',
      Buffer.from(gpBytes),
    );
    const scoreViewer = page.locator('[data-testid^="score-viewer-"]').first();
    await expect(scoreViewer.locator('[data-testid="score-alphatab-mount"] svg').first()).toBeVisible(
      { timeout: 20_000 },
    );

    // Switch Song View score viewer to Tab-only mode if needed and assert 0 collisions
    const tabModeBtn = scoreViewer.getByRole('button', { name: 'Tab', exact: true });
    if (await tabModeBtn.isVisible()) {
      await tabModeBtn.click();
      await page.waitForTimeout(400);
    }
    await expect
      .poll(
        async () => {
          const m = await measureSvgRestOnFretCollisions(
            page,
            '[data-testid="score-alphatab-mount"]',
          );
          return m.fretCount > 0 && m.collisions === 0;
        },
        { timeout: 15_000 },
      )
      .toBe(true);

    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });
});
