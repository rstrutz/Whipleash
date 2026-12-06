import type {
  Folder,
  MediaMeta,
  Setlist,
  Song,
  EpochMs,
} from './schema';

export const DEMO_FOLDER_ID = 'sample-folder-sample-songs';
export const DEMO_SONG_WAYFARING_ID = 'sample-song-wayfaring-stranger';
export const DEMO_SONG_BACH_ID = 'sample-song-cello-suite-prelude';
export const DEMO_SETLIST_REHEARSAL_ID = 'sample-setlist-rehearsal';

export const DEMO_MEDIA_IDS = {
  wayfaringAudio: 'sample-media-wayfaring-audio',
  wayfaringPdf: 'sample-media-wayfaring-pdf',
  wayfaringCover: 'sample-media-wayfaring-cover',
  bachScore: 'sample-media-cello-suite-score',
  bachCover: 'sample-media-cello-suite-cover',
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
    mediaId: DEMO_MEDIA_IDS.wayfaringAudio,
    publicPath: '/demo-assets/wayfaring-stranger-loop.m4a',
    fileName: 'wayfaring-stranger-loop.m4a',
    mimeType: 'audio/mp4',
    fallbackSize: 71534,
  },
  {
    mediaId: DEMO_MEDIA_IDS.wayfaringPdf,
    publicPath: '/demo-assets/wayfaring-stranger-lead-sheet.pdf',
    fileName: 'wayfaring-stranger-lead-sheet.pdf',
    mimeType: 'application/pdf',
    fallbackSize: 2953,
  },
  {
    mediaId: DEMO_MEDIA_IDS.wayfaringCover,
    publicPath: '/demo-assets/wayfaring-stranger-cover.png',
    fileName: 'wayfaring-stranger-cover.png',
    mimeType: 'image/png',
    fallbackSize: 942,
  },
  {
    mediaId: DEMO_MEDIA_IDS.bachScore,
    publicPath: '/demo-assets/cello-suite-prelude.mxl',
    fileName: 'cello-suite-prelude.mxl',
    mimeType: 'application/vnd.recordare.musicxml',
    fallbackSize: 2464,
  },
  {
    mediaId: DEMO_MEDIA_IDS.bachCover,
    publicPath: '/demo-assets/cello-suite-prelude-cover.png',
    fileName: 'cello-suite-prelude-cover.png',
    mimeType: 'image/png',
    fallbackSize: 1057,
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
  const wayfaringDirty = dirtyOverrides?.songs?.has(DEMO_SONG_WAYFARING_ID) ? 1 : 0;
  const bachDirty = dirtyOverrides?.songs?.has(DEMO_SONG_BACH_ID) ? 1 : 0;
  const setlistDirty = dirtyOverrides?.setlists?.has(DEMO_SETLIST_REHEARSAL_ID) ? 1 : 0;

  const folders: Folder[] = [
    {
      id: DEMO_FOLDER_ID,
      name: 'Sample Songs',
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
      id: DEMO_SONG_WAYFARING_ID,
      folderId: DEMO_FOLDER_ID,
      title: 'Wayfaring Stranger',
      tags: ['band', 'rehearsal', 'opener'],
      coverMediaId: DEMO_MEDIA_IDS.wayfaringCover,
      metadata: {
        artist: 'Traditional',
        tuning: 'E Std',
        key: 'Em',
        bpm: 112,
        timeSignature: '4/4',
        instrument: 'Full Band',
        status: 'ready',
        duration: '3:45',
        startingNote: 'E4 (vocal)',
      },
      blocks: [
        {
          id: 'sample-block-ws-lyrics',
          type: 'lyrics',
          title: 'Lyrics & Chords',
          content: `{comment: Verse 1 (Acoustic & vocal, 4-bar intro on Em)}
I am a [Em]poor wayfaring stranger
Traveling [Am]through this world of [Em]woe
Yet there's no sickness, toil, nor danger
In that bright [C]land to [B7]which I [Em]go

{comment: Chorus (Full band in on pickup, steady brush snare)}
I'm going [G]there to see my [D]father
I'm going [G]there no more to [B7]roam
I'm only [Em]going over Jordan
I'm only [C]going [B7]over [Em]home

{comment: Verse 2 (Bass walks Em to Am, electric swells)}
I know dark [Em]clouds will gather 'round me
I know my [Am]way is rough and [Em]steep
Yet beauteous fields lie just before me
Where God's re[C]deemed their [B7]vigils [Em]keep

{comment: Outro (Half-time feel, hold final Em)}
I'm only [Em]going over Jordan
I'm only [C]going [B7]over [Em]home`,
        },
        {
          id: 'sample-block-ws-chords',
          type: 'chords',
          title: 'Band Roadmap',
          sections: [
            {
              id: 'sample-sec-ws-intro',
              label: 'Intro',
              repeat: 2,
              items: [
                { kind: 'chord', id: 'sample-c-ws-1', root: 'E', suffix: 'm' },
                { kind: 'bar', id: 'sample-c-ws-2' },
                { kind: 'chord', id: 'sample-c-ws-3', root: 'A', suffix: 'm' },
                { kind: 'bar', id: 'sample-c-ws-4' },
                { kind: 'chord', id: 'sample-c-ws-5', root: 'C', suffix: '' },
                { kind: 'chord', id: 'sample-c-ws-6', root: 'B', suffix: '7' },
                { kind: 'bar', id: 'sample-c-ws-7' },
                { kind: 'chord', id: 'sample-c-ws-8', root: 'E', suffix: 'm' },
              ],
            },
            {
              id: 'sample-sec-ws-verse',
              label: 'Verse',
              repeat: 2,
              items: [
                { kind: 'chord', id: 'sample-c-ws-9', root: 'E', suffix: 'm' },
                { kind: 'bar', id: 'sample-c-ws-10' },
                { kind: 'chord', id: 'sample-c-ws-11', root: 'A', suffix: 'm' },
                { kind: 'bar', id: 'sample-c-ws-12' },
                { kind: 'chord', id: 'sample-c-ws-13', root: 'E', suffix: 'm' },
                { kind: 'bar', id: 'sample-c-ws-14' },
                { kind: 'chord', id: 'sample-c-ws-15', root: 'C', suffix: '' },
                { kind: 'chord', id: 'sample-c-ws-16', root: 'B', suffix: '7' },
              ],
            },
            {
              id: 'sample-sec-ws-chorus',
              label: 'Chorus',
              items: [
                { kind: 'chord', id: 'sample-c-ws-17', root: 'G', suffix: '' },
                { kind: 'bar', id: 'sample-c-ws-18' },
                { kind: 'chord', id: 'sample-c-ws-19', root: 'D', suffix: '' },
                { kind: 'bar', id: 'sample-c-ws-20' },
                { kind: 'chord', id: 'sample-c-ws-21', root: 'G', suffix: '' },
                { kind: 'bar', id: 'sample-c-ws-22' },
                { kind: 'chord', id: 'sample-c-ws-23', root: 'B', suffix: '7' },
                { kind: 'break', id: 'sample-c-ws-24' },
                { kind: 'chord', id: 'sample-c-ws-25', root: 'E', suffix: 'm' },
                { kind: 'bar', id: 'sample-c-ws-26' },
                { kind: 'chord', id: 'sample-c-ws-27', root: 'A', suffix: 'm' },
                { kind: 'bar', id: 'sample-c-ws-28' },
                { kind: 'chord', id: 'sample-c-ws-29', root: 'C', suffix: '' },
                { kind: 'chord', id: 'sample-c-ws-30', root: 'B', suffix: '7' },
                { kind: 'bar', id: 'sample-c-ws-31' },
                { kind: 'chord', id: 'sample-c-ws-32', root: 'E', suffix: 'm' },
              ],
            },
          ],
        },
        {
          id: 'sample-block-ws-audio',
          type: 'audio',
          title: 'Backing Track (112 BPM)',
          mediaId: DEMO_MEDIA_IDS.wayfaringAudio,
          fileName: 'wayfaring-stranger-loop.m4a',
          mimeType: 'audio/mp4',
          loops: [
            {
              id: 'sample-loop-ws-1',
              label: 'Verse Groove',
              start: 0.0,
              end: 4.3,
            },
            {
              id: 'sample-loop-ws-2',
              label: 'Turnaround',
              start: 4.3,
              end: 8.5,
            },
          ],
        },
        {
          id: 'sample-block-ws-pdf',
          type: 'pdf',
          title: 'Band Lead Sheet (PDF)',
          mediaId: DEMO_MEDIA_IDS.wayfaringPdf,
          fileName: 'wayfaring-stranger-lead-sheet.pdf',
        },
        {
          id: 'sample-block-ws-notes',
          type: 'notes',
          title: 'Band Cues',
          content: `### Count-In & Dynamics
- **Intro:** 4-bar acoustic guitar pick-up on Em at 112 BPM; vocal enters on beat 1 of bar 5.
- **Chorus 1:** Full band enters on the pickup to G; 2-part harmony on "see my father" and "no more to roam".
- **Turnaround:** Accent the C to B7 push together before resolving back to Em.
- **Ending:** Drop to half-time on the final two lines; let Em ring until vocal cuts off.`,
        },
      ],
      isSample: true,
      localDirty: wayfaringDirty,
      updatedAt: now,
      deletedAt: null,
    },
    {
      id: DEMO_SONG_BACH_ID,
      folderId: DEMO_FOLDER_ID,
      title: 'Cello Suite No. 1 (Prelude)',
      tags: ['solo', 'fingerstyle', 'drop-d'],
      coverMediaId: DEMO_MEDIA_IDS.bachCover,
      metadata: {
        artist: 'J.S. Bach',
        tuning: 'Drop D',
        key: 'D',
        bpm: 88,
        timeSignature: '4/4',
        instrument: 'Solo Guitar',
        status: 'learning',
        duration: '2:35',
        startingNote: 'D2 (open D)',
      },
      blocks: [
        {
          id: 'sample-block-bach-score',
          type: 'score',
          title: 'Prelude BWV 1007 (8 Bars)',
          mediaId: DEMO_MEDIA_IDS.bachScore,
          fileName: 'cello-suite-prelude.mxl',
          defaultTrackIndex: 0,
        },
        {
          id: 'sample-block-bach-tab',
          type: 'tab',
          title: 'Drop D Tab (Bars 1–4)',
          content: `Tuning: Drop D (D A D G B e)   Tempo: 88 BPM   Key: D Major

  Bar 1 (D)                         Bar 2 (G/D)
e|---------------------------------|---------------------------------|
B|---------------------------------|---------------------------------|
G|---------------------------------|-----0---0---0-------0---0---0---|
D|-----4-2-4---4-------4-2-4---4---|-------4---------------4---------|
A|---0-------0---0---0-------0---0-|---2-------2---2---2-------2---2-|
D|-0---------------0---------------|-0---------------0---------------|

  Bar 3 (A7/D)                      Bar 4 (D)
e|---------------------------------|---------------------------------|
B|---------------------------------|---------------------------------|
G|-----0---0---0-------0---0---0---|---------------------------------|
D|-------4---------------4---------|-----4-2-4---4-------4-2-4---4---|
A|---4-------4---4---4-------4---4-|---5-------5---5---5-------5---5-|
D|-0---------------0---------------|-0---------------0---------------|`,
        },
        {
          id: 'sample-block-bach-chords',
          type: 'chords',
          title: 'Pedal-D Outline (Bars 1–4)',
          sections: [
            {
              id: 'sample-sec-bach-pedal',
              label: 'Opening Pedal-D',
              items: [
                { kind: 'chord', id: 'sample-c-bach-1', root: 'D', suffix: '' },
                { kind: 'bar', id: 'sample-c-bach-2' },
                { kind: 'chord', id: 'sample-c-bach-3', root: 'G', suffix: '', bass: 'D' },
                { kind: 'bar', id: 'sample-c-bach-4' },
                { kind: 'chord', id: 'sample-c-bach-5', root: 'A', suffix: '7', bass: 'D' },
                { kind: 'bar', id: 'sample-c-bach-6' },
                { kind: 'chord', id: 'sample-c-bach-7', root: 'D', suffix: '' },
              ],
            },
          ],
        },
        {
          id: 'sample-block-bach-notes',
          type: 'notes',
          title: 'Practice Checklist',
          content: `### Solo Practice Focus
- **Tuning:** Drop low E down to D2; verify octave unison with open 4th string D3.
- **Pedal Ring:** Keep the open 6th-string D ringing cleanly across bars 1–4 without muting the 5th string.
- **Left Hand:** Keep finger 3 anchored on 4th string fret 4 (F#) through bars 2 and 3.
- **Tempo Ladder:** Drill even 16th-note subdivisions at 64 BPM and 76 BPM before playing at 88 BPM.`,
        },
      ],
      isSample: true,
      localDirty: bachDirty,
      updatedAt: now - 1000,
      deletedAt: null,
    },
  ];

  const setlists: Setlist[] = [
    {
      id: DEMO_SETLIST_REHEARSAL_ID,
      name: 'Rehearsal Setlist',
      items: [
        {
          type: 'divider',
          id: 'sample-sl-div-1',
          label: 'Set 1',
        },
        {
          type: 'song',
          id: 'sample-sl-item-1',
          songId: DEMO_SONG_WAYFARING_ID,
          titleSnapshot: 'Wayfaring Stranger',
          note: '4-bar acoustic count-in, full band in on chorus',
        },
        {
          type: 'song',
          id: 'sample-sl-item-2',
          songId: DEMO_SONG_BACH_ID,
          titleSnapshot: 'Cello Suite No. 1 (Prelude)',
          note: 'Drop low E to D, let open D pedal ring',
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
