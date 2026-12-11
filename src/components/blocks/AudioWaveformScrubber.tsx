import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { useTheme } from '../../context/ThemeContext';
import {
  WAVEFORM_DECODE_MAX_BYTES,
  readWaveformPeaks,
  waveformDecodeQueue,
} from '../../utils/waveformPeaks';

interface AudioWaveformScrubberProps {
  blockId: string;
  mediaId: string;
  fileSize: number | undefined;
  blobExists: boolean | undefined;
  codecError: boolean;
  metadataLoaded: boolean;
  currentTime: number;
  duration: number;
  loopA: number | null;
  loopB: number | null;
  loopEnabled: boolean;
  onScrub: (seconds: number) => void;
}

/**
 * OOM-guarded DPR-scaled Canvas Audio Waveform Scrubber:
 * - Lazy-decodes when entering the viewport via serial 1-at-a-time FIFO queue
 * - Hard `<= 25 MB` decode ceiling (> 25 MB silently renders the lightweight linear scrubber)
 * - Quantized 96-bar matte waveform with burnt-amber `[A ━━━ B]` loop region overlay
 * - `>= 44px` mobile hit height, `select-none`, pointer-capture drag scrubbing, and keyboard seeking
 */
export function AudioWaveformScrubber({
  blockId,
  mediaId,
  fileSize,
  blobExists,
  codecError,
  metadataLoaded,
  currentTime,
  duration,
  loopA,
  loopB,
  loopEnabled,
  onScrub,
}: AudioWaveformScrubberProps) {
  const { theme } = useTheme();
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const draggingRef = useRef(false);

  const eligibleForWaveform =
    blobExists !== false &&
    !codecError &&
    (fileSize === undefined || (fileSize > 0 && fileSize <= WAVEFORM_DECODE_MAX_BYTES));

  const [inView, setInView] = useState(false);
  const [peaks, setPeaks] = useState<Uint8Array | null>(() =>
    eligibleForWaveform ? readWaveformPeaks(mediaId) : null,
  );
  const [canvasWidth, setCanvasWidth] = useState(0);

  // Sync cached peaks immediately when mediaId changes
  useEffect(() => {
    if (!eligibleForWaveform) {
      setPeaks(null);
      return;
    }
    setPeaks(readWaveformPeaks(mediaId));
  }, [mediaId, eligibleForWaveform]);

  // Lazy IntersectionObserver trigger so offscreen tracks never decode eagerly
  useEffect(() => {
    if (inView) return;
    const node = containerRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setInView(true);
            observer.disconnect();
            break;
          }
        }
      },
      { rootMargin: '120px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [inView]);

  // Enqueue serial 1-at-a-time FIFO waveform decode once visible in viewport
  useEffect(() => {
    if (!inView || !eligibleForWaveform || peaks !== null) return;
    const controller = new AbortController();
    let active = true;

    void waveformDecodeQueue
      .enqueue(mediaId, fileSize, controller.signal)
      .then((computed) => {
        if (active && computed) {
          setPeaks(computed);
        }
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [inView, eligibleForWaveform, peaks, mediaId, fileSize]);

  // Track CSS container width for crisp DPR-scaled canvas sizing
  useEffect(() => {
    const node = containerRef.current;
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

  const safeDuration = duration > 0 && Number.isFinite(duration) ? duration : 0;
  const progressRatio =
    safeDuration > 0 ? Math.min(1, Math.max(0, currentTime / safeDuration)) : 0;
  const progressPct = progressRatio * 100;

  // Paint DPR-scaled matte bar waveform (redraws synchronously on 1-frame theme switch)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !peaks || canvasWidth <= 0) return;

    const cssHeight = Math.max(36, Math.round(canvas.clientHeight || 40));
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
    const playedColor = styles.getPropertyValue('--text-primary').trim() || '#F4F4F5';
    const unplayedColor = styles.getPropertyValue('--border-strong').trim() || '#3C3C49';
    const playheadColor = styles.getPropertyValue('--accent-bg').trim() || '#F59E0B';

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, canvasWidth, cssHeight);

    const barCount = peaks.length;
    const slotW = canvasWidth / barCount;
    const barW = Math.max(1.5, Math.min(3.5, slotW * 0.62));
    const padY = 4;
    const maxBarH = Math.max(8, cssHeight - padY * 2);
    const centerY = cssHeight / 2;
    const playheadX = progressRatio * canvasWidth;

    for (let i = 0; i < barCount; i += 1) {
      const amp = peaks[i] / 255;
      const barH = Math.max(3, amp * maxBarH);
      const x = i * slotW + (slotW - barW) * 0.5;
      const y = centerY - barH * 0.5;
      const barCenterX = x + barW * 0.5;

      ctx.fillStyle = barCenterX <= playheadX ? playedColor : unplayedColor;
      const radius = Math.min(barW * 0.5, barH * 0.5, 1.5);
      if (typeof ctx.roundRect === 'function') {
        ctx.beginPath();
        ctx.roundRect(x, y, barW, barH, radius);
        ctx.fill();
      } else {
        ctx.fillRect(x, y, barW, barH);
      }
    }

    // Crisp vertical playhead hairline
    if (safeDuration > 0) {
      const clampedX = Math.min(canvasWidth - 1, Math.max(1, playheadX));
      ctx.fillStyle = playheadColor;
      ctx.fillRect(clampedX - 1, 2, 2, cssHeight - 4);
    }
  }, [peaks, canvasWidth, progressRatio, safeDuration, theme]);

  const scrubFromClientX = useCallback(
    (clientX: number) => {
      if (!metadataLoaded || safeDuration <= 0) return;
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      onScrub(ratio * safeDuration);
    },
    [metadataLoaded, safeDuration, onScrub],
  );

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!metadataLoaded || safeDuration <= 0) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    draggingRef.current = true;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer events without active pointerId
    }
    scrubFromClientX(e.clientX);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    scrubFromClientX(e.clientX);
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release errors
    }
  };

  const handleSliderKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!metadataLoaded || safeDuration <= 0) return;
    if (e.key === 'Home') {
      e.preventDefault();
      onScrub(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      onScrub(safeDuration);
    }
  };

  const loopRangeStyle =
    safeDuration > 0 && loopA !== null && loopB !== null
      ? {
          left: `${Math.min(100, Math.max(0, (loopA / safeDuration) * 100))}%`,
          width: `${Math.min(100, Math.max(0.5, ((loopB - loopA) / safeDuration) * 100))}%`,
        }
      : null;

  const markerAPct =
    safeDuration > 0 && loopA !== null
      ? Math.min(100, Math.max(0, (loopA / safeDuration) * 100))
      : null;
  const markerBPct =
    safeDuration > 0 && loopB !== null
      ? Math.min(100, Math.max(0, (loopB / safeDuration) * 100))
      : null;

  return (
    <div
      ref={containerRef}
      role="slider"
      tabIndex={metadataLoaded ? 0 : -1}
      aria-label="Audio timeline scrubber"
      aria-valuemin={0}
      aria-valuemax={safeDuration > 0 ? Math.round(safeDuration * 10) / 10 : 1}
      aria-valuenow={Math.round(Math.min(currentTime, safeDuration || 1) * 10) / 10}
      aria-disabled={!metadataLoaded}
      data-testid={`audio-scrubber-${blockId}`}
      data-waveform={peaks ? 'canvas' : 'linear'}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onKeyDown={handleSliderKeyDown}
      className={`relative flex h-12 w-full select-none items-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent md:h-11 ${
        metadataLoaded ? 'cursor-pointer touch-none' : 'cursor-not-allowed opacity-70'
      }`}
    >
      {peaks ? (
        <div className="pointer-events-none relative h-10 w-full overflow-hidden rounded-md bg-inset ring-1 ring-border-subtle">
          <canvas
            ref={canvasRef}
            data-testid={`audio-waveform-canvas-${blockId}`}
            className="block h-full w-full"
          />

          {loopRangeStyle && (
            <div
              data-testid="audio-ab-range-overlay"
              className={`absolute inset-y-0 border-x-2 border-accent ${
                loopEnabled ? 'bg-accent/35' : 'bg-accent/15'
              }`}
              style={loopRangeStyle}
            />
          )}
          {markerAPct !== null && (
            <div
              className="absolute inset-y-0 w-0.5 bg-accent"
              style={{ left: `${markerAPct}%` }}
            />
          )}
          {markerBPct !== null && (
            <div
              className="absolute inset-y-0 w-0.5 bg-accent"
              style={{ left: `${markerBPct}%` }}
            />
          )}
        </div>
      ) : (
        <>
          <div className="pointer-events-none relative h-2 w-full overflow-hidden rounded-full bg-surface-2">
            <div
              data-testid={`audio-progress-fill-${blockId}`}
              className="absolute inset-y-0 left-0 bg-ink-secondary/70"
              style={{ width: `${progressPct}%` }}
            />
            {loopRangeStyle && (
              <div
                data-testid="audio-ab-range-overlay"
                className={`absolute inset-y-0 border-x-2 border-accent ${
                  loopEnabled ? 'bg-accent/45' : 'bg-accent/20'
                }`}
                style={loopRangeStyle}
              />
            )}
            {markerAPct !== null && (
              <div
                className="absolute inset-y-0 w-0.5 bg-accent"
                style={{ left: `${markerAPct}%` }}
              />
            )}
            {markerBPct !== null && (
              <div
                className="absolute inset-y-0 w-0.5 bg-accent"
                style={{ left: `${markerBPct}%` }}
              />
            )}
          </div>

          <div
            className="pointer-events-none absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-canvas bg-ink-primary shadow"
            style={{ left: `${progressPct}%` }}
          />
        </>
      )}
    </div>
  );
}
