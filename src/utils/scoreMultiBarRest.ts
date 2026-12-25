import type * as AlphaTabTypes from '@coderline/alphatab/core';
import type { AlphaTabModule } from './alphaTabLoader';

/**
 * Tracks synthetic BeatBounds instances injected for collapsed multi-bar rests
 * so our customCursorHandler can identify them in O(1) without mutating public
 * alphaTab model properties.
 */
const syntheticMultiBarRestBeatBounds = new WeakSet<AlphaTabTypes.rendering.BeatBounds>();
const patchedTickLookups = new WeakSet<object>();

export function isSyntheticMultiBarRestBeatBounds(
  beatBounds: AlphaTabTypes.rendering.BeatBounds | null | undefined,
): boolean {
  return Boolean(beatBounds && syntheticMultiBarRestBeatBounds.has(beatBounds));
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (max <= min) return min;
  return Math.max(min, Math.min(max, value));
}

/**
 * Collects the opening rest beat (`beats[0]`) for every voice emitted by
 * `MidiFileGenerator._generateVoice` on a collapsed rest-only bar.
 * Covers multi-voice Guitar Pro files where Voice 0 is empty and Voice 1..N
 * holds the explicit rest beat indexed in `MidiTickLookup`.
 */
function collectEmittedOpeningRestBeats(
  bar: AlphaTabTypes.model.Bar,
): AlphaTabTypes.model.Beat[] {
  const results: AlphaTabTypes.model.Beat[] = [];
  const seenIds = new Set<number>();

  const pushIfRest = (beat: AlphaTabTypes.model.Beat | null | undefined) => {
    if (!beat || !beat.isRest) return;
    if (seenIds.has(beat.id)) return;
    seenIds.add(beat.id);
    results.push(beat);
  };

  for (const voice of bar.voices ?? []) {
    // Mirrors alphaTab MidiFileGenerator._generateVoice skip condition:
    // skip empty voices unless the entire bar is empty and this is voice 0.
    if (voice.isEmpty && (!bar.isEmpty || voice.index !== 0)) continue;
    pushIfRest(voice.beats?.[0]);
  }

  if (results.length === 0) {
    pushIfRest(bar.voices?.[0]?.beats?.[0]);
  }

  return results;
}

/**
 * Ensures completely empty rest-only bars (`beats.length === 0` across all voices,
 * as produced by some Guitar Pro files) have an empty placeholder beat on Voice 0
 * so `MidiFileGenerator` and `patchMultiBarRestBoundsLookup` can track them.
 */
export function normalizeEmptyRestBarsForMultiBarRest(
  score: AlphaTabTypes.model.Score | null | undefined,
  alphaTab: Pick<AlphaTabModule, 'model'>,
): number {
  if (!score) return 0;
  let normalizedCount = 0;

  for (const track of score.tracks) {
    for (const staff of track.staves) {
      for (const bar of staff.bars) {
        if (!bar.isRestOnly || !bar.isEmpty) continue;
        if (bar.voices.length === 0) continue;
        if (bar.voices.some((v) => v.beats.length > 0)) continue;

        const placeholder = new alphaTab.model.Beat();
        placeholder.isEmpty = true;
        placeholder.duration = alphaTab.model.Duration.Whole;
        bar.voices[0].addBeat(placeholder);
        normalizedCount += 1;
      }
    }
  }

  return normalizedCount;
}

/**
 * In `@coderline/alphatab@1.9.0`, `MultiBarRestBeatContainerGlyph.buildBoundingsLookup`
 * is a no-op, so collapsed multi-measure rest bars have valid `MasterBarBounds` and
 * `BarBounds` but `barBounds.beats.length === 0`. Because `BoundsLookupVisibilityChecker`
 * treats `boundsLookup.findBeat(beat) === null` as invisible, `MidiTickLookup` skips
 * the entire multi-bar rest, stretches the preceding measure's final beat across the
 * full rest duration, and jumps straight to the measure after the rest.
 *
 * Registering synthetic `BeatBounds` for each emitted opening rest beat on each empty
 * rest-only `BarBounds` restores visibility in `MidiTickLookup`, enables accurate bar
 * and beat cursor tracking across the rest, and restores click-to-seek on rest bars.
 */
