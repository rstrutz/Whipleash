import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import zlib from 'node:zlib';
import JSZip from 'jszip';

const ROOT_DIR = process.cwd();
const OUT_DIR = path.join(ROOT_DIR, 'public', 'demo-assets');
const MAX_TOTAL_BYTES = 250 * 1024; // 250 KB hard budget
const MAX_COVER_BYTES = 30 * 1024; // 30 KB Safari-safe cover budget
const FIXED_DATE = new Date('2026-01-15T12:00:00.000Z');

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
// 1. Original 8.136s (4 bars @ 118 BPM) E-minor Groove -> AAC-LC .m4a
//    Verse Groove: 0.00s - 4.07s (Em9 -> Cmaj7)
//    Chorus Lift:  4.07s - 8.14s (Gmaj7 -> Dadd9)
// ---------------------------------------------------------------------------

function buildOriginalGrooveWav() {
  const sampleRate = 44100;
  const bpm = 118;
  const beatSec = 60 / bpm;
  const totalBeats = 16; // 4 bars of 4/4 (~8.1356s)
  const durationSec = totalBeats * beatSec;
  const numSamples = Math.floor(sampleRate * durationSec);
  const dataSize = numSamples * 2;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // Mono (clean & compact)
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  // 4-bar original chord progression in E minor (E Std)
  const chords = [
    // Bar 1: Em9 (E2, B2, G3, D4, F#4)
    { bass: 82.41, pad: [164.81, 196.0, 246.94, 293.66], arp: [329.63, 392.0, 493.88, 369.99] },
    // Bar 2: Cmaj7 (C2, G2, E3, B3, D4)
    { bass: 65.41, pad: [130.81, 196.0, 246.94, 329.63], arp: [261.63, 329.63, 392.0, 493.88] },
    // Bar 3: Gmaj7 (G2, D3, B3, F#4) - Chorus lift
    { bass: 98.0, pad: [196.0, 246.94, 293.66, 369.99], arp: [392.0, 493.88, 587.33, 739.99] },
    // Bar 4: Dadd9 (D2, A2, F#3, E4) - Chorus resolve
    { bass: 73.42, pad: [146.83, 220.0, 293.66, 369.99], arp: [293.66, 369.99, 440.0, 659.25] },
  ];

  const barSec = beatSec * 4;
  const eighthSec = beatSec / 2;

  for (let i = 0; i < numSamples; i += 1) {
    const t = i / sampleRate;
    const barIdx = Math.min(3, Math.floor(t / barSec));
    const barTime = t - barIdx * barSec;
    const beatInBar = barTime / beatSec;
    const beatFrac = beatInBar - Math.floor(beatInBar);
    const eighthIdx = Math.floor(barTime / eighthSec);
    const eighthFrac = (barTime - eighthIdx * eighthSec) / eighthSec;
    const chord = chords[barIdx];
    const isChorus = barIdx >= 2;

    // Warm electric-piano chord pad with gentle bar envelope
    const barEnv =
      Math.min(1, barTime / 0.035) * Math.min(1, Math.max(0, (barSec - barTime) / 0.08));
    let padSum = 0;
    for (let n = 0; n < chord.pad.length; n += 1) {
      const f = chord.pad[n];
      padSum +=
        Math.sin(2 * Math.PI * f * t) * 0.65 +
        Math.sin(2 * Math.PI * f * 2 * t) * (isChorus ? 0.16 : 0.09);
    }
    const pad = (padSum / chord.pad.length) * 0.34 * barEnv;

    // Warm bass pulse on beats 1 and 3 (and 4.5 pickup in chorus)
    const bassHit =
      Math.floor(beatInBar) === 0 || Math.floor(beatInBar) === 2
        ? Math.exp(-beatFrac * 3.8)
        : isChorus && Math.floor(beatInBar) === 3 && beatFrac > 0.5
          ? Math.exp(-(beatFrac - 0.5) * 6.0)
          : 0.12;
    const bass =
      (Math.sin(2 * Math.PI * chord.bass * t) * 0.78 +
        Math.sin(2 * Math.PI * chord.bass * 2 * t) * 0.22) *
      0.26 *
      bassHit;

    // Plucked clean guitar eighth-note arpeggio
    const arpFreq = chord.arp[eighthIdx % chord.arp.length];
    const arpEnv = Math.exp(-eighthFrac * (isChorus ? 4.2 : 5.2)) * Math.min(1, eighthFrac * 24);
    const arp =
      (Math.sin(2 * Math.PI * arpFreq * t) * 0.72 +
        Math.sin(2 * Math.PI * arpFreq * 2 * t) * 0.2 +
        Math.sin(2 * Math.PI * arpFreq * 3 * t) * 0.08) *
      (isChorus ? 0.2 : 0.14) *
      arpEnv;

    // Subtle soft kick thump on beats 1 & 3 (pure sine pitch-drop, zero harsh clicks)
    let kick = 0;
    if ((Math.floor(beatInBar) === 0 || Math.floor(beatInBar) === 2) && beatFrac < 0.28) {
      const kt = beatFrac * beatSec;
      const kickFreq = 52 + 95 * Math.exp(-kt * 28);
      kick = Math.sin(2 * Math.PI * kickFreq * kt) * Math.exp(-kt * 18) * (isChorus ? 0.22 : 0.15);
    }

    // Master fade-in & fade-out for seamless loop edges
    const masterEnv =
      Math.min(1, t / 0.02) * Math.min(1, Math.max(0, (durationSec - t) / 0.04));

    const mixed = Math.tanh((pad + bass + arp + kick) * 1.15) * 0.85 * masterEnv;
    buffer.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(mixed * 32767))), 44 + i * 2);
  }

  return buffer;
}

