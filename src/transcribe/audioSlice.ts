const SLICE_DECODE_ERROR_MESSAGE =
  'Could not read this audio file on your device. Try MP3, WAV, or M4A.';

export const TRANSCRIBE_SAMPLE_RATE = 22050;

export interface SlicedMonoAudio {
  pcm22050Mono: Float32Array;
  sampleRate: typeof TRANSCRIBE_SAMPLE_RATE;
  durationSec: number;
}

/**
 * Pure-TS mono downmix + linear interpolation resampler (fallback & unit-testable helper).
 */
export function downmixAndResampleSlice(
  channels: readonly Float32Array[],
  sourceSampleRate: number,
  startSec: number,
  endSec: number,
  targetSampleRate = TRANSCRIBE_SAMPLE_RATE,
): Float32Array {
  if (channels.length === 0 || sourceSampleRate <= 0 || targetSampleRate <= 0) {
    return new Float32Array(0);
  }

  const totalSourceSamples = channels[0].length;
  const startIdx = Math.max(0, Math.min(totalSourceSamples, Math.floor(startSec * sourceSampleRate)));
  const endIdx = Math.max(
    startIdx,
    Math.min(totalSourceSamples, Math.ceil(endSec * sourceSampleRate)),
  );
  const srcLen = endIdx - startIdx;
  if (srcLen <= 0) {
    return new Float32Array(0);
  }

  const numChannels = channels.length;
  const invChannels = 1 / numChannels;

  if (sourceSampleRate === targetSampleRate) {
    const out = new Float32Array(srcLen);
    for (let i = 0; i < srcLen; i += 1) {
      let sum = 0;
      const sIdx = startIdx + i;
      for (let c = 0; c < numChannels; c += 1) {
        sum += channels[c][sIdx];
      }
      out[i] = sum * invChannels;
    }
    return out;
  }

  const ratio = sourceSampleRate / targetSampleRate;
  const outLen = Math.max(1, Math.round(srcLen / ratio));
  const out = new Float32Array(outLen);

  // Simple box pre-filter when downsampling (e.g. 44100/48000 -> 22050) to reduce aliasing
  const step = Math.max(1, Math.floor(ratio));
  for (let i = 0; i < outLen; i += 1) {
    const srcPos = i * ratio;
    if (step >= 2) {
      const lo = Math.min(srcLen - 1, Math.floor(srcPos));
      const hi = Math.min(srcLen - 1, lo + step - 1);
      let acc = 0;
      let count = 0;
      for (let j = lo; j <= hi; j += 1) {
        const sIdx = startIdx + j;
        for (let c = 0; c < numChannels; c += 1) {
          acc += channels[c][sIdx];
        }
        count += numChannels;
      }
      out[i] = count > 0 ? acc / count : 0;
    } else {
      const idx0 = Math.min(srcLen - 1, Math.floor(srcPos));
      const idx1 = Math.min(srcLen - 1, idx0 + 1);
      const frac = srcPos - idx0;
      let v0 = 0;
      let v1 = 0;
      for (let c = 0; c < numChannels; c += 1) {
        v0 += channels[c][startIdx + idx0];
        v1 += channels[c][startIdx + idx1];
      }
      out[i] = (v0 * (1 - frac) + v1 * frac) * invChannels;
    }
  }

  return out;
}

/**
 * Decodes `file` and extracts strictly `[startSec, endSec]` into a 22,050 Hz mono Float32Array.
 * Immediately releases the full decoded AudioBuffer so only the trimmed mono slice remains in RAM.
 */
export async function sliceAudioFileToMono22050(
  file: Blob,
  startSec: number,
  endSec: number,
  signal?: AbortSignal,
): Promise<SlicedMonoAudio> {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  let arrayBuffer: ArrayBuffer;
  try {
    arrayBuffer = await file.arrayBuffer();
  } catch {
    throw new Error(SLICE_DECODE_ERROR_MESSAGE);
  }

  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const w = window as Window & {
    webkitOfflineAudioContext?: typeof OfflineAudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  const OfflineCtor = window.OfflineAudioContext ?? w.webkitOfflineAudioContext;
  const AudioCtor = window.AudioContext ?? w.webkitAudioContext;

  let decoded: AudioBuffer | null = null;

  if (OfflineCtor) {
    try {
      const decodeCtx = new OfflineCtor(1, 1, 44100);
      decoded = await decodeCtx.decodeAudioData(arrayBuffer.slice(0));
    } catch {
      decoded = null;
    }
  }

  if (!decoded && AudioCtor) {
    const ctx = new AudioCtor();
    try {
      decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    } finally {
      try {
        await ctx.close();
      } catch {
        // Ignore close errors
      }
    }
  }

  if (!decoded || !Number.isFinite(decoded.duration) || decoded.duration <= 0) {
    throw new Error(SLICE_DECODE_ERROR_MESSAGE);
  }

  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const clampedStart = Math.max(0, Math.min(decoded.duration, startSec));
  const clampedEnd = Math.max(clampedStart, Math.min(decoded.duration, endSec));
  const sliceDuration = Math.max(0, clampedEnd - clampedStart);

  if (sliceDuration <= 0.05) {
    return {
      pcm22050Mono: new Float32Array(0),
      sampleRate: TRANSCRIBE_SAMPLE_RATE,
      durationSec: 0,
    };
  }

  // Prefer native OfflineAudioContext high-quality anti-aliased resampling strictly over [start, end]
  if (OfflineCtor) {
    try {
      const targetFrames = Math.max(1, Math.ceil(sliceDuration * TRANSCRIBE_SAMPLE_RATE));
      const renderCtx = new OfflineCtor(1, targetFrames, TRANSCRIBE_SAMPLE_RATE);
      const src = renderCtx.createBufferSource();
      src.buffer = decoded;
      src.connect(renderCtx.destination);
      src.start(0, clampedStart, sliceDuration);
      const rendered = await renderCtx.startRendering();
      const mono = new Float32Array(rendered.getChannelData(0));
      return {
        pcm22050Mono: mono,
        sampleRate: TRANSCRIBE_SAMPLE_RATE,
        durationSec: mono.length / TRANSCRIBE_SAMPLE_RATE,
      };
    } catch {
      // Fall back to pure-TS resampler below
    }
  }

  const channels: Float32Array[] = [];
  for (let c = 0; c < decoded.numberOfChannels; c += 1) {
    channels.push(decoded.getChannelData(c));
  }
  const mono = downmixAndResampleSlice(
    channels,
    decoded.sampleRate,
    clampedStart,
    clampedEnd,
    TRANSCRIBE_SAMPLE_RATE,
  );
  return {
    pcm22050Mono: mono,
    sampleRate: TRANSCRIBE_SAMPLE_RATE,
    durationSec: mono.length / TRANSCRIBE_SAMPLE_RATE,
  };
}
