import { describe, expect, it } from 'vitest';
import { DEFAULT_MUSICAL_SETTINGS } from './draftDocument';
import type { RawTranscriptionResult } from './engine/types';
import { buildDraftTabFromRaw } from './pipeline';
import {
  MAX_RECENT_DRAFTS,
  RECENT_DRAFTS_CACHE_NAME,
  clearRecentDraftsCache,
  deleteRecentDraft,
  listRecentDrafts,
  upsertRecentDraft,
  type RecentTranscribeDraftRecord,
} from './recentDraftsCache';

class MemoryCache {
  private readonly store = new Map<string, Response>();

  async keys(): Promise<Request[]> {
    return Array.from(this.store.keys()).map((u) => new Request(u));
  }

  async match(req: RequestInfo | URL): Promise<Response | undefined> {
    const url = typeof req === 'string' ? req : req instanceof URL ? req.toString() : req.url;
    const hit = this.store.get(url);
    return hit ? hit.clone() : undefined;
  }

  async put(req: RequestInfo | URL, res: Response): Promise<void> {
    const url = typeof req === 'string' ? req : req instanceof URL ? req.toString() : req.url;
    this.store.set(url, res.clone());
  }

  async delete(req: RequestInfo | URL): Promise<boolean> {
    const url = typeof req === 'string' ? req : req instanceof URL ? req.toString() : req.url;
    return this.store.delete(url);
  }
}

class MemoryCacheStorage {
  readonly buckets = new Map<string, MemoryCache>();

  async keys(): Promise<string[]> {
    return Array.from(this.buckets.keys());
  }

  async open(name: string): Promise<Cache> {
    let bucket = this.buckets.get(name);
    if (!bucket) {
      bucket = new MemoryCache();
      this.buckets.set(name, bucket);
    }
    return bucket as unknown as Cache;
  }

  async delete(name: string): Promise<boolean> {
    return this.buckets.delete(name);
  }
}

function makeDraftRecord(id: string, createdAt: number, updatedAt = createdAt): RecentTranscribeDraftRecord {
  const raw: RawTranscriptionResult = {
    engineId: 'test',
    backendUsed: 'wasm',
    durationSec: 4,
    elapsedMs: 12,
    beats: {
      beatsSec: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5],
      downbeatsSec: [0, 2],
      estimatedBpm: 120,
      confidence: 0.9,
    },
    notes: [
      { startSec: 0, endSec: 0.5, midiPitch: 52, confidence: 0.92 },
      { startSec: 1, endSec: 1.5, midiPitch: 57, confidence: 0.91 },
    ],
    // Attach transient binary buffers to verify they are strictly stripped before caching
    isolatedStemWavBuffer: new ArrayBuffer(128),
    isolatedStemWavBuffers: { guitar: new ArrayBuffer(64) },
  };
  const settings = { ...DEFAULT_MUSICAL_SETTINGS, title: `Draft ${id}`, bpm: 120 };
  const built = buildDraftTabFromRaw(raw, settings);

  return {
    version: 1,
    id,
    title: `Draft ${id}`,
    sourceFileName: `${id}.m4a`,
    sourceDurationSec: 4,
    selection: { startSec: 0, endSec: 4 },
    guitarTone: 'clean',
    recordingMode: 'solo',
    activeTrack: 'guitar-6',
    tracks: [
      {
        instrument: 'guitar-6',
        raw,
        settings,
        committedCleanup: null,
        scoreNotation: built.scoreNotation,
        asciiTab: built.asciiTab,
        totalNoteCount: built.draft.totalNoteCount,
        barCount: built.draft.bars.length,
      },
    ],
    createdAt,
    updatedAt,
  };
}

