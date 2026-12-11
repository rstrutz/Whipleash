import { describe, expect, it } from 'vitest';
import { formatDurationSeconds, readAudioTags } from './audioTags';

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const ab = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(ab).set(bytes);
  return ab;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

function encodeSynchsafe(n: number): Uint8Array {
  return new Uint8Array([
    (n >> 21) & 0x7f,
    (n >> 14) & 0x7f,
    (n >> 7) & 0x7f,
    n & 0x7f,
  ]);
}

function makeId3v23TextFrame(id: string, text: string): Uint8Array {
  const payload = concatBytes(new Uint8Array([3]), new TextEncoder().encode(text)); // UTF-8
  const header = new Uint8Array(10);
  header.set(new TextEncoder().encode(id), 0);
  const view = new DataView(header.buffer);
  view.setUint32(4, payload.byteLength, false);
  return concatBytes(header, payload);
}

function makeId3v23ApicFrame(mime: string, imgBytes: Uint8Array): Uint8Array {
  const payload = concatBytes(
    new Uint8Array([0]), // latin1
    new TextEncoder().encode(mime),
    new Uint8Array([0, 3, 0]), // null term + cover front(3) + empty desc null term
    imgBytes,
  );
  const header = new Uint8Array(10);
  header.set(new TextEncoder().encode('APIC'), 0);
  new DataView(header.buffer).setUint32(4, payload.byteLength, false);
  return concatBytes(header, payload);
}

function makeMp4Box(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.byteLength);
  new DataView(out.buffer).setUint32(0, out.byteLength, false);
  for (let i = 0; i < 4; i += 1) {
    out[4 + i] = type.charCodeAt(i);
  }
  out.set(payload, 8);
  return out;
}

