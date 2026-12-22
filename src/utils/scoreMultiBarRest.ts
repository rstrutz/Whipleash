import type * as AlphaTabTypes from '@coderline/alphatab/core';
import type { AlphaTabModule } from './alphaTabLoader';

/**
 * Tracks synthetic BeatBounds instances injected for collapsed multi-bar rests
 * so our customCursorHandler can identify them in O(1) without mutating public
 * alphaTab model properties.
 */
const syntheticMultiBarRestBeatBounds = new WeakSet<AlphaTabTypes.rendering.BeatBounds>();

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
 * In `@coderline/alphatab@1.9.0`, `MultiBarRestBeatContainerGlyph.buildBoundingsLookup`
 * is a no-op, so collapsed multi-measure rest bars have valid `MasterBarBounds` and
 * `BarBounds` but `barBounds.beats.length === 0`. Because `BoundsLookupVisibilityChecker`
 * treats `boundsLookup.findBeat(beat) === null` as invisible, `MidiTickLookup` skips
 * the entire multi-bar rest, stretches the preceding measure's final beat across the
 * full rest duration, and jumps straight to the measure after the rest.
 *
 * Registering one synthetic `BeatBounds` for `bar.voices[0].beats[0]` on each empty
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
        const restBeat = bar.voices?.[0]?.beats?.[0];
        if (!restBeat || !restBeat.isRest) continue;

        const visual = barBounds.visualBounds;
        const real = barBounds.realBounds;
        const beatBounds = new BeatBounds();
        beatBounds.beat = restBeat;
        beatBounds.visualBounds = new Bounds(visual.x, visual.y, visual.w, visual.h);
        beatBounds.realBounds = new Bounds(real.x, real.y, real.w, real.h);
        beatBounds.onNotesX = visual.x;

        syntheticMultiBarRestBeatBounds.add(beatBounds);
        barBounds.addBeat(beatBounds);
        patchedCount += 1;
      }
    }
  }

  return patchedCount;
}

/**
 * Installs an instance-scoped `boundsLookup` getter on `api` so freshly decoded
 * `BoundsLookup` objects from the render worker are patched immediately when
 * `AlphaTabApiBase._onPostRenderFinished()` reads `this.boundsLookup` — BEFORE
 * alphaTab updates `_beatVisibilityChecker.bounds`, `_currentBeat`, cursors, or
 * selection highlights.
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