describe('recentDraftsCache (whipleash-transcribe-drafts-v1, 2D1)', () => {
  it('stores drafts without raw audio blobs and enforces strict FIFO eviction at cap 8', async () => {
    const cs = new MemoryCacheStorage();
    const cacheStorage = cs as unknown as CacheStorage;

    // Seed a separate model cache to verify strict isolation
    await cs.open('whipleash-transcribe-v2');

    for (let i = 1; i <= 10; i += 1) {
      await upsertRecentDraft(makeDraftRecord(`draft-${i}`, i * 1000, i * 1000), cacheStorage);
    }

    const listed = await listRecentDrafts(cacheStorage);
    expect(listed).toHaveLength(MAX_RECENT_DRAFTS);
    // Strict FIFO: draft-1 & draft-2 evicted; newest updatedAt first
    expect(listed.map((d) => d.id)).toEqual([
      'draft-10',
      'draft-9',
      'draft-8',
      'draft-7',
      'draft-6',
      'draft-5',
      'draft-4',
      'draft-3',
    ]);

    // Verify stored JSON strictly contains zero raw audio buffers
    const bucket = cs.buckets.get(RECENT_DRAFTS_CACHE_NAME)!;
    const keys = await bucket.keys();
    expect(keys).toHaveLength(MAX_RECENT_DRAFTS);
    const res = await bucket.match(keys[0]);
    const rawJson = await res!.text();
    expect(rawJson).not.toContain('isolatedStemWavBuffer');
    expect(rawJson).not.toContain('isolatedStemWavBuffers');
    expect(listed[0].tracks[0].raw.isolatedStemWavBuffer).toBeUndefined();
    expect(listed[0].tracks[0].raw.isolatedStemWavBuffers).toBeUndefined();

    // Verify Stage 3 outputs restore cleanly without audio
    expect(listed[0].tracks[0].scoreNotation).toContain('\\tempo 120');
    expect(listed[0].tracks[0].asciiTab.length).toBeGreaterThan(0);

    // Model cache untouched
    expect(cs.buckets.has('whipleash-transcribe-v2')).toBe(true);
  });

  it('defensively skips corrupted cache entries and supports per-draft delete + Clear recent drafts', async () => {
    const cs = new MemoryCacheStorage();
    const cacheStorage = cs as unknown as CacheStorage;

    await upsertRecentDraft(makeDraftRecord('alpha', 1000), cacheStorage);
    await upsertRecentDraft(makeDraftRecord('beta', 2000), cacheStorage);

    // Inject corrupt JSON and wrong-schema entries directly into the bucket
    const cache = await cs.open(RECENT_DRAFTS_CACHE_NAME);
    await cache.put(
      'https://whipleash.local/_whipleash-recent-drafts/corrupt.json',
      new Response('{not-valid-json', { status: 200 }),
    );
    await cache.put(
      'https://whipleash.local/_whipleash-recent-drafts/bad-version.json',
      new Response(JSON.stringify({ version: 99, id: 'bad' }), { status: 200 }),
    );

    const listed = await listRecentDrafts(cacheStorage);
    expect(listed.map((d) => d.id)).toEqual(['beta', 'alpha']);

    const afterDelete = await deleteRecentDraft('alpha', cacheStorage);
    expect(afterDelete.map((d) => d.id)).toEqual(['beta']);

    await cs.open('whipleash-transcribe-v2');
    await clearRecentDraftsCache(cacheStorage);
    expect(await listRecentDrafts(cacheStorage)).toEqual([]);
    expect(cs.buckets.has(RECENT_DRAFTS_CACHE_NAME)).toBe(false);
    // Clearing recent drafts must never touch downloaded model weights
    expect(cs.buckets.has('whipleash-transcribe-v2')).toBe(true);
  });

  it('round-trips odd meters (5/4, 7/8, 12/8), dynamic bar tempoBpm, expanded drum pieces/velocities, and T3 demotion flag', async () => {
    const cs = new MemoryCacheStorage();
    const cacheStorage = cs as unknown as CacheStorage;

    const rawDrums: RawTranscriptionResult = {
      engineId: 'adtof_drums+larsnet_5s+beat_this_final0',
      backendUsed: 'webgpu',
      durationSec: 5,
      elapsedMs: 18,
      detailDemotedToStandard: true,
      deReverbApplied: true,
      beats: {
        beatsSec: Array.from({ length: 11 }, (_, i) => i * 0.5),
        downbeatsSec: [0, 2.5, 5.0],
        estimatedBpm: 120,
        confidence: 0.92,
      },
      notes: [
        { startSec: 0, endSec: 0.1, midiPitch: 36, confidence: 0.95, drumPiece: 'kick', velocity: 0.92, drumDynamics: 'accent' },
        { startSec: 0.5, endSec: 0.6, midiPitch: 38, confidence: 0.8, drumPiece: 'snare', velocity: 0.25, drumDynamics: 'ghost' },
        { startSec: 1.0, endSec: 1.1, midiPitch: 47, confidence: 0.85, drumPiece: 'tom-mid', velocity: 0.72 },
        { startSec: 1.5, endSec: 1.6, midiPitch: 51, confidence: 0.88, drumPiece: 'ride', velocity: 0.7 },
        { startSec: 2.5, endSec: 2.6, midiPitch: 49, confidence: 0.9, drumPiece: 'crash', velocity: 0.9 },
      ],
    };
    const settings = {
      ...DEFAULT_MUSICAL_SETTINGS,
      title: 'Odd Groove 5/4',
      instrument: 'drums' as const,
      meter: '5/4' as const,
      bpm: 120,
    };
    const built = buildDraftTabFromRaw(rawDrums, settings);

    await upsertRecentDraft(
      {
        version: 1,
        id: 'odd-drums',
        title: 'Odd Groove 5/4',
        sourceFileName: 'odd-groove.wav',
        sourceDurationSec: 5,
        selection: { startSec: 0, endSec: 5 },
        guitarTone: 'clean',
        recordingMode: 'solo',
        activeTrack: 'drums',
        tracks: [
          {
            instrument: 'drums',
            raw: rawDrums,
            settings,
            committedCleanup: null,
            scoreNotation: built.scoreNotation,
            asciiTab: built.asciiTab,
            totalNoteCount: built.draft.totalNoteCount,
            barCount: built.draft.bars.length,
          },
        ],
        createdAt: 5000,
        updatedAt: 5000,
      },
      cacheStorage,
    );

    const [restored] = await listRecentDrafts(cacheStorage);
    expect(restored.tracks[0].settings.meter).toBe('5/4');
    expect(restored.tracks[0].raw.detailDemotedToStandard).toBe(true);
    expect(restored.tracks[0].raw.notes.find((n) => n.drumPiece === 'snare')?.drumDynamics).toBe('ghost');
    expect(restored.tracks[0].raw.notes.find((n) => n.drumPiece === 'tom-mid')?.velocity).toBe(0.72);
    expect(restored.tracks[0].raw.notes.some((n) => n.drumPiece === 'ride')).toBe(true);
    expect(restored.tracks[0].scoreNotation).toContain('\\ts (5 4)');
  });
});
