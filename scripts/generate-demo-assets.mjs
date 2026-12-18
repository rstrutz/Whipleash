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
const MAX_COVER_BYTES = 15 * 1024; // <= 15 KB matte thumbnail target (strictly <= 30 KB Safari cap)
const MAX_SAMPLE_RIFF_BYTES = 80 * 1024; // <= 80 KB solo guitar sample riff cap
const FIXED_DATE = new Date('2026-01-15T12:00:00.000Z');

const LEGACY_DEMO_FILES = [
  'midnight-static-loop.m4a',
  'midnight-static-chart.pdf',
  'midnight-static-cover.png',
  'amber-horizon-score.mxl',
  'amber-horizon-cover.png',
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
// 1. Wayfaring Stranger 4-Bar (8.571s @ 112 BPM) E-Minor Rehearsal Loop -> .m4a
//    Verse Groove: 0.00s - 4.29s (Bar 1: Em, Bar 2: Am)
//    Turnaround:   4.29s - 8.57s (Bar 3: C -> B7, Bar 4: Em)
// ---------------------------------------------------------------------------

function buildWayfaringLoopWav() {
  const sampleRate = 44100;
  const bpm = 112;
  const beatSec = 60 / bpm;
  const totalBeats = 16; // 4 bars of 4/4 (~8.5714s)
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
  buffer.writeUInt16LE(1, 22); // Mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  // 8 half-bar harmonic slots (2 beats each) in E minor:
  // Bar 1: Em | Em   Bar 2: Am | Am   Bar 3: C | B7   Bar 4: Em | Em
  const slots = [
    { bass: 82.41, altBass: 123.47, chord: [164.81, 196.0, 246.94, 329.63] }, // Em (1-2)
    { bass: 82.41, altBass: 123.47, chord: [164.81, 196.0, 246.94, 329.63] }, // Em (3-4)
    { bass: 110.0, altBass: 82.41, chord: [164.81, 220.0, 261.63, 329.63] },  // Am (1-2)
    { bass: 110.0, altBass: 82.41, chord: [164.81, 220.0, 261.63, 329.63] },  // Am (3-4)
    { bass: 130.81, altBass: 98.0, chord: [164.81, 196.0, 261.63, 329.63] },  // C  (1-2)
    { bass: 123.47, altBass: 92.5, chord: [185.0, 220.0, 246.94, 311.13] },   // B7 (3-4)
    { bass: 82.41, altBass: 123.47, chord: [164.81, 196.0, 246.94, 329.63] }, // Em (1-2)
    { bass: 82.41, altBass: 123.47, chord: [164.81, 196.0, 246.94, 329.63] }, // Em (3-4)
  ];

  const barSec = beatSec * 4;
  const eighthSec = beatSec / 2;

  for (let i = 0; i < numSamples; i += 1) {
    const t = i / sampleRate;
    const totalBeatPos = t / beatSec;
    const slotIdx = Math.min(slots.length - 1, Math.floor(totalBeatPos / 2));
    const slot = slots[slotIdx];

    const barIdx = Math.min(3, Math.floor(t / barSec));
    const barTime = t - barIdx * barSec;
    const beatInBar = barTime / beatSec;
    const beatNum = Math.floor(beatInBar);
    const beatFrac = beatInBar - beatNum;
    const eighthIdx = Math.floor(barTime / eighthSec);
    const eighthFrac = (barTime - eighthIdx * eighthSec) / eighthSec;
    const isTurnaround = barIdx >= 2;

    // Warm acoustic guitar strum/arpeggio bed
    const strumBeat = beatNum === 0 || beatNum === 2;
    const chordEnv = strumBeat
      ? Math.exp(-beatFrac * 3.1) * Math.min(1, beatFrac * 32)
      : Math.exp(-beatFrac * 4.5) * Math.min(1, beatFrac * 24) * 0.55;
    let guitarSum = 0;
    for (let n = 0; n < slot.chord.length; n += 1) {
      const f = slot.chord[n];
      guitarSum +=
        Math.sin(2 * Math.PI * f * t) * 0.68 +
        Math.sin(2 * Math.PI * f * 2 * t) * 0.22 +
        Math.sin(2 * Math.PI * f * 3 * t) * 0.1;
    }
    const guitar = (guitarSum / slot.chord.length) * (isTurnaround ? 0.34 : 0.29) * chordEnv;

    // Gentle acoustic fingerpick eighth-note pulse
    const pickFreq = slot.chord[eighthIdx % slot.chord.length];
    const pickEnv = Math.exp(-eighthFrac * 6.0) * Math.min(1, eighthFrac * 28);
    const pick =
      (Math.sin(2 * Math.PI * pickFreq * t) * 0.75 +
        Math.sin(2 * Math.PI * pickFreq * 2 * t) * 0.25) *
      0.13 *
      pickEnv;

    // Warm upright/electric bass root on beat 1, fifth on beat 3
    const bassFreq = beatNum === 2 ? slot.altBass : slot.bass;
    const bassHit =
      beatNum === 0 || beatNum === 2
        ? Math.exp(-beatFrac * 3.2) * Math.min(1, beatFrac * 36)
        : 0.08;
    const bass =
      (Math.sin(2 * Math.PI * bassFreq * t) * 0.8 +
        Math.sin(2 * Math.PI * bassFreq * 2 * t) * 0.2) *
      0.32 *
      bassHit;

    // Soft studio kick on 1 & 3
    let kick = 0;
    if ((beatNum === 0 || beatNum === 2) && beatFrac < 0.24) {
      const kt = beatFrac * beatSec;
      const kickFreq = 50 + 82 * Math.exp(-kt * 28);
      kick = Math.sin(2 * Math.PI * kickFreq * kt) * Math.exp(-kt * 20) * 0.18;
    }

    // Subtle wood/rim click on beats 2 & 4
    let rim = 0;
    if ((beatNum === 1 || beatNum === 3) && beatFrac < 0.08) {
      const rt = beatFrac * beatSec;
      rim =
        (Math.sin(2 * Math.PI * 820 * rt) * 0.6 + Math.sin(2 * Math.PI * 1420 * rt) * 0.4) *
        Math.exp(-rt * 75) *
        0.1;
    }

    const masterEnv =
      Math.min(1, t / 0.02) * Math.min(1, Math.max(0, (durationSec - t) / 0.04));

    const mixed = Math.tanh((guitar + pick + bass + kick + rim) * 1.1) * 0.86 * masterEnv;
    buffer.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(mixed * 32767))), 44 + i * 2);
  }

  return buffer;
}

