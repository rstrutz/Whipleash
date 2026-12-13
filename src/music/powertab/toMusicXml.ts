import type {
  PowerTabDocument,
  PowerTabScoreSection,
  PtbAlternateEnding,
  PtbBarline,
  PtbBarlineType,
  PtbChordText,
  PtbGuitar,
  PtbKeySignature,
  PtbNote,
  PtbPosition,
  PtbRehearsalSign,
  PtbTempoMarker,
  PtbTimeSignature,
} from './types';

const DIVISIONS_PER_QUARTER = 480; // Divisible by 2, 3, 4, 5, 6, 8, 12, 16, 32

const MIDI_STEP_MAP: ReadonlyArray<{ step: string; alter: number }> = [
  { step: 'C', alter: 0 },
  { step: 'C', alter: 1 },
  { step: 'D', alter: 0 },
  { step: 'E', alter: -1 },
  { step: 'E', alter: 0 },
  { step: 'F', alter: 0 },
  { step: 'F', alter: 1 },
  { step: 'G', alter: 0 },
  { step: 'A', alter: -1 },
  { step: 'A', alter: 0 },
  { step: 'B', alter: -1 },
  { step: 'B', alter: 0 },
];

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function midiToPitch(midi: number): { step: string; alter: number; octave: number } {
  const clamped = Math.max(0, Math.min(127, Math.round(midi)));
  const pc = clamped % 12;
  const octave = Math.floor(clamped / 12) - 1;
  const mapped = MIDI_STEP_MAP[pc];
  return { step: mapped.step, alter: mapped.alter, octave };
}

function durationTypeToXmlType(durationType: number): string {
  switch (durationType) {
    case 1:
      return 'whole';
    case 2:
      return 'half';
    case 4:
      return 'quarter';
    case 8:
      return 'eighth';
    case 16:
      return '16th';
    case 32:
      return '32nd';
    case 64:
      return '64th';
    default:
      return 'quarter';
  }
}

function computePositionDivisions(pos: PtbPosition): number {
  let base = Math.round((DIVISIONS_PER_QUARTER * 4) / Math.max(1, pos.durationType));
  if (pos.doubleDotted) {
    base = Math.round(base * 1.75);
  } else if (pos.dotted) {
    base = Math.round(base * 1.5);
  }
  if (pos.irregularGrouping && pos.irregularGrouping.played > 0) {
    base = Math.max(
      1,
      Math.round((base * pos.irregularGrouping.over) / pos.irregularGrouping.played),
    );
  }
  return Math.max(1, base);
}

interface MeasureSlice {
  systemIndex: number;
  startPos: number;
  endPos: number;
  startBarline?: PtbBarline;
  endBarline?: { type: PtbBarlineType; repeatCount: number };
  keySignature?: PtbKeySignature;
  timeSignature?: PtbTimeSignature;
  rehearsalSign?: PtbRehearsalSign;
  tempoMarkers: PtbTempoMarker[];
  alternateEndings: PtbAlternateEnding[];
  chordTexts: PtbChordText[];
  /** Per-guitar index -> [voice 0 positions, voice 1 positions] */
  guitarVoices: Map<number, [PtbPosition[], PtbPosition[]]>;
}

/**
 * Splits a PowerTab section (Guitar or Bass) into sequential measures and maps
 * staff voices onto the owning guitar indices using CGuitarIn routing bitmasks.
 */
