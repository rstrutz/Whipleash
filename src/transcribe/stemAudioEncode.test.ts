// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  buildOpusHeadPacket,
  buildOpusTagsPacket,
  computeOggCrc32,
  encodeStereoStemForLocalCache,
  muxOpusPacketsToOgg,
  resampleStereoLinear,
} from './stemAudioEncode';

describe('stemAudioEncode (RFC 7845 Ogg Opus muxer & WAV fallback)', () => {
  it('builds valid OpusHead and OpusTags packets and muxes Ogg pages with valid CRC-32 and EOS flag', () => {
    const head = buildOpusHeadPacket(2, 48000, 312);
    expect(new TextDecoder().decode(head.subarray(0, 8))).toBe('OpusHead');
    expect(head[8]).toBe(1); // version
    expect(head[9]).toBe(2); // stereo

    const tags = buildOpusTagsPacket('Whipleash');
    expect(new TextDecoder().decode(tags.subarray(0, 8))).toBe('OpusTags');

    const ogg = muxOpusPacketsToOgg(
      [
        { data: new Uint8Array([0xfc, 0x01, 0x02, 0x03]), durationSamples: 960 },
        { data: new Uint8Array([0xfc, 0x04, 0x05, 0x06]), durationSamples: 960 },
      ],
      { channels: 2, inputSampleRate: 48000, preSkip: 312 },
    );

    // Page 0 starts with "OggS" + BOS flag (0x02)
    expect(new TextDecoder().decode(ogg.subarray(0, 4))).toBe('OggS');
    expect(ogg[5]).toBe(0x02);

    // Verify CRC-32 of Page 0
    const segCount0 = ogg[26];
    let payload0 = 0;
    for (let i = 0; i < segCount0; i += 1) payload0 += ogg[27 + i];
    const page0Len = 27 + segCount0 + payload0;
    const page0Copy = ogg.slice(0, page0Len);
    const storedCrc = new DataView(page0Copy.buffer).getUint32(22, true);
    page0Copy.fill(0, 22, 26);
    expect(computeOggCrc32(page0Copy)).toBe(storedCrc);

    // Walk pages to verify Page 2 carries EOS flag (0x04) and exact granule = 312 + 1920 = 2232
    let offset = 0;
    let lastHeaderType = 0;
    let lastGranule = 0n;
    let pageCount = 0;
    while (offset < ogg.byteLength) {
      expect(new TextDecoder().decode(ogg.subarray(offset, offset + 4))).toBe('OggS');
      lastHeaderType = ogg[offset + 5];
      const dv = new DataView(ogg.buffer, ogg.byteOffset + offset);
      lastGranule = BigInt(dv.getUint32(6, true)) | (BigInt(dv.getUint32(10, true)) << 32n);
      const segs = ogg[offset + 26];
      let body = 0;
      for (let i = 0; i < segs; i += 1) body += ogg[offset + 27 + i];
      offset += 27 + segs + body;
      pageCount += 1;
    }
    expect(pageCount).toBe(3);
    expect(lastHeaderType & 0x04).toBe(0x04);
    expect(lastGranule).toBe(2232n);
  });

  it('resamples stereo PCM cleanly from 44.1 kHz to 48 kHz', () => {
    const n = 441;
    const left = new Float32Array(n).fill(0.5);
    const right = new Float32Array(n).fill(-0.25);
    const res = resampleStereoLinear(left, right, 44100, 48000);
    expect(res.left.length).toBe(480);
    expect(res.left[240]).toBeCloseTo(0.5, 4);
    expect(res.right[240]).toBeCloseTo(-0.25, 4);
  });

  it('falls back cleanly to 16-bit stereo WAV when WebCodecs Opus is unavailable', async () => {
    const left = new Float32Array(441).fill(0.25);
    const right = new Float32Array(441).fill(-0.25);
    const encoded = await encodeStereoStemForLocalCache(left, right, 44100, { forceWav: true });
    expect(encoded.codec).toBe('wav-pcm16');
    expect(encoded.mimeType).toBe('audio/wav');
    expect(new TextDecoder().decode(encoded.bytes.subarray(0, 4))).toBe('RIFF');
    expect(encoded.bytes.byteLength).toBe(44 + 441 * 4);
  });
});
