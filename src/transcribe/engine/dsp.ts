import type { BeatEstimate } from './types';

// ---------------------------------------------------------------------------
// Beat This Constants (`CPJKU/beat_this` `final0` / `small0`, 50 fps, fixed 1500 frames)
// + `logmel.onnx` frontend (`22,050 Hz`, `n_fft = 1024`, `hop = 441`, `128` Slaney mels)
// ---------------------------------------------------------------------------

export const BEAT_THIS_SAMPLE_RATE = 22050;
export const BEAT_THIS_N_FFT = 1024;
export const BEAT_THIS_HOP_LENGTH = 441; // 22050 / 441 = 50 fps exact
export const BEAT_THIS_FPS = 50;
export const BEAT_THIS_N_MELS = 128;
export const BEAT_THIS_CHUNK_FRAMES = 1500; // Static ONNX input shape [1, 1500, 128]
export const BEAT_THIS_BORDER_FRAMES = 6;

function sampleReflect(pcm: Float32Array, idx: number): number {
  const len = pcm.length;
  if (len <= 1) return len === 1 ? pcm[0] : 0;
  let i = idx;
  if (i < 0) i = -i;
  if (i >= len) {
    const period = 2 * (len - 1);
    i %= period;
    if (i >= len) i = period - i;
  }
  return pcm[i];
}

/**
 * Prepares a 22,050 Hz mono PCM buffer with `N_FFT / 2 = 512` reflect-padded samples on both ends
 * so `logmel.onnx` (`audio [N] -> spect [1 + floor((N - 1024) / 441), 128]`) matches
 * `torchaudio.transforms.MelSpectrogram(..., center=True)` frame-for-frame (`1 + floor(L / 441)`).
 */
export function padPcmForLogMelOnnx(pcm22050: Float32Array): Float32Array {
  if (pcm22050.length === 0) return new Float32Array(0);
  const half = BEAT_THIS_N_FFT >> 1; // 512
  const out = new Float32Array(pcm22050.length + BEAT_THIS_N_FFT);
  for (let i = 0; i < half; i += 1) {
    out[i] = sampleReflect(pcm22050, i - half);
  }
  out.set(pcm22050, half);
  const tailStart = half + pcm22050.length;
  for (let i = 0; i < half; i += 1) {
    out[tailStart + i] = sampleReflect(pcm22050, pcm22050.length + i);
  }
  return out;
}

/**
 * Computes Beat This! 50 fps logits across `[1, 1500, 128]` chunks using upstream
 * `split_piece` + `aggregate_prediction(overlap_mode="keep_first")`, strict `batch_size = 1`.
 */
export async function runBeatThisChunkedLogits(
  spect: Float32Array,
  totalFrames: number,
  runChunk: (chunkFlat: Float32Array) => Promise<{ beat: Float32Array; downbeat: Float32Array }>,
  onProgress?: (fraction: number) => void,
  chunk = BEAT_THIS_CHUNK_FRAMES,
  border = BEAT_THIS_BORDER_FRAMES,
  nMels = BEAT_THIS_N_MELS,
): Promise<{ beatLogits: Float32Array; downbeatLogits: Float32Array }> {
  if (totalFrames <= 0) {
    return { beatLogits: new Float32Array(0), downbeatLogits: new Float32Array(0) };
  }

  const starts: number[] = [];
  const step = chunk - 2 * border;
  for (let s = -border; s < totalFrames - border; s += step) {
    starts.push(s);
  }
  if (totalFrames > step) {
    starts[starts.length - 1] = totalFrames - (chunk - border);
  }

  const preds: Array<{ start: number; beat: Float32Array; downbeat: Float32Array }> = [];
  const chunkBuf = new Float32Array(chunk * nMels);

  for (let idx = 0; idx < starts.length; idx += 1) {
    const start = starts[idx];
    const left = Math.max(0, -start);
    const from = Math.max(start, 0);
    const to = Math.min(start + chunk, totalFrames);
    chunkBuf.fill(0);
    if (to > from) {
      chunkBuf.set(spect.subarray(from * nMels, to * nMels), left * nMels);
    }
    const used = left + (to - from) + Math.max(0, Math.min(border, start + chunk - totalFrames));
    const out = await runChunk(chunkBuf);
    preds.push({
      start,
      beat: out.beat.slice(0, used),
      downbeat: out.downbeat.slice(0, used),
    });
    onProgress?.((idx + 1) / starts.length);
  }

  const beatLogits = new Float32Array(totalFrames).fill(-1000);
  const downbeatLogits = new Float32Array(totalFrames).fill(-1000);

  // `keep_first`: write later chunks first so earlier chunks take precedence on overlap
  for (let p = preds.length - 1; p >= 0; p -= 1) {
    const { start, beat, downbeat } = preds[p];
    const endI = beat.length - border;
    for (let i = border; i < endI; i += 1) {
      const t = start + i;
      if (t >= 0 && t < totalFrames) {
        beatLogits[t] = beat[i];
        downbeatLogits[t] = downbeat[i];
      }
    }
  }

  return { beatLogits, downbeatLogits };
}

