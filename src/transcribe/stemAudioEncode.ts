import { encodeStereoPcmToWavBytes } from './engine/stemDsp';
import type { StoredStemCodec } from '../utils/stemStorage';

const OPUS_SAMPLE_RATE = 48_000;
const OPUS_BITRATE_BPS = 128_000;
const OPUS_PRE_SKIP_SAMPLES = 312;
const OPUS_FRAME_SAMPLES = 960; // 20 ms @ 48 kHz
const OPUS_PACKETS_PER_PAGE = 50; // ~1 s per Ogg page

export interface EncodedStemAudio {
  bytes: Uint8Array;
  codec: StoredStemCodec;
  mimeType: string;
  sampleRate: number;
}

// ---------------------------------------------------------------------------
// Pure-TS RFC 3533 / RFC 7845 Ogg Opus Muxer
// ---------------------------------------------------------------------------

const OGG_CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let r = i << 24;
    for (let j = 0; j < 8; j += 1) {
      r = (r & 0x80000000) !== 0 ? ((r << 1) ^ 0x04c11db7) >>> 0 : (r << 1) >>> 0;
    }
    table[i] = r >>> 0;
  }
  return table;
})();

export function computeOggCrc32(bytes: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = ((crc << 8) ^ OGG_CRC_TABLE[((crc >>> 24) ^ bytes[i]) & 0xff]) >>> 0;
  }
  return crc >>> 0;
}

export function buildOpusHeadPacket(
  channels = 2,
  inputSampleRate = OPUS_SAMPLE_RATE,
  preSkip = OPUS_PRE_SKIP_SAMPLES,
): Uint8Array {
  const packet = new Uint8Array(19);
  // "OpusHead"
  packet.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64], 0);
  const view = new DataView(packet.buffer);
  packet[8] = 1; // version
  packet[9] = channels;
  view.setUint16(10, preSkip, true);
  view.setUint32(12, inputSampleRate, true);
  view.setInt16(16, 0, true); // output gain 0 dB
  packet[18] = 0; // channel mapping family 0 (mono/stereo)
  return packet;
}

export function buildOpusTagsPacket(vendor = 'Whipleash'): Uint8Array {
  const vendorBytes = new TextEncoder().encode(vendor);
  const packet = new Uint8Array(8 + 4 + vendorBytes.length + 4);
  // "OpusTags"
  packet.set([0x4f, 0x70, 0x75, 0x73, 0x54, 0x61, 0x67, 0x73], 0);
  const view = new DataView(packet.buffer);
  view.setUint32(8, vendorBytes.length, true);
  packet.set(vendorBytes, 12);
  view.setUint32(12 + vendorBytes.length, 0, true); // 0 user comments
  return packet;
}

function buildOggPage(options: {
  packets: readonly Uint8Array[];
  granulePosition: bigint;
  serialNumber: number;
  pageSequence: number;
  headerType: number;
}): Uint8Array {
  const { packets, granulePosition, serialNumber, pageSequence, headerType } = options;
  const lacing: number[] = [];
  let payloadBytes = 0;

  for (const pkt of packets) {
    payloadBytes += pkt.byteLength;
    let rem = pkt.byteLength;
    while (rem >= 255) {
      lacing.push(255);
      rem -= 255;
    }
    lacing.push(rem);
  }

  const headerSize = 27 + lacing.length;
  const page = new Uint8Array(headerSize + payloadBytes);
  const view = new DataView(page.buffer);

  // "OggS"
  page.set([0x4f, 0x67, 0x67, 0x53], 0);
  page[4] = 0; // stream structure version
  page[5] = headerType & 0xff;
  view.setUint32(6, Number(granulePosition & 0xffffffffn), true);
  view.setUint32(10, Number((granulePosition >> 32n) & 0xffffffffn), true);
  view.setUint32(14, serialNumber >>> 0, true);
  view.setUint32(18, pageSequence >>> 0, true);
  view.setUint32(22, 0, true); // CRC placeholder
  page[26] = lacing.length & 0xff;
  for (let i = 0; i < lacing.length; i += 1) {
    page[27 + i] = lacing[i];
  }

  let offset = headerSize;
  for (const pkt of packets) {
    page.set(pkt, offset);
    offset += pkt.byteLength;
  }

  const crc = computeOggCrc32(page);
  view.setUint32(22, crc, true);
  return page;
}

/**
 * Muxes raw Opus frame packets (each representing `packetDurationSamples` @ 48 kHz)
 * into a standards-compliant RFC 7845 Ogg Opus stream.
 */
