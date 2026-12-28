import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { Minus, Pause, Play, Plus, X } from 'lucide-react';
import type { AutoScrollController } from '../../hooks/useAutoScroll';
import {
  AUTO_SCROLL_DEFAULT_MULTIPLIER,
  AUTO_SCROLL_MAX_MULTIPLIER,
  AUTO_SCROLL_MIN_MULTIPLIER,
  formatAutoScrollMultiplier,
} from '../../utils/autoScroll';

interface AutoScrollControlsProps {
  controller: AutoScrollController;
  variant: 'hud' | 'rail' | 'sheet';
  testIdPrefix: string;
  /** Optional safe-area bottom inset when pinned at viewport bottom (Mobile Stage Mode). */
  safeAreaBottom?: boolean;
  /** Optional dismiss handler for the toggleable Mobile Stage Mode bottom rail. */
  onDismiss?: () => void;
}

/**
 * Auto-Scroll transport controls shared across:
 * - `hud`: Desktop Stage Mode pinned HUD inline capsule
 * - `rail`: Docked hairline bottom rail for Pop-Out panes and Mobile Stage Mode
 * - `sheet`: Mobile Stage Sheet control row
 */
export function AutoScrollControls({
  controller,
  variant,
  testIdPrefix,
  safeAreaBottom = false,
  onDismiss,
}: AutoScrollControlsProps) {
  const {
    isRunning,
    canScroll,
    multiplier,
    formattedDuration,
    paceSource,
    yieldedByUser,
    toggle,
    decreaseMultiplier,
    increaseMultiplier,
    resetMultiplier,
  } = controller;

  const multLabel = formatAutoScrollMultiplier(multiplier);
  const atMin = multiplier <= AUTO_SCROLL_MIN_MULTIPLIER + 1e-6;
  const atMax = multiplier >= AUTO_SCROLL_MAX_MULTIPLIER - 1e-6;
  const isModified = Math.abs(multiplier - AUTO_SCROLL_DEFAULT_MULTIPLIER) > 1e-6;

  // Double-tap / double-click snaps speed back to 1.0x while ignoring accidental single taps
  const lastTouchTapMsRef = useRef<number>(0);

  const handleSpeedReadoutDoubleClick = () => {
    if (!canScroll || !isModified) return;
    lastTouchTapMsRef.current = 0;
    resetMultiplier();
  };

  const handleSpeedReadoutPointerUp = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.pointerType !== 'touch') return;
    if (!canScroll || !isModified) return;
    const now = Date.now();
    if (now - lastTouchTapMsRef.current <= 350) {
      lastTouchTapMsRef.current = 0;
      resetMultiplier();
    } else {
      lastTouchTapMsRef.current = now;
    }
  };

  const handleSpeedReadoutKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!canScroll || !isModified) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      resetMultiplier();
    }
  };

  const paceLabel =
    paceSource === 'duration' && formattedDuration
      ? `Fit ${formattedDuration}`
      : 'Default pace';

  const paceTitle =
    paceSource === 'duration' && formattedDuration
      ? `Auto-scroll fitted to song duration (${formattedDuration})`
      : 'No song duration set (using steady default pace)';

  if (variant === 'hud') {
    if (!isRunning) {
      return (
        <div
          role="group"
          aria-label="Auto-scroll controls"
          data-testid={`${testIdPrefix}-controls`}
          data-autoscroll-running="false"
          data-autoscroll-scrollable={String(canScroll)}
          className="flex shrink-0 items-center"
        >
          <button
            type="button"
            data-testid={`${testIdPrefix}-toggle`}
            disabled={!canScroll}
            aria-pressed={false}
            aria-label={
              canScroll
                ? `Start auto-scroll${isModified ? ` at ${multLabel}` : ''}`
                : 'Auto-scroll unavailable, fits view'
            }
            title={
              canScroll
                ? `Start auto-scroll (${paceTitle}${isModified ? ` · ${multLabel}` : ''})`
                : 'Fits view (no scrolling needed)'
            }
            onClick={toggle}
            className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center gap-1.5 rounded-md border border-border-subtle bg-surface-2 px-2.5 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:bg-canvas disabled:text-ink-muted disabled:opacity-50 fine-md:h-8 fine-md:min-h-0 fine-md:min-w-0"
          >
            <Play className="ml-0.5 h-3.5 w-3.5 shrink-0 fill-current" />
            <span className="hidden lg:inline">Scroll</span>
            {canScroll && isModified && (
              <span className="font-mono text-[11px] font-medium text-accent tabular-nums">
                {multLabel}
              </span>
            )}
          </button>
        </div>
      );
    }

    return (
      <div
        role="group"
        aria-label="Auto-scroll controls"
        data-testid={`${testIdPrefix}-controls`}
        data-autoscroll-running="true"
        data-autoscroll-scrollable={String(canScroll)}
        className="flex min-h-[44px] shrink-0 items-center rounded-md border border-border-subtle bg-canvas p-0.5 fine-md:h-8 fine-md:min-h-0"
      >
        <button
          type="button"
          data-testid={`${testIdPrefix}-toggle`}
          aria-pressed
          aria-label="Pause auto-scroll"
          title={`Pause auto-scroll (${paceLabel})`}
          onClick={toggle}
          className="inline-flex min-h-[40px] min-w-[40px] select-none items-center justify-center gap-1 rounded bg-accent-soft px-2 text-[11px] font-semibold text-accent ring-1 ring-accent-border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:h-7 fine-md:min-h-0 fine-md:min-w-0"
        >
          <Pause className="h-3.5 w-3.5 shrink-0 fill-current" />
          <span className="hidden min-[1440px]:inline">Scrolling</span>
        </button>

        <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-border-subtle" />

        <button
          type="button"
          data-testid={`${testIdPrefix}-slower`}
          disabled={atMin}
          aria-label="Decrease auto-scroll speed"
          title="Slower auto-scroll"
          onClick={decreaseMultiplier}
          className="inline-flex min-h-[40px] min-w-[40px] select-none items-center justify-center rounded text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-35 fine-md:h-7 fine-md:w-7 fine-md:min-h-0 fine-md:min-w-0"
        >
          <Minus className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          data-testid={`${testIdPrefix}-speed`}
          onDoubleClick={handleSpeedReadoutDoubleClick}
          onPointerUp={handleSpeedReadoutPointerUp}
          onKeyDown={handleSpeedReadoutKeyDown}
          disabled={!isModified}
          title={
            isModified
              ? `Speed ${multLabel} (${paceLabel}) · Double-click to reset to 1.0x`
              : `${paceTitle}`
          }
          aria-label={`Auto-scroll speed ${multLabel}${isModified ? ', double-click to reset to 1.0x' : ''}`}
          className={`inline-flex min-h-[40px] min-w-[46px] touch-manipulation select-none items-center justify-center rounded px-1 font-mono text-[11px] font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-default fine-md:h-7 fine-md:min-h-0 ${
            isModified
              ? 'text-accent hover:bg-surface-2'
              : 'text-ink-secondary'
          }`}
        >
          {multLabel}
        </button>

        <button
          type="button"
          data-testid={`${testIdPrefix}-faster`}
          disabled={atMax}
          aria-label="Increase auto-scroll speed"
          title="Faster auto-scroll"
          onClick={increaseMultiplier}
          className="inline-flex min-h-[40px] min-w-[40px] select-none items-center justify-center rounded text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-35 fine-md:h-7 fine-md:w-7 fine-md:min-h-0 fine-md:min-w-0"
        >
          <Plus className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  if (variant === 'sheet') {
    return (
      <div
        data-testid={`${testIdPrefix}-sheet-row`}
        data-autoscroll-running={String(isRunning)}
        data-autoscroll-scrollable={String(canScroll)}
        className="space-y-2 rounded-lg border border-border-subtle bg-canvas px-3.5 py-2.5"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <span className="block text-xs font-semibold text-ink-primary">Auto-Scroll</span>
            <span className="block font-mono text-[11px] text-ink-secondary tabular-nums">
              {!canScroll
                ? 'Fits view'
                : `${paceLabel}${yieldedByUser && !isRunning ? ' · Paused by input' : ''}`}
            </span>
          </div>

          <button
            type="button"
            data-testid={`${testIdPrefix}-sheet-toggle`}
            disabled={!canScroll}
            aria-pressed={isRunning}
            onClick={toggle}
            className={`inline-flex min-h-[44px] min-w-[88px] select-none items-center justify-center gap-1.5 rounded-md px-3 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-40 ${
              isRunning
                ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                : 'border border-border-subtle bg-surface-2 text-ink-primary hover:bg-surface-hover'
            }`}
          >
            {isRunning ? (
              <>
                <Pause className="h-3.5 w-3.5 shrink-0 fill-current" />
                <span>Pause</span>
              </>
            ) : (
              <>
                <Play className="ml-0.5 h-3.5 w-3.5 shrink-0 fill-current" />
                <span>Start</span>
              </>
            )}
          </button>
        </div>

        <div className={`flex items-center gap-1.5 ${!canScroll ? 'opacity-45' : ''}`}>
          <button
            type="button"
            data-testid={`${testIdPrefix}-sheet-slower`}
            disabled={!canScroll || atMin}
            aria-label="Decrease auto-scroll speed"
            onClick={decreaseMultiplier}
            className="inline-flex h-11 w-11 shrink-0 select-none items-center justify-center rounded-md border border-border-subtle bg-surface-1 text-ink-primary transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-35"
          >
            <Minus className="h-4 w-4" />
          </button>

          <button
            type="button"
            data-testid={`${testIdPrefix}-sheet-speed`}
            disabled={!canScroll || !isModified}
            onDoubleClick={handleSpeedReadoutDoubleClick}
            onPointerUp={handleSpeedReadoutPointerUp}
            onKeyDown={handleSpeedReadoutKeyDown}
            title={
              canScroll && isModified
                ? `Speed ${multLabel} · Double-tap to reset to 1.0x`
                : paceTitle
            }
            aria-label={`Auto-scroll speed ${multLabel}${canScroll && isModified ? ', double-tap to reset to 1.0x' : ''}`}
            className={`flex h-11 min-w-0 flex-1 touch-manipulation select-none items-center justify-center rounded-md border border-border-subtle bg-surface-1 px-2 font-mono text-xs font-semibold tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-default ${
              canScroll && isModified ? 'text-accent hover:bg-surface-2' : 'text-ink-primary'
            }`}
          >
            {multLabel}
          </button>

          <button
            type="button"
            data-testid={`${testIdPrefix}-sheet-faster`}
            disabled={!canScroll || atMax}
            aria-label="Increase auto-scroll speed"
            onClick={increaseMultiplier}
            className="inline-flex h-11 w-11 shrink-0 select-none items-center justify-center rounded-md border border-border-subtle bg-surface-1 text-ink-primary transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-35"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>
      </div>
    );
  }

  // Docked bottom rail for PopOutPane and Mobile Stage Mode
  return (
    <div
      role="group"
      aria-label="Auto-scroll controls"
      data-testid={`${testIdPrefix}-rail`}
      data-autoscroll-running={String(isRunning)}
      data-autoscroll-scrollable={String(canScroll)}
      className="no-print shrink-0 border-t border-border-subtle bg-surface-1"
      style={
        safeAreaBottom
          ? {
              paddingBottom: 'env(safe-area-inset-bottom)',
              paddingLeft: 'env(safe-area-inset-left)',
              paddingRight: 'env(safe-area-inset-right)',
            }
          : undefined
      }
    >
      <div className="flex h-11 items-center justify-between gap-1.5 px-2 fine-md:h-9 fine-md:px-2.5">
        <div className="flex min-w-0 items-center gap-1">
          <button
            type="button"
            data-testid={`${testIdPrefix}-toggle`}
            disabled={!canScroll}
            aria-pressed={isRunning}
            aria-label={
              !canScroll
                ? 'Auto-scroll unavailable, fits view'
                : isRunning
                  ? 'Pause auto-scroll'
                  : 'Start auto-scroll'
            }
            title={
              !canScroll
                ? 'Fits view (no scrolling needed)'
                : isRunning
                  ? `Pause auto-scroll (${paceLabel})`
                  : `Start auto-scroll (${paceTitle})`
            }
            onClick={toggle}
            className={`inline-flex h-11 min-w-[44px] shrink-0 select-none items-center justify-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-40 fine-md:h-7 fine-md:min-w-0 fine-md:px-2 fine-md:text-[11px] ${
              isRunning
                ? 'bg-accent-soft text-accent ring-1 ring-accent-border'
                : 'border border-border-subtle bg-canvas text-ink-primary hover:bg-surface-2 disabled:hover:bg-canvas'
            }`}
          >
            {isRunning ? (
              <>
                <Pause className="h-3.5 w-3.5 shrink-0 fill-current" />
                <span>Pause</span>
              </>
            ) : (
              <>
                <Play className="ml-0.5 h-3.5 w-3.5 shrink-0 fill-current" />
                <span>Scroll</span>
              </>
            )}
          </button>

          <div
            className={`flex shrink-0 items-center rounded-md border border-border-subtle bg-canvas ${
              !canScroll ? 'opacity-45' : ''
            }`}
          >
            <button
              type="button"
              data-testid={`${testIdPrefix}-slower`}
              disabled={!canScroll || atMin}
              aria-label="Decrease auto-scroll speed"
              title={canScroll ? 'Slower auto-scroll' : 'Fits view'}
              onClick={decreaseMultiplier}
              className="inline-flex h-11 w-11 select-none items-center justify-center rounded-l-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent fine-md:h-7 fine-md:w-7"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              data-testid={`${testIdPrefix}-speed`}
              disabled={!canScroll || !isModified}
              onDoubleClick={handleSpeedReadoutDoubleClick}
              onPointerUp={handleSpeedReadoutPointerUp}
              onKeyDown={handleSpeedReadoutKeyDown}
              title={
                !canScroll
                  ? 'Fits view (no scrolling needed)'
                  : isModified
                    ? `Speed ${multLabel} · Double-click to reset to 1.0x`
                    : paceTitle
              }
              aria-label={`Auto-scroll speed ${multLabel}${canScroll && isModified ? ', double-tap to reset to 1.0x' : ''}`}
              className={`inline-flex h-11 min-w-[46px] touch-manipulation select-none items-center justify-center border-x border-border-subtle px-1.5 font-mono text-xs font-medium tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-default fine-md:h-7 fine-md:min-w-[46px] fine-md:text-[11px] ${
                canScroll && isModified
                  ? 'text-accent hover:bg-surface-2'
                  : 'text-ink-secondary'
              }`}
            >
              {multLabel}
            </button>

            <button
              type="button"
              data-testid={`${testIdPrefix}-faster`}
              disabled={!canScroll || atMax}
              aria-label="Increase auto-scroll speed"
              title={canScroll ? 'Faster auto-scroll' : 'Fits view'}
              onClick={increaseMultiplier}
              className="inline-flex h-11 w-11 select-none items-center justify-center rounded-r-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent fine-md:h-7 fine-md:w-7"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="flex min-w-0 items-center gap-1">
          <span
            data-testid={`${testIdPrefix}-pace`}
            title={canScroll ? paceTitle : 'Fits inside this pane (no scrolling needed)'}
            className="truncate font-mono text-[11px] text-ink-muted tabular-nums"
          >
            {!canScroll ? 'Fits view' : yieldedByUser && !isRunning ? 'Paused' : paceLabel}
          </span>

          {onDismiss && (
            <button
              type="button"
              data-testid={`${testIdPrefix}-dismiss`}
              onClick={onDismiss}
              aria-label="Hide auto-scroll bar"
              title="Hide auto-scroll bar"
              className="inline-flex h-11 w-11 shrink-0 select-none items-center justify-center rounded-md text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent fine-md:h-7 fine-md:w-7"
            >
              <X className="h-4 w-4 fine-md:h-3.5 fine-md:w-3.5" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
