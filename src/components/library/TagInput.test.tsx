// @vitest-environment jsdom
import { act, useEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OverlayProvider, useOverlay } from '../../context/OverlayContext';
import { TagInput } from './TagInput';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(input: HTMLInputElement, value: string): void {
  const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  nativeSetter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('TagInput keyboard & Escape-blur behavior', () => {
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

  function mountHarness(options: {
    suggestions?: string[];
    initialTags?: string[];
    onFormSubmit?: () => void;
    onDraftChange?: (draft: string) => void;
  }) {
    let latestTags: string[] = options.initialTags ?? [];
    let dismissTopLayerRef: (() => boolean) | null = null;

    function Harness() {
      const { dismissTopLayer } = useOverlay();
      const [tags, setTags] = useState<string[]>(options.initialTags ?? []);

      useEffect(() => {
        dismissTopLayerRef = dismissTopLayer;
      }, [dismissTopLayer]);

      return (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            options.onFormSubmit?.();
          }}
        >
          <TagInput
            id="test-tags"
            value={tags}
            onChange={(next) => {
              latestTags = next;
              setTags(next);
            }}
            suggestions={options.suggestions ?? ['acoustic', 'rock', 'opener']}
            onDraftChange={options.onDraftChange}
          />
          <button type="submit">Submit</button>
        </form>
      );
    }

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root?.render(
        <OverlayProvider>
          <Harness />
        </OverlayProvider>,
      );
    });

    const input = container.querySelector<HTMLInputElement>('#test-tags')!;
    return {
      input,
      getTags: () => latestTags,
      dismissEsc: () => dismissTopLayerRef?.() ?? false,
    };
  }

  it('commits highlighted suggestion on Enter with partial draft and prevents form submit', () => {
    const onFormSubmit = vi.fn();
    const { input, getTags } = mountHarness({
      suggestions: ['acoustic', 'rock', 'opener'],
      onFormSubmit,
    });

    act(() => {
      input.focus();
    });
    act(() => {
      setInputValue(input, 'ac');
    });

    const enterEvent = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      input.dispatchEvent(enterEvent);
    });

    const followUpKeyPress = new KeyboardEvent('keypress', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      input.dispatchEvent(followUpKeyPress);
    });

    expect(enterEvent.defaultPrevented).toBe(true);
    expect(followUpKeyPress.defaultPrevented).toBe(true);
    expect(onFormSubmit).not.toHaveBeenCalled();
    expect(getTags()).toEqual(['acoustic']);
    expect(input.value).toBe('');
  });

  it('commits ArrowDown-highlighted suggestion on Enter even with empty draft without submitting form', () => {
    const onFormSubmit = vi.fn();
    const { input, getTags } = mountHarness({
      suggestions: ['acoustic', 'rock', 'opener'],
      onFormSubmit,
    });

    act(() => {
      input.focus();
    });
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
      );
    });

    const enterEvent = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      input.dispatchEvent(enterEvent);
    });

    expect(enterEvent.defaultPrevented).toBe(true);
    expect(onFormSubmit).not.toHaveBeenCalled();
    expect(getTags()).toEqual(['rock']);
  });

  it('never commits uncommitted draft text as junk tags when pressing Esc via OverlayContext 7-layer stack', () => {
    const drafts: string[] = [];
    const { input, getTags, dismissEsc } = mountHarness({
      suggestions: ['acoustic', 'opener'],
      onDraftChange: (d) => drafts.push(d),
    });

    act(() => {
      input.focus();
    });
    act(() => {
      setInputValue(input, 'a');
    });

    // 1st Esc (Layer 1): closes suggestion dropdown while keeping focus, commits nothing
    act(() => {
      expect(dismissEsc()).toBe(true);
    });
    expect(getTags()).toEqual([]);
    expect(document.activeElement).toBe(input);

    // 2nd Esc (Layer 2): blurs input with escapeBlur marker — must NOT commit "#a"
    act(() => {
      expect(dismissEsc()).toBe(true);
    });
    expect(document.activeElement).not.toBe(input);
    expect(getTags()).toEqual([]);
    expect(input.value).toBe('');
    expect(drafts[drafts.length - 1]).toBe('');
  });

  it('never commits uncommitted draft text on direct Escape keydown blur', () => {
    const { input, getTags } = mountHarness({
      suggestions: ['opener'],
    });

    act(() => {
      input.focus();
    });
    act(() => {
      setInputValue(input, 'o');
    });

    // 1st Escape closes dropdown
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    expect(getTags()).toEqual([]);

    // 2nd Escape blurs without committing "#o"
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    expect(getTags()).toEqual([]);
    expect(input.value).toBe('');
  });

  it('still commits typed draft tag on normal non-Escape blur', () => {
    const { input, getTags } = mountHarness({
      suggestions: ['acoustic'],
    });

    act(() => {
      input.focus();
    });
    act(() => {
      setInputValue(input, 'funk');
    });
    act(() => {
      input.blur();
    });

    expect(getTags()).toEqual(['funk']);
  });
});
