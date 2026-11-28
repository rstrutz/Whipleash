export type ShortcutActionId =
  | 'QUICK_SEARCH'
  | 'PREV_SONG'
  | 'NEXT_SONG'
  | 'BACK_TO_LIST'
  | 'TOGGLE_SIDEBAR'
  | 'TOGGLE_QUICK_NOTE'
  | 'TOGGLE_PDF_READER'
  | 'DISMISS_OVERLAY';

export interface ShortcutDefinition {
  id: ShortcutActionId;
  label: string;
  description: string;
  keys: string[];
  category: 'Navigation' | 'Song Workspace' | 'General';
}

/**
 * Single centralized registry of all Whipleash keyboard shortcuts.
 * Kept isolated here for straightforward future customization.
 */
export const SHORTCUT_DEFINITIONS: ShortcutDefinition[] = [
  {
    id: 'QUICK_SEARCH',
    label: 'Quick Search',
    description: 'Search songs by Title, Artist, or Tags from anywhere',
    keys: ['Ctrl / ⌘', 'K'],
    category: 'General',
  },
  {
    id: 'DISMISS_OVERLAY',
    label: 'Dismiss Layer',
    description:
      'Unwinds 1 layer per press: blur field → modal → search → Quick Note → PDF reader',
    keys: ['Esc'],
    category: 'General',
  },
  {
    id: 'PREV_SONG',
    label: 'Previous Song',
    description: 'Step to previous song in active Setlist or Library list',
    keys: ['[', 'Shift + ←'],
    category: 'Navigation',
  },
  {
    id: 'NEXT_SONG',
    label: 'Next Song',
    description: 'Step to next song in active Setlist or Library list',
    keys: [']', 'Shift + →'],
    category: 'Navigation',
  },
  {
    id: 'BACK_TO_LIST',
    label: 'Back to List',
    description: 'Return directly to the active Setlist or Library view',
    keys: ['B'],
    category: 'Navigation',
  },
  {
    id: 'TOGGLE_SIDEBAR',
    label: 'Toggle Sidebar',
    description: 'Show or hide the desktop Left Song List sidebar (>= 768px)',
    keys: ['S'],
    category: 'Song Workspace',
  },
  {
    id: 'TOGGLE_QUICK_NOTE',
    label: 'Toggle Quick Note',
    description: 'Open or close the per-song Quick-Note slide-over drawer',
    keys: ['N'],
    category: 'Song Workspace',
  },
  {
    id: 'TOGGLE_PDF_READER',
    label: 'Toggle PDF Side Reader',
    description: 'Open or dock the Pop-Out PDF Side Reader (last-used or first PDF)',
    keys: ['P'],
    category: 'Song Workspace',
  },
];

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

/**
 * Pure element typing-target check used by both document.activeElement and event.target.
 */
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
  if (target.getAttribute('contenteditable') === 'true') {
    return true;
  }
  if (target.closest('[contenteditable="true"]')) {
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

/**
 * Returns the currently focused input/textarea/select/contenteditable element
 * for Deterministic Esc Layer 1 blurring.
 */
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

export interface MatchShortcutOptions {
  isTyping: boolean;
  hasBlockingModal: boolean;
  isQuickSearchOpen: boolean;
}

/**
 * Pure shortcut matcher enforcing all mandatory safety, modifier, IME, repeat,
 * typing-target, and modal-blocking guards.
 */
export function matchShortcutAction(
  e: MinimalKeyEvent,
  options: MatchShortcutOptions,
): ShortcutActionId | null {
  // 1. IME guard: abort ALL shortcuts during IME composition
  if (e.isComposing === true || e.keyCode === 229) {
    return null;
  }

  // 2. Escape is always recognized (single-layer unwind handled by OverlayContext)
  if (e.key === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey) {
    return 'DISMISS_OVERLAY';
  }

  // 3. Blocking modal guard: while any blocking modal is open, ONLY Esc is active
  if (options.hasBlockingModal) {
    return null;
  }

  // 4. Quick Search (Cmd/Ctrl + K) — allowed even while typing (unless blocking modal open)
  if (
    (e.metaKey || e.ctrlKey) &&
    !e.altKey &&
    !e.shiftKey &&
    e.key.toLowerCase() === 'k'
  ) {
    if (e.repeat) return null;
    return 'QUICK_SEARCH';
  }

  // 5. While Quick Search overlay is open, ignore navigation/workspace shortcuts
  if (options.isQuickSearchOpen) {
    return null;
  }

  // 6. Repeat guard for all navigation & toggle shortcuts
  if (e.repeat) {
    return null;
  }

  // 7. Typing-target isolation: abort all single-key & Shift+Arrow shortcuts
  if (options.isTyping) {
    return null;
  }

  // 8. Bracket shortcuts ([ / ]): allow AltGr / Option / Shift for non-US keyboard layouts
  if (!e.metaKey && !e.ctrlKey) {
    if (e.key === '[') return 'PREV_SONG';
    if (e.key === ']') return 'NEXT_SONG';
  }

  // 9. Shift + ArrowLeft / ArrowRight
  if (e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
    if (e.key === 'ArrowLeft') return 'PREV_SONG';
    if (e.key === 'ArrowRight') return 'NEXT_SONG';
  }

  // 10. Letter shortcuts (b, s, n, p): strictly NO meta/ctrl/alt/shift modifiers
  // Uses toLowerCase() so Caps Lock still matches cleanly without colliding with Cmd/Ctrl+S/P/B/N
  if (!e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
    const lower = e.key.toLowerCase();
    if (lower === 'b') return 'BACK_TO_LIST';
    if (lower === 's') return 'TOGGLE_SIDEBAR';
    if (lower === 'n') return 'TOGGLE_QUICK_NOTE';
    if (lower === 'p') return 'TOGGLE_PDF_READER';
  }

  return null;
}
