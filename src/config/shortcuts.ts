export type ShortcutActionId =
  | 'QUICK_SEARCH'
  | 'OPEN_SHORTCUTS'
  | 'PREV_SONG'
  | 'NEXT_SONG'
  | 'TOGGLE_SIDEBAR'
  | 'COLLAPSE_ALL_BLOCKS'
  | 'EXPAND_ALL_BLOCKS'
  | 'TOGGLE_POP_OUT'
  | 'TOGGLE_METRONOME'
  | 'TOGGLE_STAGE_MODE'
  | 'TOGGLE_PLAYBACK'
  | 'OPEN_TUNER'
  | 'DISMISS_OVERLAY';

export type DisplayedShortcutId = ShortcutActionId | 'EXIT_INLINE_EDIT' | 'AUDIO_SKIP_5S';

export interface ShortcutDefinition {
  id: DisplayedShortcutId;
  label: string;
  description: string;
  keys: string[];
  category: 'Navigation' | 'Song Workspace' | 'General';
}

export function isApplePlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & {
    userAgentData?: { platform?: string };
  };
  const platform =
    nav.userAgentData?.platform || navigator.platform || navigator.userAgent || '';
  return /mac|iphone|ipad|ipod/i.test(platform);
}

export function formatQuickSearchShortcut(): string {
  return isApplePlatform() ? '⌘K' : 'Ctrl+K';
}

/**
 * Single centralized registry of all frozen Whipleash V2 keyboard shortcuts.
 * Note: Legacy `N` and `S` shortcuts are permanently retired.
 */
export function getShortcutDefinitions(): ShortcutDefinition[] {
  const apple = isApplePlatform();
  return [
    {
      id: 'QUICK_SEARCH',
      label: 'Quick Search',
      description: 'Search songs by Title, Artist, or Tags from anywhere',
      keys: [apple ? '⌘K' : 'Ctrl+K'],
      category: 'General',
    },
    {
      id: 'OPEN_TUNER',
      label: 'Chromatic Tuner',
      description: 'Open the built-in Chromatic Tuner',
      keys: ['T'],
      category: 'General',
    },
    {
      id: 'OPEN_SHORTCUTS',
      label: 'Guide & Shortcuts',
      description: 'Open this keyboard shortcuts and controls reference',
      keys: ['?'],
      category: 'General',
    },
    {
      id: 'DISMISS_OVERLAY',
      label: 'Dismiss Layer',
      description:
        'Unwinds 1 layer per press: Modal/Dropdown → Blur Input → Exit Fullscreen → Close Split Pane B → Dock Side Reader → Stage HUD → Exit Stage',
      keys: ['Esc'],
      category: 'General',
    },
    {
      id: 'PREV_SONG',
      label: 'Previous Song',
      description: 'Step to previous song in active Setlist or Library order',
      keys: ['Shift + ←'],
      category: 'Navigation',
    },
    {
      id: 'NEXT_SONG',
      label: 'Next Song',
      description: 'Step to next song in active Setlist or Library order',
      keys: ['Shift + →'],
      category: 'Navigation',
    },
    {
      id: 'TOGGLE_SIDEBAR',
      label: 'Toggle Song Sidebar',
      description: 'Show or hide the left song list sidebar',
      keys: ['B'],
      category: 'Song Workspace',
    },
    {
      id: 'COLLAPSE_ALL_BLOCKS',
      label: 'Collapse All Elements',
      description: 'Collapse every element card in the current song',
      keys: ['['],
      category: 'Song Workspace',
    },
    {
      id: 'EXPAND_ALL_BLOCKS',
      label: 'Expand All Elements',
      description: 'Expand every element card in the current song',
      keys: [']'],
      category: 'Song Workspace',
    },
    {
      id: 'TOGGLE_POP_OUT',
      label: 'Toggle Side Pop-Out',
      description: 'Pop out or dock the last-interacted (or top) song element',
      keys: ['P'],
      category: 'Song Workspace',
    },
    {
      id: 'TOGGLE_METRONOME',
      label: 'Toggle Metronome',
      description: 'Start or stop the Song Metronome (or set song BPM if unset)',
      keys: ['M'],
      category: 'Song Workspace',
    },
    {
      id: 'TOGGLE_STAGE_MODE',
      label: 'Toggle Stage Mode',
      description: 'Enter or exit read-only Stage Mode with keep-screen-awake and pedal controls',
      keys: ['G'],
      category: 'Song Workspace',
    },
    {
      id: 'TOGGLE_PLAYBACK',
      label: 'Play / Pause Media',
      description:
        'Pause active Audio/Score or toggle Pop-Out, last-interacted, or first Audio/Score track',
      keys: ['Space'],
      category: 'Song Workspace',
    },
    {
      id: 'AUDIO_SKIP_5S',
      label: 'Skip Audio ±5s',
      description: 'Skip backward or forward 5 seconds while focused inside an Audio Deck',
      keys: ['←', '→'],
      category: 'Song Workspace',
    },
    {
      id: 'EXIT_INLINE_EDIT',
      label: 'Exit Inline Edit',
      description: 'Save and exit editing in Lyrics, Notes, or Tab editors',
      keys: [apple ? '⌘ + Enter' : 'Ctrl + Enter'],
      category: 'Song Workspace',
    },
  ];
}