function buildSectionMeasures(section: PowerTabScoreSection): MeasureSlice[] {
  const measures: MeasureSlice[] = [];
  if (section.systems.length === 0) return measures;

  // Track active guitar bitmask per staff index across systems
  const activeStaffMasks = new Map<number, number>();
  const guitarInBySystem = new Map<number, typeof section.guitarIns>();
  for (const gi of section.guitarIns) {
    const arr = guitarInBySystem.get(gi.system) ?? [];
    arr.push(gi);
    guitarInBySystem.set(gi.system, arr);
  }

  const tempoBySystem = new Map<number, PtbTempoMarker[]>();
  for (const tm of section.tempoMarkers) {
    const arr = tempoBySystem.get(tm.system) ?? [];
    arr.push(tm);
    tempoBySystem.set(tm.system, arr);
  }

  const endingsBySystem = new Map<number, PtbAlternateEnding[]>();
  for (const ae of section.alternateEndings) {
    const arr = endingsBySystem.get(ae.system) ?? [];
    arr.push(ae);
    endingsBySystem.set(ae.system, arr);
  }

  for (let sysIdx = 0; sysIdx < section.systems.length; sysIdx += 1) {
    const system = section.systems[sysIdx];
    const sortedBars = system.barlines
      .slice()
      .sort((a, b) => a.position - b.position);

    const sysGuitarIns = (guitarInBySystem.get(sysIdx) ?? [])
      .slice()
      .sort((a, b) => a.position - b.position);

    // Determine measure boundaries inside this system:
    // Barline at position 0 is the opening barline of measure 0.
    // Subsequent barlines split measures; system.endBar closes the last measure.
    const openingBar = sortedBars.length > 0 && sortedBars[0].position === 0 ? sortedBars[0] : undefined;
    const internalBars = sortedBars.filter((b) => b.position > 0);

    const boundaries: Array<{
      startPos: number;
      endPos: number;
      startBar?: PtbBarline;
      endBar?: { type: PtbBarlineType; repeatCount: number };
    }> = [];

    let curStart = 0;
    let curStartBar = openingBar;

    for (const bar of internalBars) {
      boundaries.push({
        startPos: curStart,
        endPos: bar.position,
        startBar: curStartBar,
        endBar: { type: bar.type, repeatCount: bar.repeatCount },
      });
      curStart = bar.position;
      curStartBar = bar;
    }

    boundaries.push({
      startPos: curStart,
      endPos: 256,
      startBar: curStartBar,
      endBar: { type: system.endBarType, repeatCount: system.endBarRepeatCount },
    });

    const sysTempos = tempoBySystem.get(sysIdx) ?? [];
    const sysEndings = endingsBySystem.get(sysIdx) ?? [];

    for (const bound of boundaries) {
      // Apply any CGuitarIn changes up to this measure's startPos
      for (const gi of sysGuitarIns) {
        if (gi.position >= bound.startPos && gi.position < bound.endPos) {
          if (gi.staffGuitars > 0) {
            activeStaffMasks.set(gi.staff, gi.staffGuitars);
          }
        }
      }

      const guitarVoices = new Map<number, [PtbPosition[], PtbPosition[]]>();

      for (let staffIdx = 0; staffIdx < system.staves.length; staffIdx += 1) {
        const staff = system.staves[staffIdx];
        const mask =
          activeStaffMasks.get(staffIdx) ??
          (staffIdx < section.guitars.length ? 1 << staffIdx : 1);

        const v0 = staff.voices[0].filter(
          (p) => p.position >= bound.startPos && p.position < bound.endPos,
        );
        const v1 = staff.voices[1].filter(
          (p) => p.position >= bound.startPos && p.position < bound.endPos,
        );

        for (let gIdx = 0; gIdx < section.guitars.length; gIdx += 1) {
          if ((mask & (1 << gIdx)) === 0) continue;
          const existing = guitarVoices.get(gIdx);
          if (!existing) {
            guitarVoices.set(gIdx, [v0.slice(), v1.slice()]);
          } else {
            existing[0].push(...v0);
            existing[1].push(...v1);
          }
        }
      }

      const measureTempos = sysTempos.filter(
        (t) => t.position >= bound.startPos && t.position < bound.endPos,
      );
      const measureEndings = sysEndings.filter(
        (e) => e.position >= bound.startPos && e.position < bound.endPos,
      );
      const measureChords = system.chordTexts.filter(
        (c) => c.position >= bound.startPos && c.position < bound.endPos,
      );

      measures.push({
        systemIndex: sysIdx,
        startPos: bound.startPos,
        endPos: bound.endPos,
        startBarline: bound.startBar,
        endBarline: bound.endBar,
        keySignature: bound.startBar?.keySignature,
        timeSignature: bound.startBar?.timeSignature,
        rehearsalSign: bound.startBar?.rehearsalSign,
        tempoMarkers: measureTempos,
        alternateEndings: measureEndings,
        chordTexts: measureChords,
        guitarVoices,
      });
    }
  }

  return measures;
}

