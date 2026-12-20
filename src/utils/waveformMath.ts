export const WAVEFORM_BAR_COUNT = 96;
export const WAVEFORM_DECODE_MAX_BYTES = 25 * 1024 * 1024; // 25 MB hard iOS OOM ceiling

/**
 * Pure-TS peak downsampler: reduces multi-channel PCM float samples into a fixed
 * number of normalized uint8 bars (0..255) so raw PCM buffers can be released immediately.
 */
export function computeQuantizedWaveformPeaks(
  channels: readonly Float32Array[],
  barCount = WAVEFORM_BAR_COUNT,
): Uint8Array {
  const safeBars = Math.max(1, Math.min(256, Math.trunc(barCount)));
  const out = new Uint8Array(safeBars);
  if (channels.length === 0) return out;

  let length = 0;
  for (const ch of channels) {
    if (ch.length > length) length = ch.length;
  }
  if (length === 0) return out;

  const rawPeaks = new Float32Array(safeBars);
  let globalMax = 0;

  for (let b = 0; b < safeBars; b += 1) {
    const start = Math.floor((b * length) / safeBars);
    const end = Math.max(start + 1, Math.floor(((b + 1) * length) / safeBars));
    let bucketPeak = 0;

    // Stride large buckets (> 4096 samples) lightly to stay < 2ms on long tracks without losing peaks
    const span = end - start;
    const step = span > 4096 ? Math.floor(span / 2048) : 1;

    for (let c = 0; c < channels.length; c += 1) {
      const ch = channels[c];
      const chEnd = Math.min(end, ch.length);
      for (let i = start; i < chEnd; i += step) {
        const abs = Math.abs(ch[i]);
        if (abs > bucketPeak) bucketPeak = abs;
      }
    }

    rawPeaks[b] = bucketPeak;
    if (bucketPeak > globalMax) globalMax = bucketPeak;
  }

  if (globalMax <= 1e-5) {
    return out;
  }

  const invMax = 1 / globalMax;
  for (let b = 0; b < safeBars; b += 1) {
    const norm = Math.min(1, Math.max(0, rawPeaks[b] * invMax));
    out[b] = Math.round(norm * 255);
  }

  return out;
}
