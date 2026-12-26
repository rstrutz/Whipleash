// @vitest-environment jsdom
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GuitarToneMode, RecordingMode, TranscribeDetailLevel } from '../../transcribe/prefs';
import { T3_HIGH_DETAIL_DOWNLOAD_NOTE } from '../../transcribe/messages';
import type {
  BassFamilyVariant,
  FullMixStemId,
  GuitarFamilyVariant,
  TranscribeInstrument,
} from '../../transcribe/tunings';
import type { LoadedAudioSource } from '../../transcribe/types';
import { AudioTrimmerRack } from './AudioTrimmerRack';

const mediaMock = vi.hoisted(() => ({ isDesktop: true }));

vi.mock('../../hooks/useMediaQuery', () => ({
  useIsDesktop: () => mediaMock.isDesktop,
}));

vi.mock('../../hooks/useShortcuts', () => ({
  useShortcuts: () => {},
}));

vi.mock('./AudioTrimmerWaveform', () => ({
  AudioTrimmerWaveform: () => null,
}));

function makeAudioSource(name: string, durationSec: number): LoadedAudioSource {
  return {
    file: new File([new Uint8Array([1, 2, 3, 4])], name, { type: 'audio/wav' }),
    fileName: name,
    sizeBytes: 4,
    durationSec,
    peaks: new Uint8Array(64),
  };
}