describe('audioTags pure-TS metadata reader', () => {
  it('reads ID3v2.3 Title, Artist, BPM, Key, Duration, and APIC embedded cover', () => {
    const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const frames = concatBytes(
      makeId3v23TextFrame('TIT2', 'Neon Drive'),
      makeId3v23TextFrame('TPE1', 'Midnight Echo'),
      makeId3v23TextFrame('TBPM', '124.6'),
      makeId3v23TextFrame('TKEY', 'F#m'),
      makeId3v23TextFrame('TLEN', '215000'),
      makeId3v23ApicFrame('image/png', fakePng),
    );
    const id3Header = concatBytes(
      new TextEncoder().encode('ID3'),
      new Uint8Array([3, 0, 0]), // v2.3.0
      encodeSynchsafe(frames.byteLength),
    );
    const mp3 = concatBytes(id3Header, frames);

    const parsed = readAudioTags(toArrayBuffer(mp3));
    expect(parsed.title).toBe('Neon Drive');
    expect(parsed.metadata.artist).toBe('Midnight Echo');
    expect(parsed.metadata.bpm).toBe(125);
    expect(parsed.metadata.key).toBe('F#m');
    expect(parsed.metadata.duration).toBe('3:35');
    expect(parsed.embeddedCover?.mimeType).toBe('image/png');
    expect(parsed.embeddedCover?.data).toEqual(fakePng);
  });

  it('reads MP4/M4A mvhd duration, ilst tags, tmpo BPM, and covr image', () => {
    // mvhd v0: 4 bytes ver/flags + 4 ctime + 4 mtime + 4 timescale (1000) + 4 duration (185000)
    const mvhdPayload = new Uint8Array(20);
    const mvhdView = new DataView(mvhdPayload.buffer);
    mvhdView.setUint32(12, 1000, false);
    mvhdView.setUint32(16, 185000, false);

    const makeTextDataAtom = (val: string) =>
      makeMp4Box('data', concatBytes(new Uint8Array([0, 0, 0, 1, 0, 0, 0, 0]), new TextEncoder().encode(val)));

    const tmpoData = new Uint8Array([0, 0, 0, 21, 0, 0, 0, 0, 0, 118]); // 118 BPM
    const fakeJpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    const covrData = concatBytes(new Uint8Array([0, 0, 0, 13, 0, 0, 0, 0]), fakeJpg);

    const ilst = makeMp4Box(
      'ilst',
      concatBytes(
        makeMp4Box('\u00a9nam', makeTextDataAtom('Sunset Groove')),
        makeMp4Box('\u00a9ART', makeTextDataAtom('The Cruisers')),
        makeMp4Box('tmpo', makeMp4Box('data', tmpoData)),
        makeMp4Box('covr', makeMp4Box('data', covrData)),
      ),
    );
    const meta = makeMp4Box('meta', concatBytes(new Uint8Array(4), ilst));
    const udta = makeMp4Box('udta', meta);
    const moov = makeMp4Box('moov', concatBytes(makeMp4Box('mvhd', mvhdPayload), udta));
    const ftyp = makeMp4Box('ftyp', new TextEncoder().encode('M4A \x00\x00\x00\x00'));
    const mp4 = concatBytes(ftyp, moov);

    const parsed = readAudioTags(toArrayBuffer(mp4));
    expect(parsed.title).toBe('Sunset Groove');
    expect(parsed.metadata.artist).toBe('The Cruisers');
    expect(parsed.metadata.bpm).toBe(118);
    expect(parsed.metadata.duration).toBe('3:05');
    expect(parsed.embeddedCover?.mimeType).toBe('image/jpeg');
    expect(parsed.embeddedCover?.data).toEqual(fakeJpg);
  });

  it('reads FLAC STREAMINFO duration and VORBIS_COMMENT metadata', () => {
    // STREAMINFO (34 bytes): sampleRate = 44100, totalSamples = 44100 * 142 (2:22)
    const si = new Uint8Array(34);
    const sr = 44100;
    const totalSamples = 44100 * 142;
    si[10] = (sr >> 12) & 0xff;
    si[11] = (sr >> 4) & 0xff;
    si[12] = ((sr & 0x0f) << 4) | 0;
    si[13] = 0;
    new DataView(si.buffer).setUint32(14, totalSamples, false);

    const makeCommentBlock = (comments: string[]) => {
      const vendor = new TextEncoder().encode('whipleash');
      const parts: Uint8Array[] = [];
      const vLen = new Uint8Array(4);
      new DataView(vLen.buffer).setUint32(0, vendor.byteLength, true);
      parts.push(vLen, vendor);
      const countBuf = new Uint8Array(4);
      new DataView(countBuf.buffer).setUint32(0, comments.length, true);
      parts.push(countBuf);
      for (const c of comments) {
        const b = new TextEncoder().encode(c);
        const l = new Uint8Array(4);
        new DataView(l.buffer).setUint32(0, b.byteLength, true);
        parts.push(l, b);
      }
      return concatBytes(...parts);
    };

    const vc = makeCommentBlock([
      'TITLE=Acoustic Morning',
      'ARTIST=Solo Folk',
      'BPM=96',
      'INITIALKEY=G',
    ]);

    const makeMetaHeader = (type: number, isLast: boolean, len: number) =>
      new Uint8Array([(isLast ? 0x80 : 0) | type, (len >> 16) & 0xff, (len >> 8) & 0xff, len & 0xff]);

    const flac = concatBytes(
      new TextEncoder().encode('fLaC'),
      makeMetaHeader(0, false, si.byteLength),
      si,
      makeMetaHeader(4, true, vc.byteLength),
      vc,
    );

    const parsed = readAudioTags(toArrayBuffer(flac));
    expect(parsed.title).toBe('Acoustic Morning');
    expect(parsed.metadata.artist).toBe('Solo Folk');
    expect(parsed.metadata.bpm).toBe(96);
    expect(parsed.metadata.key).toBe('G');
    expect(parsed.metadata.duration).toBe('2:22');
  });

  it('formats durations cleanly and ignores unknown binary payloads safely', () => {
    expect(formatDurationSeconds(65)).toBe('1:05');
    expect(formatDurationSeconds(3661)).toBe('61:01');
    expect(formatDurationSeconds(0)).toBeUndefined();
    expect(readAudioTags(new Uint8Array([1, 2, 3, 4]).buffer)).toEqual({ metadata: {} });
  });
});
