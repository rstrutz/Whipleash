import { describe, expect, it } from 'vitest';
import {
  TAP_TEMPO_BOUNCE_GUARD_MS,
  TAP_TEMPO_RESET_MS,
  TAP_TEMPO_WINDOW_SIZE,
  TapTempoTracker,
  createTapTempoState,
  recordTap,
} from './tapTempo';

describe('Phase 6 Module #7: Tap Tempo (6-tap rolling window, 2s reset, <120ms guard, 30-300 clamp)', () => {
  it('returns null BPM on first tap and computes accurate BPM from tap 2 onward', () => {
    const tracker = new TapTempoTracker();

    const r1 = tracker.tap(1000);
    expect(r1.bpm).toBeNull();
    expect(r1.tapCount).toBe(1);
    expect(r1.ignored).toBe(false);

    // 500ms interval -> 120 BPM
    const r2 = tracker.tap(1500);
    expect(r2.bpm).toBe(120);
    expect(r2.tapCount).toBe(2);

    const r3 = tracker.tap(2000);
    expect(r3.bpm).toBe(120);
    expect(r3.tapCount).toBe(3);
  });

  it('maintains a rolling 6-tap window that evicts older taps when tempo changes', () => {
    const tracker = new TapTempoTracker();
    let t = 1000;

    // 6 taps at 120 BPM (500ms spacing)
    for (let i = 0; i < TAP_TEMPO_WINDOW_SIZE; i += 1) {
      tracker.tap(t);
      t += 500;
    }
    expect(tracker.getState().taps).toHaveLength(6);
    expect(tracker.getState().lastBpm).toBe(120);

    // Shift to 150 BPM (400ms spacing) for 5 new taps (total 6 taps at 400ms span)
    t -= 500; // last tap timestamp
    for (let i = 0; i < 5; i += 1) {
      t += 400;
      const res = tracker.tap(t);
      expect(res.tapCount).toBe(6);
    }

    // All 5 intervals in the 6-tap window are now 400ms -> 150 BPM
    expect(tracker.getState().lastBpm).toBe(150);
  });

  it('resets the window cleanly after > 2,000 ms of inactivity', () => {
    const tracker = new TapTempoTracker();
    tracker.tap(1000);
    expect(tracker.tap(1500).bpm).toBe(120);

    // 2001ms gap triggers reset
    const afterPause = tracker.tap(1500 + TAP_TEMPO_RESET_MS + 1);
    expect(afterPause.reset).toBe(true);
    expect(afterPause.bpm).toBeNull();
    expect(afterPause.tapCount).toBe(1);

    // Next tap 600ms later -> 100 BPM cleanly without legacy 120 BPM bias
    const next = tracker.tap(1500 + TAP_TEMPO_RESET_MS + 1 + 600);
    expect(next.bpm).toBe(100);
    expect(next.tapCount).toBe(2);
  });

  it('ignores accidental bounces faster than 120 ms without corrupting the window', () => {
    const tracker = new TapTempoTracker();
    tracker.tap(1000);
    expect(tracker.tap(1500).bpm).toBe(120);

    // Bounce at +60ms (< 120ms)
    const bounce = tracker.tap(1500 + TAP_TEMPO_BOUNCE_GUARD_MS - 60);
    expect(bounce.ignored).toBe(true);
    expect(bounce.bpm).toBe(120);
    expect(bounce.tapCount).toBe(2);

    // Real tap at 2000ms keeps 120 BPM intact
    const real = tracker.tap(2000);
    expect(real.ignored).toBe(false);
    expect(real.bpm).toBe(120);
    expect(real.tapCount).toBe(3);
  });

  it('clamps extreme tap intervals strictly within 30–300 BPM', () => {
    // Very fast taps right above bounce guard (150ms -> 400 BPM raw -> clamped to 300)
    let state = createTapTempoState();
    state = recordTap(state, 1000).state;
    const fast = recordTap(state, 1150);
    expect(fast.bpm).toBe(300);

    // Very slow taps right at 2000ms limit (2000ms -> 30 BPM)
    let slowState = createTapTempoState();
    slowState = recordTap(slowState, 1000).state;
    const slow = recordTap(slowState, 3000);
    expect(slow.bpm).toBe(30);
  });
});