// ---------------------------------------------------------------------------
// Beat This Minimal Postprocessor (`postp_minimal` port + natural 70-145 BPM prior)
// ---------------------------------------------------------------------------

function sigmoid(x: number): number {
  if (x >= 0) {
    const z = Math.exp(-x);
    return 1 / (1 + z);
  }
  const z = Math.exp(x);
  return z / (1 + z);
}

export const NATURAL_TEMPO_MIN_BPM = 70;
export const NATURAL_TEMPO_MAX_BPM = 145;
export const DOUBLE_TIME_THRESHOLD_BPM = 150;
export const HALF_TIME_THRESHOLD_BPM = 65;
export const AMBIGUOUS_BEAT_CONFIDENCE_CEILING = 0.9;

function estimateMedianBeatsPerBar(
  beatsSec: readonly number[],
  downbeatsSec: readonly number[],
): number | null {
  if (beatsSec.length < 4 || downbeatsSec.length < 2) return null;
  const counts: number[] = [];
  for (let i = 0; i < downbeatsSec.length - 1; i += 1) {
    const startDb = downbeatsSec[i];
    const endDb = downbeatsSec[i + 1];
    if (!Number.isFinite(startDb) || !Number.isFinite(endDb) || endDb <= startDb) continue;
    let count = 0;
    for (const b of beatsSec) {
      if (b >= startDb - 0.04 && b < endDb - 0.04) {
        count += 1;
      }
    }
    if (count >= 1 && count <= 12) {
      counts.push(count);
    }
  }
  if (counts.length === 0) return null;
  counts.sort((a, b) => a - b);
  return counts[counts.length >> 1];
}

function decimateBeatsHalf(
  beatsSec: readonly number[],
  downbeatsSec: readonly number[],
): { beatsSec: number[]; downbeatsSec: number[] } {
  if (beatsSec.length < 2) {
    return { beatsSec: [...beatsSec], downbeatsSec: [...downbeatsSec] };
  }
  let anchorIdx = 0;
  if (downbeatsSec.length > 0) {
    const firstDb = downbeatsSec[0];
    let bestDist = Infinity;
    for (let i = 0; i < beatsSec.length; i += 1) {
      const d = Math.abs(beatsSec[i] - firstDb);
      if (d < bestDist) {
        bestDist = d;
        anchorIdx = i;
      }
    }
  }
  const parity = anchorIdx & 1;
  const nextBeats: number[] = [];
  for (let i = 0; i < beatsSec.length; i += 1) {
    if ((i & 1) === parity) {
      nextBeats.push(beatsSec[i]);
    }
  }

  const nextDownbeatsSet = new Set<number>();
  for (const db of downbeatsSec) {
    let bestBeat = nextBeats[0];
    let bestDist = Math.abs(db - bestBeat);
    for (let i = 1; i < nextBeats.length; i += 1) {
      const d = Math.abs(db - nextBeats[i]);
      if (d < bestDist) {
        bestDist = d;
        bestBeat = nextBeats[i];
      }
    }
    if (bestDist <= 0.14) {
      nextDownbeatsSet.add(bestBeat);
    }
  }

  return {
    beatsSec: nextBeats,
    downbeatsSec: Array.from(nextDownbeatsSet).sort((a, b) => a - b),
  };
}