interface UnifiedTrackSpec {
  partId: string;
  sectionKind: 'guitar' | 'bass';
  guitarIndexInSection: number;
  guitar: PtbGuitar;
  midiChannel: number;
}

function formatAlternateEndingNumbers(bitmask: number): string {
  const nums: number[] = [];
  for (let i = 0; i < 8; i += 1) {
    if ((bitmask & (1 << i)) !== 0) {
      nums.push(i + 1);
    }
  }
  return nums.join(',');
}

function renderNoteElement(
  note: PtbNote,
  pos: PtbPosition,
  guitar: PtbGuitar,
  durationDivs: number,
  voiceNumber: number,
  isChordNote: boolean,
): string {
  const stringCount = guitar.tuning.notes.length || 6;
  const clampedStringIdx = Math.max(0, Math.min(stringCount - 1, note.stringIndex));
  const openMidi = guitar.tuning.notes[clampedStringIdx] ?? 64;
  const pitchMidi = openMidi + guitar.capo + note.fret;
  const pitch = midiToPitch(pitchMidi);
  const xmlType = durationTypeToXmlType(pos.durationType);
  const xmlStringNumber = clampedStringIdx + 1; // 1 = highest string in MusicXML

  const lines: string[] = [];
  lines.push('      <note>');
  if (isChordNote) {
    lines.push('        <chord/>');
  }
  lines.push('        <pitch>');
  lines.push(`          <step>${pitch.step}</step>`);
  if (pitch.alter !== 0) {
    lines.push(`          <alter>${pitch.alter}</alter>`);
  }
  lines.push(`          <octave>${pitch.octave}</octave>`);
  lines.push('        </pitch>');
  lines.push(`        <duration>${durationDivs}</duration>`);

  if (note.tied) {
    lines.push('        <tie type="stop"/>');
  }

  lines.push(`        <voice>${voiceNumber}</voice>`);
  lines.push(`        <type>${xmlType}</type>`);

  if (pos.doubleDotted) {
    lines.push('        <dot/>');
    lines.push('        <dot/>');
  } else if (pos.dotted) {
    lines.push('        <dot/>');
  }

  if (pos.irregularGrouping) {
    lines.push('        <time-modification>');
    lines.push(`          <actual-notes>${pos.irregularGrouping.played}</actual-notes>`);
    lines.push(`          <normal-notes>${pos.irregularGrouping.over}</normal-notes>`);
    lines.push('        </time-modification>');
  }

  if (note.muted) {
    lines.push('        <notehead>x</notehead>');
  }

  // Notations & guitar techniques
  const technicalLines: string[] = [
    `            <string>${xmlStringNumber}</string>`,
    `            <fret>${note.fret}</fret>`,
  ];
  if (note.hammerOn) {
    technicalLines.push('            <hammer-on type="start">H</hammer-on>');
  }
  if (note.pullOff) {
    technicalLines.push('            <pull-off type="start">P</pull-off>');
  }
  if (note.naturalHarmonic) {
    technicalLines.push('            <harmonic><natural/></harmonic>');
  } else if (note.artificialHarmonic) {
    technicalLines.push('            <harmonic><artificial/></harmonic>');
  } else if (note.tappedHarmonic) {
    technicalLines.push('            <tap/>');
  }
  if (note.bendSemitones && note.bendSemitones > 0) {
    const alterVal = Number(note.bendSemitones.toFixed(2));
    if (note.bendType === 'pre-bend') {
      technicalLines.push(`            <bend><bend-alter>${alterVal}</bend-alter><pre-bend/></bend>`);
    } else if (note.bendType === 'pre-bend-and-release') {
      technicalLines.push(`            <bend><bend-alter>${alterVal}</bend-alter><pre-bend/></bend>`);
      technicalLines.push(`            <bend><bend-alter>${alterVal}</bend-alter><release/></bend>`);
    } else if (note.bendType === 'bend-and-release') {
      technicalLines.push(`            <bend><bend-alter>${alterVal}</bend-alter></bend>`);
      technicalLines.push(`            <bend><bend-alter>${alterVal}</bend-alter><release/></bend>`);
    } else {
      technicalLines.push(`            <bend><bend-alter>${alterVal}</bend-alter></bend>`);
    }
  }
  if (pos.vibrato || pos.wideVibrato) {
    technicalLines.push('            <smear/>');
  }

  const articulationLines: string[] = [];
  if (pos.staccato) articulationLines.push('            <staccato/>');
  if (pos.accent) articulationLines.push('            <accent/>');

  lines.push('        <notations>');
  if (note.tied) {
    lines.push('          <tied type="stop"/>');
  }
  if (note.slideOut === 'shift' || note.slideOut === 'legato') {
    lines.push('          <slide type="start"/>');
  } else if (note.slideOut === 'down' || note.slideOut === 'up') {
    lines.push('          <glissando type="start"/>');
  }
  if (pos.fermata) {
    lines.push('          <fermata/>');
  }
  if (articulationLines.length > 0) {
    lines.push('          <articulations>');
    lines.push(...articulationLines);
    lines.push('          </articulations>');
  }
  lines.push('          <technical>');
  lines.push(...technicalLines);
  lines.push('          </technical>');
  lines.push('        </notations>');

  if (pos.palmMute) {
    lines.push('        <play><mute>palm</mute></play>');
  }

  lines.push('      </note>');
  return lines.join('\n');
}