export function muxOpusPacketsToOgg(
  packets: readonly { data: Uint8Array; durationSamples: number }[],
  options?: {
    channels?: number;
    inputSampleRate?: number;
    preSkip?: number;
    serialNumber?: number;
  },
): Uint8Array {
  const channels = options?.channels ?? 2;
  const inputSampleRate = options?.inputSampleRate ?? OPUS_SAMPLE_RATE;
  const preSkip = options?.preSkip ?? OPUS_PRE_SKIP_SAMPLES;
  const serialNumber = options?.serialNumber ?? 0x574c5331; // "WLS1"

  const pages: Uint8Array[] = [];
  let seq = 0;

  // Page 0: BOS OpusHead
  pages.push(
    buildOggPage({
      packets: [buildOpusHeadPacket(channels, inputSampleRate, preSkip)],
      granulePosition: 0n,
      serialNumber,
      pageSequence: seq++,
      headerType: 0x02,
    }),
  );

  // Page 1: OpusTags
  pages.push(
    buildOggPage({
      packets: [buildOpusTagsPacket('Whipleash')],
      granulePosition: 0n,
      serialNumber,
      pageSequence: seq++,
      headerType: 0x00,
    }),
  );

  let granule = BigInt(preSkip);
  let i = 0;
  while (i < packets.length) {
    const batch: Uint8Array[] = [];
    let segmentCount = 0;
    while (i < packets.length && batch.length < OPUS_PACKETS_PER_PAGE) {
      const pkt = packets[i];
      const segsNeeded = Math.floor(pkt.data.byteLength / 255) + 1;
      if (batch.length > 0 && segmentCount + segsNeeded > 255) {
        break;
      }
      batch.push(pkt.data);
      segmentCount += segsNeeded;
      granule += BigInt(Math.max(1, Math.round(pkt.durationSamples)));
      i += 1;
    }

    const isLast = i >= packets.length;
    pages.push(
      buildOggPage({
        packets: batch,
        granulePosition: granule,
        serialNumber,
        pageSequence: seq++,
        headerType: isLast ? 0x04 : 0x00,
      }),
    );
  }

  let totalLen = 0;
  for (const p of pages) totalLen += p.byteLength;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const p of pages) {
    out.set(p, pos);
    pos += p.byteLength;
  }
  return out;
}

/**
 * Linear stereo resampler (`44.1 kHz -> 48 kHz`) for fast WebCodecs Opus encoding.
 */
export function resampleStereoLinear(
  left: Float32Array,
  right: Float32Array,
  srcRate: number,
  dstRate: number,
): { left: Float32Array; right: Float32Array } {
  const n = Math.min(left.length, right.length);
  if (n === 0 || srcRate === dstRate) {
    return { left: left.subarray(0, n), right: right.subarray(0, n) };
  }
  const outLen = Math.max(1, Math.round((n * dstRate) / srcRate));
  const outL = new Float32Array(outLen);
  const outR = new Float32Array(outLen);
  const ratio = srcRate / dstRate;

  for (let i = 0; i < outLen; i += 1) {
    const pos = i * ratio;
    const i0 = Math.min(n - 1, Math.floor(pos));
    const i1 = Math.min(n - 1, i0 + 1);
    const frac = pos - i0;
    const w0 = 1 - frac;
    outL[i] = left[i0] * w0 + left[i1] * frac;
    outR[i] = right[i0] * w0 + right[i1] * frac;
  }
  return { left: outL, right: outR };
}

function canPlayOggOpusInBrowser(): boolean {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return false;
  }
  try {
    const audio = document.createElement('audio');
    if (typeof audio.canPlayType !== 'function') return false;
    const support = audio.canPlayType('audio/ogg; codecs="opus"');
    return support === 'probably' || support === 'maybe';
  } catch {
    return false;
  }
}

interface WebCodecsAudioEncoderLike {
  configure(config: {
    codec: string;
    sampleRate: number;
    numberOfChannels: number;
    bitrate?: number;
  }): void;
  encode(data: unknown): void;
  flush(): Promise<void>;
  close(): void;
}

interface WebCodecsAudioEncoderCtorLike {
  new (init: {
    output: (chunk: { byteLength: number; duration?: number | null; copyTo(dest: Uint8Array): void }) => void;
    error: (err: unknown) => void;
  }): WebCodecsAudioEncoderLike;
  isConfigSupported(config: {
    codec: string;
    sampleRate: number;
    numberOfChannels: number;
    bitrate?: number;
  }): Promise<{ supported?: boolean }>;
}

interface WebCodecsAudioDataCtorLike {
  new (init: {
    format: 'f32-planar';
    sampleRate: number;
    numberOfFrames: number;
    numberOfChannels: number;
    timestamp: number;
    data: Float32Array;
  }): { close(): void };
}

let cachedOpusSupportPromise: Promise<boolean> | null = null;