function interpolateBeatsDouble(beatsSec: readonly number[]): number[] {
  if (beatsSec.length < 2) return [...beatsSec];
  const out: number[] = [];
  for (let i = 0; i < beatsSec.length - 1; i += 1) {
    out.push(beatsSec[i]);
    out.push(Math.round(0.5 * (beatsSec[i] + beatsSec[i + 1]) * 1000) / 1000);
  }
  out.push(beatsSec[beatsSec.length - 1]);
  return out;
}

/**
 * Applies a natural musical tempo octave prior (`70-145 BPM`) to raw beat detections:
 * folds ambiguous double-time (`> 150 BPM`) or half-time (`< 65 BPM`) into `70-145 BPM`
 * while keeping `beatsSec` / `downbeatsSec` phase-aligned for tempo-drift warping and meter inference.
 */
export function applyNaturalTempoPrior(beats: BeatEstimate): BeatEstimate {
  if (
    beats.estimatedBpm === null ||
    !Number.isFinite(beats.estimatedBpm) ||
    beats.estimatedBpm <= 0
  ) {
    return beats;
  }

  let bpm = beats.estimatedBpm;
  let beatsSec = [...beats.beatsSec];
  let downbeatsSec = [...beats.downbeatsSec];
  let changed = false;

  const medianBpb = estimateMedianBeatsPerBar(beatsSec, downbeatsSec);
  const hasCleanDownbeatGrouping =
    downbeatsSec.length >= 2 && medianBpb !== null && medianBpb >= 3 && medianBpb <= 6;
  const isUnambiguous =
    beats.confidence >= AMBIGUOUS_BEAT_CONFIDENCE_CEILING && hasCleanDownbeatGrouping;
  // Preserve clear compound 6/8 eighth-note pulse groupings (6 beats per downbeat, 130..220 BPM)
  // so 6/8 clips are never mistakenly halved into 3/4.
  const isCompoundSixEightGrouping =
    downbeatsSec.length >= 2 && medianBpb === 6 && bpm >= 130 && bpm <= 220;

  if (bpm > DOUBLE_TIME_THRESHOLD_BPM && !isCompoundSixEightGrouping) {
    const looksDoubleTimeGrouping = medianBpb !== null && medianBpb >= 7;
    if (!isUnambiguous || looksDoubleTimeGrouping || bpm > 220) {
      while (bpm > DOUBLE_TIME_THRESHOLD_BPM && bpm * 0.5 >= NATURAL_TEMPO_MIN_BPM) {
        const half = bpm * 0.5;
        if (half <= NATURAL_TEMPO_MAX_BPM || bpm > 220) {
          bpm = half;
          const folded = decimateBeatsHalf(beatsSec, downbeatsSec);
          beatsSec = folded.beatsSec;
          downbeatsSec = folded.downbeatsSec;
          changed = true;
        } else {
          break;
        }
      }
    }
  } else if (bpm < HALF_TIME_THRESHOLD_BPM) {
    const looksHalfTimeGrouping = medianBpb !== null && medianBpb <= 2;
    if (!isUnambiguous || looksHalfTimeGrouping || bpm < 50) {
      while (bpm < HALF_TIME_THRESHOLD_BPM && bpm * 2 <= NATURAL_TEMPO_MAX_BPM) {
        const dbl = bpm * 2;
        if (dbl >= NATURAL_TEMPO_MIN_BPM || bpm < 50) {
          bpm = dbl;
          beatsSec = interpolateBeatsDouble(beatsSec);
          changed = true;
        } else {
          break;
        }
      }
    }
  }

  if (!changed) {
    return beats;
  }

  return {
    beatsSec,
    downbeatsSec,
    estimatedBpm: Math.round(bpm),
    confidence: beats.confidence,
  };
}

/**
 * Decodes Beat This framewise beat & downbeat logits (50 fps) into monotonically increasing
 * beat/downbeat timestamps, median-IBI BPM (with natural 70-145 BPM octave prior), and a
 * 0..1 beat-tracking confidence score.
 */
