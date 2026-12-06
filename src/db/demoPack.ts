import type {
  Folder,
  MediaMeta,
  Setlist,
  Song,
  EpochMs,
} from './schema';

export const DEMO_FOLDER_ID = 'sample-folder-demo-repertoire';
export const DEMO_SONG_MIDNIGHT_ID = 'sample-song-midnight-static';
export const DEMO_SONG_AMBER_ID = 'sample-song-amber-horizon';
export const DEMO_SETLIST_FRIDAY_ID = 'sample-setlist-friday-gig';

export const DEMO_MEDIA_IDS = {
  midnightAudio: 'sample-media-midnight-audio',
  midnightPdf: 'sample-media-midnight-pdf',
  midnightCover: 'sample-media-midnight-cover',
  amberScore: 'sample-media-amber-score',
  amberCover: 'sample-media-amber-cover',
} as const;

export interface DemoMediaAssetSpec {
  mediaId: string;
  publicPath: string;
  fileName: string;
  mimeType: string;
  fallbackSize: number;
}

export const DEMO_MEDIA_ASSETS: readonly DemoMediaAssetSpec[] = [
  {
    mediaId: DEMO_MEDIA_IDS.midnightAudio,
    publicPath: '/demo-assets/midnight-static-loop.m4a',
    fileName: 'midnight-static-loop.m4a',
    mimeType: 'audio/mp4',
    fallbackSize: 68028,
  },
  {
    mediaId: DEMO_MEDIA_IDS.midnightPdf,
    publicPath: '/demo-assets/midnight-static-chart.pdf',
    fileName: 'midnight-static-chart.pdf',
    mimeType: 'application/pdf',
    fallbackSize: 2068,
  },
  {
    mediaId: DEMO_MEDIA_IDS.midnightCover,
    publicPath: '/demo-assets/midnight-static-cover.png',
    fileName: 'midnight-static-cover.png',
    mimeType: 'image/png',
    fallbackSize: 7948,
  },
  {
    mediaId: DEMO_MEDIA_IDS.amberScore,
    publicPath: '/demo-assets/amber-horizon-score.mxl',
    fileName: 'amber-horizon-score.mxl',
    mimeType: 'application/vnd.recordare.musicxml',
    fallbackSize: 1961,
  },
  {
    mediaId: DEMO_MEDIA_IDS.amberCover,
    publicPath: '/demo-assets/amber-horizon-cover.png',
    fileName: 'amber-horizon-cover.png',
    mimeType: 'image/png',
    fallbackSize: 3331,
  },
] as const;

const DEMO_MEDIA_BY_ID = new Map<string, DemoMediaAssetSpec>(
  DEMO_MEDIA_ASSETS.map((asset) => [asset.mediaId, asset]),
);

export function isDemoMediaId(mediaId: string | undefined): boolean {
  if (!mediaId) return false;
  return DEMO_MEDIA_BY_ID.has(mediaId) || mediaId.startsWith('sample-media-');
}

export function getDemoMediaAssetSpec(mediaId: string): DemoMediaAssetSpec | undefined {
  return DEMO_MEDIA_BY_ID.get(mediaId);
}

export interface DemoPackEntities {
  folders: Folder[];
  songs: Song[];
  setlists: Setlist[];
  mediaMeta: MediaMeta[];
}

