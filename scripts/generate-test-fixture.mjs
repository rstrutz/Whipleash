import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import JSZip from 'jszip';

const OUTPUT_PATH = path.resolve(
  process.cwd(),
  'tests/fixtures/rehearsal-fixture.whipleash.zip',
);

const FIXED_DATE = new Date('2026-01-15T12:00:00.000Z');
const FIXED_TS = FIXED_DATE.getTime();

// Deterministic UUIDs for reproducible test fixture bytes
const IDS = {
  folder: '11111111-1111-4111-8111-111111111111',
  song1: '22222222-2222-4222-8222-222222222221',
  song2: '22222222-2222-4222-8222-222222222222',
  setlist: '33333333-3333-4333-8333-333333333331',
  mediaPdf: '44444444-4444-4444-8444-444444444441',
  mediaAudio: '44444444-4444-4444-8444-444444444442',
  mediaCover: '44444444-4444-4444-8444-444444444443',
  mediaScore: '44444444-4444-4444-8444-444444444444',
};

/**
 * Generates a valid, deterministic 2-page PDF 1.4 document with exact xref byte offsets
 * so pdfjs-dist / react-pdf renders crisp <canvas> pages cleanly.
 */
function buildTwoPagePdfBuffer() {
  const page1Stream = [
    'BT',
    '/F1 22 Tf',
    '54 720 Td',
    '(Neon Overdrive - Lead Chart) Tj',
    '/F1 12 Tf',
    '0 -26 Td',
    '(Page 1 of 2  |  Drop D  |  Key Dm  |  124 BPM) Tj',
    '0 -32 Td',
    '([Verse 1]  Dm7  |  BbMaj7  |  Gm7  |  A7sus4 A7) Tj',
    '0 -22 Td',
    '([Chorus]   Dm   |  F       |  C    |  Bb   A7) Tj',
    'ET',
    '0.8 w',
    '54 615 m 558 615 l S',
    '54 595 m 558 595 l S',
    '54 575 m 558 575 l S',
    '54 555 m 558 555 l S',
    '54 535 m 558 535 l S',
  ].join('\n');

  const page2Stream = [
    'BT',
    '/F1 22 Tf',
    '54 720 Td',
    '(Neon Overdrive - Bridge & Solo) Tj',
    '/F1 12 Tf',
    '0 -26 Td',
    '(Page 2 of 2  |  Cue: Half-time breakdown at bar 49) Tj',
    '0 -32 Td',
    '([Bridge]   Gm7  |  Dm7     |  Bb   |  A7) Tj',
    '0 -22 Td',
    '([Outro]    Dm   |  C/E     |  F    |  Dm  (ring out)) Tj',
    'ET',
    '0.8 w',
    '54 615 m 558 615 l S',
    '54 595 m 558 595 l S',
    '54 575 m 558 575 l S',
    '54 555 m 558 555 l S',
    '54 535 m 558 535 l S',
  ].join('\n');

  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `6 0 obj\n<< /Length ${Buffer.byteLength(page1Stream, 'utf8')} >>\nstream\n${page1Stream}\nendstream\nendobj\n`,
    `7 0 obj\n<< /Length ${Buffer.byteLength(page2Stream, 'utf8')} >>\nstream\n${page2Stream}\nendstream\nendobj\n`,
  ];

  const header = '%PDF-1.4\n';
  const chunks = [Buffer.from(header, 'utf8')];
  const offsets = [0];
  let cursor = chunks[0].length;

  for (const obj of objects) {
    offsets.push(cursor);
    const buf = Buffer.from(obj, 'utf8');
    chunks.push(buf);
    cursor += buf.length;
  }

  const xrefStart = cursor;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  chunks.push(Buffer.from(xref + trailer, 'utf8'));

  return Buffer.concat(chunks);
}

/**
 * Generates a short valid 2.4s mono 16-bit PCM WAV clip (clean D-minor arpeggio tone).
 */