function renderRestElement(durationDivs: number, xmlType: string, voiceNumber: number, dotted = false, doubleDotted = false): string {
  const lines = [
    '      <note>',
    '        <rest/>',
    `        <duration>${durationDivs}</duration>`,
    `        <voice>${voiceNumber}</voice>`,
    `        <type>${xmlType}</type>`,
  ];
  if (doubleDotted) {
    lines.push('        <dot/>');
    lines.push('        <dot/>');
  } else if (dotted) {
    lines.push('        <dot/>');
  }
  lines.push('      </note>');
  return lines.join('\n');
}

/**
 * Converts a parsed PowerTab v1.7 document into a unified multi-track MusicXML 3.1
 * `score-partwise` document merging Guitar + Bass sections so alphaTab's Track Picker
 * and Score Mix operate seamlessly over every instrument.
 */
export function convertPowerTabDocumentToMusicXml(doc: PowerTabDocument): string {
  const guitarMeasures = buildSectionMeasures(doc.guitarScore);
  const bassMeasures = buildSectionMeasures(doc.bassScore);
  const totalMeasures = Math.max(1, guitarMeasures.length, bassMeasures.length);

  // Build unified track list: Guitar section tracks first, then Bass section tracks
  const tracks: UnifiedTrackSpec[] = [];
  let nextChannel = 1;
  const allocChannel = (): number => {
    const ch = nextChannel === 10 ? 11 : nextChannel; // Skip GM percussion ch 10
    nextChannel = ch + 1;
    return Math.min(16, ch);
  };

  for (let i = 0; i < doc.guitarScore.guitars.length; i += 1) {
    tracks.push({
      partId: `P${tracks.length + 1}`,
      sectionKind: 'guitar',
      guitarIndexInSection: i,
      guitar: doc.guitarScore.guitars[i],
      midiChannel: allocChannel(),
    });
  }

  for (let i = 0; i < doc.bassScore.guitars.length; i += 1) {
    tracks.push({
      partId: `P${tracks.length + 1}`,
      sectionKind: 'bass',
      guitarIndexInSection: i,
      guitar: doc.bassScore.guitars[i],
      midiChannel: allocChannel(),
    });
  }

  const lines: string[] = [];
  lines.push('<?xml version="1.0" encoding="UTF-8"?>');
  lines.push(
    '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">',
  );
  lines.push('<score-partwise version="3.1">');

  if (doc.header.title) {
    lines.push('  <work>');
    lines.push(`    <work-title>${escapeXml(doc.header.title)}</work-title>`);
    lines.push('  </work>');
  }

  lines.push('  <identification>');
  if (doc.header.artist) {
    lines.push(`    <creator type="composer">${escapeXml(doc.header.artist)}</creator>`);
  }
  if (doc.header.author && doc.header.author !== doc.header.artist) {
    lines.push(`    <creator type="lyricist">${escapeXml(doc.header.author)}</creator>`);
  }
  if (doc.header.copyright) {
    lines.push(`    <rights>${escapeXml(doc.header.copyright)}</rights>`);
  }
  lines.push('  </identification>');

  // Part list
  lines.push('  <part-list>');
  for (const tr of tracks) {
    const defaultProgram = tr.sectionKind === 'bass' ? 33 : 25;
    const midiProgram =
      tr.guitar.preset >= 0 && tr.guitar.preset <= 127 ? tr.guitar.preset + 1 : defaultProgram + 1;
    const volumePct = Math.round((Math.min(127, Math.max(0, tr.guitar.initialVolume)) / 127) * 100);
    const panDeg = Math.round(((Math.min(127, Math.max(0, tr.guitar.pan)) - 64) / 64) * 90);

    lines.push(`    <score-part id="${tr.partId}">`);
    lines.push(`      <part-name>${escapeXml(tr.guitar.description)}</part-name>`);
    lines.push(`      <midi-instrument id="${tr.partId}-I1">`);
    lines.push(`        <midi-channel>${tr.midiChannel}</midi-channel>`);
    lines.push(`        <midi-program>${midiProgram}</midi-program>`);
    lines.push(`        <volume>${volumePct}</volume>`);
    lines.push(`        <pan>${panDeg}</pan>`);
    lines.push('      </midi-instrument>');
    lines.push('    </score-part>');
  }
  lines.push('  </part-list>');

  // Emit each part
  for (let trIdx = 0; trIdx < tracks.length; trIdx += 1) {
    const tr = tracks[trIdx];
    const isPrimaryPart = trIdx === 0;
    const sectionMeasures = tr.sectionKind === 'guitar' ? guitarMeasures : bassMeasures;
    const masterSource = guitarMeasures.length > 0 ? guitarMeasures : bassMeasures;

    lines.push(`  <part id="${tr.partId}">`);

    let currentBeats = 4;
    let currentBeatType = 4;
    let currentFifths = 0;
    let currentMinor = false;

    for (let mIdx = 0; mIdx < totalMeasures; mIdx += 1) {
      const mNum = mIdx + 1;
      const ownMeasure = sectionMeasures[mIdx];
      const masterMeasure = masterSource[mIdx] ?? ownMeasure;

      lines.push(`    <measure number="${mNum}">`);

      // Left barline: repeat start / alternate endings
      const startBar = masterMeasure?.startBarline;
      const endings = masterMeasure?.alternateEndings ?? [];
      const hasRepeatStart = startBar?.type === 'repeatStart';
      const activeEndingNumbers =
        endings.length > 0 ? formatAlternateEndingNumbers(endings[0].numbers) : '';

      if (hasRepeatStart || activeEndingNumbers) {
        lines.push('      <barline location="left">');
        if (hasRepeatStart) {
          lines.push('        <bar-style>heavy-light</bar-style>');
          lines.push('        <repeat direction="forward"/>');
        }
        if (activeEndingNumbers) {
          lines.push(`        <ending number="${activeEndingNumbers}" type="start"/>`);
        }
        lines.push('      </barline>');
      }

      // Attributes on measure 1 or key/time changes
      const nextKey = ownMeasure?.keySignature ?? masterMeasure?.keySignature;
      const nextTime = ownMeasure?.timeSignature ?? masterMeasure?.timeSignature;
      const keyChanged =
        nextKey !== undefined &&
        (nextKey.fifths !== currentFifths || nextKey.isMinor !== currentMinor);
      const timeChanged =
        nextTime !== undefined &&
        (nextTime.beatsPerMeasure !== currentBeats || nextTime.beatAmount !== currentBeatType);

      if (nextKey) {
        currentFifths = nextKey.fifths;
        currentMinor = nextKey.isMinor;
      }
      if (nextTime) {
        currentBeats = nextTime.beatsPerMeasure;
        currentBeatType = nextTime.beatAmount;
      }

      if (mIdx === 0 || keyChanged || timeChanged) {
        lines.push('      <attributes>');
        if (mIdx === 0) {
          lines.push(`        <divisions>${DIVISIONS_PER_QUARTER}</divisions>`);
        }
        if (mIdx === 0 || keyChanged) {
          lines.push('        <key>');
          lines.push(`          <fifths>${currentFifths}</fifths>`);
          lines.push(`          <mode>${currentMinor ? 'minor' : 'major'}</mode>`);
          lines.push('        </key>');
        }
        if (mIdx === 0 || timeChanged) {
          lines.push('        <time>');
          lines.push(`          <beats>${currentBeats}</beats>`);
          lines.push(`          <beat-type>${currentBeatType}</beat-type>`);
          lines.push('        </time>');
        }
        if (mIdx === 0) {
          lines.push('        <clef>');
          lines.push('          <sign>TAB</sign>');
          lines.push('          <line>5</line>');
          lines.push('        </clef>');

          const tuningNotes =
            tr.guitar.tuning.notes.length > 0
              ? tr.guitar.tuning.notes
              : tr.sectionKind === 'bass'
                ? [43, 38, 33, 28]
                : [64, 59, 55, 50, 45, 40];

          lines.push('        <staff-details>');
          lines.push(`          <staff-lines>${tuningNotes.length}</staff-lines>`);
          // MusicXML staff-tuning line="1" is lowest string, line="N" is highest string
          for (let lineNum = 1; lineNum <= tuningNotes.length; lineNum += 1) {
            const midi = tuningNotes[tuningNotes.length - lineNum];
            const p = midiToPitch(midi);
            lines.push(`          <staff-tuning line="${lineNum}">`);
            lines.push(`            <tuning-step>${p.step}</tuning-step>`);
            if (p.alter !== 0) {
              lines.push(`            <tuning-alter>${p.alter}</tuning-alter>`);
            }
            lines.push(`            <tuning-octave>${p.octave}</tuning-octave>`);
            lines.push('          </staff-tuning>');
          }
          if (tr.guitar.capo > 0) {
            lines.push(`          <capo>${tr.guitar.capo}</capo>`);
          }
          lines.push('        </staff-details>');
        }
        lines.push('      </attributes>');
      }

      // Directions (rehearsal marks + tempo markers on primary part)
      if (isPrimaryPart) {
        const rehearsal = masterMeasure?.rehearsalSign;
        if (rehearsal) {
          const label = [rehearsal.letter, rehearsal.description].filter(Boolean).join(' - ');
          if (label) {
            lines.push('      <direction placement="above">');
            lines.push('        <direction-type>');
            lines.push(`          <rehearsal>${escapeXml(label)}</rehearsal>`);
            lines.push('        </direction-type>');
            lines.push('      </direction>');
          }
        }

        const tempos = masterMeasure?.tempoMarkers ?? [];
        if (tempos.length > 0) {
          const bpm = tempos[0].beatsPerMinute;
          lines.push('      <direction placement="above">');
          lines.push('        <direction-type>');
          lines.push('          <metronome>');
          lines.push('            <beat-unit>quarter</beat-unit>');
          lines.push(`            <per-minute>${bpm}</per-minute>`);
          lines.push('          </metronome>');
          lines.push('        </direction-type>');
          lines.push(`        <sound tempo="${bpm}"/>`);
          lines.push('      </direction>');
        } else if (mIdx === 0) {
          // Ensure a clean default initial tempo when none was specified in bar 1
          lines.push('      <direction placement="above">');
          lines.push('        <direction-type>');
          lines.push('          <metronome>');
          lines.push('            <beat-unit>quarter</beat-unit>');
          lines.push('            <per-minute>120</per-minute>');
          lines.push('          </metronome>');
          lines.push('        </direction-type>');
          lines.push('        <sound tempo="120"/>');
          lines.push('      </direction>');
        }
      }

      // Chord harmony symbols for this measure
      const chords = ownMeasure?.chordTexts ?? [];
      for (const ch of chords) {
        const rootPrefix = `${ch.rootStep}${ch.rootAlter === 1 ? '#' : ch.rootAlter === -1 ? 'b' : ''}`;
        const noSlash = ch.displayText.split('/')[0] ?? ch.displayText;
        const kindSuffix = noSlash.startsWith(rootPrefix)
          ? noSlash.slice(rootPrefix.length)
          : '';
        lines.push('      <harmony>');
        lines.push('        <root>');
        lines.push(`          <root-step>${ch.rootStep}</root-step>`);
        if (ch.rootAlter !== 0) {
          lines.push(`          <root-alter>${ch.rootAlter}</root-alter>`);
        }
        lines.push('        </root>');
        if (kindSuffix) {
          lines.push(`        <kind text="${escapeXml(kindSuffix)}">${ch.kind}</kind>`);
        } else {
          lines.push(`        <kind>${ch.kind}</kind>`);
        }
        if (ch.bassStep) {
          lines.push('        <bass>');
          lines.push(`          <bass-step>${ch.bassStep}</bass-step>`);
          if (ch.bassAlter && ch.bassAlter !== 0) {
            lines.push(`          <bass-alter>${ch.bassAlter}</bass-alter>`);
          }
          lines.push('        </bass>');
        }
        lines.push('      </harmony>');
      }

      // Emit Voice 1 (and optional Voice 2 if populated)
      const measureCapacityDivs = Math.max(
        1,
        Math.round((DIVISIONS_PER_QUARTER * 4 * currentBeats) / currentBeatType),
      );
      const voices = ownMeasure?.guitarVoices.get(tr.guitarIndexInSection);
      const v0 = voices ? voices[0].slice().sort((a, b) => a.position - b.position) : [];
      const v1 = voices ? voices[1].slice().sort((a, b) => a.position - b.position) : [];

      if (v0.length === 0) {
        lines.push(renderRestElement(measureCapacityDivs, 'whole', 1));
      } else {
        for (const pos of v0) {
          const divs = computePositionDivisions(pos);
          if (pos.isRest || pos.notes.length === 0) {
            lines.push(
              renderRestElement(
                divs,
                durationTypeToXmlType(pos.durationType),
                1,
                pos.dotted,
                pos.doubleDotted,
              ),
            );
          } else {
            pos.notes.forEach((n, noteIdx) => {
              lines.push(renderNoteElement(n, pos, tr.guitar, divs, 1, noteIdx > 0));
            });
          }
        }
      }

      if (v1.length > 0) {
        const v0Total =
          v0.length === 0
            ? measureCapacityDivs
            : v0.reduce((sum, p) => sum + computePositionDivisions(p), 0);
        lines.push(`      <backup><duration>${v0Total}</duration></backup>`);
        for (const pos of v1) {
          const divs = computePositionDivisions(pos);
          if (pos.isRest || pos.notes.length === 0) {
            lines.push(
              renderRestElement(
                divs,
                durationTypeToXmlType(pos.durationType),
                2,
                pos.dotted,
                pos.doubleDotted,
              ),
            );
          } else {
            pos.notes.forEach((n, noteIdx) => {
              lines.push(renderNoteElement(n, pos, tr.guitar, divs, 2, noteIdx > 0));
            });
          }
        }
      }

      // Right barline: repeat end / double bar / ending stop
      const endBar = masterMeasure?.endBarline;
      const isRepeatEnd = endBar?.type === 'repeatEnd';
      const isDoubleBar = endBar?.type === 'doubleBar' || endBar?.type === 'doubleBarFine';
      if (isRepeatEnd || isDoubleBar || activeEndingNumbers) {
        lines.push('      <barline location="right">');
        if (isRepeatEnd) {
          lines.push('        <bar-style>light-heavy</bar-style>');
        } else if (endBar?.type === 'doubleBarFine') {
          lines.push('        <bar-style>light-heavy</bar-style>');
        } else if (isDoubleBar) {
          lines.push('        <bar-style>light-light</bar-style>');
        }
        if (activeEndingNumbers) {
          lines.push(
            `        <ending number="${activeEndingNumbers}" type="${isRepeatEnd ? 'stop' : 'discontinue'}"/>`,
          );
        }
        if (isRepeatEnd) {
          const times = Math.max(2, endBar?.repeatCount ?? 2);
          lines.push(`        <repeat direction="backward" times="${times}"/>`);
        }
        lines.push('      </barline>');
      }

      lines.push('    </measure>');
    }

    lines.push('  </part>');
  }

  lines.push('</score-partwise>');
  return lines.join('\n');
}