export function buildDemoPackEntities(
  now: EpochMs,
  fetchedSizes?: ReadonlyMap<string, number>,
  dirtyOverrides?: {
    folders?: ReadonlySet<string>;
    songs?: ReadonlySet<string>;
    setlists?: ReadonlySet<string>;
  },
): DemoPackEntities {
  const folderDirty = dirtyOverrides?.folders?.has(DEMO_FOLDER_ID) ? 1 : 0;
  const midnightDirty = dirtyOverrides?.songs?.has(DEMO_SONG_MIDNIGHT_ID) ? 1 : 0;
  const amberDirty = dirtyOverrides?.songs?.has(DEMO_SONG_AMBER_ID) ? 1 : 0;
  const setlistDirty = dirtyOverrides?.setlists?.has(DEMO_SETLIST_FRIDAY_ID) ? 1 : 0;

  const folders: Folder[] = [
    {
      id: DEMO_FOLDER_ID,
      name: 'Demo Repertoire',
      sortOrder: 0,
      icon: 'guitar',
      isSample: true,
      localDirty: folderDirty,
      updatedAt: now,
      deletedAt: null,
    },
  ];

  const songs: Song[] = [
    {
      id: DEMO_SONG_MIDNIGHT_ID,
      folderId: DEMO_FOLDER_ID,
      title: 'Midnight Static (Demo)',
      tags: ['demo', 'opener', 'live'],
      coverMediaId: DEMO_MEDIA_IDS.midnightCover,
      metadata: {
        artist: 'Whipleash Studio',
        tuning: 'E Std',
        key: 'Em',
        bpm: 118,
        timeSignature: '4/4',
        instrument: 'Electric Guitar',
        status: 'ready',
        duration: '3:48',
        startingNote: 'E4 (vocal)',
      },
      blocks: [
        {
          id: 'sample-block-ms-lyrics',
          type: 'lyrics',
          title: 'Lyrics & Chords (ChordPro)',
          content: `{comment: Verse 1 — Clean neck pickup}
[Em9]Streetlights humming on the [Cmaj7]wet concrete
[Em9]Tuning up before the [Cmaj7]doors swing wide
[Em9]Amber glow across the [Cmaj7]pedalboard
[Gmaj7]Count it in and let the [Dadd9]room collide

{comment: Chorus — Drive pedal ON}
[Gmaj7]Hold the pulse in [Dadd9]midnight static
[Em9]Ring the open strings [Cmaj7]across the floor
[Gmaj7]Every bar is locked and [Dadd9]automatic
[Em9]Bring the chorus back [Cmaj7]one time more

{comment: Bridge — Half-time breakdown}
[Am7]Drop the kick and let the [Bm7]cymbals breathe
[Cmaj7]Two bars quiet on the [Dsus4]upbeat [D]cue`,
        },
        {
          id: 'sample-block-ms-chords',
          type: 'chords',
          title: 'Chord Progression',
          sections: [
            {
              id: 'sample-sec-ms-verse',
              label: 'Verse',
              repeat: 2,
              items: [
                { kind: 'chord', id: 'sample-c-ms-1', root: 'E', suffix: 'm9' },
                { kind: 'bar', id: 'sample-c-ms-2' },
                { kind: 'chord', id: 'sample-c-ms-3', root: 'C', suffix: 'maj7' },
                { kind: 'bar', id: 'sample-c-ms-4' },
                { kind: 'chord', id: 'sample-c-ms-5', root: 'E', suffix: 'm9' },
                { kind: 'bar', id: 'sample-c-ms-6' },
                { kind: 'chord', id: 'sample-c-ms-7', root: 'C', suffix: 'maj7' },
              ],
            },
            {
              id: 'sample-sec-ms-chorus',
              label: 'Chorus',
              repeat: 2,
              items: [
                { kind: 'chord', id: 'sample-c-ms-8', root: 'G', suffix: 'maj7' },
                { kind: 'bar', id: 'sample-c-ms-9' },
                { kind: 'chord', id: 'sample-c-ms-10', root: 'D', suffix: 'add9' },
                { kind: 'bar', id: 'sample-c-ms-11' },
                { kind: 'chord', id: 'sample-c-ms-12', root: 'E', suffix: 'm9' },
                { kind: 'bar', id: 'sample-c-ms-13' },
                { kind: 'chord', id: 'sample-c-ms-14', root: 'C', suffix: 'maj7' },
              ],
            },
            {
              id: 'sample-sec-ms-bridge',
              label: 'Bridge',
              items: [
                { kind: 'chord', id: 'sample-c-ms-15', root: 'A', suffix: 'm7' },
                { kind: 'bar', id: 'sample-c-ms-16' },
                { kind: 'chord', id: 'sample-c-ms-17', root: 'B', suffix: 'm7' },
                { kind: 'bar', id: 'sample-c-ms-18' },
                { kind: 'chord', id: 'sample-c-ms-19', root: 'C', suffix: 'maj7' },
                { kind: 'bar', id: 'sample-c-ms-20' },
                { kind: 'chord', id: 'sample-c-ms-21', root: 'D', suffix: 'sus4' },
                { kind: 'chord', id: 'sample-c-ms-22', root: 'D', suffix: '' },
              ],
            },
          ],
        },
        {
          id: 'sample-block-ms-audio',
          type: 'audio',
          title: 'Backing Groove (Practice Loop)',
          mediaId: DEMO_MEDIA_IDS.midnightAudio,
          fileName: 'midnight-static-loop.m4a',
          mimeType: 'audio/mp4',
          loops: [
            {
              id: 'sample-loop-ms-1',
              label: 'Verse Groove',
              start: 0.0,
              end: 4.1,
            },
            {
              id: 'sample-loop-ms-2',
              label: 'Chorus Lift',
              start: 4.1,
              end: 8.1,
            },
          ],
        },
        {
          id: 'sample-block-ms-pdf',
          type: 'pdf',
          title: 'Lead Chart (2-Page PDF)',
          mediaId: DEMO_MEDIA_IDS.midnightPdf,
          fileName: 'midnight-static-chart.pdf',
        },
        {
          id: 'sample-block-ms-notes',
          type: 'notes',
          title: 'Rehearsal & Stage Cues',
          content: `### Quick Try-Out Tips
- **Transpose live:** Click the \`Transpose\` control above to shift lyrics & chord charts together (supports Capo & European \`H / B\` notation in Settings).
- **Side-by-side reading:** Press \`P\` (or tap **Pop Out**) to open the PDF or Lyrics in a resizable Side Reader or Dual Split pane.
- **Practice faster or slower:** Tap **Verse Groove** or **Chorus Lift** in the Audio Deck and test \`0.75×\` pitch-locked speed.
- **Stage ready:** Press \`M\` for the **118 BPM** click track, or press \`G\` to enter distraction-free **Stage Mode** with Bluetooth foot-pedal paging.`,
        },
      ],
      isSample: true,
      localDirty: midnightDirty,
      updatedAt: now,
      deletedAt: null,
    },
    {
      id: DEMO_SONG_AMBER_ID,
      folderId: DEMO_FOLDER_ID,
      title: 'Amber Horizon (Demo)',
      tags: ['demo', 'drop-d', 'instrumental'],
      coverMediaId: DEMO_MEDIA_IDS.amberCover,
      metadata: {
        artist: 'Whipleash Studio',
        tuning: 'Drop D',
        key: 'Dm',
        bpm: 96,
        timeSignature: '4/4',
        instrument: 'Guitar & Bass',
        status: 'learning',
        duration: '2:56',
      },
      blocks: [
        {
          id: 'sample-block-ah-score',
          type: 'score',
          title: 'Interactive Score (8-Bar MusicXML)',
          mediaId: DEMO_MEDIA_IDS.amberScore,
          fileName: 'amber-horizon-score.mxl',
          defaultTrackIndex: 0,
        },
        {
          id: 'sample-block-ah-tab',
          type: 'tab',
          title: 'Drop D Main Motif (ASCII Tab)',
          content: `Tuning: Drop D (D A D G B E)   Tempo: 96 BPM

  Bar 1 (D5)       Bar 2            Bar 3 (Bb5 -> C5) Bar 4 (A5)
e|----------------|----------------|-----------------|-----------------|
B|----------------|----------------|-----------------|-----------------|
G|----------2-----|-------0--2-----|---------0-------|-------0---------|
D|-------0--------|----3-----------|----3------------|----2-----2------|
A|----0-----------|----------------|1-----------3----|0----------------|
D|-0--------------|-0--------------|-----------------|-----------------|

  Bar 5 (Horizon)  Bar 6 (G5)       Bar 7 (Bb5 -> C5) Bar 8 (Resolve)
e|----------------|----------------|-----------------|-----------------|
B|----3--1--------|----------------|-----------------|----------3------|
G|----------2-----|-------3--2-----|-----------------|-----------------|
D|----------------|----0-----------|----0-------2----|-------0---------|
A|----------------|----------------|1--------3-------|----0------------|
D|-0--------------|-5--------------|-----------------|-0---------------|`,
        },
        {
          id: 'sample-block-ah-notes',
          type: 'notes',
          title: 'Arrangement Notes',
          content: `### Drop D Tuning Check
- Drop low **E → D** before the intro count-in (notice the **Tuning Alert** badge on *Friday Gig (Demo)* between *Midnight Static* and *Amber Horizon*).
- Switch between **Guitar (Drop D)** and **Bass (Drop D)** tracks directly inside the interactive score above, or toggle \`Tab | Tab+Std | Std\` views.
- Tap **Play** on the score to load the on-demand MIDI Soundbank (\`~1.3 MB\`, cached offline after first play).`,
        },
      ],
      isSample: true,
      localDirty: amberDirty,
      updatedAt: now - 1000,
      deletedAt: null,
    },
  ];

  const setlists: Setlist[] = [
    {
      id: DEMO_SETLIST_FRIDAY_ID,
      name: 'Friday Gig (Demo)',
      items: [
        {
          type: 'divider',
          id: 'sample-sl-div-1',
          label: 'Set 1 — Opener',
        },
        {
          type: 'song',
          id: 'sample-sl-item-1',
          songId: DEMO_SONG_MIDNIGHT_ID,
          titleSnapshot: 'Midnight Static (Demo)',
          note: '4-bar count-in, clean neck pickup',
        },
        {
          type: 'song',
          id: 'sample-sl-item-2',
          songId: DEMO_SONG_AMBER_ID,
          titleSnapshot: 'Amber Horizon (Demo)',
          note: 'Drop low E to D — let final chord ring',
        },
        {
          type: 'divider',
          id: 'sample-sl-div-2',
          label: 'Encore',
        },
      ],
      isSample: true,
      localDirty: setlistDirty,
      updatedAt: now,
      deletedAt: null,
    },
  ];

  const mediaMeta: MediaMeta[] = DEMO_MEDIA_ASSETS.map((spec) => ({
    mediaId: spec.mediaId,
    name: spec.fileName,
    mimeType: spec.mimeType,
    size: fetchedSizes?.get(spec.mediaId) ?? spec.fallbackSize,
    syncStatus: 'local-only',
  }));

  return { folders, songs, setlists, mediaMeta };
}