function generateDemoM4a(outPath) {
  const ffmpeg = resolveFfmpegPath();
  if (!ffmpeg) {
    throw new Error(
      'ffmpeg is required to encode public/demo-assets/midnight-static-loop.m4a. Install ffmpeg or set FFMPEG_PATH.',
    );
  }

  const tmpWav = path.join(os.tmpdir(), `whipleash-demo-${process.pid}.wav`);
  try {
    fs.writeFileSync(tmpWav, buildOriginalGrooveWav());
    execFileSync(
      ffmpeg,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        tmpWav,
        '-c:a',
        'aac',
        '-b:a',
        '64k',
        '-ar',
        '44100',
        '-ac',
        '1',
        '-movflags',
        '+faststart',
        '-fflags',
        '+bitexact',
        '-metadata',
        'title=Midnight Static (Demo)',
        '-metadata',
        'artist=Whipleash Demo',
        outPath,
      ],
      { stdio: 'inherit' },
    );
  } finally {
    if (fs.existsSync(tmpWav)) {
      fs.unlinkSync(tmpWav);
    }
  }
}

// ---------------------------------------------------------------------------
// 2. Compact 2-Page PDF 1.4 Lead Sheet (Midnight Static (Demo), E Std)
// ---------------------------------------------------------------------------