function generateWayfaringM4a(outPath) {
  const ffmpeg = resolveFfmpegPath();
  if (!ffmpeg) {
    throw new Error(
      'ffmpeg is required to encode public/demo-assets/wayfaring-stranger-loop.m4a. Install ffmpeg or set FFMPEG_PATH.',
    );
  }

  const tmpWav = path.join(os.tmpdir(), `whipleash-wayfaring-${process.pid}.wav`);
  try {
    fs.writeFileSync(tmpWav, buildWayfaringLoopWav());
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
        'title=Wayfaring Stranger (Backing Loop)',
        '-metadata',
        'artist=Traditional',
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
// 1b. Clean Solo Plucked Guitar Sample Riff (4-Bar E-Minor Motif @ 108 BPM, ~8.89s)
//     Deterministic Karplus-Strong plucked string synthesis -> .m4a (<= 80 KB)
// ---------------------------------------------------------------------------

function midiToFreq(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function buildSampleGuitarRiffWav() {
  const sampleRate = 44100;
  const bpm = 108;
  const beatSec = 60 / bpm;
  const durationSec = 16 * beatSec; // 4 bars of 4/4 (~8.89s)
  const numSamples = Math.floor(sampleRate * durationSec);
  const mix = new Float32Array(numSamples);

  // Deterministic PRNG for realistic plucked string excitation (reproducible builds)
  let seed = 0x51a7c3d1;
  const nextRand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed / 0xffffffff) * 2 - 1;
  };

  // Clean E-standard solo guitar riff (MIDI notes: E2=40, G2=43, A2=45, B2=47, D3=50, E3=52, G3=55, A3=57, B3=59, D4=62, E4=64)
  // Format: [beatStart, durBeats, midi, velocity]
  const notes = [
    // Bar 1: E minor low-position riff
    [0.0, 0.9, 40, 0.95], // E2
    [1.0, 0.48, 43, 0.82], // G2
    [1.5, 0.48, 45, 0.85], // A2
    [2.0, 0.95, 47, 0.9], // B2
    [3.0, 0.48, 50, 0.82], // D3
    [3.5, 0.48, 52, 0.88], // E3

    // Bar 2: Ascending response
    [4.0, 0.95, 55, 0.9], // G3
    [5.0, 0.48, 52, 0.82], // E3
    [5.5, 0.48, 50, 0.82], // D3
    [6.0, 1.45, 52, 0.92], // E3 (held)
    [7.5, 0.48, 47, 0.78], // B2

    // Bar 3: A minor -> G turnaround arpeggio
    [8.0, 0.9, 45, 0.95], // A2
    [9.0, 0.48, 52, 0.84], // E3
    [9.5, 0.48, 55, 0.86], // G3
    [10.0, 0.9, 57, 0.9], // A3
    [11.0, 0.48, 55, 0.82], // G3
    [11.5, 0.48, 52, 0.84], // E3

    // Bar 4: Descending resolution to E2/E3
    [12.0, 0.48, 50, 0.86], // D3
    [12.5, 0.48, 47, 0.84], // B2
    [13.0, 0.48, 45, 0.82], // A2
    [13.5, 0.48, 43, 0.82], // G2
    [14.0, 1.9, 40, 0.96], // E2
    [14.02, 1.88, 52, 0.62], // E3 octave ring
  ];

  // Synthesize each note with Karplus-Strong plucked string + subtle body warmth
  for (const [beatStart, durBeats, midi, vel] of notes) {
    const startIdx = Math.floor(beatStart * beatSec * sampleRate);
    const lenSamples = Math.floor((durBeats * beatSec + 0.16) * sampleRate);
    const freq = midiToFreq(midi);
    const delayLen = Math.max(24, Math.round(sampleRate / freq));
    const ring = new Float32Array(delayLen);

    // Filtered noise + harmonic pluck burst
    let prev = 0;
    for (let k = 0; k < delayLen; k += 1) {
      const n = nextRand() * 0.55 + Math.sin((2 * Math.PI * k) / delayLen) * 0.45;
      prev = 0.5 * prev + 0.5 * n;
      ring[k] = prev;
    }

    const damping = midi < 48 ? 0.9965 : 0.995;
    let ptr = 0;

    for (let s = 0; s < lenSamples; s += 1) {
      const idx = startIdx + s;
      if (idx >= numSamples) break;
      const nextPtr = (ptr + 1) % delayLen;
      const avg = 0.5 * (ring[ptr] + ring[nextPtr]) * damping;
      ring[ptr] = avg;
      ptr = nextPtr;

      // Soft pick attack & clean release tail
      const attack = s < 140 ? s / 140 : 1;
      const remaining = lenSamples - s;
      const release = remaining < 1800 ? remaining / 1800 : 1;
      mix[idx] += avg * vel * 0.78 * attack * release;
    }
  }

  // Normalize cleanly to -1.5 dBFS peak
  let peak = 0;
  for (let i = 0; i < numSamples; i += 1) {
    const a = Math.abs(mix[i]);
    if (a > peak) peak = a;
  }
  const scale = peak > 1e-4 ? 0.84 / peak : 1;

  const dataSize = numSamples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // Mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < numSamples; i += 1) {
    const t = i / sampleRate;
    const masterEnv =
      Math.min(1, t / 0.015) * Math.min(1, Math.max(0, (durationSec - t) / 0.04));
    const sample = Math.tanh(mix[i] * scale) * masterEnv;
    buffer.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(sample * 32767))), 44 + i * 2);
  }

  return buffer;
}

