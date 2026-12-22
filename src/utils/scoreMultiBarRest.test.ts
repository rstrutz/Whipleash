import { describe, expect, it } from 'vitest';
import * as alphaTab from '@coderline/alphatab';
import {
  clampMultiBarRestBeatX,
  isSyntheticMultiBarRestBeatBounds,
  patchMultiBarRestBoundsLookup,
  resolveMultiBarRestClosingBar,
  resolveMultiBarRestCursorRange,
} from './scoreMultiBarRest';
import {
  createInitialScoreCountInState,
  onPlayRequested,
  onPlayerStateChanged,
  shouldFreezeBeatCursor,
} from './scoreCountIn';

function buildRenderedMultiBarScore(alphaTex: string, multiBarRestEntries: Array<[number, number[]]>) {
  const settings = new alphaTab.Settings();
  settings.core.engine = 'svg';
  const score = alphaTab.importer.ScoreLoader.loadAlphaTex(alphaTex, settings);
  const renderer = new alphaTab.rendering.ScoreRenderer(settings);
  renderer.width = 900;
  renderer.renderScore(score, [0]);
  const boundsLookup = renderer.boundsLookup;
  if (!boundsLookup) {
    throw new Error('Expected ScoreRenderer to produce a BoundsLookup.');
  }

  const midiFile = new alphaTab.midi.MidiFile();
  const handler = new alphaTab.midi.AlphaSynthMidiFileHandler(midiFile);
  const generator = new alphaTab.midi.MidiFileGenerator(score, settings, handler);
  generator.tickLookup.multiBarRestInfo = new Map(multiBarRestEntries);
  generator.generate();

  const visibilityChecker = {
    isVisible(beat: alphaTab.model.Beat) {
      return boundsLookup.findBeat(beat) !== null;
    },
  };

  return { score, boundsLookup, tickLookup: generator.tickLookup, visibilityChecker };
}