export interface MinimalKeyEvent {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat: boolean;
  isComposing?: boolean;
  keyCode?: number;
}

export function isTypingTarget(target: EventTarget | null): boolean {
  if (!target || typeof Element === 'undefined' || !(target instanceof Element)) {
    return false;
  }

  const tag = target.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    return true;
  }

  if (target instanceof HTMLElement && target.isContentEditable) {
    return true;
  }
  const ceAttr = target.getAttribute('contenteditable');
  if (ceAttr !== null && ceAttr.toLowerCase() !== 'false') {
    return true;
  }
  if (target.closest('[contenteditable]:not([contenteditable="false"])')) {
    return true;
  }

  const role = target.getAttribute('role')?.toLowerCase();
  if (role === 'slider' || role === 'textbox' || role === 'combobox') {
    return true;
  }
  if (target.closest('[role="slider"], [role="textbox"], [role="combobox"]')) {
    return true;
  }

  return false;
}

export function getBlurrableActiveElement(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const active = document.activeElement;
  if (!active || active === document.body || !(active instanceof HTMLElement)) {
    return null;
  }

  const tag = active.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') {
    return active;
  }
  if (
    active.isContentEditable ||
    active.getAttribute('contenteditable') === 'true' ||
    active.closest('[contenteditable="true"]')
  ) {
    return active;
  }
  return null;
}

export function isSpaceInteractiveTarget(target: EventTarget | null): boolean {
  if (!target || typeof Element === 'undefined' || !(target instanceof Element)) {
    return false;
  }

  const tag = target.tagName.toLowerCase();
  if (tag === 'button' || tag === 'a') {
    return true;
  }

  const role = target.getAttribute('role')?.toLowerCase();
  if (role === 'button') {
    return true;
  }

  return Boolean(target.closest('button, a, [role="button"]'));
}

export interface MatchShortcutOptions {
  isTyping: boolean;
  isInteractiveForSpace?: boolean;
  hasBlockingModal: boolean;
  hasOpenLayer1?: boolean;
  isQuickSearchOpen: boolean;
  stageModeActive?: boolean;
}

export function matchShortcutAction(
  e: MinimalKeyEvent,
  options: MatchShortcutOptions,
): ShortcutActionId | null {
  if (e.isComposing === true || e.keyCode === 229) {
    return null;
  }

  // Esc always routes through the centralized 7-layer unwind stack
  if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey) {
    return 'DISMISS_OVERLAY';
  }

  if (options.hasBlockingModal) {
    return null;
  }

  if (
    (e.metaKey || e.ctrlKey) &&
    !e.altKey &&
    !e.shiftKey &&
    e.key.toLowerCase() === 'k'
  ) {
    if (e.repeat) return null;
    return 'QUICK_SEARCH';
  }

  if (options.isQuickSearchOpen) {
    return null;
  }

  if (e.repeat) {
    return null;
  }

  if (options.isTyping) {
    return null;
  }

  // `?` opens Guide / Shortcuts (allow shiftKey since '?' requires Shift on most layouts)
  if (e.key === '?' && !e.metaKey && !e.ctrlKey && !e.altKey) {
    return 'OPEN_SHORTCUTS';
  }

  // Prev / Next Song: Shift + Left / Right
  if (e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
    if (e.key === 'ArrowLeft') return 'PREV_SONG';
    if (e.key === 'ArrowRight') return 'NEXT_SONG';
  }

  // Space: Deterministic 5-Step Media Playback Resolver
  // Ignored in typing targets, buttons/links/role="button", or while any Layer 1 overlay is open
  if (
    e.key === ' ' &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.altKey &&
    !e.shiftKey
  ) {
    if (options.isInteractiveForSpace || (options.hasOpenLayer1 ?? options.hasBlockingModal)) {
      return null;
    }
    return 'TOGGLE_PLAYBACK';
  }

  // Collapse / Expand All Elements: [ / ]
  if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
    if (e.key === '[') return 'COLLAPSE_ALL_BLOCKS';
    if (e.key === ']') return 'EXPAND_ALL_BLOCKS';

    const lower = e.key.toLowerCase();
    // Single-key workspace bindings (`N` and `S` retired)
    if (lower === 'b') return 'TOGGLE_SIDEBAR';
    if (lower === 'p') return 'TOGGLE_POP_OUT';
    if (lower === 'm') return 'TOGGLE_METRONOME';
    if (lower === 'g') return 'TOGGLE_STAGE_MODE';
    if (lower === 't' && !options.stageModeActive) return 'OPEN_TUNER';
  }

  return null;
}
