// @vitest-environment jsdom
import { act, createElement, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isSpaceInteractiveTarget,
  matchShortcutAction,
  type MatchShortcutOptions,
  type MinimalKeyEvent,
} from './shortcuts';
import {
  OverlayProvider,
  useOverlay,
  useRegisterBlockingModal,
  useRegisterDismissibleDropdown,
  useRegisterDualSplitPaneB,
  useRegisterPopOutFullscreen,
  useRegisterSideReader,
  useRegisterStageHudRestore,
  useRegisterStageModeExit,
} from '../context/OverlayContext';

// Let React 19 know act() is enabled in this jsdom test environment
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function keyEvent(overrides: Partial<MinimalKeyEvent>): MinimalKeyEvent {
  return {
    key: '',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false,
    ...overrides,
  };
}

const DEFAULT_OPTS: MatchShortcutOptions = {
  isTyping: false,
  hasBlockingModal: false,
  isQuickSearchOpen: false,
};

describe('Phase 4: Frozen V2 Shortcuts Registry (shortcuts.ts)', () => {
  it('retires legacy N and S shortcuts permanently', () => {
    expect(matchShortcutAction(keyEvent({ key: 'n' }), DEFAULT_OPTS)).toBeNull();
    expect(matchShortcutAction(keyEvent({ key: 'N', shiftKey: true }), DEFAULT_OPTS)).toBeNull();
    expect(matchShortcutAction(keyEvent({ key: 's' }), DEFAULT_OPTS)).toBeNull();
    expect(matchShortcutAction(keyEvent({ key: 'S', shiftKey: true }), DEFAULT_OPTS)).toBeNull();
  });

  it('matches all frozen V2 keyboard bindings including Phase 6 M and Space', () => {
    expect(matchShortcutAction(keyEvent({ key: 'b' }), DEFAULT_OPTS)).toBe('TOGGLE_SIDEBAR');
    expect(matchShortcutAction(keyEvent({ key: '[' }), DEFAULT_OPTS)).toBe('COLLAPSE_ALL_BLOCKS');
    expect(matchShortcutAction(keyEvent({ key: ']' }), DEFAULT_OPTS)).toBe('EXPAND_ALL_BLOCKS');
    expect(matchShortcutAction(keyEvent({ key: 'p' }), DEFAULT_OPTS)).toBe('TOGGLE_POP_OUT');
    expect(matchShortcutAction(keyEvent({ key: 'm' }), DEFAULT_OPTS)).toBe('TOGGLE_METRONOME');
    expect(matchShortcutAction(keyEvent({ key: 'g' }), DEFAULT_OPTS)).toBe('TOGGLE_STAGE_MODE');
    expect(matchShortcutAction(keyEvent({ key: 'G' }), DEFAULT_OPTS)).toBe('TOGGLE_STAGE_MODE');
    expect(matchShortcutAction(keyEvent({ key: 't' }), DEFAULT_OPTS)).toBe('OPEN_TUNER');
    expect(matchShortcutAction(keyEvent({ key: ' ' }), DEFAULT_OPTS)).toBe('TOGGLE_PLAYBACK');
    expect(matchShortcutAction(keyEvent({ key: '?', shiftKey: true }), DEFAULT_OPTS)).toBe(
      'OPEN_SHORTCUTS',
    );
    expect(matchShortcutAction(keyEvent({ key: 'k', metaKey: true }), DEFAULT_OPTS)).toBe(
      'QUICK_SEARCH',
    );
    expect(matchShortcutAction(keyEvent({ key: 'k', ctrlKey: true }), DEFAULT_OPTS)).toBe(
      'QUICK_SEARCH',
    );
    expect(
      matchShortcutAction(keyEvent({ key: 'ArrowLeft', shiftKey: true }), DEFAULT_OPTS),
    ).toBe('PREV_SONG');
    expect(
      matchShortcutAction(keyEvent({ key: 'ArrowRight', shiftKey: true }), DEFAULT_OPTS),
    ).toBe('NEXT_SONG');
    expect(matchShortcutAction(keyEvent({ key: 'Escape' }), DEFAULT_OPTS)).toBe(
      'DISMISS_OVERLAY',
    );
  });

  it('suppresses workspace single-key shortcuts while typing, while allowing Esc and Cmd/Ctrl+K', () => {
    const typingOpts: MatchShortcutOptions = { ...DEFAULT_OPTS, isTyping: true };
    expect(matchShortcutAction(keyEvent({ key: 'b' }), typingOpts)).toBeNull();
    expect(matchShortcutAction(keyEvent({ key: '[' }), typingOpts)).toBeNull();
    expect(matchShortcutAction(keyEvent({ key: ']' }), typingOpts)).toBeNull();
    expect(matchShortcutAction(keyEvent({ key: 'p' }), typingOpts)).toBeNull();
    expect(matchShortcutAction(keyEvent({ key: 'g' }), typingOpts)).toBeNull();
    expect(matchShortcutAction(keyEvent({ key: 't' }), typingOpts)).toBeNull();
    expect(matchShortcutAction(keyEvent({ key: '?' }), typingOpts)).toBeNull();
    expect(matchShortcutAction(keyEvent({ key: 'k', ctrlKey: true }), typingOpts)).toBe(
      'QUICK_SEARCH',
    );
    expect(matchShortcutAction(keyEvent({ key: 'Escape' }), typingOpts)).toBe('DISMISS_OVERLAY');
  });

  it('blocks Quick Search when a blocking modal is open, while still routing Esc', () => {
    const modalOpts: MatchShortcutOptions = { ...DEFAULT_OPTS, hasBlockingModal: true };
    expect(matchShortcutAction(keyEvent({ key: 'k', ctrlKey: true }), modalOpts)).toBeNull();
    expect(matchShortcutAction(keyEvent({ key: 'm' }), modalOpts)).toBeNull();
    expect(matchShortcutAction(keyEvent({ key: 'g' }), modalOpts)).toBeNull();
    expect(matchShortcutAction(keyEvent({ key: 't' }), modalOpts)).toBeNull();
    expect(matchShortcutAction(keyEvent({ key: ' ' }), modalOpts)).toBeNull();
    expect(matchShortcutAction(keyEvent({ key: 'Escape' }), modalOpts)).toBe('DISMISS_OVERLAY');
  });

  it('suppresses T (Chromatic Tuner) inside Stage Mode while keeping G/M/Space active', () => {
    const stageOpts: MatchShortcutOptions = { ...DEFAULT_OPTS, stageModeActive: true };
    expect(matchShortcutAction(keyEvent({ key: 't' }), stageOpts)).toBeNull();
    expect(matchShortcutAction(keyEvent({ key: 'g' }), stageOpts)).toBe('TOGGLE_STAGE_MODE');
    expect(matchShortcutAction(keyEvent({ key: 'm' }), stageOpts)).toBe('TOGGLE_METRONOME');
    expect(matchShortcutAction(keyEvent({ key: ' ' }), stageOpts)).toBe('TOGGLE_PLAYBACK');
  });

  it('suppresses Space inside interactive elements (button/link/role=button) and while any Layer 1 popover is open', () => {
    expect(
      matchShortcutAction(keyEvent({ key: ' ' }), {
        ...DEFAULT_OPTS,
        isInteractiveForSpace: true,
      }),
    ).toBeNull();

    expect(
      matchShortcutAction(keyEvent({ key: ' ' }), {
        ...DEFAULT_OPTS,
        hasOpenLayer1: true,
      }),
    ).toBeNull();

    expect(
      matchShortcutAction(keyEvent({ key: ' ' }), {
        ...DEFAULT_OPTS,
        isTyping: true,
      }),
    ).toBeNull();

    const btn = document.createElement('button');
    const span = document.createElement('span');
    btn.appendChild(span);
    const link = document.createElement('a');
    link.href = '#';
    const roleBtn = document.createElement('div');
    roleBtn.setAttribute('role', 'button');
    const plainDiv = document.createElement('div');

    expect(isSpaceInteractiveTarget(btn)).toBe(true);
    expect(isSpaceInteractiveTarget(span)).toBe(true);
    expect(isSpaceInteractiveTarget(link)).toBe(true);
    expect(isSpaceInteractiveTarget(roleBtn)).toBe(true);
    expect(isSpaceInteractiveTarget(plainDiv)).toBe(false);
  });
});

