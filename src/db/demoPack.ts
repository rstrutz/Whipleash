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
    publicPath: '/demo-assets/cadillac-excerpt.m4a',
    fileName: 'cadillac-excerpt.m4a',
    mimeType: 'audio/mp4',
    fallbackSize: 164157,
  },
  {
    mediaId: DEMO_MEDIA_IDS.wayfaringPdf,
    publicPath: '/demo-assets/cadillac-lead-sheet.pdf',
    fileName: 'cadillac-lead-sheet.pdf',
    mimeType: 'application/pdf',
    fallbackSize: 3027,
  },
  {
    mediaId: DEMO_MEDIA_IDS.wayfaringCover,
    publicPath: '/demo-assets/cadillac-cover.png',
    fileName: 'cadillac-cover.png',
    mimeType: 'image/png',
    fallbackSize: 942,
  },
  {
    mediaId: DEMO_MEDIA_IDS.bachScore,
    publicPath: '/demo-assets/cello-suite-prelude.mxl',
    fileName: 'cello-suite-prelude.mxl',
    mimeType: 'application/vnd.recordare.musicxml',
    fallbackSize: 2458,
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
      title: 'Cadillac',
      tags: ['band', 'rehearsal', 'opener'],
      coverMediaId: DEMO_MEDIA_IDS.wayfaringCover,
      metadata: {
        artist: 'Max Impact',
        tuning: 'E Std',
        key: 'F',
        bpm: 176,
        timeSignature: '4/4',
        instrument: 'Full Band',
        status: 'ready',
        duration: '4:06',
        startingNote: 'C4 (vocal)',
      },
      blocks: [
        {
          id: 'sample-block-ws-lyrics',
          type: 'lyrics',
          title: 'Lyrics & Chords',
          content: `{comment: Verse 1 · Tight rhythm section & keys}
Well I lost my [F7]baby in a Cadillac
Now I'm searching [Bb7]everywhere, trying hard to get my girl [F7]back
I don't re[Eb7]member if I left her, or if I lost her, but where the [Bb7]heck can she be
She meant the whole [C7]world, even held my own identity

{comment: Chorus · Full band & brass hits}
[C7]S.O.S., wish I could [B7]take it [Bb7]back
That dark cold [C7]night in a [F7]Cadillac

{comment: Guitar Turnaround · Lead riff & band hits}
[F7]Hold tight on the [Bb7]groove, punch beats [F7]one and three
Hard band [C7]stop on beat four, drop back down for Verse 2

{comment: Verse 2 · Driving groove}
Well I heard Captain [F7]Morgan found her all alone
He saw her crying, [Bb7]dried her tears, picked her up and took her [F7]home
Didn't care who she be[Eb7]longed to, address un[Bb7]known
Now I'm dying in[C7]side 'cause a great big piece of me is gone

{comment: Chorus · Full band & brass hits}
[C7]S.O.S., wish I could [B7]take it [Bb7]back
That dark cold [C7]night in a [F7]Cadillac

{comment: Outro · Tag & ring out}
[C7]S.O.S., wish I could [B7]take it [Bb7]back
That dark cold [C7]night in a [F7]Cadillac`,
        },
        {
          id: 'sample-block-ws-chords',
          type: 'chords',
          title: 'Band Roadmap',
          sections: [
            {
              id: 'sample-sec-ws-intro',
              label: 'Verse',
              repeat: 2,
              items: [
                { kind: 'chord', id: 'sample-c-ws-1', root: 'F', suffix: '7' },
                { kind: 'bar', id: 'sample-c-ws-2' },
                { kind: 'chord', id: 'sample-c-ws-3', root: 'Bb', suffix: '7' },
                { kind: 'bar', id: 'sample-c-ws-4' },
                { kind: 'chord', id: 'sample-c-ws-5', root: 'F', suffix: '7' },
                { kind: 'bar', id: 'sample-c-ws-6' },
                { kind: 'chord', id: 'sample-c-ws-7', root: 'Eb', suffix: '7' },
                { kind: 'chord', id: 'sample-c-ws-8', root: 'Bb', suffix: '7' },
                { kind: 'bar', id: 'sample-c-ws-9' },
                { kind: 'chord', id: 'sample-c-ws-10', root: 'C', suffix: '7' },
              ],
            },
            {
              id: 'sample-sec-ws-chorus',
              label: 'Chorus',
              items: [
                { kind: 'chord', id: 'sample-c-ws-17', root: 'C', suffix: '7' },
                { kind: 'bar', id: 'sample-c-ws-18' },
                { kind: 'chord', id: 'sample-c-ws-19', root: 'B', suffix: '7' },
                { kind: 'bar', id: 'sample-c-ws-20' },
                { kind: 'chord', id: 'sample-c-ws-21', root: 'Bb', suffix: '7' },
                { kind: 'bar', id: 'sample-c-ws-22' },
                { kind: 'chord', id: 'sample-c-ws-23', root: 'C', suffix: '7' },
                { kind: 'break', id: 'sample-c-ws-24' },
                { kind: 'chord', id: 'sample-c-ws-25', root: 'F', suffix: '7' },
              ],
            },
            {
              id: 'sample-sec-ws-turnaround',
              label: 'Guitar Turnaround',
              items: [
                { kind: 'chord', id: 'sample-c-ws-26', root: 'F', suffix: '7' },
                { kind: 'bar', id: 'sample-c-ws-27' },
                { kind: 'chord', id: 'sample-c-ws-28', root: 'Bb', suffix: '7' },
                { kind: 'bar', id: 'sample-c-ws-29' },
                { kind: 'chord', id: 'sample-c-ws-30', root: 'F', suffix: '7' },
                { kind: 'bar', id: 'sample-c-ws-31' },
                { kind: 'chord', id: 'sample-c-ws-32', root: 'C', suffix: '7' },
              ],
            },
          ],
        },
        {
          id: 'sample-block-ws-audio',
          type: 'audio',
          title: 'Full Band Excerpt (176 BPM)',
          mediaId: DEMO_MEDIA_IDS.wayfaringAudio,
          fileName: 'cadillac-excerpt.m4a',
          mimeType: 'audio/mp4',
          loops: [
            {
              id: 'sample-loop-ws-1',
              label: 'Chorus Hook',
              start: 0.0,
              end: 11.4,
            },
            {
              id: 'sample-loop-ws-2',
              label: 'Guitar Turnaround',
              start: 11.4,
              end: 21.2,
            },
          ],
        },
        {
          id: 'sample-block-ws-pdf',
          type: 'pdf',
          title: 'Band Lead Sheet (PDF)',
          mediaId: DEMO_MEDIA_IDS.wayfaringPdf,
          fileName: 'cadillac-lead-sheet.pdf',
        },
        {
          id: 'sample-block-ws-notes',
          type: 'notes',
          title: 'Band Cues',
          content: `### Count-In & Dynamics
- **Tempo:** Crisp snare pickup at 176 BPM; lock bass and drums tight on the driving backbeat.
- **Chorus Walkdown:** Accent the C7 to B7 to Bb7 drop cleanly under the vocal hook.
- **Guitar Turnaround:** Lead electric guitar takes the blues-rock riff while keys and bass punch beats 1 and 3.
- **Transition:** Hard band stop on beat 4 of C7 before dropping back down for Verse 2.`,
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
D|-------4---------------4---------|---0-4-2-4-0-4-0---0-4-2-4-0-4-0-|
A|---4-------4---4---4-------4---4-|---------------------------------|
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
          titleSnapshot: 'Cadillac',
          note: 'Crisp snare count-in at 176 BPM, lock brass and guitar hits',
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