describe('scoreMultiBarRest P0 cursor progression fix', () => {
  const FOUR_BAR_REST_TEX = `\\title "Rest Regression"
\\track "Lead Guitar" { multiBarRest }
\\staff { score tabs }
0.6.4 2.6.4 3.6.4 5.6.4 | r.1 | r.1 | r.1 | r.1 | 7.6.4 5.6.4 3.6.4 0.6.4`;

  it('prevents stretching the preceding measure and tracks across the collapsed 4-bar rest cleanly', () => {
    const { score, boundsLookup, tickLookup, visibilityChecker } = buildRenderedMultiBarScore(
      FOUR_BAR_REST_TEX,
      [[1, [2, 3, 4]]],
    );

    // Baseline check: upstream alphaTab@1.9.0 leaves bar 1 beats empty so bar 0 beat 3 stretches 16,320 ticks
    const unpatchedBar0Beat3 = tickLookup.findBeatWithChecker(visibilityChecker, 2880, null);
    expect(unpatchedBar0Beat3?.masterBar.masterBar.index).toBe(0);
    expect(unpatchedBar0Beat3?.tickDuration).toBe(16320);

    // Apply our BoundsLookup multi-bar rest patch (idempotent)
    const patchedCount = patchMultiBarRestBoundsLookup(boundsLookup, alphaTab);
    expect(patchedCount).toBeGreaterThan(0);
    expect(patchMultiBarRestBoundsLookup(boundsLookup, alphaTab)).toBe(0);

    // Now trace playback tick-by-tick across bar 0 -> 4-bar rest (bars 1..4) -> bar 5
    const b0beat3 = tickLookup.findBeatWithChecker(visibilityChecker, 2880, null);
    expect(b0beat3?.masterBar.masterBar.index).toBe(0);
    expect(b0beat3?.tickDuration).toBe(960); // Exact 1 quarter beat, NOT stretched!
    expect(b0beat3?.nextBeat?.masterBar.masterBar.index).toBe(1);

    // Entering the 4-bar rest (bar 1): cursor enters collapsed rest bar for exact 4-bar span (15,360 ticks)
    const restStart = tickLookup.findBeatWithChecker(visibilityChecker, 3840, b0beat3);
    expect(restStart?.masterBar.masterBar.index).toBe(1);
    expect(restStart?.start).toBe(3840);
    expect(restStart?.end).toBe(19200);
    expect(restStart?.tickDuration).toBe(15360);
    expect(restStart?.nextBeat?.masterBar.masterBar.index).toBe(5);

    const restBeatBounds = boundsLookup.findBeat(restStart!.beat);
    expect(restBeatBounds).not.toBeNull();
    expect(isSyntheticMultiBarRestBeatBounds(restBeatBounds)).toBe(true);

    // Mid-rest playback stays cleanly on bar 1 throughout bars 2, 3, 4
    for (const tick of [5760, 7680, 11520, 15360, 18240]) {
      const mid = tickLookup.findBeatWithChecker(visibilityChecker, tick, restStart);
      expect(mid?.masterBar.masterBar.index).toBe(1);
      expect(mid?.start).toBe(3840);
      expect(mid?.end).toBe(19200);
    }

    // Seeking directly into bars 2, 3, 4 (hint = null) resolves to bar 1 (never back to bar 0)
    for (const seekTick of [7680, 11520, 15360]) {
      const seekRes = tickLookup.findBeatWithChecker(visibilityChecker, seekTick, null);
      expect(seekRes?.masterBar.masterBar.index).toBe(1);
      expect(seekRes?.tickDuration).toBe(15360);
    }

    // Rest ends at tick 19200 -> lands cleanly on bar 5 beat 0
    const afterRest = tickLookup.findBeatWithChecker(visibilityChecker, 19200, restStart);
    expect(afterRest?.masterBar.masterBar.index).toBe(5);
    expect(afterRest?.tickDuration).toBe(960);

    // Click-to-seek on the collapsed multi-bar rest bar returns bar 1's rest beat
    const mb1 = boundsLookup.findMasterBarByIndex(1);
    expect(mb1).not.toBeNull();
    const clickedBeat = boundsLookup.getBeatAtPos(
      mb1!.visualBounds.x + mb1!.visualBounds.w / 2,
      mb1!.visualBounds.y + mb1!.visualBounds.h / 2,
    );
    expect(clickedBeat?.id).toBe(score.tracks[0].staves[0].bars[1].voices[0].beats[0].id);
  });

  it('handles quarter-rest bars, start-of-song multi-bar rests, and end-of-song multi-bar rests', () => {
    // 1. Multiple quarter rests inside bar 1 of a 4-bar rest
    const q = buildRenderedMultiBarScore(
      `\\title "QuarterRests"
\\track "Lead" { multiBarRest }
\\staff { score tabs }
0.6.4 2.6.4 3.6.4 5.6.4 | r.4 r.4 r.4 r.4 | r.4 r.4 r.4 r.4 | r.1 | r.1 | 7.6.4 5.6.4 3.6.4 0.6.4`,
      [[1, [2, 3, 4]]],
    );
    patchMultiBarRestBoundsLookup(q.boundsLookup, alphaTab);
    const qRest = q.tickLookup.findBeatWithChecker(q.visibilityChecker, 5760, null);
    expect(qRest?.masterBar.masterBar.index).toBe(1);
    expect(qRest?.tickDuration).toBe(15360);

    // 2. Multi-bar rest at start of song (bars 0..3)
    const startRest = buildRenderedMultiBarScore(
      `\\title "StartRest"
\\track "Lead" { multiBarRest }
\\staff { score tabs }
r.1 | r.1 | r.1 | r.1 | 7.6.4 5.6.4 3.6.4 0.6.4`,
      [[0, [1, 2, 3]]],
    );
    patchMultiBarRestBoundsLookup(startRest.boundsLookup, alphaTab);
    const atZero = startRest.tickLookup.findBeatWithChecker(startRest.visibilityChecker, 0, null);
    expect(atZero?.masterBar.masterBar.index).toBe(0);
    expect(atZero?.tickDuration).toBe(15360);
    expect(atZero?.nextBeat?.masterBar.masterBar.index).toBe(4);

    // 3. Multi-bar rest at end of song (bars 1..4)
    const endRest = buildRenderedMultiBarScore(
      `\\title "EndRest"
\\track "Lead" { multiBarRest }
\\staff { score tabs }
0.6.4 2.6.4 3.6.4 5.6.4 | r.1 | r.1 | r.1 | r.1`,
      [[1, [2, 3, 4]]],
    );
    patchMultiBarRestBoundsLookup(endRest.boundsLookup, alphaTab);
    const atEnd = endRest.tickLookup.findBeatWithChecker(endRest.visibilityChecker, 3840, null);
    expect(atEnd?.masterBar.masterBar.index).toBe(1);
    expect(atEnd?.tickDuration).toBe(15360);
    expect(atEnd?.cursorMode).toBe(alphaTab.midi.MidiTickLookupFindBeatResultCursorMode.ToEndOfBeat);
  });

  it('bounds linear cursor sweep inside [barLeft, barRight] and preserves 0.00px Count-In freeze', () => {
    const { boundsLookup, tickLookup, visibilityChecker } = buildRenderedMultiBarScore(
      FOUR_BAR_REST_TEX,
      [[1, [2, 3, 4]]],
    );
    patchMultiBarRestBoundsLookup(boundsLookup, alphaTab);

    const restRes = tickLookup.findBeatWithChecker(visibilityChecker, 3840, null)!;
    const restBounds = boundsLookup.findBeat(restRes.beat)!;
    const nextBounds = boundsLookup.findBeat(restRes.nextBeat!.beat)!;
    const barVis = restBounds.barBounds.masterBarBounds.visualBounds;

    // At rest start (ratio = 0): starts at barLeft, ends at barRight (never enters bar 5 early)
    const startRange = resolveMultiBarRestCursorRange(
      restBounds,
      restBounds.onNotesX,
      nextBounds.onNotesX,
    );
    expect(startRange.startX).toBeCloseTo(barVis.x, 4);
    expect(startRange.endX).toBeCloseTo(barVis.x + barVis.w, 4);

    // At 50% mid-rest seek: starts at exact midpoint of rest bar and ends at barRight
    const alphaTabMidStart =
      restBounds.onNotesX + (nextBounds.onNotesX - restBounds.onNotesX) * 0.5;
    const midRange = resolveMultiBarRestCursorRange(
      restBounds,
      alphaTabMidStart,
      nextBounds.onNotesX,
    );
    expect(midRange.startX).toBeCloseTo(barVis.x + barVis.w * 0.5, 4);
    expect(midRange.endX).toBeCloseTo(barVis.x + barVis.w, 4);

    // Clamping never allows X outside [barLeft, barRight]
    expect(clampMultiBarRestBeatX(restBounds, barVis.x - 50)).toBe(barVis.x);
    expect(clampMultiBarRestBeatX(restBounds, barVis.x + barVis.w + 50)).toBe(barVis.x + barVis.w);

    // Count-In 0.00px freeze remains strictly enforced ahead of multi-bar rest sweep
    let ci = createInitialScoreCountInState();
    ci = onPlayRequested(ci, true);
    ci = onPlayerStateChanged(ci, true, false);
    expect(shouldFreezeBeatCursor(ci)).toBe(true);
    ci = onPlayerStateChanged(ci, true, false);
    expect(shouldFreezeBeatCursor(ci)).toBe(false);
  });

  it('resolves paused Set B on a collapsed multi-measure rest to its closing bar', () => {
    // Mid-song 4-bar rest: Bars 2-5 (0-based 1..4), total 6 bars
    const mid = buildRenderedMultiBarScore(FOUR_BAR_REST_TEX, [[1, [2, 3, 4]]]);
    patchMultiBarRestBoundsLookup(mid.boundsLookup, alphaTab);
    expect(resolveMultiBarRestClosingBar(mid.boundsLookup, 6, 1)).toBe(1);
    expect(resolveMultiBarRestClosingBar(mid.boundsLookup, 6, 2)).toBe(5);
    expect(resolveMultiBarRestClosingBar(mid.boundsLookup, 6, 6)).toBe(6);

    // Start-of-song 4-bar rest: Bars 1-4 (0-based 0..3), total 5 bars
    const startRest = buildRenderedMultiBarScore(
      `\\title "StartRest"
\\track "Lead" { multiBarRest }
\\staff { score tabs }
r.1 | r.1 | r.1 | r.1 | 7.6.4 5.6.4 3.6.4 0.6.4`,
      [[0, [1, 2, 3]]],
    );
    patchMultiBarRestBoundsLookup(startRest.boundsLookup, alphaTab);
    expect(resolveMultiBarRestClosingBar(startRest.boundsLookup, 5, 1)).toBe(4);
    expect(resolveMultiBarRestClosingBar(startRest.boundsLookup, 5, 5)).toBe(5);

    // End-of-song 4-bar rest: Bars 2-5 (0-based 1..4), total 5 bars
    const endRest = buildRenderedMultiBarScore(
      `\\title "EndRest"
\\track "Lead" { multiBarRest }
\\staff { score tabs }
0.6.4 2.6.4 3.6.4 5.6.4 | r.1 | r.1 | r.1 | r.1`,
      [[1, [2, 3, 4]]],
    );
    patchMultiBarRestBoundsLookup(endRest.boundsLookup, alphaTab);
    expect(resolveMultiBarRestClosingBar(endRest.boundsLookup, 5, 2)).toBe(5);
  });
});
