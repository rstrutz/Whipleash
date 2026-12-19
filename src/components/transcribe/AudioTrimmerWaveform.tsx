import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useTheme } from '../../context/ThemeContext';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import {
  formatTrimmerTime,
  slideSelectionWindow,
  updateSelectionEnd,
  updateSelectionStart,
  type SelectionWindow,
} from '../../transcribe/trimmerLogic';

interface AudioTrimmerWaveformProps {
  peaks: Uint8Array;
  durationSec: number;
  startSec: number;
  endSec: number;
  currentTime: number;
  maxCapSec: number | null;
  isDesktop: boolean;
  onChangeSelection: (next: SelectionWindow) => void;
  onSeek: (seconds: number) => void;
}

type DragMode = 'start' | 'end' | 'slide' | 'seek';

interface ActiveDragState {
  mode: DragMode;
  pointerId: number;
  originClientX: number;
  moved: boolean;
  initialSelection: SelectionWindow;
}

const SLIDE_THRESHOLD_PX = 4;

/**
 * Matte Studio DPR-Scaled Waveform Trimmer:
 * - Dimmed unselected regions & burnt-amber [Start --- End] selection bracket
 * - Desktop: full-height edge handles with top grab caps, click to seek, drag middle to slide window
 * - Mobile (< 768px): >= 44x44px bottom grip tabs beneath the waveform line (thumbs never obscure peaks),
 *   locking horizontal drag on handles while preserving vertical page scroll outside handles
 */