export async function isLocalOpusEncodingSupported(): Promise<boolean> {
  if (cachedOpusSupportPromise) return cachedOpusSupportPromise;
  cachedOpusSupportPromise = (async () => {
    if (!canPlayOggOpusInBrowser()) return false;
    const g = globalThis as unknown as {
      AudioEncoder?: WebCodecsAudioEncoderCtorLike;
      AudioData?: WebCodecsAudioDataCtorLike;
    };
    if (typeof g.AudioEncoder !== 'function' || typeof g.AudioData !== 'function') {
      return false;
    }
    try {
      const check = await g.AudioEncoder.isConfigSupported({
        codec: 'opus',
        sampleRate: OPUS_SAMPLE_RATE,
        numberOfChannels: 2,
        bitrate: OPUS_BITRATE_BPS,
      });
      return check?.supported === true;
    } catch {
      return false;
    }
  })();
  return cachedOpusSupportPromise;
}

/**
 * Compresses a stereo 44.1 kHz stem locally using WebCodecs Ogg Opus (~3.8 MB per 4 min stem)
 * when both `AudioEncoder('opus')` and `audio/ogg; codecs="opus"` playback are available;
 * falls back cleanly to standard 16-bit stereo WAV otherwise.
 */
export async function encodeStereoStemForLocalCache(
  left: Float32Array,
  right: Float32Array,
  sampleRate = 44100,
  options?: { forceWav?: boolean },
): Promise<EncodedStemAudio> {
  if (!options?.forceWav && (await isLocalOpusEncodingSupported())) {
    try {
      const g = globalThis as unknown as {
        AudioEncoder: WebCodecsAudioEncoderCtorLike;
        AudioData: WebCodecsAudioDataCtorLike;
      };
      const resampled = resampleStereoLinear(left, right, sampleRate, OPUS_SAMPLE_RATE);
      const totalFrames = resampled.left.length;
      const packets: Array<{ data: Uint8Array; durationSamples: number }> = [];
      let encodeError: unknown = null;

      const encoder = new g.AudioEncoder({
        output: (chunk) => {
          const buf = new Uint8Array(chunk.byteLength);
          chunk.copyTo(buf);
          const durSamples =
            typeof chunk.duration === 'number' && chunk.duration > 0
              ? Math.round((chunk.duration / 1_000_000) * OPUS_SAMPLE_RATE)
              : OPUS_FRAME_SAMPLES;
          packets.push({ data: buf, durationSamples: durSamples });
        },
        error: (err) => {
          encodeError = err;
        },
      });

      try {
        encoder.configure({
          codec: 'opus',
          sampleRate: OPUS_SAMPLE_RATE,
          numberOfChannels: 2,
          bitrate: OPUS_BITRATE_BPS,
        });

        const chunkFrames = OPUS_FRAME_SAMPLES * 25; // 0.5 s batches
        for (let offset = 0; offset < totalFrames; offset += chunkFrames) {
          if (encodeError) throw encodeError;
          const count = Math.min(chunkFrames, totalFrames - offset);
          const planar = new Float32Array(count * 2);
          planar.set(resampled.left.subarray(offset, offset + count), 0);
          planar.set(resampled.right.subarray(offset, offset + count), count);
          const timestampUs = Math.round((offset / OPUS_SAMPLE_RATE) * 1_000_000);
          const audioData = new g.AudioData({
            format: 'f32-planar',
            sampleRate: OPUS_SAMPLE_RATE,
            numberOfFrames: count,
            numberOfChannels: 2,
            timestamp: timestampUs,
            data: planar,
          });
          try {
            encoder.encode(audioData);
          } finally {
            audioData.close();
          }
        }

        await encoder.flush();
        if (encodeError) throw encodeError;
      } finally {
        try {
          encoder.close();
        } catch {
          // Ignore encoder close errors
        }
      }

      if (packets.length > 0) {
        const oggBytes = muxOpusPacketsToOgg(packets, {
          channels: 2,
          inputSampleRate: OPUS_SAMPLE_RATE,
          preSkip: OPUS_PRE_SKIP_SAMPLES,
        });
        return {
          bytes: oggBytes,
          codec: 'opus-ogg',
          mimeType: 'audio/ogg; codecs=opus',
          sampleRate: OPUS_SAMPLE_RATE,
        };
      }
    } catch {
      // Fall through cleanly to 16-bit WAV fallback
    }
  }

  const wavBuffer = encodeStereoPcmToWavBytes(left, right, sampleRate);
  return {
    bytes: new Uint8Array(wavBuffer),
    codec: 'wav-pcm16',
    mimeType: 'audio/wav',
    sampleRate,
  };
}
