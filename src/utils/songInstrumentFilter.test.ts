import { describe, expect, it } from 'vitest';
import type { SongBlock } from '../db/schema';
import {
  DEFAULT_STORED_INSTRUMENT_FILTER,
  SONG_INSTRUMENT_FILTER_KEY,
  filterSongBlocksByInstrument,
  getSongPresentInstrumentRoles,
  mergeFilteredBlockOrder,
  readSongInstrumentFilter,
  resolveEffectiveSongInstrumentFilter,
  toggleSongInstrumentRole,
  writeSongInstrumentFilter,
} from './songInstrumentFilter';

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

const SAMPLE_BLOCKS: SongBlock[] = [
  { id: 'b-lyrics', type: 'lyrics', title: 'Lyrics', content: 'Verse 1', instruments: ['vocals'] },
  {
    id: 'b-lead',
    type: 'tab',
    title: 'Solo Tab',
    content: 'e|---12---|',
    instruments: ['lead-guitar'],
  },
  {
    id: 'b-rhythm',
    type: 'chords',
    title: 'Rhythm Chart',
    sections: [],
    instruments: ['rhythm-guitar', 'vocals'],
  },
  {
    id: 'b-audio',
    type: 'audio',
    title: 'Backing Track',
    mediaId: 'm-1',
    fileName: 'backing.m4a',
    mimeType: 'audio/mp4',
  },
  { id: 'b-notes', type: 'notes', title: 'Stage Notes', content: 'Watch intro cue' },
];