function generateSampleGuitarRiffM4a(outPath) {
  const ffmpeg = resolveFfmpegPath();
  if (!ffmpeg) {
    throw new Error(
      'ffmpeg is required to encode public/demo-assets/sample-guitar-riff.m4a. Install ffmpeg or set FFMPEG_PATH.',
    );
  }

  const tmpWav = path.join(os.tmpdir(), `whipleash-sample-riff-${process.pid}.wav`);
  try {
    fs.writeFileSync(tmpWav, buildSampleGuitarRiffWav());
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
        '56k',
        '-ar',
        '44100',
        '-ac',
        '1',
        '-movflags',
        '+faststart',
        '-fflags',
        '+bitexact',
        '-metadata',
        'title=Sample Guitar Riff (E Minor)',
        '-metadata',
        'artist=Whipleash Sample',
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
// 2. Clean 1-Page Vector PDF 1.4 Band Lead Sheet (Wayfaring Stranger)
// ---------------------------------------------------------------------------

function buildWayfaringPdfBuffer() {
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
    '(Wayfaring Stranger) Tj',
    '/F1 11 Tf',
    '372 2 Td',
    '(Traditional) Tj',
    'ET',
    'BT',
    '/F1 10 Tf',
    '54 697 Td',
    '(Tuning: E Std   |   Key: Em   |   Tempo: 112 BPM   |   Time: 4/4   |   Start: E4 vocal) Tj',
    'ET',

    // Form & Dynamics bar
    'BT',
    '/F2 11 Tf',
    '54 662 Td',
    '(FORM:  Intro \\(4\\)  ->  Verse 1  ->  Chorus  ->  Verse 2  ->  Chorus  ->  Outro) Tj',
    'ET',

    // Section 1: Intro & Verse
    'BT',
    '/F2 12 Tf',
    '54 630 Td',
    '(INTRO & VERSE \\(Acoustic & vocal, bass enters bar 5\\)) Tj',
    '/F3 11 Tf',
    '0 -22 Td',
    '(| Em          | Am          | Em          | Em          |) Tj',
    '0 -18 Td',
    '(| Em          | Am          | C     B7    | Em          |) Tj',
    '/F1 10 Tf',
    '0 -22 Td',
    '(I am a poor wayfaring stranger, traveling through this world of woe,) Tj',
    '0 -15 Td',
    '(Yet there is no sickness, toil, nor danger in that bright land to which I go.) Tj',
    'ET',

    // Section 2: Chorus
    '0.75 0.75 0.78 RG',
    '0.5 w',
    '54 532 m 558 532 l S',
    'BT',
    '/F2 12 Tf',
    '54 508 Td',
    '(CHORUS \\(Full band in on pickup, steady brush snare\\)) Tj',
    '/F3 11 Tf',
    '0 -22 Td',
    '(| G           | D           | G           | B7          |) Tj',
    '0 -18 Td',
    '(| Em          | Am          | C     B7    | Em          |) Tj',
    '/F1 10 Tf',
    '0 -22 Td',
    '(I am going there to see my father, I am going there no more to roam,) Tj',
    '0 -15 Td',
    '(I am only going over Jordan, I am only going over home.) Tj',
    'ET',

    // Section 3: Turnaround & Outro
    '0.75 0.75 0.78 RG',
    '0.5 w',
    '54 410 m 558 410 l S',
    'BT',
    '/F2 12 Tf',
    '54 386 Td',
    '(TURNAROUND & OUTRO \\(Half-time tag, hold final Em\\)) Tj',
    '/F3 11 Tf',
    '0 -22 Td',
    '(| Em          | Am          | C     B7    | Em \\(hold\\)   |) Tj',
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
    '(- Count-in: 4 bars acoustic guitar on Em at 112 BPM; vocal enters beat 1 of bar 5.) Tj',
    '0 -16 Td',
    '(- Vocals: 2-part harmony on "see my father" and "no more to roam".) Tj',
    '0 -16 Td',
    '(- Turnaround: Lock drums and bass on the C to B7 push into Em.) Tj',
    '0 -16 Td',
    '(- Ending: Drop to half-time on the final two lines and ring out on Em.) Tj',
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
    '(Wayfaring Stranger  |  Band Lead Sheet  |  Page 1 of 1) Tj',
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
 * Matte Studio Rack cover for Wayfaring Stranger:
 * Flat charcoal surface, hairline frame, 4-bar chord grid lines, single matte amber marker.
 */
function buildWayfaringCover() {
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

  const m4aPath = path.join(OUT_DIR, 'wayfaring-stranger-loop.m4a');
  const sampleRiffPath = path.join(OUT_DIR, 'sample-guitar-riff.m4a');
  const pdfPath = path.join(OUT_DIR, 'wayfaring-stranger-lead-sheet.pdf');
  const wayfaringCoverPath = path.join(OUT_DIR, 'wayfaring-stranger-cover.png');
  const mxlPath = path.join(OUT_DIR, 'cello-suite-prelude.mxl');
  const bachCoverPath = path.join(OUT_DIR, 'cello-suite-prelude-cover.png');

  generateWayfaringM4a(m4aPath);
  generateSampleGuitarRiffM4a(sampleRiffPath);
  fs.writeFileSync(pdfPath, buildWayfaringPdfBuffer());
  fs.writeFileSync(wayfaringCoverPath, buildWayfaringCover());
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