function setInputValue(input: HTMLInputElement, next: string) {
  const nativeSetter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  )?.set;
  nativeSetter?.call(input, next);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('AudioTrimmerRack whole-song default & parameter-change persistence', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    mediaMock.isDesktop = true;
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      true;
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:mock-audio'),
      revokeObjectURL: vi.fn(),
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.unstubAllGlobals();
  });

  it('defaults > 60s Desktop tracks to whole song and preserves custom [trimStart, trimEnd] across every Stage 2 control change', () => {
    const baseSource = makeAudioSource('long-song.wav', 210);

    function Harness({
      source,
      initialStartSec = null,
      initialEndSec = null,
    }: {
      source: LoadedAudioSource;
      initialStartSec?: number | null;
      initialEndSec?: number | null;
    }) {
      const [recordingMode, setRecordingMode] = useState<RecordingMode>('solo');
      const [instrument, setInstrument] = useState<TranscribeInstrument>('guitar-6');
      const [fullMixStems, setFullMixStems] = useState<FullMixStemId[]>(['guitar']);
      const [guitarVariant, setGuitarVariant] = useState<GuitarFamilyVariant>('guitar-6');
      const [bassVariant, setBassVariant] = useState<BassFamilyVariant>('bass-4');
      const [guitarTone, setGuitarTone] = useState<GuitarToneMode>('clean');

      // Intentionally spread a new wrapper object on each render to verify source.file identity guard
      const wrappedSource: LoadedAudioSource = { ...source };

      return createElement(AudioTrimmerRack, {
        source: wrappedSource,
        initialStartSec,
        initialEndSec,
        instrument,
        fullMixStems,
        fullMixGuitarVariant: guitarVariant,
        fullMixBassVariant: bassVariant,
        fullMixInstruments: [guitarVariant],
        guitarTone,
        recordingMode,
        fullMixSupported: true,
        onChangeInstrument: setInstrument,
        onToggleFullMixStem: (stem) =>
          setFullMixStems((prev) =>
            prev.includes(stem) ? (prev.length > 1 ? prev.filter((s) => s !== stem) : prev) : [...prev, stem],
          ),
        onChangeFullMixGuitarVariant: setGuitarVariant,
        onChangeFullMixBassVariant: setBassVariant,
        onChangeGuitarTone: setGuitarTone,
        onChangeRecordingMode: setRecordingMode,
        onRequestChangeAudio: vi.fn(),
        onDropNewFile: vi.fn(),
      });
    }

    act(() => {
      root.render(createElement(Harness, { source: baseSource }));
    });

    const startInput = () =>
      container.querySelector('[data-testid="trimmer-start-input"]') as HTMLInputElement;
    const endInput = () =>
      container.querySelector('[data-testid="trimmer-end-input"]') as HTMLInputElement;

    // Desktop default for 3:30 (210s) track is whole song (0:00.0 -> 3:30.0)
    expect(startInput().value).toBe('0:00.0');
    expect(endInput().value).toBe('3:30.0');
    expect(container.querySelector('[data-testid="trimmer-auto-frame-note"]')).toBeNull();

    // Manually edit [trimStart, trimEnd] to [0:15.0, 1:10.0]
    act(() => {
      setInputValue(startInput(), '0:15.0');
      startInput().dispatchEvent(new FocusEvent('blur', { bubbles: true }));
    });
    act(() => {
      setInputValue(endInput(), '1:10.0');
      endInput().dispatchEvent(new FocusEvent('blur', { bubbles: true }));
    });
    expect(startInput().value).toBe('0:15.0');
    expect(endInput().value).toBe('1:10.0');

    // Toggle Guitar tone (Clean -> Distorted -> Clean)
    act(() => {
      (container.querySelector('[data-testid="trimmer-tone-distorted"]') as HTMLButtonElement).click();
    });
    expect(startInput().value).toBe('0:15.0');
    expect(endInput().value).toBe('1:10.0');

    // Change Instrument dropdown (guitar-6 -> bass-4 -> piano -> guitar-6)
    const instSelect = () =>
      container.querySelector('[data-testid="trimmer-instrument-select"]') as HTMLSelectElement;
    for (const nextInst of ['bass-4', 'piano', 'drums', 'vocals', 'guitar-6']) {
      act(() => {
        instSelect().value = nextInst;
        instSelect().dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(startInput().value).toBe('0:15.0');
      expect(endInput().value).toBe('1:10.0');
    }

    // Switch Recording Solo -> Full mix -> toggle stems -> change variants -> switch back to Solo
    act(() => {
      (container.querySelector('[data-testid="trimmer-recording-full-mix"]') as HTMLButtonElement).click();
    });
    expect(startInput().value).toBe('0:15.0');
    expect(endInput().value).toBe('1:10.0');

    act(() => {
      (container.querySelector('[data-testid="trimmer-stem-bass"]') as HTMLButtonElement).click();
    });
    expect(startInput().value).toBe('0:15.0');
    expect(endInput().value).toBe('1:10.0');

    act(() => {
      (container.querySelector('[data-testid="trimmer-recording-solo"]') as HTMLButtonElement).click();
    });
    expect(startInput().value).toBe('0:15.0');
    expect(endInput().value).toBe('1:10.0');

    // Reopen via Edit trim preset (e.g. 0:20.0 -> 0:50.0), edit to 0:25.0 -> 0:55.0, then toggle controls
    act(() => {
      root.render(
        createElement(Harness, {
          source: baseSource,
          initialStartSec: 20,
          initialEndSec: 50,
        }),
      );
    });
    expect(startInput().value).toBe('0:20.0');
    expect(endInput().value).toBe('0:50.0');

    act(() => {
      setInputValue(startInput(), '0:25.0');
      startInput().dispatchEvent(new FocusEvent('blur', { bubbles: true }));
    });
    act(() => {
      setInputValue(endInput(), '0:55.0');
      endInput().dispatchEvent(new FocusEvent('blur', { bubbles: true }));
    });
    act(() => {
      (container.querySelector('[data-testid="trimmer-recording-full-mix"]') as HTMLButtonElement).click();
    });
    expect(startInput().value).toBe('0:25.0');
    expect(endInput().value).toBe('0:55.0');

    // Loading a genuinely new audio File resets cleanly to whole-song default
    const secondSource = makeAudioSource('second-song.wav', 140);
    act(() => {
      root.render(createElement(Harness, { source: secondSource }));
    });
    expect(startInput().value).toBe('0:00.0');
    expect(endInput().value).toBe('2:20.0');
  });

  it('defaults > 3:00 tracks to 3:00 cap on Mobile', () => {
    mediaMock.isDesktop = false;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('coarse'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    const longSource = makeAudioSource('mobile-long.wav', 240);

    act(() => {
      root.render(
        createElement(AudioTrimmerRack, {
          source: longSource,
          instrument: 'guitar-6',
          fullMixStems: ['guitar'],
          fullMixGuitarVariant: 'guitar-6',
          fullMixBassVariant: 'bass-4',
          fullMixInstruments: ['guitar-6'],
          guitarTone: 'clean',
          recordingMode: 'solo',
          fullMixSupported: false,
          onChangeInstrument: vi.fn(),
          onToggleFullMixStem: vi.fn(),
          onChangeFullMixGuitarVariant: vi.fn(),
          onChangeFullMixBassVariant: vi.fn(),
          onChangeGuitarTone: vi.fn(),
          onChangeRecordingMode: vi.fn(),
          onRequestChangeAudio: vi.fn(),
          onDropNewFile: vi.fn(),
        }),
      );
    });

    const startInput = container.querySelector('[data-testid="trimmer-start-input"]') as HTMLInputElement;
    const endInput = container.querySelector('[data-testid="trimmer-end-input"]') as HTMLInputElement;
    expect(startInput.value).toBe('0:00.0');
    expect(endInput.value).toBe('3:00.0');
    // Detail toggle MUST stay completely absent on Mobile
    expect(container.querySelector('[data-testid="trimmer-detail-group"]')).toBeNull();
  });

  it('renders T3 Desktop-only Detail toggle, preserves [trimStart, trimEnd], and shows download note strictly when uncached', () => {
    const source = makeAudioSource('t3-drums.wav', 180);

    function T3Harness({
      canUseHighDetail,
      highDetailCached,
    }: {
      canUseHighDetail: boolean;
      highDetailCached: boolean;
    }) {
      const [detailLevel, setDetailLevel] = useState<TranscribeDetailLevel>('standard');
      return createElement(AudioTrimmerRack, {
        source,
        instrument: 'drums',
        fullMixStems: ['drums'],
        fullMixGuitarVariant: 'guitar-6',
        fullMixBassVariant: 'bass-4',
        fullMixInstruments: ['drums'],
        guitarTone: 'clean',
        recordingMode: 'solo',
        fullMixSupported: true,
        canUseHighDetail,
        detailLevel,
        highDetailCached,
        onChangeDetailLevel: setDetailLevel,
        onChangeInstrument: vi.fn(),
        onToggleFullMixStem: vi.fn(),
        onChangeFullMixGuitarVariant: vi.fn(),
        onChangeFullMixBassVariant: vi.fn(),
        onChangeGuitarTone: vi.fn(),
        onChangeRecordingMode: vi.fn(),
        onRequestChangeAudio: vi.fn(),
        onDropNewFile: vi.fn(),
      });
    }

    // Hidden on T0–T2 (canUseHighDetail=false)
    act(() => {
      root.render(createElement(T3Harness, { canUseHighDetail: false, highDetailCached: false }));
    });
    expect(container.querySelector('[data-testid="trimmer-detail-group"]')).toBeNull();

    // Shown on verified T3 Desktop (canUseHighDetail=true)
    act(() => {
      root.render(createElement(T3Harness, { canUseHighDetail: true, highDetailCached: false }));
    });
    expect(container.querySelector('[data-testid="trimmer-detail-group"]')).not.toBeNull();
    // Standard selected -> download note hidden
    expect(container.querySelector('[data-testid="trimmer-high-detail-note"]')).toBeNull();

    // Edit custom trim bounds before toggling High detail
    const startInput = container.querySelector('[data-testid="trimmer-start-input"]') as HTMLInputElement;
    const endInput = container.querySelector('[data-testid="trimmer-end-input"]') as HTMLInputElement;
    act(() => {
      setInputValue(startInput, '0:12.0');
      startInput.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
    });
    act(() => {
      setInputValue(endInput, '0:48.0');
      endInput.dispatchEvent(new FocusEvent('blur', { bubbles: true }));
    });

    // Switch to High detail -> trim bounds preserved AND uncached download note shown
    act(() => {
      (container.querySelector('[data-testid="trimmer-detail-high-detail"]') as HTMLButtonElement).click();
    });
    expect(startInput.value).toBe('0:12.0');
    expect(endInput.value).toBe('0:48.0');
    const note = container.querySelector('[data-testid="trimmer-high-detail-note"]');
    expect(note?.textContent).toBe(T3_HIGH_DETAIL_DOWNLOAD_NOTE);

    // Once cached (highDetailCached=true), download note hides automatically
    act(() => {
      root.render(createElement(T3Harness, { canUseHighDetail: true, highDetailCached: true }));
    });
    expect(container.querySelector('[data-testid="trimmer-high-detail-note"]')).toBeNull();
    expect(startInput.value).toBe('0:12.0');
    expect(endInput.value).toBe('0:48.0');
  });
});