function buildSampleWavBuffer() {
  const sampleRate = 22050;
  const durationSec = 2.4;
  const numSamples = Math.floor(sampleRate * durationSec);
  const dataSize = numSamples * 2;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16); // PCM chunk size
  buffer.writeUInt16LE(1, 20); // PCM format
  buffer.writeUInt16LE(1, 22); // Mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28); // Byte rate
  buffer.writeUInt16LE(2, 32); // Block align
  buffer.writeUInt16LE(16, 34); // Bits per sample
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  // D4 -> F4 -> A4 -> D5 quarter-note arpeggio
  const freqs = [293.66, 349.23, 440.0, 587.33];
  const noteSamples = Math.floor(numSamples / freqs.length);

  for (let i = 0; i < numSamples; i += 1) {
    const noteIdx = Math.min(freqs.length - 1, Math.floor(i / noteSamples));
    const localIdx = i - noteIdx * noteSamples;
    const t = i / sampleRate;
    const env = Math.min(1, localIdx / 300) * Math.min(1, (noteSamples - localIdx) / 600);
    const sample = Math.sin(2 * Math.PI * freqs[noteIdx] * t) * 0.28 * Math.max(0, env);
    buffer.writeInt16LE(Math.round(sample * 32767), 44 + i * 2);
  }

  return buffer;
}

/**
 * Generates a deterministic valid 128x128 PNG cover thumbnail (strictly <= 30 KB).
 */