export function AudioTrimmerWaveform({
  peaks,
  durationSec,
  startSec,
  endSec,
  currentTime,
  maxCapSec,
  isDesktop,
  onChangeSelection,
  onSeek,
}: AudioTrimmerWaveformProps) {
  const { theme } = useTheme();
  const isCoarsePointer = useMediaQuery('(pointer: coarse)');
  const useTouchGripTabs = !isDesktop || isCoarsePointer;
  const trackRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<ActiveDragState | null>(null);

  const [canvasWidth, setCanvasWidth] = useState(0);
  const [activeHandle, setActiveHandle] = useState<'start' | 'end' | 'slide' | null>(null);

  const safeDuration = durationSec > 0 && Number.isFinite(durationSec) ? durationSec : 0;

  // Track CSS container width for crisp DPR-scaled canvas sizing
  useEffect(() => {
    const node = trackRef.current;
    if (!node) return;

    const updateWidth = () => {
      const next = Math.round(node.clientWidth);
      if (next > 0) setCanvasWidth(next);
    };
    updateWidth();

    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updateWidth);
    ro.observe(node);
    return () => ro.disconnect();
  }, []);

  const startRatio = safeDuration > 0 ? Math.min(1, Math.max(0, startSec / safeDuration)) : 0;
  const endRatio = safeDuration > 0 ? Math.min(1, Math.max(startRatio, endSec / safeDuration)) : 1;
  const playheadRatio =
    safeDuration > 0 ? Math.min(1, Math.max(0, currentTime / safeDuration)) : 0;

  // Synchronous DPR waveform paint (redrawn cleanly on 1-frame theme switch)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || canvasWidth <= 0 || peaks.length === 0) return;

    const cssHeight = Math.max(64, Math.round(canvas.clientHeight || (isDesktop ? 88 : 76)));
    const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 3);
    const backingW = Math.round(canvasWidth * dpr);
    const backingH = Math.round(cssHeight * dpr);

    if (canvas.width !== backingW || canvas.height !== backingH) {
      canvas.width = backingW;
      canvas.height = backingH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const styles = getComputedStyle(canvas);
    const selectedColor = styles.getPropertyValue('--text-primary').trim() || '#F4F4F5';
    const dimmedColor = styles.getPropertyValue('--border-strong').trim() || '#3C3C49';
    const accentColor = styles.getPropertyValue('--accent-bg').trim() || '#F59E0B';
    const accentSoft =
      styles.getPropertyValue('--accent-soft-bg').trim() || 'rgba(245, 158, 11, 0.16)';

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvasWidth, cssHeight);

    const startX = startRatio * canvasWidth;
    const endX = endRatio * canvasWidth;

    // Subtle amber selection bed behind selected waveform peaks
    if (endX > startX) {
      ctx.fillStyle = accentSoft;
      ctx.fillRect(startX, 0, Math.max(2, endX - startX), cssHeight);
    }

    const barCount = peaks.length;
    const slotW = canvasWidth / barCount;
    const barW = Math.max(1.5, Math.min(4, slotW * 0.62));
    const padY = 8;
    const maxBarH = Math.max(10, cssHeight - padY * 2);
    const centerY = cssHeight / 2;

    for (let i = 0; i < barCount; i += 1) {
      const amp = peaks[i] / 255;
      const barH = Math.max(3, amp * maxBarH);
      const x = i * slotW + (slotW - barW) * 0.5;
      const y = centerY - barH * 0.5;
      const barCenterX = x + barW * 0.5;
      const insideSelection = barCenterX >= startX && barCenterX <= endX;

      ctx.save();
      ctx.globalAlpha = insideSelection ? 0.92 : 0.42;
      ctx.fillStyle = insideSelection ? selectedColor : dimmedColor;
      const radius = Math.min(barW * 0.5, barH * 0.5, 1.5);
      if (typeof ctx.roundRect === 'function') {
        ctx.beginPath();
        ctx.roundRect(x, y, barW, barH, radius);
        ctx.fill();
      } else {
        ctx.fillRect(x, y, barW, barH);
      }
      ctx.restore();
    }

    // Crisp vertical playhead hairline
    if (safeDuration > 0) {
      const playheadX = Math.min(canvasWidth - 1, Math.max(1, playheadRatio * canvasWidth));
      ctx.fillStyle = accentColor;
      ctx.fillRect(playheadX - 1, 2, 2, cssHeight - 4);
    }
  }, [peaks, canvasWidth, startRatio, endRatio, playheadRatio, safeDuration, isDesktop, theme]);

  const timeFromClientX = useCallback(
    (clientX: number): number => {
      const el = trackRef.current;
      if (!el || safeDuration <= 0) return 0;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return 0;
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      return ratio * safeDuration;
    },
    [safeDuration],
  );

  const deltaSecondsFromPixels = useCallback(
    (deltaPx: number): number => {
      const el = trackRef.current;
      if (!el || safeDuration <= 0) return 0;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return 0;
      return (deltaPx / rect.width) * safeDuration;
    },
    [safeDuration],
  );

  const beginHandleDrag = (mode: 'start' | 'end', e: ReactPointerEvent<HTMLElement>) => {
    if (safeDuration <= 0) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    e.stopPropagation();
    e.preventDefault();
    dragRef.current = {
      mode,
      pointerId: e.pointerId,
      originClientX: e.clientX,
      moved: true,
      initialSelection: { startSec, endSec },
    };
    setActiveHandle(mode);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer events
    }
  };

  const handleTrackPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (safeDuration <= 0) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    const clickTime = timeFromClientX(e.clientX);
    const insideSelection = clickTime >= startSec && clickTime <= endSec;

    if (isDesktop && insideSelection) {
      // Desktop: click inside seeks playhead; dragging past threshold slides window
      dragRef.current = {
        mode: 'slide',
        pointerId: e.pointerId,
        originClientX: e.clientX,
        moved: false,
        initialSelection: { startSec, endSec },
      };
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic pointer events
      }
      return;
    }

    // Outside selection on desktop, or tap anywhere on waveform track on mobile -> seek playhead
    onSeek(clickTime);
    if (isDesktop) {
      dragRef.current = {
        mode: 'seek',
        pointerId: e.pointerId,
        originClientX: e.clientX,
        moved: false,
        initialSelection: { startSec, endSec },
      };
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic pointer events
      }
    }
  };

  const handleSharedPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;

    if (drag.mode === 'start') {
      const nextTime = timeFromClientX(e.clientX);
      onChangeSelection(
        updateSelectionStart(drag.initialSelection, nextTime, safeDuration, maxCapSec, 'drag'),
      );
      return;
    }

    if (drag.mode === 'end') {
      const nextTime = timeFromClientX(e.clientX);
      onChangeSelection(
        updateSelectionEnd(drag.initialSelection, nextTime, safeDuration, maxCapSec, 'drag'),
      );
      return;
    }

    if (drag.mode === 'slide') {
      const deltaPx = e.clientX - drag.originClientX;
      if (!drag.moved && Math.abs(deltaPx) < SLIDE_THRESHOLD_PX) {
        return;
      }
      drag.moved = true;
      setActiveHandle('slide');
      const deltaSec = deltaSecondsFromPixels(deltaPx);
      onChangeSelection(slideSelectionWindow(drag.initialSelection, deltaSec, safeDuration));
      return;
    }

    if (drag.mode === 'seek') {
      onSeek(timeFromClientX(e.clientX));
    }
  };

  const endSharedPointerDrag = (e: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    setActiveHandle(null);

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release errors
    }

    // Desktop click inside selection without drag seeks playhead cleanly
    if (drag.mode === 'slide' && !drag.moved) {
      onSeek(timeFromClientX(e.clientX));
    }
  };

  const handleEdgeKeyDown = (edge: 'start' | 'end', e: KeyboardEvent<HTMLElement>) => {
    if (safeDuration <= 0) return;
    const step = e.shiftKey ? 5 : 0.5;
    let delta = 0;
    if (e.key === 'ArrowLeft') delta = -step;
    else if (e.key === 'ArrowRight') delta = step;
    else return;

    e.preventDefault();
    e.stopPropagation();
    const cur: SelectionWindow = { startSec, endSec };
    if (edge === 'start') {
      onChangeSelection(updateSelectionStart(cur, startSec + delta, safeDuration, maxCapSec, 'drag'));
    } else {
      onChangeSelection(updateSelectionEnd(cur, endSec + delta, safeDuration, maxCapSec, 'drag'));
    }
  };

  const startPct = startRatio * 100;
  const endPct = endRatio * 100;
  const widthPct = Math.max(0.4, endPct - startPct);

  // Mobile bottom grip tab horizontal positions (clamped inside container with >= 44px separation awareness)
  const mobileTabHalfW = 22;
  const rawStartPx = canvasWidth > 0 ? startRatio * canvasWidth : 0;
  const rawEndPx = canvasWidth > 0 ? endRatio * canvasWidth : canvasWidth;
  const minCenterPx = mobileTabHalfW;
  const maxCenterPx = Math.max(minCenterPx, canvasWidth - mobileTabHalfW);
  let mobileStartCenterPx = Math.min(maxCenterPx, Math.max(minCenterPx, rawStartPx));
  let mobileEndCenterPx = Math.min(maxCenterPx, Math.max(minCenterPx, rawEndPx));
  if (canvasWidth > 96 && mobileEndCenterPx - mobileStartCenterPx < 44) {
    const mid = (mobileStartCenterPx + mobileEndCenterPx) / 2;
    mobileStartCenterPx = Math.max(minCenterPx, Math.min(maxCenterPx - 44, mid - 22));
    mobileEndCenterPx = Math.min(maxCenterPx, mobileStartCenterPx + 44);
  }

  return (
    <div data-testid="audio-trimmer-waveform" className="w-full select-none">
      {/* Main Matte Studio Waveform Track */}
      <div
        ref={trackRef}
        data-testid="audio-trimmer-track"
        onPointerDown={handleTrackPointerDown}
        onPointerMove={handleSharedPointerMove}
        onPointerUp={endSharedPointerDrag}
        onPointerCancel={endSharedPointerDrag}
        style={{ touchAction: isDesktop ? 'none' : 'pan-y' }}
        className={`relative h-[76px] w-full overflow-visible rounded-lg bg-inset ring-1 ring-border-subtle md:h-[88px] ${
          activeHandle === 'slide'
            ? 'cursor-grabbing'
            : isDesktop
              ? 'cursor-pointer'
              : 'cursor-pointer'
        }`}
      >
        <div className="pointer-events-none relative h-full w-full overflow-hidden rounded-lg">
          <canvas
            ref={canvasRef}
            data-testid="audio-trimmer-canvas"
            className="block h-full w-full"
          />

          {/* Burnt-amber top & bottom selection bracket rails */}
          <div
            data-testid="audio-trimmer-selection-window"
            className="pointer-events-none absolute inset-y-0"
            style={{ left: `${startPct}%`, width: `${widthPct}%` }}
          >
            <div className="absolute inset-x-0 top-0 h-0.5 bg-accent-bg" />
            <div className="absolute inset-x-0 bottom-0 h-0.5 bg-accent-bg" />
            <div className="absolute inset-y-0 left-0 w-0.5 bg-accent-bg" />
            <div className="absolute inset-y-0 right-0 w-0.5 bg-accent-bg" />
          </div>
        </div>

        {/* Fine-Pointer Desktop Full-Height Edge Handles with Crisp Top Grab Caps */}
        {!useTouchGripTabs && (
          <>
            <div
              role="slider"
              tabIndex={0}
              aria-label="Selection start"
              aria-valuemin={0}
              aria-valuemax={Math.round(safeDuration * 10) / 10}
              aria-valuenow={Math.round(startSec * 10) / 10}
              aria-valuetext={formatTrimmerTime(startSec)}
              data-testid="trimmer-handle-start-desktop"
              onPointerDown={(e) => beginHandleDrag('start', e)}
              onPointerMove={handleSharedPointerMove}
              onPointerUp={endSharedPointerDrag}
              onPointerCancel={endSharedPointerDrag}
              onKeyDown={(e) => handleEdgeKeyDown('start', e)}
              style={{ left: `${startPct}%`, touchAction: 'none' }}
              className="group absolute -inset-y-1 z-20 flex w-4 -translate-x-1/2 cursor-ew-resize flex-col items-center focus:outline-none"
            >
              <span
                className={`h-3 w-3 rounded-full bg-accent-bg ring-2 ring-canvas transition-transform group-hover:scale-110 group-focus-visible:ring-accent ${
                  activeHandle === 'start' ? 'scale-110' : ''
                }`}
              />
              <span className="w-0.5 flex-1 bg-accent-bg" />
            </div>

            <div
              role="slider"
              tabIndex={0}
              aria-label="Selection end"
              aria-valuemin={0}
              aria-valuemax={Math.round(safeDuration * 10) / 10}
              aria-valuenow={Math.round(endSec * 10) / 10}
              aria-valuetext={formatTrimmerTime(endSec)}
              data-testid="trimmer-handle-end-desktop"
              onPointerDown={(e) => beginHandleDrag('end', e)}
              onPointerMove={handleSharedPointerMove}
              onPointerUp={endSharedPointerDrag}
              onPointerCancel={endSharedPointerDrag}
              onKeyDown={(e) => handleEdgeKeyDown('end', e)}
              style={{ left: `${endPct}%`, touchAction: 'none' }}
              className="group absolute -inset-y-1 z-20 flex w-4 -translate-x-1/2 cursor-ew-resize flex-col items-center focus:outline-none"
            >
              <span
                className={`h-3 w-3 rounded-full bg-accent-bg ring-2 ring-canvas transition-transform group-hover:scale-110 group-focus-visible:ring-accent ${
                  activeHandle === 'end' ? 'scale-110' : ''
                }`}
              />
              <span className="w-0.5 flex-1 bg-accent-bg" />
            </div>
          </>
        )}
      </div>

      {/* Mobile & Coarse-Pointer Tablet Bottom Grip Tabs (>= 44x44px hit targets beneath waveform line) */}
      {useTouchGripTabs && (
        <div
          data-testid="trimmer-mobile-grip-rail"
          className="relative mt-1 h-12 w-full"
          style={{ touchAction: 'pan-y' }}
        >
          {/* Start Bottom Grip Tab */}
          <button
            type="button"
            role="slider"
            aria-label="Drag start handle"
            aria-valuemin={0}
            aria-valuemax={Math.round(safeDuration * 10) / 10}
            aria-valuenow={Math.round(startSec * 10) / 10}
            aria-valuetext={formatTrimmerTime(startSec)}
            data-testid="trimmer-handle-start-mobile"
            onPointerDown={(e) => beginHandleDrag('start', e)}
            onPointerMove={handleSharedPointerMove}
            onPointerUp={endSharedPointerDrag}
            onPointerCancel={endSharedPointerDrag}
            onKeyDown={(e) => handleEdgeKeyDown('start', e)}
            style={{
              left: canvasWidth > 0 ? `${mobileStartCenterPx}px` : `${startPct}%`,
              touchAction: 'none',
            }}
            className={`absolute top-0 flex h-11 w-11 -translate-x-1/2 select-none flex-col items-center justify-start pt-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
              activeHandle === 'start' ? 'z-30' : 'z-20'
            }`}
          >
            <span aria-hidden="true" className="h-1.5 w-0.5 bg-accent-bg" />
            <span
              className={`flex h-7 w-9 items-center justify-center rounded-md border text-[11px] font-semibold transition-colors ${
                activeHandle === 'start'
                  ? 'border-accent bg-accent-bg text-accent-fg'
                  : 'border-accent-border bg-surface-2 text-accent'
              }`}
            >
              A
            </span>
          </button>

          {/* End Bottom Grip Tab */}
          <button
            type="button"
            role="slider"
            aria-label="Drag end handle"
            aria-valuemin={0}
            aria-valuemax={Math.round(safeDuration * 10) / 10}
            aria-valuenow={Math.round(endSec * 10) / 10}
            aria-valuetext={formatTrimmerTime(endSec)}
            data-testid="trimmer-handle-end-mobile"
            onPointerDown={(e) => beginHandleDrag('end', e)}
            onPointerMove={handleSharedPointerMove}
            onPointerUp={endSharedPointerDrag}
            onPointerCancel={endSharedPointerDrag}
            onKeyDown={(e) => handleEdgeKeyDown('end', e)}
            style={{
              left: canvasWidth > 0 ? `${mobileEndCenterPx}px` : `${endPct}%`,
              touchAction: 'none',
            }}
            className={`absolute top-0 flex h-11 w-11 -translate-x-1/2 select-none flex-col items-center justify-start pt-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
              activeHandle === 'end' ? 'z-30' : 'z-20'
            }`}
          >
            <span aria-hidden="true" className="h-1.5 w-0.5 bg-accent-bg" />
            <span
              className={`flex h-7 w-9 items-center justify-center rounded-md border text-[11px] font-semibold transition-colors ${
                activeHandle === 'end'
                  ? 'border-accent bg-accent-bg text-accent-fg'
                  : 'border-accent-border bg-surface-2 text-accent'
              }`}
            >
              B
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