describe('songInstrumentFilter', () => {
  it('auto-hides when 0 elements have instrument tags', () => {
    const untagged: SongBlock[] = [
      { id: 'u1', type: 'lyrics', title: 'Lyrics', content: 'Hello' },
      { id: 'u2', type: 'notes', title: 'Notes', content: 'Capo 2' },
    ];
    expect(getSongPresentInstrumentRoles(untagged)).toEqual([]);

    const effective = resolveEffectiveSongInstrumentFilter(untagged, {
      roles: ['lead-guitar'],
      hideUntagged: true,
    });
    expect(effective.isVisible).toBe(false);
    expect(effective.isFiltering).toBe(false);
    expect(effective.activeRoles).toEqual([]);
    expect(filterSongBlocksByInstrument(untagged, effective).map((b) => b.id)).toEqual(['u1', 'u2']);
  });

  it('lists only roles present in the song in canonical order and supports multi-select OR matching', () => {
    expect(getSongPresentInstrumentRoles(SAMPLE_BLOCKS)).toEqual([
      'vocals',
      'lead-guitar',
      'rhythm-guitar',
    ]);

    // Single role: Lead Guitar -> shows Lead Guitar + untagged Audio & Notes by default
    const leadFilter = resolveEffectiveSongInstrumentFilter(SAMPLE_BLOCKS, {
      roles: ['lead-guitar'],
      hideUntagged: false,
    });
    expect(leadFilter.isVisible).toBe(true);
    expect(leadFilter.isFiltering).toBe(true);
    expect(leadFilter.activeRoles).toEqual(['lead-guitar']);
    expect(filterSongBlocksByInstrument(SAMPLE_BLOCKS, leadFilter).map((b) => b.id)).toEqual([
      'b-lead',
      'b-audio',
      'b-notes',
    ]);

    // Hide untagged active -> strict instrument-only focus
    const strictLead = resolveEffectiveSongInstrumentFilter(SAMPLE_BLOCKS, {
      roles: ['lead-guitar'],
      hideUntagged: true,
    });
    expect(filterSongBlocksByInstrument(SAMPLE_BLOCKS, strictLead).map((b) => b.id)).toEqual([
      'b-lead',
    ]);

    // Multi-select OR: Vocals + Lead Guitar -> matches blocks with vocals OR lead-guitar (+ untagged)
    const multiFilter = resolveEffectiveSongInstrumentFilter(SAMPLE_BLOCKS, {
      roles: ['lead-guitar', 'vocals'],
      hideUntagged: true,
    });
    expect(filterSongBlocksByInstrument(SAMPLE_BLOCKS, multiFilter).map((b) => b.id)).toEqual([
      'b-lyrics',
      'b-lead',
      'b-rhythm',
    ]);
  });

  it('carries over stored preferences across songs and falls back to All without wiping stored roles', () => {
    const storage = makeMemoryStorage();
    const stored = writeSongInstrumentFilter({ roles: ['bass'], hideUntagged: true }, storage);

    // Song A has no Bass elements -> falls back cleanly to All (never empty!)
    const songAEffective = resolveEffectiveSongInstrumentFilter(SAMPLE_BLOCKS, stored);
    expect(songAEffective.isVisible).toBe(true);
    expect(songAEffective.isFiltering).toBe(false);
    expect(songAEffective.activeRoles).toEqual([]);
    expect(songAEffective.hideUntagged).toBe(false);
    expect(filterSongBlocksByInstrument(SAMPLE_BLOCKS, songAEffective)).toHaveLength(
      SAMPLE_BLOCKS.length,
    );

    // Stored preference in localStorage remains untouched for subsequent songs!
    const reread = readSongInstrumentFilter(storage);
    expect(reread).toEqual({ roles: ['bass'], hideUntagged: true });

    // Song B DOES have a Bass element -> Bass + hideUntagged automatically re-engages!
    const songBBlocks: SongBlock[] = [
      { id: 'b-bass', type: 'tab', title: 'Bass Line', content: 'G|---|', instruments: ['bass'] },
      { id: 'b-gtr', type: 'tab', title: 'Guitar', content: 'e|---|', instruments: ['lead-guitar'] },
      { id: 'b-ref', type: 'notes', title: 'Ref', content: 'Note' },
    ];
    const songBEffective = resolveEffectiveSongInstrumentFilter(songBBlocks, reread);
    expect(songBEffective.isFiltering).toBe(true);
    expect(songBEffective.activeRoles).toEqual(['bass']);
    expect(songBEffective.hideUntagged).toBe(true);
    expect(filterSongBlocksByInstrument(songBBlocks, songBEffective).map((b) => b.id)).toEqual([
      'b-bass',
    ]);
  });

  it('toggles roles cleanly and returns to All when deselecting the last active role', () => {
    // When carryover fell back to All (effectiveActive = []), tapping Lead Guitar selects only Lead Guitar
    const afterSelect = toggleSongInstrumentRole(
      { roles: ['drums'], hideUntagged: false },
      [],
      'lead-guitar',
    );
    expect(afterSelect.roles).toEqual(['lead-guitar']);

    // Adding Vocals preserves canonical order ['vocals', 'lead-guitar']
    const afterSecond = toggleSongInstrumentRole(afterSelect, afterSelect.roles, 'vocals');
    expect(afterSecond.roles).toEqual(['vocals', 'lead-guitar']);

    // Deselecting Vocals leaves Lead Guitar; deselecting Lead Guitar returns to All ([])
    const afterDeselectOne = toggleSongInstrumentRole(afterSecond, afterSecond.roles, 'vocals');
    expect(afterDeselectOne.roles).toEqual(['lead-guitar']);
    const afterDeselectLast = toggleSongInstrumentRole(
      afterDeselectOne,
      afterDeselectOne.roles,
      'lead-guitar',
    );
    expect(afterDeselectLast.roles).toEqual([]);
  });

  it('defensively validates localStorage payloads and preserves hidden block slots during drag reorder', () => {
    const storage = makeMemoryStorage();
    expect(readSongInstrumentFilter(storage)).toEqual(DEFAULT_STORED_INSTRUMENT_FILTER);

    storage.setItem(SONG_INSTRUMENT_FILTER_KEY, '{broken-json');
    expect(readSongInstrumentFilter(storage)).toEqual(DEFAULT_STORED_INSTRUMENT_FILTER);

    storage.setItem(
      SONG_INSTRUMENT_FILTER_KEY,
      JSON.stringify({ roles: ['drums', 'future-synth', 'drums', 'vocals', 42], hideUntagged: 'yes' }),
    );
    expect(readSongInstrumentFilter(storage)).toEqual({
      roles: ['vocals', 'drums'],
      hideUntagged: false,
    });

    // Drag-reorder while filtered keeps hidden blocks anchored in place
    expect(mergeFilteredBlockOrder(['A', 'B', 'C', 'D', 'E'], ['E', 'A', 'C'])).toEqual([
      'E',
      'B',
      'A',
      'D',
      'C',
    ]);
  });
});
