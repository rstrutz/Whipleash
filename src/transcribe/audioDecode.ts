import { computeQuantizedWaveformPeaks } from '../utils/waveformMath';
import {
  MAX_AUDIO_FILE_BYTES,
  SAMPLE_RIFF_FILENAME,
  SAMPLE_RIFF_URL,
} from './trimmerLogic';

export type AudioLoadErrorCode = 'too-large' | 'decode-failed' | 'offline-sample';

export class AudioLoadError extends Error {
  readonly code: AudioLoadErrorCode;

  constructor(code: AudioLoadErrorCode, message: string) {
    super(message);
    this.name = 'AudioLoadError';
    this.code = code;
  }
}

export const AUDIO_TOO_LARGE_MESSAGE =
  'This file is larger than 25 MB. Trim or shorten the recording before opening it here.';

export const AUDIO_DECODE_ERROR_MESSAGE =
  'Could not read this audio file on your device. Try MP3, WAV, or M4A.';

export const SAMPLE_RIFF_OFFLINE_MESSAGE =
  'Could not load the sample riff while offline. Connect to try it, or choose an audio file from your device.';

export interface DecodedTrimmerAudio {
  durationSec: number;
  peaks: Uint8Array;
}

const TRIMMER_WAVEFORM_BARS = 128;

/**
 * Decodes an uploaded or handed-off audio File into quantized waveform peaks
 * and exact duration, releasing raw PCM buffers immediately to stay mobile-safe.
 * Never UA-blocks .ogg; real decode failures throw AudioLoadError('decode-failed').
 */
export async function decodeAudioForTrimmer(
  file: Blob,
  barCount = TRIMMER_WAVEFORM_BARS,
): Promise<DecodedTrimmerAudio> {
  if (file.size <= 0) {
    throw new AudioLoadError('decode-failed', AUDIO_DECODE_ERROR_MESSAGE);
  }
  if (file.size > MAX_AUDIO_FILE_BYTES) {
    throw new AudioLoadError('too-large', AUDIO_TOO_LARGE_MESSAGE);
  }

  let arrayBuffer: ArrayBuffer;
  try {
    arrayBuffer = await file.arrayBuffer();
  } catch {
    throw new AudioLoadError('decode-failed', AUDIO_DECODE_ERROR_MESSAGE);
  }

  if (arrayBuffer.byteLength <= 0 || arrayBuffer.byteLength > MAX_AUDIO_FILE_BYTES) {
    throw new AudioLoadError(
      arrayBuffer.byteLength > MAX_AUDIO_FILE_BYTES ? 'too-large' : 'decode-failed',
      arrayBuffer.byteLength > MAX_AUDIO_FILE_BYTES
        ? AUDIO_TOO_LARGE_MESSAGE
        : AUDIO_DECODE_ERROR_MESSAGE,
    );
  }

  const w = window as Window & {
    webkitOfflineAudioContext?: typeof OfflineAudioContext;
    webkitAudioContext?: typeof AudioContext;
  };

  const OfflineCtor = window.OfflineAudioContext ?? w.webkitOfflineAudioContext;
  if (OfflineCtor) {
    try {
      const offline = new OfflineCtor(1, 1, 44100);
      const decoded = await offline.decodeAudioData(arrayBuffer.slice(0));
      if (Number.isFinite(decoded.duration) && decoded.duration > 0) {
        const channels: Float32Array[] = [];
        for (let c = 0; c < decoded.numberOfChannels; c += 1) {
          channels.push(decoded.getChannelData(c));
        }
        return {
          durationSec: decoded.duration,
          peaks: computeQuantizedWaveformPeaks(channels, barCount),
        };
      }
    } catch {
      // Fall through to standard AudioContext decode attempt
    }
  }

  const AudioCtor = window.AudioContext ?? w.webkitAudioContext;
  if (!AudioCtor) {
    throw new AudioLoadError('decode-failed', AUDIO_DECODE_ERROR_MESSAGE);
  }

  const ctx = new AudioCtor();
  try {
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    if (!Number.isFinite(decoded.duration) || decoded.duration <= 0) {
      throw new AudioLoadError('decode-failed', AUDIO_DECODE_ERROR_MESSAGE);
    }
    const channels: Float32Array[] = [];
    for (let c = 0; c < decoded.numberOfChannels; c += 1) {
      channels.push(decoded.getChannelData(c));
    }
    return {
      durationSec: decoded.duration,
      peaks: computeQuantizedWaveformPeaks(channels, barCount),
    };
  } catch (err) {
    if (err instanceof AudioLoadError) throw err;
    throw new AudioLoadError('decode-failed', AUDIO_DECODE_ERROR_MESSAGE);
  } finally {
    try {
      await ctx.close();
    } catch {
      // Ignore close errors
    }
  }
}

/**
 * Fetches the <= 80 KB solo guitar sample clip from public/demo-assets/*.
 * Gracefully handles offline/unfetched state since demo-assets are excluded from precache.
 */
export async function fetchSampleRiffFile(signal?: AbortSignal): Promise<File> {
  try {
    const res = await fetch(SAMPLE_RIFF_URL, { signal });
    if (!res.ok) {
      throw new AudioLoadError('offline-sample', SAMPLE_RIFF_OFFLINE_MESSAGE);
    }
    const blob = await res.blob();
    if (blob.size <= 0) {
      throw new AudioLoadError('offline-sample', SAMPLE_RIFF_OFFLINE_MESSAGE);
    }
    return new File([blob], SAMPLE_RIFF_FILENAME, {
      type: blob.type || 'audio/mp4',
    });
  } catch (err) {
    if (err instanceof AudioLoadError) throw err;
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    throw new AudioLoadError('offline-sample', SAMPLE_RIFF_OFFLINE_MESSAGE);
  }
}