export function decodeBeatThisLogits(
  beatLogits: Float32Array,
  downbeatLogits: Float32Array,
  validFrames: number,
  fps = BEAT_THIS_FPS,
): BeatEstimate {
  const n = Math.min(validFrames, beatLogits.length, downbeatLogits.length);
  if (n <= 0) {
    return { beatsSec: [], downbeatsSec: [], estimatedBpm: null, confidence: 0 };
  }

  const pickPeaks = (logits: Float32Array): Array<{ timeSec: number; prob: number }> => {
    const halfWin = 3; // kernel size 7 (+/- 60 ms at 50 fps)
    const rawPeaks: Array<{ frame: number; prob: number }> = [];

    for (let i = 0; i < n; i += 1) {
      const v = logits[i];
      if (v <= 0) continue; // sigmoid(0) = 0.5 threshold
      let isMax = true;
      const lo = Math.max(0, i - halfWin);
      const hi = Math.min(n - 1, i + halfWin);
      for (let j = lo; j <= hi; j += 1) {
        if (logits[j] > v) {
          isMax = false;
          break;
        }
      }
      if (isMax) {
        rawPeaks.push({ frame: i, prob: sigmoid(v) });
      }
    }

    const merged: Array<{ timeSec: number; prob: number }> = [];
    for (const p of rawPeaks) {
      const prev = merged[merged.length - 1];
      const timeSec = p.frame / fps;
      if (prev && timeSec - prev.timeSec <= halfWin / fps + 1e-6) {
        if (p.prob > prev.prob) {
          prev.timeSec = timeSec;
          prev.prob = p.prob;
        }
      } else {
        merged.push({ timeSec, prob: p.prob });
      }
    }
    return merged;
  };

  const beatPeaks = pickPeaks(beatLogits);
  const downbeatPeaks = pickPeaks(downbeatLogits);

  const beatsSec = beatPeaks.map((p) => Math.round(p.timeSec * 1000) / 1000);

  const downbeatSet = new Set<number>();
  if (beatsSec.length > 0) {
    for (const db of downbeatPeaks) {
      let bestBeat = beatsSec[0];
      let bestDist = Math.abs(db.timeSec - bestBeat);
      for (let i = 1; i < beatsSec.length; i += 1) {
        const d = Math.abs(db.timeSec - beatsSec[i]);
        if (d < bestDist) {
          bestDist = d;
          bestBeat = beatsSec[i];
        }
      }
      if (bestDist <= 0.12) {
        downbeatSet.add(bestBeat);
      }
    }
  }
  const downbeatsSec = Array.from(downbeatSet).sort((a, b) => a - b);

  if (beatsSec.length < 2) {
    const conf = beatPeaks.length === 1 ? Math.round(beatPeaks[0].prob * 400) / 1000 : 0;
    return { beatsSec, downbeatsSec, estimatedBpm: null, confidence: conf };
  }

  const ibis: number[] = [];
  for (let i = 1; i < beatsSec.length; i += 1) {
    const dt = beatsSec[i] - beatsSec[i - 1];
    if (dt >= 0.2 && dt <= 2.0) {
      ibis.push(dt);
    }
  }

  if (ibis.length === 0) {
    return { beatsSec, downbeatsSec, estimatedBpm: null, confidence: 0.1 };
  }

  ibis.sort((a, b) => a - b);
  const medianIbi = ibis[ibis.length >> 1];
  const rawBpm = 60 / medianIbi;
  const estimatedBpm = Math.max(30, Math.min(300, Math.round(rawBpm)));

  let meanProb = 0;
  for (const p of beatPeaks) meanProb += p.prob;
  meanProb /= beatPeaks.length;

  let steadyCount = 0;
  for (const dt of ibis) {
    if (Math.abs(dt - medianIbi) / medianIbi <= 0.18) {
      steadyCount += 1;
    }
  }
  const steadiness = steadyCount / ibis.length;
  const countFactor = Math.min(1, beatsSec.length / 4);
  const confidence = Math.round(
    Math.max(0, Math.min(1, (0.55 * meanProb + 0.45 * steadiness) * countFactor)) * 1000,
  ) / 1000;

  return applyNaturalTempoPrior({
    beatsSec,
    downbeatsSec,
    estimatedBpm,
    confidence,
  });
}
