// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OverlayProvider } from '../../context/OverlayContext';
import {
  DEFAULT_MUSICAL_SETTINGS,
  type DraftTabDocument,
  type MusicalTranscribeSettings,
} from '../../transcribe/draftDocument';
import {
  ALL_TRANSCRIBE_INSTRUMENTS,
  getDefaultTuningIdForInstrument,
  isFrettedInstrument,
  isGuitarInstrument,
  supportsCapo,
  type TranscribeInstrument,
} from '../../transcribe/tunings';
import { Stage3ControlsPanel } from './Stage3ControlsPanel';
import { Stage3ExportBar } from './Stage3ExportBar';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeDraft(instrument: TranscribeInstrument): DraftTabDocument {
  return {
    version: 1,
    title: 'Test Draft',
    instrument,
    tuningId: getDefaultTuningIdForInstrument(instrument),
    tuningLabel: instrument === 'piano' ? 'Grand Staff' : 'Standard',
    shortTuningLowToHigh: '',
    stringCount: 0,
    stringNotesHighToLow: [],
    stringMidiHighToLow: [],
    asciiLabelsHighToLow: [],
    capo: 0,
    bpm: 120,
    meter: '4/4',
    timingGrid: '1/16',
    usedTempoDrift: false,
    bars: [],
    totalNoteCount: 4,
  };
}

describe('Stage 3 Instrument-Adaptive Rail & Export Bar across all 8 instruments', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: query.includes('min-width: 768px'),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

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
    vi.restoreAllMocks();
  });

  it('shows and hides exact controls for all 8 instruments (Fretted, Piano, Drums, Vocals)', () => {
    for (const inst of ALL_TRANSCRIBE_INSTRUMENTS) {
      const settings: MusicalTranscribeSettings = {
        ...DEFAULT_MUSICAL_SETTINGS,
        instrument: inst,
        tuningId: getDefaultTuningIdForInstrument(inst),
      };
      const draft = makeDraft(inst);

      act(() => {
        root?.render(
          <Stage3ControlsPanel
            settings={settings}
            draft={draft}
            detectedBpm={120}
            onChangeSettings={() => {}}
          />,
        );
      });

      // Expand Fine-tune timing drawer so Let notes ring & Split bass voice are inspected
      const fineTuneBtn = container!.querySelector<HTMLButtonElement>(
        '[data-testid="fine-tune-timing-toggle"]',
      )!;
      if (fineTuneBtn.getAttribute('aria-expanded') !== 'true') {
        act(() => {
          fineTuneBtn.click();
        });
      }

      const hasTuning = Boolean(container!.querySelector('[data-testid="control-tuning-select"]'));
      const hasCapo = Boolean(container!.querySelector('[data-testid="control-capo-section"]'));
      const hasHand = Boolean(container!.querySelector('[data-testid="control-hand-open"]'));
      const hasClef = Boolean(container!.querySelector('[data-testid="control-clef-section"]'));
      const hasShowChords = Boolean(
        container!.querySelector('[data-testid="control-show-chords-toggle"]'),
      );
      const hasLetNotesRing = Boolean(
        container!.querySelector('[data-testid="control-let-notes-ring-toggle"]'),
      );
      const hasSplitBass = Boolean(
        container!.querySelector('[data-testid="control-two-voice-guitar-toggle"]'),
      );
      const sensLabel =
        container!.querySelector('[data-testid="control-sensitivity-label"]')?.textContent ?? '';

      expect(hasTuning, `${inst} Tuning`).toBe(isFrettedInstrument(inst));
      expect(hasCapo, `${inst} Capo`).toBe(isFrettedInstrument(inst) && supportsCapo(inst));
      expect(hasHand, `${inst} Hand position`).toBe(isFrettedInstrument(inst));
      expect(hasClef, `${inst} Clef`).toBe(inst === 'vocals');
      expect(hasShowChords, `${inst} Show chords`).toBe(inst !== 'drums');
      expect(hasLetNotesRing, `${inst} Let notes ring`).toBe(inst !== 'drums');
      expect(hasSplitBass, `${inst} Split bass voice`).toBe(isGuitarInstrument(inst));
      expect(sensLabel, `${inst} sensitivity label`).toBe(
        inst === 'drums' ? 'Hit sensitivity' : 'Note sensitivity',
      );
    }
  });

  it('hides text-tab export items on Piano while offering .gp download', () => {
    act(() => {
      root?.render(
        <OverlayProvider>
          <Stage3ExportBar
            disabled={false}
            isSongHandoff={false}
            isMultiTrack
            activeTrackInstrument="piano"
            sourceFileName="ballad.wav"
            scoreNotation={'\\title "Ballad"'}
            asciiTab=""
            onOpenSaveModal={() => {}}
          />
        </OverlayProvider>,
      );
    });

    const exportBtn = container!.querySelector<HTMLButtonElement>('[data-testid="stage3-export-btn"]')!;
    act(() => {
      exportBtn.click();
    });

    expect(container!.querySelector('[data-testid="export-download-gp-btn"]')).not.toBeNull();
    expect(container!.querySelector('[data-testid="export-print-pdf-btn"]')).not.toBeNull();
    expect(container!.querySelector('[data-testid="export-copy-text-btn"]')).toBeNull();
    expect(container!.querySelector('[data-testid="export-download-txt-btn"]')).toBeNull();
    expect(container!.querySelector('[data-testid="export-copy-chords-btn"]')).toBeNull();
  });

  it('shows Copy chords & Print / Save PDF on harmonic tracks and hides Copy chords on Drums', () => {
    act(() => {
      root?.render(
        <OverlayProvider>
          <Stage3ExportBar
            disabled={false}
            isSongHandoff={false}
            activeTrackInstrument="guitar-6"
            sourceFileName="riff.m4a"
            scoreNotation={'\\title "Riff"'}
            asciiTab="e|----|"
            chordsText="| Am7 | F | C/G | Gsus4 |"
            onOpenSaveModal={() => {}}
          />
        </OverlayProvider>,
      );
    });

    act(() => {
      container!.querySelector<HTMLButtonElement>('[data-testid="stage3-export-btn"]')!.click();
    });
    expect(container!.querySelector('[data-testid="export-copy-chords-btn"]')).not.toBeNull();
    expect(container!.querySelector('[data-testid="export-print-pdf-btn"]')).not.toBeNull();

    // Re-render for Drums: Copy chords strictly hidden, Print / Save PDF still present
    act(() => {
      root?.render(
        <OverlayProvider>
          <Stage3ExportBar
            disabled={false}
            isSongHandoff={false}
            activeTrackInstrument="drums"
            sourceFileName="groove.wav"
            scoreNotation={'\\title "Groove"'}
            asciiTab="BD|-o-|"
            chordsText="| Am7 |"
            onOpenSaveModal={() => {}}
          />
        </OverlayProvider>,
      );
    });

    expect(container!.querySelector('[data-testid="export-copy-chords-btn"]')).toBeNull();
    expect(container!.querySelector('[data-testid="export-print-pdf-btn"]')).not.toBeNull();
  });
});
