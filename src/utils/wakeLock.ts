import { useSyncExternalStore } from 'react';

export type WakeLockStatus = 'idle' | 'active' | 'reacquiring' | 'unsupported' | 'denied';

export interface WakeLockSnapshot {
  status: WakeLockStatus;
  supported: boolean;
  wanted: boolean;
}

interface WakeLockSentinelLike extends EventTarget {
  readonly released: boolean;
  release(): Promise<void>;
}

interface WakeLockApiLike {
  request(type: 'screen'): Promise<WakeLockSentinelLike>;
}

function getWakeLockApi(): WakeLockApiLike | undefined {
  if (typeof navigator === 'undefined') return undefined;
  const candidate = (navigator as unknown as { wakeLock?: WakeLockApiLike }).wakeLock;
  if (candidate && typeof candidate.request === 'function') {
    return candidate;
  }
  return undefined;
}

/**
 * App-level Screen Wake Lock singleton:
 * - Acquires SYNCHRONOUSLY inside user gestures (`[Stage]` clicks including from SetlistDetailPage, and `G` hotkey)
 * - Auto-reacquires on `visibilitychange` (visible) + sentinel `release`
 * - Silent one-shot `pointerdown`/`keydown` Safari fallback when background reacquire is rejected
 * - Releases synchronously on Stage Mode exit or leaving `/songs/*`
 */
export class ScreenWakeLockController {
  private sentinel: WakeLockSentinelLike | null = null;
  private wanted = false;
  private status: WakeLockStatus;
  private generation = 0;
  private visibilityAttached = false;
  private fallbackAttached = false;
  private readonly listeners = new Set<() => void>();
  private snapshot: WakeLockSnapshot;

  constructor() {
    const supported = Boolean(getWakeLockApi());
    this.status = supported ? 'idle' : 'unsupported';
    this.snapshot = this.buildSnapshot(supported);
  }

  private buildSnapshot(supported = Boolean(getWakeLockApi())): WakeLockSnapshot {
    return {
      status: supported ? this.status : 'unsupported',
      supported,
      wanted: this.wanted,
    };
  }

  private emit(): void {
    const supported = Boolean(getWakeLockApi());
    if (!supported) {
      this.status = 'unsupported';
    }
    this.snapshot = this.buildSnapshot(supported);
    for (const listener of this.listeners) {
      listener();
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): WakeLockSnapshot => this.snapshot;

  private handleSentinelRelease = (): void => {
    this.sentinel = null;
    if (!this.wanted) {
      this.status = getWakeLockApi() ? 'idle' : 'unsupported';
      this.emit();
      return;
    }

    this.status = 'reacquiring';
    this.emit();

    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      this.requestSentinel(false);
    }
  };

  private handleVisibilityChange = (): void => {
    if (!this.wanted) return;
    if (typeof document === 'undefined') return;
    if (document.visibilityState === 'visible' && !this.sentinel) {
      this.status = 'reacquiring';
      this.emit();
      this.requestSentinel(false);
    }
  };

  private handleOneShotGestureFallback = (): void => {
    this.detachFallbackListeners();
    if (!this.wanted || this.sentinel) return;
    this.requestSentinel(true);
  };

  private attachVisibilityListener(): void {
    if (this.visibilityAttached || typeof document === 'undefined') return;
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
    this.visibilityAttached = true;
  }

  private detachVisibilityListener(): void {
    if (!this.visibilityAttached || typeof document === 'undefined') return;
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    this.visibilityAttached = false;
  }

  private armOneShotFallback(): void {
    if (this.fallbackAttached || typeof window === 'undefined') return;
    window.addEventListener('pointerdown', this.handleOneShotGestureFallback, {
      capture: true,
      passive: true,
    });
    window.addEventListener('keydown', this.handleOneShotGestureFallback, {
      capture: true,
      passive: true,
    });
    this.fallbackAttached = true;
  }

  private detachFallbackListeners(): void {
    if (!this.fallbackAttached || typeof window === 'undefined') return;
    window.removeEventListener('pointerdown', this.handleOneShotGestureFallback, {
      capture: true,
    });
    window.removeEventListener('keydown', this.handleOneShotGestureFallback, {
      capture: true,
    });
    this.fallbackAttached = false;
  }

  private requestSentinel(fromUserGesture: boolean): void {
    const api = getWakeLockApi();
    if (!api) {
      this.status = 'unsupported';
      this.emit();
      return;
    }

    if (this.sentinel && !this.sentinel.released) {
      this.status = 'active';
      this.emit();
      return;
    }

    const reqGen = ++this.generation;

    let promise: Promise<WakeLockSentinelLike>;
    try {
      // Called synchronously BEFORE any await to preserve user-gesture activation
      promise = api.request('screen');
    } catch {
      if (fromUserGesture) {
        this.status = 'denied';
      } else {
        this.status = 'reacquiring';
        this.armOneShotFallback();
      }
      this.emit();
      return;
    }

    void promise.then(
      (sentinel) => {
        if (reqGen !== this.generation || !this.wanted) {
          void sentinel.release().catch(() => {});
          return;
        }
        this.detachFallbackListeners();
        this.sentinel = sentinel;
        sentinel.addEventListener('release', this.handleSentinelRelease, { once: true });
        this.status = 'active';
        this.emit();
      },
      () => {
        if (reqGen !== this.generation || !this.wanted) return;
        if (fromUserGesture) {
          this.status = 'denied';
          this.armOneShotFallback();
        } else {
          // Common on Safari when reacquiring after visibilitychange without a fresh gesture
          this.status = 'reacquiring';
          this.armOneShotFallback();
        }
        this.emit();
      },
    );
  }

  /**
   * Synchronously acquires Screen Wake Lock (must be called directly inside click/keydown handlers).
   */
  acquire(): void {
    const api = getWakeLockApi();
    this.wanted = true;
    if (!api) {
      this.status = 'unsupported';
      this.emit();
      return;
    }
    this.attachVisibilityListener();
    if (this.sentinel && !this.sentinel.released) {
      this.status = 'active';
      this.emit();
      return;
    }
    this.requestSentinel(true);
  }

  /**
   * Synchronously releases any held Wake Lock sentinel and disarms all reacquire listeners.
   */
  release(): void {
    this.wanted = false;
    this.generation += 1;
    this.detachVisibilityListener();
    this.detachFallbackListeners();

    const active = this.sentinel;
    this.sentinel = null;
    this.status = getWakeLockApi() ? 'idle' : 'unsupported';
    this.emit();

    if (active && !active.released) {
      active.removeEventListener('release', this.handleSentinelRelease);
      void active.release().catch(() => {});
    }
  }
}

export const wakeLockController = new ScreenWakeLockController();

export function useWakeLockStatus(): WakeLockSnapshot {
  return useSyncExternalStore(
    wakeLockController.subscribe,
    wakeLockController.getSnapshot,
    wakeLockController.getSnapshot,
  );
}
