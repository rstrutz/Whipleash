import type { SongMetadata } from '../../db/schema';
import { normalizeKeyToCanonical } from '../../music/pitch';

export interface EmbeddedAudioCover {
  data: Uint8Array;
  mimeType: string;
}

export interface AudioTagHarvestResult {
  title?: string;
  metadata: Partial<SongMetadata>;
  embeddedCover?: EmbeddedAudioCover;
}

export function formatDurationSeconds(seconds: number): string | undefined {
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > 36000) return undefined;
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function readAscii(bytes: Uint8Array, start: number, len: number): string {
  if (start < 0 || start + len > bytes.byteLength) return '';
  let out = '';
  for (let i = 0; i < len; i += 1) {
    out += String.fromCharCode(bytes[start + i]);
  }
  return out;
}

function readUint32BE(bytes: Uint8Array, off: number): number {
  if (off < 0 || off + 4 > bytes.byteLength) return 0;
  return (
    ((bytes[off] << 24) | (bytes[off + 1] << 16) | (bytes[off + 2] << 8) | bytes[off + 3]) >>> 0
  );
}

function readUint32LE(bytes: Uint8Array, off: number): number {
  if (off < 0 || off + 4 > bytes.byteLength) return 0;
  return (
    (bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24)) >>> 0
  );
}

function readUint24BE(bytes: Uint8Array, off: number): number {
  if (off < 0 || off + 3 > bytes.byteLength) return 0;
  return (bytes[off] << 16) | (bytes[off + 1] << 8) | bytes[off + 2];
}

function readSyncsafe32(bytes: Uint8Array, off: number): number {
  if (off < 0 || off + 4 > bytes.byteLength) return 0;
  return (
    ((bytes[off] & 0x7f) << 21) |
    ((bytes[off + 1] & 0x7f) << 14) |
    ((bytes[off + 2] & 0x7f) << 7) |
    (bytes[off + 3] & 0x7f)
  );
}

function decodeId3Text(encoding: number, payload: Uint8Array): string {
  if (payload.byteLength === 0) return '';
  try {
    if (encoding === 3) {
      return new TextDecoder('utf-8').decode(payload).replace(/\0+$/, '').trim();
    }
    if (encoding === 1) {
      if (payload.byteLength >= 2 && payload[0] === 0xfe && payload[1] === 0xff) {
        return new TextDecoder('utf-16be').decode(payload.subarray(2)).replace(/\0+$/, '').trim();
      }
      const start = payload.byteLength >= 2 && payload[0] === 0xff && payload[1] === 0xfe ? 2 : 0;
      return new TextDecoder('utf-16le').decode(payload.subarray(start)).replace(/\0+$/, '').trim();
    }
    if (encoding === 2) {
      return new TextDecoder('utf-16be').decode(payload).replace(/\0+$/, '').trim();
    }
  } catch {
    // Fall back to Latin-1 below
  }
  let out = '';
  for (let i = 0; i < payload.byteLength; i += 1) {
    if (payload[i] === 0) break;
    out += String.fromCharCode(payload[i]);
  }
  return out.trim();
}

function sanitizeTagBpm(raw: string | number): number | undefined {
  const num = typeof raw === 'number' ? raw : Number(String(raw).replace(/[^\d.]/g, ''));
  if (!Number.isFinite(num)) return undefined;
  const rounded = Math.round(num);
  return rounded >= 30 && rounded <= 300 ? rounded : undefined;
}