export function patchMultiBarRestBoundsLookup(
  boundsLookup: AlphaTabTypes.rendering.BoundsLookup | null | undefined,
  alphaTab: Pick<AlphaTabModule, 'rendering'>,
): number {
  if (!boundsLookup) return 0;
  const { BeatBounds, Bounds } = alphaTab.rendering;
  let patchedCount = 0;

  for (const system of boundsLookup.staffSystems) {
    for (const masterBarBounds of system.bars) {
      for (const barBounds of masterBarBounds.bars) {
        if (barBounds.beats.length > 0) continue;
        const bar = barBounds.bar;
        if (!bar || !bar.isRestOnly) continue;
        const restBeats = collectEmittedOpeningRestBeats(bar);
        if (restBeats.length === 0) continue;

        const visual = barBounds.visualBounds;
        const real = barBounds.realBounds;
        const barLeft = masterBarBounds.visualBounds?.x ?? visual.x;

        for (const restBeat of restBeats) {
          const beatBounds = new BeatBounds();
          beatBounds.beat = restBeat;
          beatBounds.visualBounds = new Bounds(visual.x, visual.y, visual.w, visual.h);
          beatBounds.realBounds = new Bounds(real.x, real.y, real.w, real.h);
          beatBounds.onNotesX = barLeft;

          syntheticMultiBarRestBeatBounds.add(beatBounds);
          barBounds.addBeat(beatBounds);
          patchedCount += 1;
        }
      }
    }
  }

  return patchedCount;
}

interface InternalTickLookupMasterBar {
  start: number;
  end: number;
  masterBar: { index: number };
  nextMasterBar: InternalTickLookupMasterBar | null;
}

interface InternalTickLookupResult {
  masterBar: InternalTickLookupMasterBar;
  beat: AlphaTabTypes.model.Beat;
  start: number;
  tickDuration: number;
  calculateDuration: () => void;
}

interface InternalMidiTickLookup {
  multiBarRestInfo: Map<number, number[]> | null;
  _isMultiBarRestResult?: (result: InternalTickLookupResult) => boolean;
  _createResult?: (
    masterBar: InternalTickLookupMasterBar,
    beatLookup: { start: number; end: number },
    beat: AlphaTabTypes.model.Beat,
    isNextSearch: boolean,
    checker: unknown,
  ) => InternalTickLookupResult;
}

/**
 * Fixes an upstream `@coderline/alphatab@1.9.0` bug in `MidiTickLookup._createResult`
 * when `isNextSearch === true` on a multi-bar rest: alphaTab subtracts bar-relative
 * `beatLookup.start` (`0`) from song-absolute `endMasterBar.nextMasterBar.start`,
 * inflating `nextBeat.tickDuration` (and `nextBeat.end`) by `masterBar.start` ticks.
 * That oversized `nextBeat.end` causes `_findBeatFast` to falsely match the rest bar
 * when seeking or jumping past late-song rests.
 */
export function patchMidiTickLookupMultiBarRest(
  tickLookup: AlphaTabTypes.midi.MidiTickLookup | null | undefined,
): boolean {
  if (!tickLookup || patchedTickLookups.has(tickLookup)) return false;
  const internal = tickLookup as unknown as InternalMidiTickLookup;
  if (typeof internal._createResult !== 'function') return false;

  const origCreateResult = internal._createResult.bind(internal);
  internal._createResult = (masterBar, beatLookup, beat, isNextSearch, checker) => {
    const result = origCreateResult(masterBar, beatLookup, beat, isNextSearch, checker);
    if (
      isNextSearch &&
      result &&
      internal.multiBarRestInfo &&
      internal._isMultiBarRestResult?.(result)
    ) {
      const group = internal.multiBarRestInfo.get(masterBar.masterBar.index);
      if (group && group.length > 0) {
        let endMasterBar: InternalTickLookupMasterBar | null = masterBar;
        for (let i = 0; i < group.length; i += 1) {
          if (!endMasterBar) break;
          endMasterBar = endMasterBar.nextMasterBar;
        }
        if (endMasterBar) {
          const targetEndTick = endMasterBar.nextMasterBar
            ? endMasterBar.nextMasterBar.start
            : endMasterBar.end;
          const fixedDuration = Math.max(0, targetEndTick - result.start);
          if (result.tickDuration !== fixedDuration) {
            result.tickDuration = fixedDuration;
            result.calculateDuration();
          }
        }
      }
    }
    return result;
  };

  patchedTickLookups.add(tickLookup);
  return true;
}

/**
 * Installs instance-scoped `boundsLookup` getters on both `api` and `api.renderer`
 * (covering internal `_renderer.boundsLookup` reads during cursor updates, click-seek,
 * resize, track/view switches, and Pop-Out / Dual Split) and patches the active
 * `MidiTickLookup` instance on `midiLoaded`.
 */