describe('Phase 4: Exact 7-Layer Esc Unwind Stack (OverlayContext)', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    if (container) {
      container.remove();
      container = null;
    }
  });

  it('unwinds strictly 1 layer per Esc press across all 7 layers (Layer 1 Dropdown/Modal BEFORE Layer 2 Input Blur)', () => {
    const events: string[] = [];
    let triggerEsc: (() => boolean) | null = null;

    const state = {
      modalOpen: true,
      dropdownOpen: true,
      fullscreenOpen: true,
      dualPaneBOpen: true,
      sideReaderOpen: true,
      stageHudHidden: true,
      stageModeActive: true,
    };

    let forceUpdate: (() => void) | null = null;

    function Harness({ tick }: { tick: number }) {
      const { dismissTopLayer } = useOverlay();

      useEffect(() => {
        triggerEsc = dismissTopLayer;
      }, [dismissTopLayer, tick]);

      useRegisterBlockingModal('test-modal', state.modalOpen, () => {
        events.push('L1:modal');
        state.modalOpen = false;
        forceUpdate?.();
      });

      useRegisterDismissibleDropdown('test-tag-autocomplete', state.dropdownOpen, () => {
        events.push('L1:dropdown');
        state.dropdownOpen = false;
        forceUpdate?.();
      });

      useRegisterPopOutFullscreen(state.fullscreenOpen, () => {
        events.push('L3:fullscreen');
        state.fullscreenOpen = false;
        forceUpdate?.();
      });

      useRegisterDualSplitPaneB(state.dualPaneBOpen, () => {
        events.push('L4:dualPaneB');
        state.dualPaneBOpen = false;
        forceUpdate?.();
      });

      useRegisterSideReader(state.sideReaderOpen, () => {
        events.push('L5:sideReader');
        state.sideReaderOpen = false;
        forceUpdate?.();
      });

      useRegisterStageHudRestore(state.stageHudHidden, () => {
        events.push('L6:stageHud');
        state.stageHudHidden = false;
        forceUpdate?.();
      });

      useRegisterStageModeExit(state.stageModeActive, () => {
        events.push('L7:stageMode');
        state.stageModeActive = false;
        forceUpdate?.();
      });

      return createElement('input', { 'data-testid': 'focused-input', type: 'text' });
    }

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    let tick = 0;
    const render = () => {
      tick += 1;
      root?.render(
        createElement(
          OverlayProvider,
          null,
          createElement(Harness, { tick }),
        ),
      );
    };
    forceUpdate = render;

    act(() => {
      render();
    });

    const input = container.querySelector('input')!;
    const blurSpy = vi.spyOn(input, 'blur');
    input.focus();
    expect(document.activeElement).toBe(input);

    // Esc #1 -> Layer 1 LIFO top (TagInput autocomplete dropdown registered after modal)
    // Must close dropdown BEFORE blurring input!
    act(() => {
      expect(triggerEsc?.()).toBe(true);
    });
    expect(events).toEqual(['L1:dropdown']);
    expect(blurSpy).not.toHaveBeenCalled();

    // Esc #2 -> Layer 1 remaining entry (Modal) closes BEFORE blurring input!
    act(() => {
      expect(triggerEsc?.()).toBe(true);
    });
    expect(events).toEqual(['L1:dropdown', 'L1:modal']);
    expect(blurSpy).not.toHaveBeenCalled();

    // Esc #3 -> Layer 2 blurs the focused text input
    act(() => {
      expect(triggerEsc?.()).toBe(true);
    });
    expect(blurSpy).toHaveBeenCalledTimes(1);
    expect(document.activeElement).not.toBe(input);
    expect(events).toEqual(['L1:dropdown', 'L1:modal']);

    // Esc #4 -> Layer 3 exits Pop-Out Fullscreen
    act(() => {
      expect(triggerEsc?.()).toBe(true);
    });
    expect(events).toEqual(['L1:dropdown', 'L1:modal', 'L3:fullscreen']);

    // Esc #5 -> Layer 4 closes Dual Split Pane B
    act(() => {
      expect(triggerEsc?.()).toBe(true);
    });
    expect(events).toEqual(['L1:dropdown', 'L1:modal', 'L3:fullscreen', 'L4:dualPaneB']);

    // Esc #6 -> Layer 5 docks Side Reader
    act(() => {
      expect(triggerEsc?.()).toBe(true);
    });
    expect(events).toEqual([
      'L1:dropdown',
      'L1:modal',
      'L3:fullscreen',
      'L4:dualPaneB',
      'L5:sideReader',
    ]);

    // Esc #7 -> Layer 6 restores Stage HUD
    act(() => {
      expect(triggerEsc?.()).toBe(true);
    });
    expect(events).toEqual([
      'L1:dropdown',
      'L1:modal',
      'L3:fullscreen',
      'L4:dualPaneB',
      'L5:sideReader',
      'L6:stageHud',
    ]);

    // Esc #8 -> Layer 7 exits Stage Mode
    act(() => {
      expect(triggerEsc?.()).toBe(true);
    });
    expect(events).toEqual([
      'L1:dropdown',
      'L1:modal',
      'L3:fullscreen',
      'L4:dualPaneB',
      'L5:sideReader',
      'L6:stageHud',
      'L7:stageMode',
    ]);

    // Esc #9 -> Nothing left to unwind
    act(() => {
      expect(triggerEsc?.()).toBe(false);
    });
  });
});