function sanitizeTagKey(raw: string): string | undefined {
  const cleaned = raw.trim().replace(/^([A-Ga-gHh][#b♯♭]?)mi$/, '$1m');
  if (!cleaned) return undefined;
  const notation = /^H/i.test(cleaned) ? 'euro' : 'intl';
  const canonical = normalizeKeyToCanonical(cleaned, notation);
  if (!canonical || canonical.length > 12) return undefined;
  if (!/^[A-G][#b]?(?:m|min|minor|maj|major|dim|aug)?$/i.test(canonical)) return undefined;
  return canonical;
}

function sniffImageMime(data: Uint8Array, hint?: string): string | null {
  if (data.byteLength < 4) return null;
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return 'image/png';
  if (
    data.byteLength >= 12 &&
    readAscii(data, 0, 4) === 'RIFF' &&
    readAscii(data, 8, 4) === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (readAscii(data, 0, 3) === 'GIF') return 'image/gif';
  const lower = (hint ?? '').toLowerCase();
  if (lower === 'image/jpeg' || lower === 'image/jpg' || lower === 'jpg') return 'image/jpeg';
  if (lower === 'image/png' || lower === 'png') return 'image/png';
  if (lower === 'image/webp') return 'image/webp';
  return null;
}

// ---------------------------------------------------------------------------
// 1. ID3v2 (v2.2 / v2.3 / v2.4)
// ---------------------------------------------------------------------------

function parseId3v2(bytes: Uint8Array, startOffset = 0): AudioTagHarvestResult | null {
  if (startOffset + 10 > bytes.byteLength) return null;
  if (readAscii(bytes, startOffset, 3) !== 'ID3') return null;

  const majorVer = bytes[startOffset + 3];
  if (majorVer < 2 || majorVer > 4) return null;
  const flags = bytes[startOffset + 5];
  const tagSize = readSyncsafe32(bytes, startOffset + 6);
  const tagEnd = Math.min(bytes.byteLength, startOffset + 10 + tagSize);

  let pos = startOffset + 10;
  // Skip extended header in v2.3 / v2.4 if present
  if ((flags & 0x40) !== 0 && pos + 4 <= tagEnd) {
    const extSize = majorVer === 4 ? readSyncsafe32(bytes, pos) : readUint32BE(bytes, pos) + 4;
    pos += Math.max(4, extSize);
  }

  const result: AudioTagHarvestResult = { metadata: {} };
  const frameHeaderLen = majorVer === 2 ? 6 : 10;

  while (pos + frameHeaderLen <= tagEnd) {
    if (bytes[pos] === 0) break;

    const frameId = readAscii(bytes, pos, majorVer === 2 ? 3 : 4);
    if (!/^[A-Z0-9]{3,4}$/.test(frameId)) break;

    const frameSize =
      majorVer === 2
        ? readUint24BE(bytes, pos + 3)
        : majorVer === 4
          ? readSyncsafe32(bytes, pos + 4)
          : readUint32BE(bytes, pos + 4);

    if (frameSize <= 0 || pos + frameHeaderLen + frameSize > tagEnd) break;

    const bodyStart = pos + frameHeaderLen;
    const body = bytes.subarray(bodyStart, bodyStart + frameSize);
    pos = bodyStart + frameSize;

    if (frameId === 'TIT2' || frameId === 'TT2') {
      const title = decodeId3Text(body[0], body.subarray(1));
      if (title) result.title = title;
    } else if (frameId === 'TPE1' || frameId === 'TP1') {
      const artist = decodeId3Text(body[0], body.subarray(1));
      if (artist) result.metadata.artist = artist;
    } else if (frameId === 'TBPM' || frameId === 'TBP') {
      const bpm = sanitizeTagBpm(decodeId3Text(body[0], body.subarray(1)));
      if (bpm !== undefined) result.metadata.bpm = bpm;
    } else if (frameId === 'TKEY' || frameId === 'TKE') {
      const key = sanitizeTagKey(decodeId3Text(body[0], body.subarray(1)));
      if (key) result.metadata.key = key;
    } else if (frameId === 'TLEN' || frameId === 'TLE') {
      const ms = Number(decodeId3Text(body[0], body.subarray(1)));
      const dur = Number.isFinite(ms) ? formatDurationSeconds(ms / 1000) : undefined;
      if (dur) result.metadata.duration = dur;
    } else if ((frameId === 'APIC' || frameId === 'PIC') && !result.embeddedCover && body.byteLength > 10) {
      const encoding = body[0];
      let cursor = 1;
      let mimeHint = '';
      if (frameId === 'PIC') {
        mimeHint = readAscii(body, cursor, 3);
        cursor += 3;
      } else {
        const mimeEnd = body.indexOf(0, cursor);
        if (mimeEnd === -1) continue;
        mimeHint = readAscii(body, cursor, mimeEnd - cursor);
        cursor = mimeEnd + 1;
      }
      // Picture type byte
      cursor += 1;
      // Description (null-terminated: 2 null bytes for UTF-16, 1 null byte for ISO/UTF-8)
      if (encoding === 1 || encoding === 2) {
        while (cursor + 1 < body.byteLength) {
          if (body[cursor] === 0 && body[cursor + 1] === 0) {
            cursor += 2;
            break;
          }
          cursor += 2;
        }
      } else {
        const descEnd = body.indexOf(0, cursor);
        if (descEnd === -1) continue;
        cursor = descEnd + 1;
      }
      if (cursor < body.byteLength) {
        const imgBytes = body.slice(cursor);
        const mime = sniffImageMime(imgBytes, mimeHint);
        if (mime) {
          result.embeddedCover = { data: imgBytes, mimeType: mime };
        }
      }
    }
  }

  return result;
}

// ---------------------------------------------------------------------------
// 2. MP4 / M4A (`ftyp` + `moov` -> `mvhd` & `udta/meta/ilst`)
// ---------------------------------------------------------------------------

function parseMp4Container(bytes: Uint8Array): AudioTagHarvestResult | null {
  if (bytes.byteLength < 12 || readAscii(bytes, 4, 4) !== 'ftyp') return null;

  const result: AudioTagHarvestResult = { metadata: {} };
  const decoder = new TextDecoder('utf-8');

  const walkBoxes = (start: number, end: number, depth: number): void => {
    if (depth > 8) return;
    let offset = start;
    while (offset + 8 <= end) {
      let boxSize = readUint32BE(bytes, offset);
      const boxType = readAscii(bytes, offset + 4, 4);
      let headerSize = 8;

      if (boxSize === 1 && offset + 16 <= end) {
        const hi = readUint32BE(bytes, offset + 8);
        const lo = readUint32BE(bytes, offset + 12);
        boxSize = hi * 4294967296 + lo;
        headerSize = 16;
      } else if (boxSize === 0) {
        boxSize = end - offset;
      }

      if (boxSize < headerSize || offset + boxSize > end) break;
      const bodyStart = offset + headerSize;
      const boxEnd = offset + boxSize;

      if (boxType === 'moov' || boxType === 'udta' || boxType === 'ilst') {
        walkBoxes(bodyStart, boxEnd, depth + 1);
      } else if (boxType === 'meta') {
        // FullBox: 4 bytes version+flags before child boxes
        if (bodyStart + 4 <= boxEnd) {
          walkBoxes(bodyStart + 4, boxEnd, depth + 1);
        }
      } else if (boxType === 'mvhd' && bodyStart + 20 <= boxEnd) {
        const version = bytes[bodyStart];
        if (version === 0 && bodyStart + 20 <= boxEnd) {
          const timescale = readUint32BE(bytes, bodyStart + 12);
          const duration = readUint32BE(bytes, bodyStart + 16);
          if (timescale > 0 && duration > 0) {
            const dur = formatDurationSeconds(duration / timescale);
            if (dur) result.metadata.duration = dur;
          }
        } else if (version === 1 && bodyStart + 32 <= boxEnd) {
          const timescale = readUint32BE(bytes, bodyStart + 20);
          const durHi = readUint32BE(bytes, bodyStart + 24);
          const durLo = readUint32BE(bytes, bodyStart + 28);
          const duration = durHi * 4294967296 + durLo;
          if (timescale > 0 && duration > 0) {
            const dur = formatDurationSeconds(duration / timescale);
            if (dur) result.metadata.duration = dur;
          }
        }
      } else if (
        boxType === '\xA9nam' ||
        boxType === '\xA9ART' ||
        boxType === 'tmpo' ||
        boxType === 'covr'
      ) {
        // Locate nested `data` box (8-byte header + 4-byte type + 4-byte locale)
        let sub = bodyStart;
        while (sub + 16 <= boxEnd) {
          const subSize = readUint32BE(bytes, sub);
          const subType = readAscii(bytes, sub + 4, 4);
          if (subSize < 16 || sub + subSize > boxEnd) break;
          if (subType === 'data') {
            const payload = bytes.subarray(sub + 16, sub + subSize);
            if (boxType === '\xA9nam') {
              const title = decoder.decode(payload).trim();
              if (title) result.title = title;
            } else if (boxType === '\xA9ART') {
              const artist = decoder.decode(payload).trim();
              if (artist) result.metadata.artist = artist;
            } else if (boxType === 'tmpo' && payload.byteLength >= 2) {
              const bpmVal =
                payload.byteLength >= 4
                  ? readUint32BE(payload, 0)
                  : (payload[0] << 8) | payload[1];
              const bpm = sanitizeTagBpm(bpmVal);
              if (bpm !== undefined) result.metadata.bpm = bpm;
            } else if (boxType === 'covr' && !result.embeddedCover) {
              const imgBytes = payload.slice();
              const mime = sniffImageMime(imgBytes);
              if (mime) {
                result.embeddedCover = { data: imgBytes, mimeType: mime };
              }
            }
            break;
          }
          sub += subSize;
        }
      } else if (boxType === '----') {
        // Freeform iTunes atom (mean + name + data)
        let name = '';
        let dataText = '';
        let sub = bodyStart;
        while (sub + 12 <= boxEnd) {
          const subSize = readUint32BE(bytes, sub);
          const subType = readAscii(bytes, sub + 4, 4);
          if (subSize < 12 || sub + subSize > boxEnd) break;
          if (subType === 'name') {
            name = decoder.decode(bytes.subarray(sub + 12, sub + subSize)).trim().toLowerCase();
          } else if (subType === 'data' && subSize >= 16) {
            dataText = decoder.decode(bytes.subarray(sub + 16, sub + subSize)).trim();
          }
          sub += subSize;
        }
        if (name && dataText) {
          if (name === 'initialkey' || name === 'key') {
            const key = sanitizeTagKey(dataText);
            if (key && !result.metadata.key) result.metadata.key = key;
          } else if (name === 'bpm' || name === 'tempo') {
            const bpm = sanitizeTagBpm(dataText);
            if (bpm !== undefined && result.metadata.bpm === undefined) result.metadata.bpm = bpm;
          }
        }
      }

      offset = boxEnd;
    }
  };

  walkBoxes(0, bytes.byteLength, 0);
  return result;
}

// ---------------------------------------------------------------------------
// 3. Vorbis Comments (FLAC `fLaC` & Ogg Vorbis `OggS`)
// ---------------------------------------------------------------------------

function applyVorbisCommentBlock(
  bytes: Uint8Array,
  start: number,
  end: number,
  target: AudioTagHarvestResult,
): void {
  const decoder = new TextDecoder('utf-8');
  let pos = start;
  if (pos + 4 > end) return;
  const vendorLen = readUint32LE(bytes, pos);
  pos += 4 + vendorLen;
  if (pos + 4 > end) return;
  const count = readUint32LE(bytes, pos);
  pos += 4;

  for (let i = 0; i < count && i < 256 && pos + 4 <= end; i += 1) {
    const entryLen = readUint32LE(bytes, pos);
    pos += 4;
    if (pos + entryLen > end) break;
    const entry = decoder.decode(bytes.subarray(pos, pos + entryLen));
    pos += entryLen;

    const eqIdx = entry.indexOf('=');
    if (eqIdx <= 0) continue;
    const field = entry.slice(0, eqIdx).trim().toUpperCase();
    const value = entry.slice(eqIdx + 1).trim();
    if (!value) continue;

    if (field === 'TITLE' && !target.title) {
      target.title = value;
    } else if (field === 'ARTIST' && !target.metadata.artist) {
      target.metadata.artist = value;
    } else if ((field === 'BPM' || field === 'TEMPO') && target.metadata.bpm === undefined) {
      const bpm = sanitizeTagBpm(value);
      if (bpm !== undefined) target.metadata.bpm = bpm;
    } else if (
      (field === 'INITIALKEY' || field === 'KEY') &&
      !target.metadata.key
    ) {
      const key = sanitizeTagKey(value);
      if (key) target.metadata.key = key;
    }
  }
}

function parseFlacPictureBlock(
  bytes: Uint8Array,
  start: number,
  end: number,
): EmbeddedAudioCover | undefined {
  let pos = start + 4; // skip picture type
  if (pos + 4 > end) return undefined;
  const mimeLen = readUint32BE(bytes, pos);
  pos += 4;
  if (pos + mimeLen + 4 > end) return undefined;
  const mimeHint = readAscii(bytes, pos, mimeLen);
  pos += mimeLen;
  const descLen = readUint32BE(bytes, pos);
  pos += 4 + descLen + 16; // skip description + width/height/depth/colors
  if (pos + 4 > end) return undefined;
  const imgLen = readUint32BE(bytes, pos);
  pos += 4;
  if (imgLen <= 0 || pos + imgLen > end) return undefined;
  const data = bytes.slice(pos, pos + imgLen);
  const mime = sniffImageMime(data, mimeHint);
  return mime ? { data, mimeType: mime } : undefined;
}

function parseFlac(bytes: Uint8Array): AudioTagHarvestResult | null {
  if (bytes.byteLength < 8 || readAscii(bytes, 0, 4) !== 'fLaC') return null;

  const result: AudioTagHarvestResult = { metadata: {} };
  let pos = 4;

  while (pos + 4 <= bytes.byteLength) {
    const headerByte = bytes[pos];
    const isLast = (headerByte & 0x80) !== 0;
    const blockType = headerByte & 0x7f;
    const blockLen = readUint24BE(bytes, pos + 1);
    const bodyStart = pos + 4;
    const bodyEnd = bodyStart + blockLen;
    if (bodyEnd > bytes.byteLength) break;

    if (blockType === 0 && blockLen >= 18) {
      // STREAMINFO: sampleRate (20 bits at byte 10..12), totalSamples (36 bits at byte 13..17)
      const sampleRate =
        (bytes[bodyStart + 10] << 12) |
        (bytes[bodyStart + 11] << 4) |
        ((bytes[bodyStart + 12] >> 4) & 0x0f);
      const totalSamplesHi = bytes[bodyStart + 13] & 0x0f;
      const totalSamplesLo = readUint32BE(bytes, bodyStart + 14);
      const totalSamples = totalSamplesHi * 4294967296 + totalSamplesLo;
      if (sampleRate > 0 && totalSamples > 0) {
        const dur = formatDurationSeconds(totalSamples / sampleRate);
        if (dur) result.metadata.duration = dur;
      }
    } else if (blockType === 4) {
      applyVorbisCommentBlock(bytes, bodyStart, bodyEnd, result);
    } else if (blockType === 6 && !result.embeddedCover) {
      result.embeddedCover = parseFlacPictureBlock(bytes, bodyStart, bodyEnd);
    }

    pos = bodyEnd;
    if (isLast) break;
  }

  return result;
}

function parseOggVorbis(bytes: Uint8Array): AudioTagHarvestResult | null {
  if (bytes.byteLength < 32 || readAscii(bytes, 0, 4) !== 'OggS') return null;

  const result: AudioTagHarvestResult = { metadata: {} };
  let sampleRate = 0;

  let pos = 0;
  let pagesRead = 0;
  while (pos + 27 <= bytes.byteLength && pagesRead < 8) {
    if (readAscii(bytes, pos, 4) !== 'OggS') break;
    const segCount = bytes[pos + 26];
    if (pos + 27 + segCount > bytes.byteLength) break;
    let bodyLen = 0;
    for (let i = 0; i < segCount; i += 1) {
      bodyLen += bytes[pos + 27 + i];
    }
    const bodyStart = pos + 27 + segCount;
    const bodyEnd = bodyStart + bodyLen;
    if (bodyEnd > bytes.byteLength) break;

    if (bodyLen >= 16 && bytes[bodyStart] === 1 && readAscii(bytes, bodyStart + 1, 6) === 'vorbis') {
      sampleRate = readUint32LE(bytes, bodyStart + 12);
    } else if (
      bodyLen >= 16 &&
      bytes[bodyStart] === 3 &&
      readAscii(bytes, bodyStart + 1, 6) === 'vorbis'
    ) {
      applyVorbisCommentBlock(bytes, bodyStart + 7, bodyEnd, result);
    }

    pos = bodyEnd;
    pagesRead += 1;
  }

  // Scan trailing bytes for last OggS page granule position to compute duration
  if (sampleRate > 0) {
    const scanStart = Math.max(0, bytes.byteLength - 65536);
    for (let i = bytes.byteLength - 27; i >= scanStart; i -= 1) {
      if (
        bytes[i] === 0x4f &&
        bytes[i + 1] === 0x67 &&
        bytes[i + 2] === 0x67 &&
        bytes[i + 3] === 0x53
      ) {
        const granLo = readUint32LE(bytes, i + 6);
        const granHi = readUint32LE(bytes, i + 10);
        if (granHi !== 0xffffffff || granLo !== 0xffffffff) {
          const granule = granHi * 4294967296 + granLo;
          const dur = formatDurationSeconds(granule / sampleRate);
          if (dur) result.metadata.duration = dur;
          break;
        }
      }
    }
  }

  return result;
}

function parseWavHeader(bytes: Uint8Array): AudioTagHarvestResult | null {
  if (
    bytes.byteLength < 44 ||
    readAscii(bytes, 0, 4) !== 'RIFF' ||
    readAscii(bytes, 8, 4) !== 'WAVE'
  ) {
    return null;
  }

  const result: AudioTagHarvestResult = { metadata: {} };
  let byteRate = 0;
  let dataSize = 0;

  let pos = 12;
  while (pos + 8 <= bytes.byteLength) {
    const chunkId = readAscii(bytes, pos, 4);
    const chunkSize = readUint32LE(bytes, pos + 4);
    const bodyStart = pos + 8;
    const bodyEnd = Math.min(bytes.byteLength, bodyStart + chunkSize);

    if (chunkId === 'fmt ' && bodyStart + 12 <= bodyEnd) {
      byteRate = readUint32LE(bytes, bodyStart + 8);
    } else if (chunkId === 'data') {
      dataSize = chunkSize;
    } else if (chunkId === 'id3 ' || chunkId === 'ID3 ') {
      const id3 = parseId3v2(bytes, bodyStart);
      if (id3) {
        if (id3.title) result.title = id3.title;
        Object.assign(result.metadata, id3.metadata);
        if (id3.embeddedCover) result.embeddedCover = id3.embeddedCover;
      }
    }

    pos = bodyEnd + (chunkSize % 2);
  }

  if (!result.metadata.duration && byteRate > 0 && dataSize > 0) {
    const dur = formatDurationSeconds(dataSize / byteRate);
    if (dur) result.metadata.duration = dur;
  }

  return result;
}

/**
 * Pure-TS lazy audio tag reader supporting ID3v2 (MP3/WAV), MP4/M4A, FLAC, and Ogg Vorbis.
 * Extracts Title, Artist, BPM, Key, Duration, and embedded cover art bytes with zero network calls.
 */
export function readAudioTags(buffer: ArrayBuffer): AudioTagHarvestResult {
  const bytes = new Uint8Array(buffer);
  if (bytes.byteLength < 12) return { metadata: {} };

  try {
    if (readAscii(bytes, 0, 3) === 'ID3') {
      return parseId3v2(bytes, 0) ?? { metadata: {} };
    }
    if (readAscii(bytes, 4, 4) === 'ftyp') {
      return parseMp4Container(bytes) ?? { metadata: {} };
    }
    if (readAscii(bytes, 0, 4) === 'fLaC') {
      return parseFlac(bytes) ?? { metadata: {} };
    }
    if (readAscii(bytes, 0, 4) === 'OggS') {
      return parseOggVorbis(bytes) ?? { metadata: {} };
    }
    if (readAscii(bytes, 0, 4) === 'RIFF' && readAscii(bytes, 8, 4) === 'WAVE') {
      return parseWavHeader(bytes) ?? { metadata: {} };
    }
  } catch {
    // Malformed containers fail gracefully with empty tags
  }

  return { metadata: {} };
}