function buildDemoPdfBuffer() {
  const page1Stream = [
    'BT',
    '/F1 22 Tf',
    '54 724 Td',
    '(Midnight Static \\(Demo\\) - Lead Chart) Tj',
    '/F1 11 Tf',
    '0 -24 Td',
    '(Page 1 of 2  |  Tuning: E Std  |  Key: Em  |  118 BPM  |  4/4) Tj',
    '/F1 12 Tf',
    '0 -34 Td',
    '([Verse 1 - 0:00 to 0:04]) Tj',
    '/F1 11 Tf',
    '0 -20 Td',
    '(Em9      | Cmaj7    | Em9      | Cmaj7) Tj',
    '0 -18 Td',
    '(Streetlights humming on the wet concrete, tuning up before the doors open wide.) Tj',
    '/F1 12 Tf',
    '0 -32 Td',
    '([Chorus - 0:04 to 0:08]) Tj',
    '/F1 11 Tf',
    '0 -20 Td',
    '(Gmaj7    | Dadd9    | Em9      | Cmaj7) Tj',
    '0 -18 Td',
    '(Hold the pulse in midnight static, ring the open strings across the room.) Tj',
    'ET',
    '0.75 w',
    '54 510 m 558 510 l S',
    '54 492 m 558 492 l S',
    '54 474 m 558 474 l S',
    '54 456 m 558 456 l S',
    '54 438 m 558 438 l S',
  ].join('\n');

  const page2Stream = [
    'BT',
    '/F1 22 Tf',
    '54 724 Td',
    '(Midnight Static \\(Demo\\) - Bridge & Stage Cues) Tj',
    '/F1 11 Tf',
    '0 -24 Td',
    '(Page 2 of 2  |  Tip: Toggle Night Paper in Dark Studio or Pop Out side-by-side) Tj',
    '/F1 12 Tf',
    '0 -34 Td',
    '([Bridge - Half-Time Feel]) Tj',
    '/F1 11 Tf',
    '0 -20 Td',
    '(Am7      | Bm7      | Cmaj7    | Dsus4  D) Tj',
    '/F1 12 Tf',
    '0 -32 Td',
    '([Outro - Clean Ring Out]) Tj',
    '/F1 11 Tf',
    '0 -20 Td',
    '(Em9      | Cmaj7    | Gmaj7    | Em9 \\(let ring\\)) Tj',
    '0 -32 Td',
    '(Stage Cue: Tap G for Stage Mode, M for 118 BPM click, or use Saved Loops in Audio.) Tj',
    'ET',
    '0.75 w',
    '54 510 m 558 510 l S',
    '54 492 m 558 492 l S',
    '54 474 m 558 474 l S',
    '54 456 m 558 456 l S',
    '54 438 m 558 438 l S',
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

// ---------------------------------------------------------------------------
// 3. Valid 8-Bar Drop D Compressed MusicXML (.mxl) Score (Amber Horizon (Demo))
// ---------------------------------------------------------------------------

async function buildAmberHorizonMxlBuffer() {
  const stdNote = (step, octave, alter, duration = 1, type = 'quarter') => {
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

  const tabNote = (step, octave, alter, str, fret, duration = 1, type = 'quarter') => {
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

  const makeMeasure = (number, notes, attrsXml = '', directionXml = '') => {
    const stdXml = notes.map((n) => stdNote(n.step, n.octave, n.alter)).join('');
    const tabXml = notes.map((n) => tabNote(n.step, n.octave, n.alter, n.str, n.fret)).join('');
    return `
    <measure number="${number}">
      ${attrsXml}
      ${directionXml}
      ${stdXml}
      <backup><duration>4</duration></backup>
      ${tabXml}
    </measure>`;
  };

  const guitarAttrs = `
      <attributes>
        <divisions>1</divisions>
        <key><fifths>-1</fifths></key>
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

  const bassAttrs = `
      <attributes>
        <divisions>1</divisions>
        <key><fifths>-1</fifths></key>
        <time><beats>4</beats><beat-type>4</beat-type></time>
        <staves>2</staves>
        <clef number="1"><sign>F</sign><line>4</line><clef-octave-change>-1</clef-octave-change></clef>
        <clef number="2"><sign>TAB</sign><line>5</line></clef>
        <staff-details number="2">
          <staff-lines>4</staff-lines>
          <staff-tuning line="1"><tuning-step>D</tuning-step><tuning-octave>1</tuning-octave></staff-tuning>
          <staff-tuning line="2"><tuning-step>A</tuning-step><tuning-octave>1</tuning-octave></staff-tuning>
          <staff-tuning line="3"><tuning-step>D</tuning-step><tuning-octave>2</tuning-octave></staff-tuning>
          <staff-tuning line="4"><tuning-step>G</tuning-step><tuning-octave>2</tuning-octave></staff-tuning>
        </staff-details>
      </attributes>`;

  const tempoDir = `
      <direction placement="above">
        <direction-type>
          <metronome><beat-unit>quarter</beat-unit><per-minute>96</per-minute></metronome>
        </direction-type>
        <sound tempo="96"/>
      </direction>`;

  // 8-bar original Drop D guitar motif (D5 -> C5 -> Bb5 -> A5 -> Dm9 -> G5 -> Bb5 -> D5)
  const guitarBars = [
    // Bar 1: Open Drop D pedal arpeggio
    [
      { step: 'D', octave: 2, alter: 0, str: 6, fret: 0 },
      { step: 'A', octave: 2, alter: 0, str: 5, fret: 0 },
      { step: 'D', octave: 3, alter: 0, str: 4, fret: 0 },
      { step: 'A', octave: 3, alter: 0, str: 3, fret: 2 },
    ],
    // Bar 2: D5 melody climb
    [
      { step: 'D', octave: 2, alter: 0, str: 6, fret: 0 },
      { step: 'F', octave: 3, alter: 0, str: 4, fret: 3 },
      { step: 'G', octave: 3, alter: 0, str: 3, fret: 0 },
      { step: 'A', octave: 3, alter: 0, str: 3, fret: 2 },
    ],
    // Bar 3: Bb5 -> C5 movement
    [
      { step: 'B', octave: 2, alter: -1, str: 5, fret: 1 },
      { step: 'F', octave: 3, alter: 0, str: 4, fret: 3 },
      { step: 'C', octave: 3, alter: 0, str: 5, fret: 3 },
      { step: 'G', octave: 3, alter: 0, str: 3, fret: 0 },
    ],
    // Bar 4: A5 turnback
    [
      { step: 'A', octave: 2, alter: 0, str: 5, fret: 0 },
      { step: 'E', octave: 3, alter: 0, str: 4, fret: 2 },
      { step: 'G', octave: 3, alter: 0, str: 3, fret: 0 },
      { step: 'E', octave: 3, alter: 0, str: 4, fret: 2 },
    ],
    // Bar 5: High horizon motif over Drop D
    [
      { step: 'D', octave: 2, alter: 0, str: 6, fret: 0 },
      { step: 'D', octave: 4, alter: 0, str: 2, fret: 3 },
      { step: 'C', octave: 4, alter: 0, str: 2, fret: 1 },
      { step: 'A', octave: 3, alter: 0, str: 3, fret: 2 },
    ],
    // Bar 6: G5 lift
    [
      { step: 'G', octave: 2, alter: 0, str: 6, fret: 5 },
      { step: 'D', octave: 3, alter: 0, str: 4, fret: 0 },
      { step: 'B', octave: 3, alter: -1, str: 3, fret: 3 },
      { step: 'A', octave: 3, alter: 0, str: 3, fret: 2 },
    ],
    // Bar 7: Bb5 -> C5 build
    [
      { step: 'B', octave: 2, alter: -1, str: 5, fret: 1 },
      { step: 'D', octave: 3, alter: 0, str: 4, fret: 0 },
      { step: 'C', octave: 3, alter: 0, str: 5, fret: 3 },
      { step: 'E', octave: 3, alter: 0, str: 4, fret: 2 },
    ],
    // Bar 8: Final D5 resolution
    [
      { step: 'D', octave: 2, alter: 0, str: 6, fret: 0 },
      { step: 'A', octave: 2, alter: 0, str: 5, fret: 0 },
      { step: 'D', octave: 3, alter: 0, str: 4, fret: 0 },
      { step: 'D', octave: 4, alter: 0, str: 2, fret: 3 },
    ],
  ];

  // Matching 8-bar Drop D bass foundation
  const bassBars = [
    [
      { step: 'D', octave: 1, alter: 0, str: 4, fret: 0 },
      { step: 'D', octave: 1, alter: 0, str: 4, fret: 0 },
      { step: 'A', octave: 1, alter: 0, str: 3, fret: 0 },
      { step: 'D', octave: 2, alter: 0, str: 2, fret: 0 },
    ],
    [
      { step: 'D', octave: 1, alter: 0, str: 4, fret: 0 },
      { step: 'F', octave: 1, alter: 0, str: 4, fret: 3 },
      { step: 'G', octave: 1, alter: 0, str: 4, fret: 5 },
      { step: 'A', octave: 1, alter: 0, str: 3, fret: 0 },
    ],
    [
      { step: 'B', octave: 1, alter: -1, str: 3, fret: 1 },
      { step: 'B', octave: 1, alter: -1, str: 3, fret: 1 },
      { step: 'C', octave: 2, alter: 0, str: 3, fret: 3 },
      { step: 'C', octave: 2, alter: 0, str: 3, fret: 3 },
    ],
    [
      { step: 'A', octave: 1, alter: 0, str: 3, fret: 0 },
      { step: 'A', octave: 1, alter: 0, str: 3, fret: 0 },
      { step: 'G', octave: 1, alter: 0, str: 4, fret: 5 },
      { step: 'E', octave: 1, alter: 0, str: 4, fret: 2 },
    ],
    [
      { step: 'D', octave: 1, alter: 0, str: 4, fret: 0 },
      { step: 'D', octave: 2, alter: 0, str: 2, fret: 0 },
      { step: 'C', octave: 2, alter: 0, str: 3, fret: 3 },
      { step: 'A', octave: 1, alter: 0, str: 3, fret: 0 },
    ],
    [
      { step: 'G', octave: 1, alter: 0, str: 4, fret: 5 },
      { step: 'G', octave: 1, alter: 0, str: 4, fret: 5 },
      { step: 'F', octave: 1, alter: 0, str: 4, fret: 3 },
      { step: 'G', octave: 1, alter: 0, str: 4, fret: 5 },
    ],
    [
      { step: 'B', octave: 1, alter: -1, str: 3, fret: 1 },
      { step: 'F', octave: 1, alter: 0, str: 4, fret: 3 },
      { step: 'C', octave: 2, alter: 0, str: 3, fret: 3 },
      { step: 'G', octave: 1, alter: 0, str: 4, fret: 5 },
    ],
    [
      { step: 'D', octave: 1, alter: 0, str: 4, fret: 0 },
      { step: 'A', octave: 1, alter: 0, str: 3, fret: 0 },
      { step: 'D', octave: 2, alter: 0, str: 2, fret: 0 },
      { step: 'D', octave: 1, alter: 0, str: 4, fret: 0 },
    ],
  ];

  const guitarMeasures = guitarBars
    .map((bar, idx) =>
      makeMeasure(idx + 1, bar, idx === 0 ? guitarAttrs : '', idx === 0 ? tempoDir : ''),
    )
    .join('\n');

  const bassMeasures = bassBars
    .map((bar, idx) => makeMeasure(idx + 1, bar, idx === 0 ? bassAttrs : ''))
    .join('\n');

  const scoreXml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise version="3.1">
  <work><work-title>Amber Horizon (Demo)</work-title></work>
  <identification>
    <creator type="composer">Whipleash Original Demo</creator>
  </identification>
  <part-list>
    <score-part id="P1">
      <part-name>Guitar (Drop D)</part-name>
      <midi-instrument id="P1-I1">
        <midi-channel>1</midi-channel>
        <midi-program>26</midi-program>
      </midi-instrument>
    </score-part>
    <score-part id="P2">
      <part-name>Bass (Drop D)</part-name>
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
// 4. Deterministic Original Cover Artwork PNGs (256x256, strictly <= 30 KB)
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

function buildMidnightStaticCover() {
  return buildCoverPng(256, 256, (x, y, w, h) => {
    const nx = x / w;
    const ny = y / h;
    // Deep studio slate-indigo base
    let r = 14 + ny * 18;
    let g = 16 + ny * 16;
    let b = 28 + nx * 24 + ny * 22;

    // Concentric acoustic/static rings
    const dx = x - 128;
    const dy = y - 128;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (Math.abs(dist - 76) < 4 || Math.abs(dist - 50) < 3) {
      r = 245;
      g = 158;
      b = 11;
    } else if (Math.abs(dist - 96) < 1.5) {
      r = 92;
      g = 104;
      b = 148;
    }

    // Center stylized waveform bars
    const barIdx = Math.floor((x - 76) / 14);
    const barOffset = (x - 76) % 14;
    const barHeights = [18, 34, 48, 28, 54, 38, 22, 14];
    if (barIdx >= 0 && barIdx < barHeights.length && barOffset >= 0 && barOffset < 8) {
      const halfH = barHeights[barIdx] / 2;
      if (Math.abs(y - 128) <= halfH) {
        r = 245;
        g = 158;
        b = 11;
      }
    }

    return [r, g, b];
  });
}

function buildAmberHorizonCover() {
  return buildCoverPng(256, 256, (x, y, w, h) => {
    const ny = y / h;
    const horizon = 0.64;

    if (ny < horizon) {
      // Dusk sky gradient into warm amber horizon
      const t = ny / horizon;
      let r = 18 + Math.pow(t, 2.2) * 195;
      let g = 18 + Math.pow(t, 2.5) * 105;
      let b = 26 + Math.pow(1 - t, 1.5) * 18;

      // Glowing amber sun semicircle sitting on horizon
      const dx = x - w / 2;
      const dy = y - h * horizon;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist < 56) {
        r = 245;
        g = 158 + (1 - dist / 56) * 42;
        b = 11 + (1 - dist / 56) * 28;
      }
      return [r, g, b];
    }

    // Dark studio stage floor below horizon with subtle amber reflection lines
    const below = (ny - horizon) / (1 - horizon);
    let r = 20 - below * 6;
    let g = 18 - below * 5;
    let b = 22 - below * 6;

    const lineSpacing = Math.floor((ny - horizon) * 32);
    const localY = ((ny - horizon) * 32) % 1;
    const dx = Math.abs(x - w / 2);
    const maxReflectW = 68 * (1 - below * 0.55);
    if (localY < 0.22 && dx < maxReflectW && lineSpacing % 2 === 0) {
      r = 215 - below * 95;
      g = 128 - below * 65;
      b = 16;
    }

    return [r, g, b];
  });
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const m4aPath = path.join(OUT_DIR, 'midnight-static-loop.m4a');
  const pdfPath = path.join(OUT_DIR, 'midnight-static-chart.pdf');
  const msCoverPath = path.join(OUT_DIR, 'midnight-static-cover.png');
  const mxlPath = path.join(OUT_DIR, 'amber-horizon-score.mxl');
  const ahCoverPath = path.join(OUT_DIR, 'amber-horizon-cover.png');

  generateDemoM4a(m4aPath);
  fs.writeFileSync(pdfPath, buildDemoPdfBuffer());
  fs.writeFileSync(msCoverPath, buildMidnightStaticCover());
  fs.writeFileSync(mxlPath, await buildAmberHorizonMxlBuffer());
  fs.writeFileSync(ahCoverPath, buildAmberHorizonCover());

  const files = fs.readdirSync(OUT_DIR).sort();
  let totalBytes = 0;

  for (const name of files) {
    const stat = fs.statSync(path.join(OUT_DIR, name));
    totalBytes += stat.size;
    console.log(
      `[generate:demo-assets] public/demo-assets/${name}: ${stat.size} bytes (${(stat.size / 1024).toFixed(1)} KB)`,
    );
    if (name.endsWith('-cover.png') && stat.size > MAX_COVER_BYTES) {
      throw new Error(`Cover ${name} exceeds 30 KB limit (${stat.size} bytes)`);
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
