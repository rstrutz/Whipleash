import { useCallback, useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  readonly platforms?: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt: () => Promise<void>;
}

type InstallListener = () => void;

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let installedStandalone = false;
let initialized = false;
const listeners = new Set<InstallListener>();

function emit(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Isolate listener errors
    }
  }
}

export function isRunningStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  if (nav.standalone === true) return true;
  if (typeof window.matchMedia === 'function') {
    return window.matchMedia('(display-mode: standalone)').matches;
  }
  return false;
}

/**
 * Passively captures Chromium/Android `beforeinstallprompt` for the optional
 * Settings-only Install App button. Strictly NEVER renders a first-visit nag banner.
 */
export function initPwaInstallListener(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;
  installedStandalone = isRunningStandalone();

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    emit();
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    installedStandalone = true;
    emit();
  });
}

export interface PwaInstallState {
  canInstall: boolean;
  isStandalone: boolean;
  promptInstall: () => Promise<'accepted' | 'dismissed' | 'unavailable'>;
}

export function usePwaInstallPrompt(): PwaInstallState {
  const [, setTick] = useState(0);

  useEffect(() => {
    initPwaInstallListener();
    const onChange = () => setTick((n) => n + 1);
    listeners.add(onChange);
    return () => {
      listeners.delete(onChange);
    };
  }, []);

  const promptInstall = useCallback(async (): Promise<'accepted' | 'dismissed' | 'unavailable'> => {
    const promptEvent = deferredPrompt;
    if (!promptEvent) return 'unavailable';
    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      deferredPrompt = null;
      if (choice.outcome === 'accepted') {
        installedStandalone = true;
      }
      emit();
      return choice.outcome;
    } catch {
      deferredPrompt = null;
      emit();
      return 'dismissed';
    }
  }, []);

  return {
    canInstall: deferredPrompt !== null && !installedStandalone,
    isStandalone: installedStandalone || isRunningStandalone(),
    promptInstall,
  };
}
