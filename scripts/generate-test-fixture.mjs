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

async function main() {
  const pdfBuf = buildTwoPagePdfBuffer();
  const wavBuf = buildSampleWavBuffer();
  const coverBuf = buildCoverPngBuffer();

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
          '### Verse 1\nStreetlights humming in the pouring rain\nAmp tubes glowing through the windowpane\n\n### Chorus\n**Hold the D minor** and let the delay trail ring.',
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

  const outBuf = await zip.generateAsync({ type: 'nodebuffer' });
  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, outBuf);

  console.log(
    `Generated ${path.relative(process.cwd(), OUTPUT_PATH)} (${outBuf.byteLength} bytes; pdf=${pdfBuf.byteLength}B, wav=${wavBuf.byteLength}B, cover=${coverBuf.byteLength}B)`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