export function installMultiBarRestBoundsHook(
  api: AlphaTabTypes.AlphaTabApi,
  alphaTab: Pick<AlphaTabModule, 'rendering'>,
): void {
  const patchedLookups = new WeakSet<AlphaTabTypes.rendering.BoundsLookup>();

  const ensurePatched = (
    lookup: AlphaTabTypes.rendering.BoundsLookup | null,
  ): AlphaTabTypes.rendering.BoundsLookup | null => {
    if (lookup && !patchedLookups.has(lookup)) {
      patchMultiBarRestBoundsLookup(lookup, alphaTab);
      patchedLookups.add(lookup);
    }
    return lookup;
  };

  // Hook `api.renderer.boundsLookup` so internal alphaTab reads (`_cursorUpdateBeat`,
  // `_setupClickHandling`, `_refreshSelectionHighlight`) always see patched lookups.
  const renderer = api.renderer;
  if (renderer) {
    const proto = Object.getPrototypeOf(renderer);
    const protoDesc = proto ? Object.getOwnPropertyDescriptor(proto, 'boundsLookup') : undefined;
    const rawGetter = protoDesc?.get;
    if (rawGetter) {
      Object.defineProperty(renderer, 'boundsLookup', {
        configurable: true,
        enumerable: false,
        get() {
          return ensurePatched(rawGetter.call(renderer));
        },
      });
    }
  }

  Object.defineProperty(api, 'boundsLookup', {
    configurable: true,
    enumerable: false,
    get() {
      return ensurePatched(api.renderer.boundsLookup);
    },
  });

  // Invalidate cached marker before each render so partial updates always re-scan
  api.renderStarted.on(() => {
    const current = api.renderer.boundsLookup;
    if (current) {
      patchedLookups.delete(current);
    }
  });

  // Belt-and-suspenders pass after postRenderFinished
  api.postRenderFinished.on(() => {
    ensurePatched(api.renderer.boundsLookup);
  });

  // Patch active MidiTickLookup instance when MIDI is generated/loaded
  api.midiLoaded.on(() => {
    const internalApi = api as unknown as {
      _tickCache?: AlphaTabTypes.midi.MidiTickLookup | null;
    };
    patchMidiTickLookupMultiBarRest(internalApi._tickCache);
  });
}

/**
 * Clamps a beat cursor X position inside a collapsed multi-bar rest's visual bounds.
 */
export function clampMultiBarRestBeatX(
  beatBounds: AlphaTabTypes.rendering.BeatBounds,
  x: number,
): number {
  const barBounds = beatBounds.barBounds.masterBarBounds.visualBounds;
  return clamp(x, barBounds.x, barBounds.x + barBounds.w);
}

/**
 * Maps alphaTab's interpolated cursor start/end X onto the collapsed multi-bar rest's
 * visual bar span `[barLeft, barRight]`. Preserves exact mid-rest seek ratios while
 * preventing the beat cursor from drifting visually into the following measure early.
 */
export function resolveMultiBarRestCursorRange(
  beatBounds: AlphaTabTypes.rendering.BeatBounds,
  startBeatX: number,
  nextBeatX: number,
): { startX: number; endX: number } {
  const barBounds = beatBounds.barBounds.masterBarBounds.visualBounds;
  const barLeft = barBounds.x;
  const barRight = barBounds.x + barBounds.w;
  const origSpan = nextBeatX - beatBounds.onNotesX;
  const rawRatio = origSpan > 0 ? (startBeatX - beatBounds.onNotesX) / origSpan : 0;
  const ratio = clamp(rawRatio, 0, 1);

  return {
    startX: barLeft + (barRight - barLeft) * ratio,
    endX: barRight,
  };
}

/**
 * When paused on a collapsed multi-measure rest (where clicking the rest glyph sets
 * `currentBar` to the opening bar, e.g. Bar 2 for Bars 2-5), resolves `Set B` to the
 * closing bar of that collapsed span so looping includes the entire rest.
 */
export function resolveMultiBarRestClosingBar(
  boundsLookup: AlphaTabTypes.rendering.BoundsLookup | null | undefined,
  totalBars: number,
  barNumber: number,
): number {
  const safeTotal = Math.max(1, totalBars);
  const safeBar = Math.max(1, Math.min(safeTotal, barNumber));
  if (!boundsLookup || safeTotal <= 1) return safeBar;

  const startIdx = safeBar - 1;
  const masterBarBounds = boundsLookup.findMasterBarByIndex(startIdx);
  if (!masterBarBounds) return safeBar;

  const isRestBar = masterBarBounds.bars.some(
    (b) => b.bar?.isRestOnly || b.beats.some((bb) => isSyntheticMultiBarRestBeatBounds(bb)),
  );
  if (!isRestBar) return safeBar;

  let endIdx = startIdx;
  while (endIdx + 1 < safeTotal && boundsLookup.findMasterBarByIndex(endIdx + 1) === null) {
    endIdx += 1;
  }
  return endIdx + 1;
}