function buildCoverPngBuffer() {
  const width = 128;
  const height = 128;

  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
  }

  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };

  const makeChunk = (type, data) => {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  };

  const rawRows = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + width * 3);
    rawRows[rowStart] = 0; // filter none
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 3;
      const dx = x - 64;
      const dy = y - 64;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist < 34 && dist > 20) {
        // Amber ring motif
        rawRows[px] = 245;
        rawRows[px + 1] = 158;
        rawRows[px + 2] = 11;
      } else {
        // Dark Studio charcoal gradient
        rawRows[px] = 18 + Math.floor((y / height) * 16);
        rawRows[px + 1] = 18 + Math.floor((y / height) * 14);
        rawRows[px + 2] = 24 + Math.floor((x / width) * 16);
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(rawRows, { level: 9 });
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Generates a tiny, valid, deterministic 2-track compressed MusicXML (.mxl) score
 * (Electric Guitar Drop D + Bass Guitar, 4 bars in 4/4 at 124 BPM) with 2 staves per
 * part (standard notation + TAB with <staff-details> tuning and <technical><string><fret>)
 * so alphaTab renders Tab, Tab+Std, and Std cleanly and synthesizes MIDI audio.
 */
async function buildSampleMxlBuffer() {
  const stdNoteXml = (step, octave, alter, duration = 1, type = 'quarter') => {
    const alterTag = alter !== 0 ? `<alter>${alter}</alter>` : '';
    return `
      <note>
        <pitch><step>${step}</step>${alterTag}<octave>${octave}</octave></pitch>
        <duration>${duration}</duration>
        <voice>1</voice>
        <type>${type}</type>
        <staff>1</staff>
      </note>`;
  };

  const tabNoteXml = (step, octave, alter, str, fret, duration = 1, type = 'quarter') => {
    const alterTag = alter !== 0 ? `<alter>${alter}</alter>` : '';
    return `
      <note>
        <pitch><step>${step}</step>${alterTag}<octave>${octave}</octave></pitch>
        <duration>${duration}</duration>
        <voice>2</voice>
        <type>${type}</type>
        <staff>2</staff>
        <notations>
          <technical>
            <string>${str}</string>
            <fret>${fret}</fret>
          </technical>
        </notations>
      </note>`;
  };

  const dualMeasureBody = (notes) => {
    const totalDur = notes.reduce((acc, n) => acc + (n.duration ?? 1), 0);
    const stdPart = notes
      .map((n) => stdNoteXml(n.step, n.octave, n.alter, n.duration, n.type))
      .join('');
    const tabPart = notes
      .map((n) => tabNoteXml(n.step, n.octave, n.alter, n.str, n.fret, n.duration, n.type))
      .join('');
    return `${stdPart}
      <backup><duration>${totalDur}</duration></backup>${tabPart}`;
  };

  const guitarMeasures = [
    // Bar 1: Dm riff (D3, F3, A3, D4)
    `    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <staves>2</staves>
        <key><fifths>-1</fifths><mode>minor</mode></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef number="1"><sign>G</sign><line>2</line><clef-octave-change>-1</clef-octave-change></clef>
        <clef number="2"><sign>TAB</sign><line>5</line></clef>
        <staff-details number="2">
          <staff-lines>6</staff-lines>
          <staff-tuning line="1"><tuning-step>D</tuning-step><tuning-octave>2</tuning-octave></staff-tuning>
          <staff-tuning line="2"><tuning-step>A</tuning-step><tuning-octave>2</tuning-octave></staff-tuning>
          <staff-tuning line="3"><tuning-step>D</tuning-step><tuning-octave>3</tuning-octave></staff-tuning>
          <staff-tuning line="4"><tuning-step>G</tuning-step><tuning-octave>3</tuning-octave></staff-tuning>
          <staff-tuning line="5"><tuning-step>B</tuning-step><tuning-octave>3</tuning-octave></staff-tuning>
          <staff-tuning line="6"><tuning-step>E</tuning-step><tuning-octave>4</tuning-octave></staff-tuning>
        </staff-details>
      </attributes>
      <direction placement="above">
        <direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>124</per-minute></metronome></direction-type>
        <sound tempo="124"/>
      </direction>${dualMeasureBody([
        { step: 'D', octave: 3, alter: 0, str: 4, fret: 0 },
        { step: 'F', octave: 3, alter: 0, str: 4, fret: 3 },
        { step: 'A', octave: 3, alter: 0, str: 3, fret: 2 },
        { step: 'D', octave: 4, alter: 0, str: 2, fret: 3 },
      ])}
    </measure>`,
    // Bar 2: Bbmaj7 arpeggio
    `    <measure number="2">${dualMeasureBody([
      { step: 'B', octave: 2, alter: -1, str: 5, fret: 1 },
      { step: 'F', octave: 3, alter: 0, str: 4, fret: 3 },
      { step: 'A', octave: 3, alter: 0, str: 3, fret: 2 },
      { step: 'D', octave: 4, alter: 0, str: 2, fret: 3 },
    ])}
    </measure>`,
    // Bar 3: Gm7 arpeggio
    `    <measure number="3">${dualMeasureBody([
      { step: 'G', octave: 2, alter: 0, str: 6, fret: 5 },
      { step: 'D', octave: 3, alter: 0, str: 4, fret: 0 },
      { step: 'F', octave: 3, alter: 0, str: 4, fret: 3 },
      { step: 'B', octave: 3, alter: -1, str: 3, fret: 3 },
    ])}
    </measure>`,
    // Bar 4: A7 turnaround
    `    <measure number="4">${dualMeasureBody([
      { step: 'A', octave: 2, alter: 0, str: 5, fret: 0 },
      { step: 'E', octave: 3, alter: 0, str: 4, fret: 2 },
      { step: 'G', octave: 3, alter: 0, str: 3, fret: 0 },
      { step: 'C', octave: 4, alter: 1, str: 2, fret: 2 },
    ])}
    </measure>`,
  ].join('\n');

  const bassMeasures = [
    `    <measure number="1">
      <attributes>
        <divisions>1</divisions>
        <staves>2</staves>
        <key><fifths>-1</fifths><mode>minor</mode></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <clef number="1"><sign>F</sign><line>4</line><clef-octave-change>-1</clef-octave-change></clef>
        <clef number="2"><sign>TAB</sign><line>5</line></clef>
        <staff-details number="2">
          <staff-lines>4</staff-lines>
          <staff-tuning line="1"><tuning-step>D</tuning-step><tuning-octave>1</tuning-octave></staff-tuning>
          <staff-tuning line="2"><tuning-step>A</tuning-step><tuning-octave>1</tuning-octave></staff-tuning>
          <staff-tuning line="3"><tuning-step>D</tuning-step><tuning-octave>2</tuning-octave></staff-tuning>
          <staff-tuning line="4"><tuning-step>G</tuning-step><tuning-octave>2</tuning-octave></staff-tuning>
        </staff-details>
      </attributes>${dualMeasureBody([
        { step: 'D', octave: 2, alter: 0, str: 4, fret: 0, duration: 2, type: 'half' },
        { step: 'D', octave: 2, alter: 0, str: 4, fret: 0, duration: 2, type: 'half' },
      ])}
    </measure>`,
    `    <measure number="2">${dualMeasureBody([
      { step: 'B', octave: 1, alter: -1, str: 3, fret: 1, duration: 2, type: 'half' },
      { step: 'B', octave: 1, alter: -1, str: 3, fret: 1, duration: 2, type: 'half' },
    ])}
    </measure>`,
    `    <measure number="3">${dualMeasureBody([
      { step: 'G', octave: 1, alter: 0, str: 4, fret: 5, duration: 2, type: 'half' },
      { step: 'G', octave: 1, alter: 0, str: 4, fret: 5, duration: 2, type: 'half' },
    ])}
    </measure>`,
    `    <measure number="4">${dualMeasureBody([
      { step: 'A', octave: 1, alter: 0, str: 3, fret: 0, duration: 2, type: 'half' },
      { step: 'A', octave: 1, alter: 0, str: 3, fret: 0, duration: 2, type: 'half' },
    ])}
    </measure>`,
  ].join('\n');

  const scoreXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="4.0">
  <work><work-title>Neon Overdrive</work-title></work>
  <identification>
    <creator type="composer">The Static Collective</creator>
  </identification>
  <part-list>
    <score-part id="P1">
      <part-name>Electric Guitar (Drop D)</part-name>
      <midi-instrument id="P1-I1">
        <midi-channel>1</midi-channel>
        <midi-program>30</midi-program>
      </midi-instrument>
    </score-part>
    <score-part id="P2">
      <part-name>Bass Guitar</part-name>
      <midi-instrument id="P2-I1">
        <midi-channel>2</midi-channel>
        <midi-program>34</midi-program>
      </midi-instrument>
    </score-part>
  </part-list>
  <part id="P1">
${guitarMeasures}
  </part>
  <part id="P2">
${bassMeasures}
  </part>
</score-partwise>
`;

  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container>
  <rootfiles>
    <rootfile full-path="score.xml" media-type="application/vnd.recordare.musicxml+xml"/>
  </rootfiles>
</container>
`;

  const mxlZip = new JSZip();
  mxlZip.file('META-INF/container.xml', containerXml, {
    compression: 'DEFLATE',
    date: FIXED_DATE,
  });
  mxlZip.file('score.xml', scoreXml, {
    compression: 'DEFLATE',
    date: FIXED_DATE,
  });

  return mxlZip.generateAsync({ type: 'nodebuffer' });
}

async function main() {
  const pdfBuf = buildTwoPagePdfBuffer();
  const wavBuf = buildSampleWavBuffer();
  const coverBuf = buildCoverPngBuffer();
  const mxlBuf = await buildSampleMxlBuffer();

  if (coverBuf.byteLength > 30 * 1024) {
    throw new Error(`Cover PNG exceeded 30 KB limit (${coverBuf.byteLength} bytes)`);
  }

  const folder = {
    id: IDS.folder,
    name: 'Rehearsal Pack',
    sortOrder: 0,
    icon: 'guitar',
    updatedAt: FIXED_TS,
    deletedAt: null,
  };

  const song1 = {
    id: IDS.song1,
    folderId: IDS.folder,
    title: 'Neon Overdrive',
    metadata: {
      artist: 'The Static Collective',
      tuning: 'Drop D',
      key: 'Dm',
      bpm: 124,
      capo: 0,
      timeSignature: '4/4',
      instrument: 'Electric Guitar',
      status: 'ready',
      duration: '3:45',
      startingNote: 'D3 (low drop D)',
    },
    tags: ['live', 'rock', 'opener'],
    coverMediaId: IDS.mediaCover,
    blocks: [
      {
        id: 'b-score-mxl',
        title: 'Main Riff & Bass Score',
        type: 'score',
        mediaId: IDS.mediaScore,
        fileName: 'neon-overdrive-score.mxl',
        defaultTrackIndex: 0,
      },
      {
        id: 'b-pdf-chart',
        title: 'Lead Sheet (2 Pages)',
        type: 'pdf',
        mediaId: IDS.mediaPdf,
        fileName: 'neon-overdrive-chart.pdf',
      },
      {
        id: 'b-audio-track',
        title: 'Practice Backing Loop',
        type: 'audio',
        mediaId: IDS.mediaAudio,
        fileName: 'neon-overdrive-loop.wav',
        mimeType: 'audio/wav',
        loops: [{ id: 'loop-1', label: 'Main Riff', start: 0.2, end: 1.8 }],
      },
      {
        id: 'b-lyrics',
        title: 'Lyrics & Cues',
        type: 'lyrics',
        content:
          '### Verse 1\n[Dm7]Streetlights [Bbmaj7]humming in the **pouring** *rain*\n[Gm7]Amp tubes [A7]glowing through the windowpane\n\n### Chorus\n[Dm]Hold the **D minor** and [Bb]let the [A7]delay trail ring.',
      },
      {
        id: 'b-chords',
        title: 'Chord Progression',
        type: 'chords',
        sections: [
          {
            id: 'sec-verse',
            label: 'Verse',
            repeat: 2,
            items: [
              { kind: 'chord', id: 'c1', root: 'D', suffix: 'm7' },
              { kind: 'bar', id: 'c2' },
              { kind: 'chord', id: 'c3', root: 'Bb', suffix: 'maj7' },
              { kind: 'bar', id: 'c4' },
              { kind: 'chord', id: 'c5', root: 'G', suffix: 'm7' },
              { kind: 'bar', id: 'c6' },
              { kind: 'chord', id: 'c7', root: 'A', suffix: '7' },
            ],
          },
        ],
      },
      {
        id: 'b-tab',
        title: 'Main Riff (Drop D)',
        type: 'tab',
        content: [
          'e|---------------------------------|',
          'B|---------------------------------|',
          'G|-------7-5-----------------------|',
          'D|--0-0------7-5-3--0-0--3-5-3-0---|',
          'A|--0-0-------------0-0------------|',
          'D|--0-0-------------0-0------------|',
        ].join('\n'),
      },
      {
        id: 'b-notes',
        title: 'Gear & Stage Notes',
        type: 'notes',
        content: 'Bridge pickup, light overdrive + 360ms dotted-eighth delay. Kick boost on bar 49.',
      },
    ],
    updatedAt: FIXED_TS,
    deletedAt: null,
  };

  const song2 = {
    id: IDS.song2,
    folderId: IDS.folder,
    title: 'Glass Horizon',
    metadata: {
      artist: 'The Static Collective',
      tuning: 'E Std',
      key: 'Em',
      bpm: 96,
      capo: 2,
      timeSignature: '6/8',
      instrument: 'Acoustic Guitar',
      status: 'learning',
      duration: '4:10',
    },
    tags: ['acoustic', 'ballad'],
    blocks: [
      {
        id: 'b2-lyrics',
        title: 'Lyrics',
        type: 'lyrics',
        content: '### Intro\nQuiet fingerpicking before the vocal enters on bar 5.',
      },
      {
        id: 'b2-notes',
        title: 'Tuning Swap Note',
        type: 'notes',
        content: 'Switch from Drop D electric to E Standard acoustic with capo on 2nd fret.',
      },
    ],
    updatedAt: FIXED_TS,
    deletedAt: null,
  };

  const setlist = {
    id: IDS.setlist,
    name: 'Friday Rehearsal Set',
    items: [
      { type: 'divider', id: 'sl-div-1', label: 'Set 1 — Electric' },
      {
        type: 'song',
        id: 'sl-item-1',
        songId: IDS.song1,
        titleSnapshot: song1.title,
        note: 'Count in 4 clicks',
      },
      { type: 'divider', id: 'sl-div-2', label: 'Acoustic Encore (Swap to E Std)' },
      {
        type: 'song',
        id: 'sl-item-2',
        songId: IDS.song2,
        titleSnapshot: song2.title,
        note: 'Capo 2 acoustic',
      },
    ],
    updatedAt: FIXED_TS,
    deletedAt: null,
  };

  const mediaMetas = [
    {
      mediaId: IDS.mediaPdf,
      name: 'neon-overdrive-chart.pdf',
      mimeType: 'application/pdf',
      size: pdfBuf.byteLength,
    },
    {
      mediaId: IDS.mediaAudio,
      name: 'neon-overdrive-loop.wav',
      mimeType: 'audio/wav',
      size: wavBuf.byteLength,
    },
    {
      mediaId: IDS.mediaCover,
      name: 'neon-overdrive-cover.png',
      mimeType: 'image/png',
      size: coverBuf.byteLength,
    },
    {
      mediaId: IDS.mediaScore,
      name: 'neon-overdrive-score.mxl',
      mimeType: 'application/vnd.recordare.musicxml',
      size: mxlBuf.byteLength,
    },
  ];

  const manifest = {
    format: 'whipleash-share',
    schemaVersion: 2,
    kind: 'folder',
    exportedAt: FIXED_TS,
    appVersion: '2.0.0',
    title: 'Rehearsal Pack',
    skippedAudio: false,
    omittedBinnedSongs: 0,
    counts: {
      folders: 1,
      songs: 2,
      setlists: 1,
      mediaFiles: mediaMetas.length,
    },
  };

  const zip = new JSZip();
  const jsonOpts = { compression: 'DEFLATE', date: FIXED_DATE };
  const binOpts = { compression: 'STORE', date: FIXED_DATE };

  zip.file('manifest.json', JSON.stringify(manifest, null, 2), jsonOpts);
  zip.file(
    'meta/folders.json',
    JSON.stringify({ schemaVersion: 2, updatedAt: FIXED_TS, folders: [folder] }, null, 2),
    jsonOpts,
  );
  zip.file(
    'meta/setlists.json',
    JSON.stringify({ schemaVersion: 2, updatedAt: FIXED_TS, setlists: [setlist] }, null, 2),
    jsonOpts,
  );
  zip.file(
    'meta/mediaMeta.json',
    JSON.stringify({ schemaVersion: 2, mediaMeta: mediaMetas }, null, 2),
    jsonOpts,
  );
  zip.file(
    `songs/${song1.id}.json`,
    JSON.stringify({ schemaVersion: 2, song: song1 }, null, 2),
    jsonOpts,
  );
  zip.file(
    `songs/${song2.id}.json`,
    JSON.stringify({ schemaVersion: 2, song: song2 }, null, 2),
    jsonOpts,
  );

  zip.file(`media/${IDS.mediaPdf}.pdf`, pdfBuf, binOpts);
  zip.file(`media/${IDS.mediaAudio}.wav`, wavBuf, binOpts);
  zip.file(`media/${IDS.mediaCover}.png`, coverBuf, binOpts);
  zip.file(`media/${IDS.mediaScore}.mxl`, mxlBuf, binOpts);

  const outBuf = await zip.generateAsync({ type: 'nodebuffer' });
  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, outBuf);

  console.log(
    `Generated ${path.relative(process.cwd(), OUTPUT_PATH)} (${outBuf.byteLength} bytes; pdf=${pdfBuf.byteLength}B, wav=${wavBuf.byteLength}B, cover=${coverBuf.byteLength}B, mxl=${mxlBuf.byteLength}B)`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
