import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import zlib from 'node:zlib';
import JSZip from 'jszip';

const ROOT_DIR = process.cwd();
const OUT_DIR = path.join(ROOT_DIR, 'public', 'demo-assets');
const MAX_TOTAL_BYTES = 250 * 1024; // 250 KB hard budget
const MAX_COVER_BYTES = 15 * 1024; // <= 15 KB matte thumbnail target (strictly <= 30 KB Safari cap)
const MAX_SAMPLE_RIFF_BYTES = 80 * 1024; // <= 80 KB solo guitar sample riff cap
const FIXED_DATE = new Date('2026-01-15T12:00:00.000Z');
const FETCH_AUDIO = process.argv.includes('--fetch-audio');

const LEGACY_DEMO_FILES = [
  'midnight-static-loop.m4a',
  'midnight-static-chart.pdf',
  'midnight-static-cover.png',
  'amber-horizon-score.mxl',
  'amber-horizon-cover.png',
  'wayfaring-stranger-loop.m4a',
  'wayfaring-stranger-lead-sheet.pdf',
  'wayfaring-stranger-cover.png',
];

function resolveFfmpegPath() {
  const candidates = [
    process.env.FFMPEG_PATH,
    'ffmpeg',
    'C:\\Program Files\\ShareX\\ffmpeg.exe',
    'C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe',
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ['-version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Try next candidate
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 1. Real Studio Public-Domain Audio Excerpts (Wikimedia Commons, PD-USGov-Military-Air Force)
//    Source MP3s are downloaded strictly to os.tmpdir(), verified by SHA-256,
//    trimmed & encoded to compact AAC-LC .m4a, and deleted immediately in finally.
//    Never commit raw multi-MB Wikimedia source files into Git or public/.
// ---------------------------------------------------------------------------

const WIKIMEDIA_AUDIO_EXCERPTS = [
  {
    outName: 'cadillac-excerpt.m4a',
    sourceUrl:
      'https://upload.wikimedia.org/wikipedia/commons/4/4b/Cadillac_-_Max_Impact_-_United_States_Air_Force_Band.mp3',
    expectedSha256: '2c3fe74d6df084ca7d499374acd99c5ce3564fce0c29cab3e2977c0bc6123bde',
    startSec: '35.38',
    durationSec: '21.22',
    audioFilter: 'loudnorm=I=-14:TP=-1.5:LRA=11,afade=t=in:st=0:d=0.02,afade=t=out:st=21.02:d=0.20',
    bitrate: '60k',
    channels: '2',
    metaTitle: 'Cadillac (Chorus & Guitar Turnaround)',
    metaArtist: 'Max Impact (United States Air Force Band)',
  },
  {
    outName: 'sample-guitar-riff.m4a',
    sourceUrl:
      'https://upload.wikimedia.org/wikipedia/commons/9/9b/Desert_Storm_Blues_-_Systems_Go_-_United_States_Air_Force_Band_of_Flight.mp3',
    expectedSha256: '305fb52f9dccbcd8187e6de4a3834fed07839a964934eb87ded6d9d960a6eb31',
    startSec: '0.55',
    durationSec: '9.45',
    audioFilter: 'loudnorm=I=-14:TP=-1.5:LRA=11,afade=t=in:st=0:d=0.02,afade=t=out:st=9.30:d=0.15',
    bitrate: '56k',
    channels: '1',
    metaTitle: 'Desert Storm Blues (Guitar Riff Excerpt)',
    metaArtist: 'Systems Go (United States Air Force Band of Flight)',
  },
];

async function ensureWikimediaAudioExcerpt(spec) {
  const outPath = path.join(OUT_DIR, spec.outName);
  if (fs.existsSync(outPath) && !FETCH_AUDIO) {
    console.log(
      `[generate:demo-assets] Keeping existing public/demo-assets/${spec.outName} (pass --fetch-audio to re-encode from Wikimedia Commons)`,
    );
    return;
  }

  const ffmpeg = resolveFfmpegPath();
  if (!ffmpeg) {
    throw new Error(
      `ffmpeg is required to encode public/demo-assets/${spec.outName}. Install ffmpeg or set FFMPEG_PATH.`,
    );
  }

  const tmpMp3 = path.join(os.tmpdir(), `whipleash-src-${spec.outName}-${process.pid}.mp3`);
  try {
    console.log(`[generate:demo-assets] Fetching ${spec.sourceUrl}`);
    const res = await fetch(spec.sourceUrl, {
      headers: { 'User-Agent': 'WhipleashDemoAssetGenerator/2.4.1 (https://whipleash.app)' },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} fetching ${spec.sourceUrl}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    const actualSha256 = crypto.createHash('sha256').update(buf).digest('hex');
    if (actualSha256 !== spec.expectedSha256) {
      throw new Error(
        `SHA-256 mismatch for ${spec.outName}: expected ${spec.expectedSha256}, got ${actualSha256}`,
      );
    }
    fs.writeFileSync(tmpMp3, buf);

    execFileSync(
      ffmpeg,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-ss',
        spec.startSec,
        '-t',
        spec.durationSec,
        '-i',
        tmpMp3,
        '-vn',
        '-af',
        spec.audioFilter,
        '-c:a',
        'aac',
        '-b:a',
        spec.bitrate,
        '-ar',
        '44100',
        '-ac',
        spec.channels,
        '-movflags',
        '+faststart',
        '-fflags',
        '+bitexact',
        '-metadata',
        `title=${spec.metaTitle}`,
        '-metadata',
        `artist=${spec.metaArtist}`,
        outPath,
      ],
      { stdio: 'inherit' },
    );
  } finally {
    if (fs.existsSync(tmpMp3)) {
      fs.unlinkSync(tmpMp3);
    }
  }
}

// ---------------------------------------------------------------------------
// 2. Clean 1-Page Vector PDF 1.4 Band Lead Sheet (Cadillac)
// ---------------------------------------------------------------------------

function buildCadillacPdfBuffer() {
  const pageStream = [
    // Title block & top divider rule
    '0.12 0.12 0.15 RG',
    '1.2 w',
    '54 714 m 558 714 l S',
    '0.5 w',
    '54 688 m 558 688 l S',
    'BT',
    '/F2 20 Tf',
    '54 726 Td',
    '(Cadillac) Tj',
    '/F1 11 Tf',
    '320 2 Td',
    '(Max Impact \\(USAF Band\\)) Tj',
    'ET',
    'BT',
    '/F1 10 Tf',
    '54 697 Td',
    '(Tuning: E Std   |   Key: F   |   Tempo: 176 BPM   |   Time: 4/4   |   Start: C4 vocal) Tj',
    'ET',

    // Form & Dynamics bar
    'BT',
    '/F2 11 Tf',
    '54 662 Td',
    '(FORM:  Intro \\(8\\)  ->  Verse 1  ->  Chorus  ->  Guitar Turnaround  ->  Verse 2  ->  Chorus) Tj',
    'ET',

    // Section 1: Verse 1
    'BT',
    '/F2 12 Tf',
    '54 630 Td',
    '(VERSE 1 \\(Tight rhythm section, keys & clean guitar stabs\\)) Tj',
    '/F3 11 Tf',
    '0 -22 Td',
    '(| F7          | F7          | Bb7         | F7          |) Tj',
    '0 -18 Td',
    '(| Eb7         | Bb7         | C7          | C7          |) Tj',
    '/F1 10 Tf',
    '0 -22 Td',
    '(Well I lost my baby in a Cadillac, now I am searching everywhere trying hard to get my girl back.) Tj',
    '0 -15 Td',
    '(I do not remember if I left her or lost her, she meant the whole world, even held my identity.) Tj',
    'ET',

    // Section 2: Chorus (Matches Audio Excerpt 0:00 - 0:11.4)
    '0.75 0.75 0.78 RG',
    '0.5 w',
    '54 532 m 558 532 l S',
    'BT',
    '/F2 12 Tf',
    '54 508 Td',
    '(CHORUS \\(Full band & brass hits, chromatic walkdown\\)) Tj',
    '/F3 11 Tf',
    '0 -22 Td',
    '(| C7          | B7          | Bb7         | C7          |) Tj',
    '0 -18 Td',
    '(| Bb7         | C7          | F7          | F7 \\(hits\\)   |) Tj',
    '/F1 10 Tf',
    '0 -22 Td',
    '(S.O.S., wish I could take it back,) Tj',
    '0 -15 Td',
    '(That dark cold night in a Cadillac.) Tj',
    'ET',

    // Section 3: Guitar Turnaround (Matches Audio Excerpt 0:11.4 - 0:21.2)
    '0.75 0.75 0.78 RG',
    '0.5 w',
    '54 410 m 558 410 l S',
    'BT',
    '/F2 12 Tf',
    '54 386 Td',
    '(GUITAR TURNAROUND \\(Lead guitar riff over driving band hits\\)) Tj',
    '/F3 11 Tf',
    '0 -22 Td',
    '(| F7          | Bb7         | F7          | C7 \\(pickup\\) |) Tj',
    'ET',

    // Band Cue Box
    '0.12 0.12 0.15 RG',
    '0.75 w',
    '54 252 504 86 re S',
    'BT',
    '/F2 11 Tf',
    '68 320 Td',
    '(BAND CUES) Tj',
    '/F1 10 Tf',
    '0 -18 Td',
    '(- Count-in: Crisp snare pickup at 176 BPM; lock bass and drums on the driving backbeat.) Tj',
    '0 -16 Td',
    '(- Chorus walkdown: Accent the C7 to B7 to Bb7 drop cleanly under the vocal hook.) Tj',
    '0 -16 Td',
    '(- Turnaround: Electric guitar takes the lead riff while keys and bass punch beats 1 and 3.) Tj',
    '0 -16 Td',
    '(- Transition: Hard band stop on beat 4 of C7 before dropping back down for Verse 2.) Tj',
    'ET',

    // Clean 5-line blank staff at bottom for pencil rehearsal notes
    '0.55 0.55 0.60 RG',
    '0.6 w',
    '54 196 m 558 196 l S',
    '54 186 m 558 186 l S',
    '54 176 m 558 176 l S',
    '54 166 m 558 166 l S',
    '54 156 m 558 156 l S',
    '54 196 m 54 156 l S',
    '222 196 m 222 156 l S',
    '390 196 m 390 156 l S',
    '558 196 m 558 156 l S',

    // Footer
    'BT',
    '/F1 9 Tf',
    '54 72 Td',
    '(Cadillac  |  Band Lead Sheet  |  Page 1 of 1) Tj',
    'ET',
  ].join('\n');

  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R /F2 5 0 R /F3 6 0 R >> >> /Contents 7 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
    '6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>\nendobj\n',
    `7 0 obj\n<< /Length ${Buffer.byteLength(pageStream, 'utf8')} >>\nstream\n${pageStream}\nendstream\nendobj\n`,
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

// ---------------------------------------------------------------------------
// 3. Note-Accurate 8-Bar Drop D Compressed MusicXML (.mxl)
//    J.S. Bach — Cello Suite No. 1, Prelude (BWV 1007) in D Major (Drop D)
// ---------------------------------------------------------------------------

async function buildBachCelloSuiteMxlBuffer() {
  const beamXml = (posInBeat) => {
    const state = posInBeat === 0 ? 'begin' : posInBeat === 3 ? 'end' : 'continue';
    return `<beam number="1">${state}</beam><beam number="2">${state}</beam>`;
  };

  const stdNote = (n, idx) => {
    const alterTag = n.alter !== 0 ? `<alter>${n.alter}</alter>` : '';
    const accTag = n.accidental ? `<accidental>${n.accidental}</accidental>` : '';
    return `
      <note>
        <pitch><step>${n.step}</step>${alterTag}<octave>${n.octave}</octave></pitch>
        <duration>1</duration>
        <voice>1</voice>
        <type>16th</type>
        ${accTag}
        <staff>1</staff>
        ${beamXml(idx % 4)}
      </note>`;
  };

  const tabNote = (n, idx) => {
    const alterTag = n.alter !== 0 ? `<alter>${n.alter}</alter>` : '';
    return `
      <note>
        <pitch><step>${n.step}</step>${alterTag}<octave>${n.octave}</octave></pitch>
        <duration>1</duration>
        <voice>2</voice>
        <type>16th</type>
        <staff>2</staff>
        ${beamXml(idx % 4)}
        <notations>
          <technical>
            <string>${n.str}</string>
            <fret>${n.fret}</fret>
          </technical>
        </notations>
      </note>`;
  };

  const makeMeasure = (number, notes, attrsXml = '', directionXml = '') => {
    const stdXml = notes.map((n, idx) => stdNote(n, idx)).join('');
    const tabXml = notes.map((n, idx) => tabNote(n, idx)).join('');
    return `
    <measure number="${number}">
      ${attrsXml}
      ${directionXml}
      ${stdXml}
      <backup><duration>16</duration></backup>
      ${tabXml}
    </measure>`;
  };

  const guitarAttrs = `
      <attributes>
        <divisions>4</divisions>
        <key><fifths>2</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <staves>2</staves>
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
      </attributes>`;

  const tempoDir = `
      <direction placement="above">
        <direction-type>
          <metronome><beat-unit>quarter</beat-unit><per-minute>88</per-minute></metronome>
        </direction-type>
        <sound tempo="88"/>
      </direction>`;

  const N = (step, octave, alter, str, fret, accidental = '') => ({
    step,
    octave,
    alter,
    str,
    fret,
    accidental,
  });

  // Note-accurate 8-bar Drop D arrangement of BWV 1007 Prelude in D major
  const bar1Half = [
    N('D', 2, 0, 6, 0),
    N('A', 2, 0, 5, 0),
    N('F', 3, 1, 4, 4),
    N('E', 3, 0, 4, 2),
    N('F', 3, 1, 4, 4),
    N('A', 2, 0, 5, 0),
    N('F', 3, 1, 4, 4),
    N('A', 2, 0, 5, 0),
  ];

  const bar2Half = [
    N('D', 2, 0, 6, 0),
    N('B', 2, 0, 5, 2),
    N('G', 3, 0, 3, 0),
    N('F', 3, 1, 4, 4),
    N('G', 3, 0, 3, 0),
    N('B', 2, 0, 5, 2),
    N('G', 3, 0, 3, 0),
    N('B', 2, 0, 5, 2),
  ];

  const bar3Half = [
    N('D', 2, 0, 6, 0),
    N('C', 3, 1, 5, 4),
    N('G', 3, 0, 3, 0),
    N('F', 3, 1, 4, 4),
    N('G', 3, 0, 3, 0),
    N('C', 3, 1, 5, 4),
    N('G', 3, 0, 3, 0),
    N('C', 3, 1, 5, 4),
  ];

  const bar4Half = [
    N('D', 2, 0, 6, 0),
    N('D', 3, 0, 4, 0),
    N('F', 3, 1, 4, 4),
    N('E', 3, 0, 4, 2),
    N('F', 3, 1, 4, 4),
    N('D', 3, 0, 4, 0),
    N('F', 3, 1, 4, 4),
    N('D', 3, 0, 4, 0),
  ];

  const bar5 = [
    N('D', 2, 0, 6, 0),
    N('B', 2, 0, 5, 2),
    N('F', 3, 1, 4, 4),
    N('E', 3, 0, 4, 2),
    N('F', 3, 1, 4, 4),
    N('D', 3, 0, 4, 0),
    N('C', 3, 1, 5, 4),
    N('D', 3, 0, 4, 0),
    N('B', 2, 0, 5, 2),
    N('D', 3, 0, 4, 0),
    N('C', 3, 1, 5, 4),
    N('D', 3, 0, 4, 0),
    N('F', 2, 1, 6, 4),
    N('A', 2, 0, 5, 0),
    N('G', 2, 0, 6, 5),
    N('F', 2, 1, 6, 4),
  ];

  const bar6 = [
    N('G', 2, 1, 6, 6, 'sharp'),
    N('D', 3, 0, 4, 0),
    N('E', 3, 0, 4, 2),
    N('C', 3, 1, 5, 4),
    N('D', 3, 0, 4, 0),
    N('B', 2, 0, 5, 2),
    N('C', 3, 1, 5, 4),
    N('D', 3, 0, 4, 0),
    N('E', 2, 0, 6, 2),
    N('D', 3, 0, 4, 0),
    N('C', 3, 1, 5, 4),
    N('D', 3, 0, 4, 0),
    N('B', 2, 0, 5, 2),
    N('D', 3, 0, 4, 0),
    N('C', 3, 1, 5, 4),
    N('D', 3, 0, 4, 0),
  ];

  const bar7 = [
    N('A', 2, 0, 5, 0),
    N('E', 3, 0, 4, 2),
    N('A', 3, 0, 3, 2),
    N('G', 3, 1, 3, 1, 'sharp'),
    N('A', 3, 0, 3, 2),
    N('E', 3, 0, 4, 2),
    N('D', 3, 0, 4, 0),
    N('E', 3, 0, 4, 2),
    N('C', 3, 1, 5, 4),
    N('E', 3, 0, 4, 2),
    N('D', 3, 0, 4, 0),
    N('E', 3, 0, 4, 2),
    N('A', 2, 0, 5, 0),
    N('C', 3, 1, 5, 4),
    N('B', 2, 0, 5, 2),
    N('A', 2, 0, 5, 0),
  ];

  const bar8Half = [
    N('F', 2, 1, 6, 4),
    N('A', 2, 0, 5, 0),
    N('D', 3, 0, 4, 0),
    N('C', 3, 1, 5, 4),
    N('D', 3, 0, 4, 0),
    N('A', 2, 0, 5, 0),
    N('D', 3, 0, 4, 0),
    N('A', 2, 0, 5, 0),
  ];

  const bars = [
    [...bar1Half, ...bar1Half],
    [...bar2Half, ...bar2Half],
    [...bar3Half, ...bar3Half],
    [...bar4Half, ...bar4Half],
    bar5,
    bar6,
    bar7,
    [...bar8Half, ...bar8Half],
  ];

  const guitarMeasures = bars
    .map((bar, idx) =>
      makeMeasure(idx + 1, bar, idx === 0 ? guitarAttrs : '', idx === 0 ? tempoDir : ''),
    )
    .join('\n');

  const scoreXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="3.1">
  <work><work-title>Cello Suite No. 1 (Prelude, BWV 1007)</work-title></work>
  <identification>
    <creator type="composer">J.S. Bach</creator>
  </identification>
  <part-list>
    <score-part id="P1">
      <part-name>Solo Guitar (Drop D)</part-name>
      <midi-instrument id="P1-I1">
        <midi-channel>1</midi-channel>
        <midi-program>25</midi-program>
      </midi-instrument>
    </score-part>
  </part-list>
  <part id="P1">
${guitarMeasures}
  </part>
</score-partwise>`;

  const containerXml = `<?xml version="1.0" encoding="UTF-8"?>
<container>
  <rootfiles>
    <rootfile full-path="score.xml" media-type="application/vnd.recordare.musicxml+xml"/>
  </rootfiles>
</container>`;

  const zip = new JSZip();
  zip.file('META-INF/container.xml', containerXml, { date: FIXED_DATE });
  zip.file('score.xml', scoreXml, { date: FIXED_DATE });

  return zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 9 },
  });
}

// ---------------------------------------------------------------------------
// 4. Matte Studio Cover Thumbnails (256x256 PNG, <= 15 KB each, zero gradients)
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function buildCoverPng(width, height, pixelFn) {
  const rawRows = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (1 + width * 3);
    rawRows[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = pixelFn(x, y, width, height);
      const px = rowStart + 1 + x * 3;
      rawRows[px] = Math.max(0, Math.min(255, Math.round(r)));
      rawRows[px + 1] = Math.max(0, Math.min(255, Math.round(g)));
      rawRows[px + 2] = Math.max(0, Math.min(255, Math.round(b)));
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(rawRows, { level: 9 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Matte Studio Rack cover for Cadillac:
 * Flat charcoal surface, hairline frame, 4-bar chord grid lines, chromatic C7 -> B7 -> Bb7 -> F7 amber markers.
 */
function buildCadillacCover() {
  return buildCoverPng(256, 256, (x, y) => {
    // Matte charcoal base (#16161B)
    let r = 22;
    let g = 22;
    let b = 27;

    // Subtle inset panel (#1E1E25)
    if (x >= 20 && x < 236 && y >= 20 && y < 236) {
      r = 30;
      g = 30;
      b = 37;
    }

    // 1px hairline border around panel (#3C3C49)
    if (
      (x === 20 || x === 235) &&
      y >= 20 &&
      y < 236
    ) {
      return [60, 60, 73];
    }
    if (
      (y === 20 || y === 235) &&
      x >= 20 &&
      x < 236
    ) {
      return [60, 60, 73];
    }

    // 5 crisp horizontal staff lines across middle
    if (x >= 44 && x < 212) {
      for (const sy of [92, 110, 128, 146, 164]) {
        if (Math.abs(y - sy) <= 0.6) {
          return [82, 82, 95];
        }
      }
      // Vertical measure barlines
      if (y >= 92 && y <= 164 && (x === 44 || x === 100 || x === 156 || x === 211)) {
        return [82, 82, 95];
      }
    }

    // Clean matte amber beat/chord indicator dots (Em -> Am -> C/B7 -> Em)
    const markers = [
      [72, 146, 8],
      [128, 128, 8],
      [184, 110, 8],
    ];
    for (const [mx, my, rad] of markers) {
      const dx = x - mx;
      const dy = y - my;
      if (dx * dx + dy * dy <= rad * rad) {
        return [180, 83, 9];
      }
    }

    // Matte top index bar
    if (x >= 44 && x < 96 && y >= 48 && y < 56) {
      return [244, 244, 245];
    }
    if (x >= 44 && x < 140 && y >= 64 && y < 68) {
      return [113, 113, 122];
    }

    return [r, g, b];
  });
}

/**
 * Matte Printed Music Stand cover for Cello Suite No. 1 (Prelude):
 * Flat warm-slate card, 6-string fretboard lines, crisp Drop D arpeggio positions.
 */
function buildBachCover() {
  return buildCoverPng(256, 256, (x, y) => {
    // Matte warm charcoal base (#19191E)
    let r = 25;
    let g = 25;
    let b = 30;

    // Inner matte panel (#22222A)
    if (x >= 20 && x < 236 && y >= 20 && y < 236) {
      r = 34;
      g = 34;
      b = 42;
    }

    // 1px hairline border (#3C3C49)
    if (
      ((x === 20 || x === 235) && y >= 20 && y < 236) ||
      ((y === 20 || y === 235) && x >= 20 && x < 236)
    ) {
      return [60, 60, 73];
    }

    // 6 horizontal guitar strings (Drop D thickest bottom string accented subtly)
    if (x >= 44 && x < 212) {
      const stringYs = [74, 96, 118, 140, 162, 184];
      for (let s = 0; s < stringYs.length; s += 1) {
        const sy = stringYs[s];
        const halfThick = s === 5 ? 1.5 : 0.6;
        if (Math.abs(y - sy) <= halfThick) {
          return s === 5 ? [180, 83, 9] : [88, 88, 102];
        }
      }
      // Vertical fret bars
      if (y >= 74 && y <= 184 && (x === 44 || x === 86 || x === 128 || x === 170 || x === 211)) {
        return [68, 68, 82];
      }
    }

    // Clean BWV 1007 bar 1 note-head markers (6:0 -> 5:0 -> 4:4 -> 4:2)
    const nodes = [
      [65, 184, 7, [180, 83, 9]],
      [107, 162, 7, [228, 228, 231]],
      [149, 140, 7, [228, 228, 231]],
      [191, 140, 7, [161, 161, 170]],
    ];
    for (const [nx, ny, rad, col] of nodes) {
      const dx = x - nx;
      const dy = y - ny;
      if (dx * dx + dy * dy <= rad * rad) {
        return col;
      }
    }

    return [r, g, b];
  });
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  // Remove obsolete legacy synthetic demo files if present
  for (const legacyName of LEGACY_DEMO_FILES) {
    const legacyPath = path.join(OUT_DIR, legacyName);
    if (fs.existsSync(legacyPath)) {
      fs.unlinkSync(legacyPath);
    }
  }

  for (const spec of WIKIMEDIA_AUDIO_EXCERPTS) {
    await ensureWikimediaAudioExcerpt(spec);
  }

  const pdfPath = path.join(OUT_DIR, 'cadillac-lead-sheet.pdf');
  const cadillacCoverPath = path.join(OUT_DIR, 'cadillac-cover.png');
  const mxlPath = path.join(OUT_DIR, 'cello-suite-prelude.mxl');
  const bachCoverPath = path.join(OUT_DIR, 'cello-suite-prelude-cover.png');

  fs.writeFileSync(pdfPath, buildCadillacPdfBuffer());
  fs.writeFileSync(cadillacCoverPath, buildCadillacCover());
  fs.writeFileSync(mxlPath, await buildBachCelloSuiteMxlBuffer());
  fs.writeFileSync(bachCoverPath, buildBachCover());

  const files = fs.readdirSync(OUT_DIR).sort();
  let totalBytes = 0;

  for (const name of files) {
    const stat = fs.statSync(path.join(OUT_DIR, name));
    totalBytes += stat.size;
    console.log(
      `[generate:demo-assets] public/demo-assets/${name}: ${stat.size} bytes (${(stat.size / 1024).toFixed(1)} KB)`,
    );
    if (name.endsWith('-cover.png') && stat.size > MAX_COVER_BYTES) {
      throw new Error(`Cover ${name} exceeds 15 KB matte thumbnail budget (${stat.size} bytes)`);
    }
    if (name === 'sample-guitar-riff.m4a' && stat.size > MAX_SAMPLE_RIFF_BYTES) {
      throw new Error(`Sample riff ${name} exceeds 80 KB budget (${stat.size} bytes)`);
    }
  }

  console.log(
    `[generate:demo-assets] Total size: ${totalBytes} bytes (${(totalBytes / 1024).toFixed(1)} KB / 250.0 KB budget)`,
  );

  if (totalBytes > MAX_TOTAL_BYTES) {
    throw new Error(
      `Demo assets exceed 250 KB budget: ${totalBytes} > ${MAX_TOTAL_BYTES} bytes`,
    );
  }
}

main().catch((err) => {
  console.error('[generate:demo-assets] FAIL:', err);
  process.exit(1);
});
